/**
 * turn-loop — ONE agent turn, face-neutral (ADR-0098 D1; the loop that lived in
 * telegram-bot's reply-stream since ADR-0090 D6). GET turn (the server's 25 s
 * long-poll decides 'turn ended'), then GET events since lastSeq and take the
 * LATEST assistant text — never reasoning. How the text reaches the user is the
 * caller's business: a `strategy` (placeholder → throttled edits → final chunks
 * on Telegram; presence + one final message on WhatsApp, ADR-0098 D4).
 * No HTTP of its own — everything goes through dsi-client.
 */
import type { DsiClient } from './dsi-client.ts';

/** What a turn ends with when the agent produced no text. */
export const NO_REPLY = '(no reply text)';

export interface TurnStrategy {
	/** The turn is about to be polled — the placeholder / typing signal goes out here. */
	onStart(): Promise<void>;
	/** The latest assistant text while the turn runs (may be called with the same text twice). */
	onText?(partial: string): Promise<void>;
	/** The turn ended: the final assistant text (`` when nothing). */
	onFinal(finalText: string): Promise<void>;
}

export interface RunTurnOptions {
	client: Pick<DsiClient, 'turn' | 'events'>;
	sessionId: string;
	strategy: TurnStrategy;
	/** Clock + timer seams, handed to the strategy's own pacing. */
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}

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

export async function runTurn(opts: RunTurnOptions): Promise<void> {
	const { client, sessionId, strategy } = opts;

	await strategy.onStart();

	let since = -1;
	let finalText = '';
	for (;;) {
		const { running } = await client.turn(sessionId);
		const poll = await client.events(sessionId, since);
		since = poll.lastSeq;
		const durable = latestAssistantText(poll.entries);
		const live = poll.liveStream?.text ?? '';
		finalText = durable.length > 0 ? durable : live;
		if (!running) break;
		if (strategy.onText && finalText.length > 0) await strategy.onText(finalText);
	}

	await strategy.onFinal(finalText);
}
