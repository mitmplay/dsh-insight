/**
 * notebook — the floor's context notebook (ADR-0133): the bridge measures how
 * full a session's context is, stamps one header line on every prompt of an
 * armed chat, and rotates a fat session AFTER its reply (write STATE.md → new
 * session → one chat line → one log line). The agent writes the files; the
 * bridge never writes into the session's cwd (ADR-0133 D6 — the bridge's disk
 * is not the session's, ADR-0119).
 *
 * Load is the LAST `assistant-message` usage on the events wire — uncached
 * input + cache read + cache write (DSH counts uncached input only in
 * `inputTokens`; src/lib/services/conversation/session-stats.ts:113). The
 * window is never guessed: it comes from settings or the load carries no
 * percent and nothing rotates by itself (D2).
 *
 * Pure functions plus two seams: `appendNotebookLog` writes one JSON line, and
 * `rotateNotebook` talks to the host through `Pick<DsiClient, …>` + `runTurn`.
 * No door, no grammy, no Baileys — both doors import this module.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { cadenceLine } from './cadence.ts';
import type { BirthDoor, DsiClient } from './dsi-client.ts';
import type { ChatRecord } from './chat-map.ts';
import { LEDGER_HEAD, runTurn } from './turn-loop.ts';
import { dsiJoinIn } from './home.ts';

/** D2 — the automatic trigger's default; the operator may lower or raise it. */
export const DEFAULT_ROTATE_AT_PERCENT = 40;
/** D2 — reported and logged; the hard stop the operator wants never to be crossed. */
export const DEFAULT_HARD_STOP_PERCENT = 50;

/** The `notebook:` block of ~/.dsi/settings.yaml, as the doors read it. */
export interface NotebookSettings {
	/** The model's context window in tokens; absent → tokens-only lines and no automatic rotation (D2). */
	contextWindow?: number;
	rotateAtPercent: number;
	hardStopPercent: number;
}

/**
 * The top-level `notebook` block → settings; `undefined` when the file has no
 * block (the doors then behave exactly as before — D5). Non-numbers and
 * non-positive numbers are ignored; percent values are clamped to 0–100.
 */
export function parseNotebookSettings(doc: Record<string, unknown>): NotebookSettings | undefined {
	const raw = doc['notebook'];
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	const block = raw as Record<string, unknown>;
	const positive = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
	const percent = (v: unknown, fallback: number): number => {
		const n = positive(v);
		return n === undefined ? fallback : Math.min(100, Math.max(0, n));
	};
	const contextWindow = positive(block['contextWindow']);
	return {
		...(contextWindow === undefined ? {} : { contextWindow }),
		rotateAtPercent: percent(block['rotateAtPercent'], DEFAULT_ROTATE_AT_PERCENT),
		hardStopPercent: percent(block['hardStopPercent'], DEFAULT_HARD_STOP_PERCENT)
	};
}

/** What the last usage on the wire says about the desk. `percent` only with a window (D2). */
export interface ContextLoad {
	tokens: number;
	window?: number;
	percent?: number;
}

function usageOf(e: Record<string, unknown>): { inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } | undefined {
	const u = e['usage'];
	if (typeof u !== 'object' || u === null) return undefined;
	const usage = u as Record<string, unknown>;
	const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
	return { inputTokens: n(usage['inputTokens']), cacheReadTokens: n(usage['cacheReadTokens']), cacheWriteTokens: n(usage['cacheWriteTokens']) };
}

/**
 * D1 — the load from mapped ledger entries: the NEWEST `assistant-message`
 * that carries usage wins (types.ts: "the LAST one across entries is the
 * session's current context consumption"). No usage anywhere → `tokens 0`.
 */
export function contextLoad(entries: ReadonlyArray<Record<string, unknown>>, window?: number): ContextLoad {
	let tokens = 0;
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (!e || e['kind'] !== 'assistant-message') continue;
		const u = usageOf(e);
		if (u === undefined) continue;
		tokens = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
		break;
	}
	return { tokens, ...(window === undefined ? {} : { window, percent: Math.round((tokens / window) * 1000) / 10 }) };
}

/** Thousands, the way a chat line says them: `68k` above 10k, `6.8k` below, `0k` at zero. */
export function k(n: number): string {
	if (n >= 10_000) return `${Math.round(n / 1000)}k`;
	return `${Number((n / 1000).toFixed(1))}k`;
}

/** D4 — the first line of every prompt in an armed chat (verbatim; tests pin it). */
const NOTEBOOK_SENTENCE = (cwd: string): string =>
	`notebook: this chat keeps GOAL.md and STATE.md in ${cwd}. In a fresh session read both before answering. Before changing the goal, re-read GOAL.md.`;

/**
 * ADR-0133 Amendment 2 (D15) — the clock line of an unarmed chat: the model has
 * no clock, so a repeating task is ARMED with the cadence tool, never written as
 * a time (verbatim; the ship gate pins it).
 */
const NOTEBOOK_NO_CLOCK =
	'cadence: none — you have no clock: if the task repeats, arm it with the cadence tool (mcp__dsi__telegram, verb cadence); never write a time, never say scheduled or due';

/**
 * D4 + D15 — the header: the sentence, then (when the record is given) exactly
 * ONE clock line — `cadence: every <everyLabel> · next HH:MM · beats N` from
 * `cadenceLine`, or the no-clock warning. Never both, never a third line. Without
 * a record the header is the sentence alone (a door that has not read the map yet).
 */
export function NOTEBOOK_HEADER(cwd: string, rec?: ChatRecord | undefined, now: Date = new Date()): string {
	const first = NOTEBOOK_SENTENCE(cwd);
	if (rec === undefined) return first;
	const line = cadenceLine(rec, now);
	return line.length === 0 ? `${first}\n${NOTEBOOK_NO_CLOCK}` : `${first}\n${line.replace(' — ', 'cadence: ')}`;
}

/** D3 — the one prompt the bridge sends the old session before it is retired (verbatim; tests pin it). */
export const WRITE_STATE_PROMPT =
	'Notebook rotation: write STATE.md in the workspace now — where we are, decisions made, the next step — then reply with exactly ROTATED.';

/** The rotation's answer as the bridge reads it back from the STATE turn. */
export const ROTATED_REPLY = 'ROTATED';

export interface LastRotation {
	time: string;
	percent: number;
}

/** `/ctx`'s one line (verbatim forms; tests pin them). */
export function loadLine(load: ContextLoad, armed: boolean, lastRotation?: LastRotation, rec?: ChatRecord): string {
	const tail = lastRotation ? `, last rotation ${lastRotation.time} (${lastRotation.percent}%)` : '';
	const state = armed ? 'on' : 'off';
	const cadence = rec === undefined ? '' : cadenceLine(rec, new Date());
	if (load.window === undefined || load.percent === undefined) return `≈${k(load.tokens)} ctx, no window set — notebook ${state}${cadence}`;
	return `context: ${k(load.tokens)} of ${k(load.window)} (${load.percent}%) — notebook ${state}${tail}${cadence}`;
}

/** The one chat line after a rotation (verbatim; tests pin it). */
export const ROTATED_LINE = (percent: number): string => `notebook: session was ${percent}% — rotated (STATE.md written), new session started`;
/** The one chat line when the STATE turn never answered (verbatim; tests pin it). */
export const FAILED_LINE = 'notebook: session was at the threshold but STATE.md was not written — session kept';

/** `/ctx` and `/ctx rotate`. */
export function parseCtxArg(arg: string): { rotate?: true } | { usage: string } {
	if (arg.length === 0) return {};
	if (arg === 'rotate') return { rotate: true };
	return { usage: 'usage: /ctx [rotate]' };
}

/** `/notebook`'s usage line (verbatim; tests pin it). */
export const NOTEBOOK_USAGE = 'usage: /notebook <on|off|every <Nm|Nh> <task>|every off>';

/** `/notebook on`, `/notebook off`, `/notebook every <Nm|Nh> <task>` (routed as `{every}`), `/notebook every off`. */
export function parseNotebookArg(arg: string): { on: boolean } | { every: string } | { usage: string } | { everyOff: true } {
	if (arg === 'on') return { on: true };
	if (arg === 'off') return { on: false };
	if (arg === 'every off') return { everyOff: true };
	const rest = arg.startsWith('every ') ? arg.slice('every '.length).trim() : '';
	if (rest.length > 0) return { every: rest };
	return { usage: NOTEBOOK_USAGE };
	return { usage: NOTEBOOK_USAGE };
}

/** What a log line records about one decision. */
export type NotebookAction = 'rotate' | 'skip' | 'forced' | 'failed' | 'beat' | 'beat-skip';

/** One line of `~/.dsi/notebook/<bot>/<chatId>.jsonl` (ADR-0133 D6). */
export interface NotebookLogEntry {
	time: string;
	sessionId: string;
	tokens: number;
	window?: number;
	percent?: number;
	action: NotebookAction;
	reason: string;
}

/** D6 — the log's path for one chat of one bot, beside the chat map. */
export function notebookLogPath(home: string, botName: string, chatId: number | string): string {
	return join(dsiJoinIn(home), 'notebook', botName, `${String(chatId)}.jsonl`);
}

/** Append one JSON line; the directory is created on first use. */
export function appendNotebookLog(path: string, entry: NotebookLogEntry): void {
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, `${JSON.stringify(entry)}\n`, 'utf8');
}

export interface RotateNotebookOptions {
	/** The host, as far as the handshake needs it. */
	client: Pick<DsiClient, 'prompt' | 'createSession' | 'turn' | 'events'>;
	/** The session being retired. */
	sessionId: string;
	/** Same cwd and preset as the retired session (D3). */
	cwd: string;
	preset?: string;
	door: BirthDoor;
	/** Seam for tests; defaults to turn-loop's runTurn. */
	runTurn?: typeof runTurn;
	/** Seam for tests; defaults to the wall clock. */
	now?: () => Date;
}

export interface RotateNotebookResult {
	outcome: 'rotated' | 'failed';
	/** The new session id; absent on failure. */
	sessionId?: string;
	/** The STATE turn's final text (`''` when it answered nothing). */
	finalText: string;
}

/**
 * D3 — steps 1 and 2 of the handshake: ask the old session to write STATE.md,
 * wait for that turn in silence (never through the chat's stream), then create
 * the successor in the same cwd/preset/door. `failed` keeps the old session:
 * the caller swaps the map only on `rotated`.
 */
export async function rotateNotebook(opts: RotateNotebookOptions): Promise<RotateNotebookResult> {
	const { client, sessionId, cwd, preset, door } = opts;
	const turn = opts.runTurn ?? runTurn;
	let finalText = '';
	let since = (await client.events(sessionId, LEDGER_HEAD)).lastSeq;
	try {
		await client.prompt(sessionId, { text: WRITE_STATE_PROMPT });
		const r = await turn({
			client,
			sessionId,
			since,
			strategy: {
				onStart: async () => {},
				onFinal: async (text) => {
					finalText = text.trim();
				}
			}
		});
		void r;
	} catch {
		return { outcome: 'failed', finalText: '' };
	}
	if (!finalText.toUpperCase().includes(ROTATED_REPLY)) return { outcome: 'failed', finalText };
	const created = await client.createSession(cwd, preset, door);
	return { outcome: 'rotated', sessionId: created.sessionId, finalText };
}
