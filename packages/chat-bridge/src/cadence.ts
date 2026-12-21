/**
 * cadence — the bot-owned beat (ADR-0133 Amendment 1, D9–D12). Pure functions
 * over the chat record: parse the `every <Nm|Nh> <task>` grammar, decide which
 * chats are due, advance a record after a beat or a skip, and render the two
 * fixed texts (the beat prompt and the `/ctx` suffix). No timer, no door, no
 * clock of its own — the caller passes `now` (doors tick once a minute).
 *
 * Imports only TYPES from chat-map.ts: this module never reads or writes the
 * map file and never imports a door (boundary rule, karpathy-context.md).
 */
import type { ChatCadence, ChatMap, ChatRecord } from './chat-map.ts';

/** The floor below which `every` is refused (the tick is one minute; a shorter beat would spin). */
export const MIN_EVERY_MS = 5 * 60_000;

/** D20 — the ceiling of the failure backoff: a failing beat never waits longer than six hours, whatever its interval or streak. */
export const FAIL_BACKOFF_CAP_MS = 6 * 3_600_000;

/** D19 — how one fired beat ended: the turn ran (`sent`), the host refused it (`busy`), or the turn threw (`failed`). */
export type BeatOutcome = 'sent' | 'busy' | 'failed';

/**
 * D20 — the wait after the `streak`-th consecutive failed beat:
 * `min(everyMs · 2^(streak − 1), 6 h)`, so 1 h → 2 h → 4 h → 6 h for an hourly cadence.
 * A streak below 1 counts as 1 (the first failure waits one interval).
 */
export function failBackoffMs(everyMs: number, streak: number): number {
	return Math.min(everyMs * 2 ** (Math.max(1, Math.floor(streak)) - 1), FAIL_BACKOFF_CAP_MS);
}

/** D9 — the beat prompt the bot sends itself; the door prepends the header like any prompt. */
export const beatText = (task: string, now: Date): string => {
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `Beat (${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())} local): ${task}`;
};

/** The interval exactly as the operator typed it (`5m`, `1h`) — the display form every reply and /ctx uses. */
export function everyLabel(ms: number): string {
	if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
	return `${ms / 60_000}m`;
}

/**
 * `/notebook every <Nm|Nh> <task>` → the interval and the task, or `usage`.
 * Grammar: integer `n` ≥ 1 then `m` or `h`; the interval must be ≥ 5 m; the
 * task is the rest, trimmed, non-empty. `every off` is routed by the caller.
 */
export function parseEveryArg(rest: string): { everyMs: number; task: string } | { usage: true } {
	const m = /^(\d+)([mh])\s+(.+)$/i.exec(rest.trim());
	if (!m) return { usage: true };
	const n = Number(m[1]);
	const everyMs = (m[2] ?? '').toLowerCase() === 'h' ? n * 3_600_000 : n * 60_000;
	if (!Number.isFinite(everyMs) || everyMs < MIN_EVERY_MS) return { usage: true };
	return { everyMs, task: (m[3] ?? '').trim() };
}

/** One due chat: the map key and its record. */
export interface DueCadence {
	chatId: string;
	rec: ChatRecord;
}

/** Due = armed (`notebook: true`), bound to a session, with a cadence whose `nextAt` ≤ `now`. */
export function dueCadences(map: ChatMap, now: Date): DueCadence[] {
	const out: DueCadence[] = [];
	for (const [chatId, rec] of Object.entries(map)) {
		if (rec.notebook !== true) continue;
		if (typeof rec.sessionId !== 'string' || rec.sessionId.length === 0) continue;
		if (!rec.cadence) continue;
		if (rec.cadence.nextAt > now.getTime()) continue;
		out.push({ chatId, rec });
	}
	return out;
}

/**
 * D11 — move `nextAt` strictly past `now`, advancing from the time given (not
 * from the old `nextAt`, so a long turn never drifts the cadence). An
 * overdue chat collapses to ONE beat: the next due is the first grid step
 * after now. `lastAt` records when this beat (or skip) was handled.
 * Rebuilds the cadence object (a field not named here is dropped): carries
 * `beats` and, since D20, `failStreak` — a busy skip must not reset the backoff.
 */
export function advanceCadence(rec: ChatRecord, now: Date): ChatRecord {
	const c = rec.cadence;
	if (!c) return rec;
	const t = now.getTime();
	// On the cadence's grid when the tick landed late; one interval past the fire time otherwise.
	const late = ((t - c.nextAt) % c.everyMs + c.everyMs) % c.everyMs;
	const next = late === 0 ? t + c.everyMs : t - late + c.everyMs;
	rec.cadence = {
		everyMs: c.everyMs,
		task: c.task,
		nextAt: next,
		lastAt: t,
		...(c.beats === undefined ? {} : { beats: c.beats }),
		...(c.failStreak === undefined ? {} : { failStreak: c.failStreak })
	};
	return rec;
}

/**
 * D21 — settle the record AFTER the beat's wait, from `now` (never from a time
 * captured before it). `firedOn` is the cadence object the tick fired on; the
 * tick re-reads the record once the turn is over and hands both here.
 * - no cadence (`off` landed mid-flight): the record is returned as is.
 * - `rec.cadence !== firedOn`: somebody re-armed during the wait — the clock
 *   is theirs. A sent beat still counts (`beats + 1` on the NEW cadence); `nextAt`
 *   is untouched to the millisecond, and a failed or busy beat changes nothing.
 * - same object, `failed` (D20): `failStreak + 1`, `nextAt = now + failBackoffMs`,
 *   `lastAt = now`, `beats` unchanged. The cadence is never disarmed by failures.
 * - same object, `busy`: `advanceCadence` from `now`, `beats` unchanged, `failStreak` carried.
 * - same object, `sent`: `advanceCadence` from `now`, `beats + 1`, `failStreak` dropped (reset).
 * Mutates and returns `rec`; pure — no I/O, no clock of its own.
 */
export function settleCadence(rec: ChatRecord, firedOn: ChatCadence | undefined, outcome: BeatOutcome, now: Date): ChatRecord {
	const c = rec.cadence;
	if (!c) return rec;
	if (c !== firedOn) {
		if (outcome === 'sent') c.beats = (c.beats ?? 0) + 1;
		return rec;
	}
	if (outcome === 'failed') {
		const streak = (c.failStreak ?? 0) + 1;
		const t = now.getTime();
		rec.cadence = { everyMs: c.everyMs, task: c.task, nextAt: t + failBackoffMs(c.everyMs, streak), lastAt: t, ...(c.beats === undefined ? {} : { beats: c.beats }), failStreak: streak };
		return rec;
	}
	if (outcome === 'sent') delete c.failStreak;
	advanceCadence(rec, now);
	if (outcome === 'sent') {
		if (rec.cadence) rec.cadence.beats = (c.beats ?? 0) + 1;
	}
	return rec;
}

/** The `/ctx` suffix when a cadence exists (` — every 1h · next 11:05 · beats 3`); `''` without one. */
export function cadenceLine(rec: ChatRecord, now: Date): string {
	const c = rec.cadence;
	if (!c) return '';
	const next = new Date(c.nextAt);
	return ` — every ${everyLabel(c.everyMs)} · next ${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')} · beats ${c.beats ?? 0}`;
}
