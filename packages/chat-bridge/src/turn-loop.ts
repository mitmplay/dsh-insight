/**
 * turn-loop — ONE agent turn, face-neutral (ADR-0098 D1; the loop that lived in
 * telegram-bot's reply-stream since ADR-0090 D6). It runs in two phases because
 * a receipt is not a start (ADR-0106 D1): the `prompt` route returns once the
 * message is taken, and on a fresh session the turn begins a moment later — so
 * `running: false` on a look that saw nothing means "not yet", not "over".
 *
 * 1. Arming (ADR-0106 D1, D2): the baseline is the ledger's lastSeq BEFORE the
 *    prompt (`since`), fixed before the first `turn()` call — because `turn` is a
 *    long-poll that is held open while the agent works and answers when the turn
 *    ENDS. A baseline taken after it would already hold the finished turn. The loop
 *    reads the delta above the baseline until it holds evidence that a turn began
 *    — `running: true`, a lifecycle line, an assistant message, live stream text
 *    — for at most ARM_TIMEOUT_MS, sleeping ARM_POLL_MS between looks; never
 *    onText here.
 * 2. The end loop (today's, ADR-0090 D2): GET turn (the server's 25 s long-poll
 *    decides 'turn ended'), then GET events since the last read and take the
 *    LATEST assistant text — never reasoning. A `start` line with no later `end`
 *    SEEN keeps "not running" non-final: one more look (D2).
 *
 * How the text reaches the user is the caller's business: a `strategy` (placeholder
 * → throttled edits → final chunks on Telegram; presence + one final message on
 * WhatsApp, ADR-0098 D4). No HTTP of its own — everything goes through dsi-client;
 * no clock or timer of its own — the 15 s bound counts the ms it asked the
 * injected `sleep` for.
 */
import type { DsiClient } from './dsi-client.ts';

/** What a turn ends with when the agent produced no text. */
export const NO_REPLY = '(no reply text)';

/** ADR-0106 D2: how long the loop waits for the turn to begin before it gives up. */
export const ARM_TIMEOUT_MS = 15_000;
/** ADR-0106 D2: the pause between two looks for the start. */
export const ARM_POLL_MS = 500;
/** events(since = LEDGER_HEAD) → no entries, lastSeq = the ledger's position. */
export const LEDGER_HEAD = Number.MAX_SAFE_INTEGER;

export interface TurnStrategy {
	/** The turn is about to be polled — the placeholder / typing signal goes out here. */
	onStart(): Promise<void>;
	/** The latest assistant text while the turn runs (may be called with the same text twice). */
	onText?(partial: string): Promise<void>;
	/** The turn ended: the final assistant text (`` when nothing). Called exactly once. */
	onFinal(finalText: string): Promise<void>;
}

export interface RunTurnOptions {
	client: Pick<DsiClient, 'turn' | 'events'>;
	sessionId: string;
	strategy: TurnStrategy;
	/** Clock + timer seams, handed to the strategy's own pacing. */
	now?: () => number;
	/** The arming phase's pause; a real timer unless injected (tests advance a clock). */
	sleep?: (ms: number) => Promise<void>;
	/**
	 * ADR-0106 D1 (as amended 22:40): the ledger's `lastSeq` read BEFORE the prompt. Every
	 * read is the delta above it, so anything in it is this turn's. Absent → read here at
	 * entry, before the first `turn()` long-poll.
	 */
	since?: number;
}

export type TurnOutcome = 'answered' | 'no-reply' | 'never-started';

export interface RunTurnResult {
	/**
	 * `answered` — the final text is non-empty. `no-reply` — the turn ran and wrote no
	 * text. `never-started` — no evidence of a start within ARM_TIMEOUT_MS (ADR-0106 D2).
	 */
	outcome: TurnOutcome;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The latest assistant-message text — reasoning is a sibling field and is never read. */
export function latestAssistantText(entries: ReadonlyArray<Record<string, unknown>>): string {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (e && e['kind'] === 'assistant-message') {
			const text = e['text'];
			return typeof text === 'string' ? text : '';
		}
	}
	return '';
}

/**
 * ONE turn (ADR-0106 as amended 2026-12-09 22:40 — the baseline precedes the long-poll).
 *
 * Why the order matters: `turn` is a long-poll held open while the agent works that
 * answers `running: false` when the turn ENDS (turn/+server.ts). A loop that calls it
 * first and reads the ledger afterwards sees a finished turn on its very first look —
 * on a warm session that is every turn. So the baseline (`since`: the ledger's lastSeq
 * before the prompt; read here at entry when the caller gives none) is fixed before
 * that call, and every later read is the delta ABOVE it: anything in it is this turn's.
 */
export async function runTurn(opts: RunTurnOptions): Promise<RunTurnResult> {
	const { client, sessionId, strategy } = opts;
	const sleep = opts.sleep ?? defaultSleep;

	await strategy.onStart();

	// The baseline, before any long-poll can wait a turn away (ADR-0106 D1).
	const base = opts.since ?? (await client.events(sessionId, LEDGER_HEAD)).lastSeq;
	let since = base;
	let finalText = '';
	let armed = false;
	let waited = 0;
	// The latest lifecycle line SEEN for this turn is a `start` with no later `end`.
	let startOpen = false;
	for (;;) {
		const { running } = await client.turn(sessionId);
		const poll = await client.events(sessionId, since);
		const progressed = poll.lastSeq > since;
		since = poll.lastSeq;
		const live = poll.liveStream?.text ?? '';
		for (const e of poll.entries) {
			if (e['kind'] === 'turn-lifecycle') startOpen = e['phase'] === 'start';
		}

		if (!armed) {
			armed =
				running ||
				live.length > 0 ||
				poll.entries.some((e) => e['kind'] === 'turn-lifecycle' || e['kind'] === 'assistant-message');
			if (!armed) {
				// ADR-0106 D2: bounded, counted in what we asked `sleep` for — never a clock
				// of our own. onText is not called before the turn is known to have begun.
				if (waited >= ARM_TIMEOUT_MS) {
					await strategy.onFinal('');
					return { outcome: 'never-started' };
				}
				await sleep(ARM_POLL_MS);
				waited += ARM_POLL_MS;
				continue;
			}
		}

		// The text stands unless this delta brings an assistant entry (then it is
		// this turn's latest, else the live tail).
		if (poll.entries.some((e) => e['kind'] === 'assistant-message')) {
			finalText = latestAssistantText(poll.entries) || live;
		} else if (finalText === '' && live.length > 0) {
			finalText = live;
		}

		// D2: a start seen with no later end keeps "not running" non-final — but only
		// while the look brought new lines, so the loop cannot spin.
		if (!running && !(startOpen && progressed)) break;
		if (strategy.onText && finalText.length > 0) await strategy.onText(finalText);
	}

	await strategy.onFinal(finalText);
	return { outcome: finalText.length > 0 ? 'answered' : 'no-reply' };
}