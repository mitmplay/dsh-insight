import { describe, expect, it } from 'vitest';

import { advanceCadence, beatText, cadenceLine, dueCadences, everyLabel, FAIL_BACKOFF_CAP_MS, failBackoffMs, MIN_EVERY_MS, parseEveryArg, settleCadence } from '../src/cadence.ts';
import type { ChatMap, ChatRecord } from '../src/chat-map.ts';

const T0 = new Date('2026-12-19T03:00:00.000Z');
const MIN = 60_000;
const H = 3_600_000;

const rec = (over: Partial<ChatRecord> = {}): ChatRecord => ({ sessionId: 's-1', cwd: '/w', dtime: null, crid: null, notebook: true, ...over });
const cad = (everyMs: number, nextAt: number, task = 'ping'): NonNullable<ChatRecord['cadence']> => ({ everyMs, task, nextAt });

describe('parseEveryArg — grammar and the 5 m floor (ADR-0133 Amendment 1)', () => {
	it('accepts <n>m and <n>h with a task; returns the interval in ms', () => {
		expect(parseEveryArg('5m reply with the word PING only')).toEqual({ everyMs: 300_000, task: 'reply with the word PING only' });
		expect(parseEveryArg('30m check mail')).toEqual({ everyMs: 1_800_000, task: 'check mail' });
		expect(parseEveryArg('1h <news-watch>')).toEqual({ everyMs: H, task: '<news-watch>' });
		expect(parseEveryArg('  2h   tidy  ')).toEqual({ everyMs: 2 * H, task: 'tidy' });
		expect(parseEveryArg('5M upper case')).toEqual({ everyMs: 300_000, task: 'upper case' });
	});
	it('refuses below 5 m, non-integers, unknown units and a missing task → usage', () => {
		expect(MIN_EVERY_MS).toBe(300_000);
		for (const bad of ['4m too fast', '1m nope', '0h nope', '2h30m nope', '1.5h nope', '5x nope', 'every 1h x', '5m', 'm task', '']) {
			expect(parseEveryArg(bad), bad).toEqual({ usage: true });
		}
	});
});

describe('beatText / everyLabel — fixed forms', () => {
	it('beatText is `Beat (YYYY-MM-DD HH:MM local): <task>` rendered in the machine zone', () => {
		const d = new Date(2026, 11, 19, 11, 5);
		const pad = (n: number): string => String(n).padStart(2, '0');
		const expected = `Beat (2026-12-19 ${pad(d.getHours())}:${pad(d.getMinutes())} local): ping`;
		expect(beatText('ping', d)).toBe(expected);
		expect(beatText('ping', d)).toMatch(/^Beat \(2026-12-19 \d\d:\d\d local\): ping$/);
	});
	it('everyLabel is <n>m or <n>h exactly as typed', () => {
		expect([everyLabel(300_000), everyLabel(H), everyLabel(2 * H), everyLabel(90 * MIN)]).toEqual(['5m', '1h', '2h', '90m']);
	});
});

describe('dueCadences — the due filter', () => {
	it('returns armed + bound + due chats; not unarmed, unbound, cadence-less, or future', () => {
		const map: ChatMap = {
			due: rec({ cadence: cad(H, T0.getTime()) }),
			overdue: rec({ cadence: cad(H, T0.getTime() - H) }),
			future: rec({ cadence: cad(H, T0.getTime() + 1) }),
			unarmed: (() => {
				const r = rec({ cadence: cad(H, 0) });
				delete r.notebook;
				return r;
			})(),
			noSession: rec({ sessionId: null, cadence: cad(H, 0) }),
			noCadence: rec()
		};
		const due = dueCadences(map, T0);
		expect(due.map((d) => d.chatId)).toEqual(['due', 'overdue']);
		expect(due[0]?.rec).toBe(map.due);
		expect(dueCadences({}, T0)).toEqual([]);
	});
});

describe('advanceCadence — nextAt strictly after now, overdue collapses to one beat', () => {
	it('on time: nextAt = now + interval, lastAt = now, task and interval kept', () => {
		const r = advanceCadence(rec({ cadence: cad(H, T0.getTime()) }), T0);
		expect(r.cadence).toEqual({ everyMs: H, task: 'ping', nextAt: T0.getTime() + H, lastAt: T0.getTime() });
	});
	it('overdue (bot was down): ONE beat — the next due is the first grid point after now', () => {
		// due 07:00, down for 3h20m, fires at 10:20 → next is 11:00, not 10:20 or three catch-up beats
		const dueAt = new Date(2026, 11, 19, 7, 0).getTime();
		const firesAt = new Date(2026, 11, 19, 10, 20).getTime();
		const r = advanceCadence(rec({ cadence: cad(H, dueAt) }), new Date(firesAt));
		const next = new Date(r.cadence?.nextAt ?? 0);
		expect([next.getHours(), next.getMinutes()]).toEqual([11, 0]);
		expect(r.cadence?.lastAt).toBe(firesAt);
	});
	it('a late tick (2 min) stays on the grid instead of drifting', () => {
		const r = advanceCadence(rec({ cadence: cad(5 * MIN, T0.getTime()) }), new Date(T0.getTime() + 2 * MIN));
		expect(r.cadence?.nextAt).toBe(T0.getTime() + 5 * MIN);
	});
	it('a no-cadence record is returned untouched', () => {
		const r = rec();
		expect(advanceCadence(r, T0)).toBe(r);
		expect(r.cadence).toBeUndefined();
	});
});

describe('settleCadence — the settle rule, once, after the wait (ADR-0133 Amendment 4, D19–D22)', () => {
	// 2026-12-21 replayed: a 5 m cadence due at 07:48 that ran until 07:53:20, re-armed during the turn to 08:49:19.
	const firedAt = new Date(2026, 11, 21, 7, 48, 0);
	const settledAt = new Date(2026, 11, 21, 7, 53, 20);
	const rearmedTo = new Date(2026, 11, 21, 8, 49, 19).getTime();
	const fired = cad(5 * MIN, firedAt.getTime(), 'Notebook run');

	it('D21 — a cadence replaced during the wait is left alone to the ms: nextAt is the re-arm\'s, a sent beat counts on the NEW cadence, nothing else changes', () => {
		const rearmed: NonNullable<ChatRecord['cadence']> = { everyMs: H, task: 'Notebook run', nextAt: rearmedTo };
		const r = rec({ cadence: rearmed });
		const out = settleCadence(r, fired, 'sent', settledAt);
		expect(out).toBe(r);
		expect(r.cadence).toBe(rearmed);
		expect(r.cadence).toEqual({ everyMs: H, task: 'Notebook run', nextAt: rearmedTo, beats: 1 });
	});

	it('D21 — replaced during the wait, a failed or busy beat changes the new cadence in no way at all (not even beats)', () => {
		for (const outcome of ['failed', 'busy'] as const) {
			const rearmed: NonNullable<ChatRecord['cadence']> = { everyMs: H, task: 't', nextAt: rearmedTo };
			const r = rec({ cadence: rearmed });
			settleCadence(r, fired, outcome, settledAt);
			expect(r.cadence).toBe(rearmed);
			expect(r.cadence).toEqual({ everyMs: H, task: 't', nextAt: rearmedTo });
		}
	});

	it('D19/D20 — failed on the same cadence: failStreak counts, nextAt = now + one interval backoff, lastAt = now, beats unchanged', () => {
		const r = rec({ cadence: { ...fired, beats: 7 } });
		const before = r.cadence;
		const out = settleCadence(r, before, 'failed', settledAt);
		expect(out).toBe(r);
		expect(r.cadence).toEqual({ everyMs: 5 * MIN, task: 'Notebook run', nextAt: settledAt.getTime() + 5 * MIN, lastAt: settledAt.getTime(), beats: 7, failStreak: 1 });
	});

	it('D20 — the streak grows on consecutive failures: 5 m → 10 m, then 20 m, from the settle time each step', () => {
		const r = rec({ cadence: fired });
		settleCadence(r, r.cadence, 'failed', settledAt);
		const first = r.cadence!;
		settleCadence(r, first, 'failed', new Date(settledAt.getTime() + 10 * MIN));
		expect(r.cadence).toMatchObject({ failStreak: 2, nextAt: settledAt.getTime() + 10 * MIN + 10 * MIN });
		settleCadence(r, r.cadence, 'failed', new Date(settledAt.getTime() + 20 * MIN));
		expect(r.cadence?.failStreak).toBe(3);
		expect(r.cadence?.nextAt).toBe(settledAt.getTime() + 20 * MIN + 20 * MIN);
	});

	it('D20 — busy carries the streak (an outage plus a busy session must not reset the backoff), advances on the grid from now, beats unchanged', () => {
		const r = rec({ cadence: { ...fired, failStreak: 2, beats: 4 } });
		settleCadence(r, r.cadence, 'busy', settledAt);
		// 07:53:20 on a 5 m grid from 07:48:00 → 07:58:00
		expect(r.cadence).toEqual({ everyMs: 5 * MIN, task: 'Notebook run', nextAt: firedAt.getTime() + 10 * MIN, lastAt: settledAt.getTime(), beats: 4, failStreak: 2 });
	});

	it('D20/D21 — sent on the same cadence: advances from the post-wait now, beats + 1, failStreak dropped', () => {
		const r = rec({ cadence: { ...fired, failStreak: 3, beats: 2 } });
		settleCadence(r, r.cadence, 'busy', settledAt); // carried so far
		const carried = r.cadence!;
		settleCadence(r, carried, 'sent', settledAt);
		expect(r.cadence).toEqual({ everyMs: 5 * MIN, task: 'Notebook run', nextAt: firedAt.getTime() + 10 * MIN, lastAt: settledAt.getTime(), beats: 3 });
		expect('failStreak' in r.cadence!).toBe(false);
	});

	it('D21 — the 2026-12-21 replay: a long turn settles from its post-wait now (07:53:20), never from the stale fire time', () => {
		const r = rec({ cadence: { ...fired } });
		settleCadence(r, r.cadence, 'sent', settledAt);
		// from 07:48 the grid step is 07:53 — already past by 07:53:20; from 07:53:20 it is 07:58
		expect(r.cadence?.nextAt).toBe(new Date(2026, 11, 21, 7, 58, 0).getTime());
	});

	it('D21 — no cadence (off mid-flight): the record is returned as is', () => {
		const r = rec();
		for (const outcome of ['sent', 'busy', 'failed'] as const) {
			expect(settleCadence(r, undefined, outcome, settledAt)).toBe(r);
		}
		expect(r).toEqual(rec());
	});

	it('D20 — backoff curve: 1 h → 1, 2, 4, 6, 6 h; 5 m → 5, 10, 20, 40, 80, 160, 320 min, 6 h; a streak below 1 counts as 1', () => {
		expect([1, 2, 3, 4, 5].map((n) => failBackoffMs(H, n))).toEqual([1, 2, 4, 6, 6].map((h) => h * H));
		expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => failBackoffMs(5 * MIN, n))).toEqual([5, 10, 20, 40, 80, 160, 320, 360].map((m) => m * MIN));
		expect(FAIL_BACKOFF_CAP_MS).toBe(6 * H);
		expect(failBackoffMs(H, 0)).toBe(H);
		expect(failBackoffMs(H, -3)).toBe(H);
		expect(failBackoffMs(H, 2.9)).toBe(2 * H);
	});
});

describe('cadenceLine — the /ctx suffix', () => {
	it('renders ` — every 1h · next HH:MM · beats N`; empty without a cadence', () => {
		const next = new Date(2026, 11, 19, 11, 5);
		const r = rec({ cadence: { everyMs: H, task: 't', nextAt: next.getTime(), beats: 3 } });
		const hh = String(next.getHours()).padStart(2, '0');
		const mm = String(next.getMinutes()).padStart(2, '0');
		expect(cadenceLine(r, next)).toBe(` — every 1h · next ${hh}:${mm} · beats 3`);
		expect(cadenceLine(rec({ cadence: cad(5 * MIN, next.getTime()) }), next)).toBe(` — every 5m · next ${hh}:${mm} · beats 0`);
		expect(cadenceLine(rec(), next)).toBe('');
	});
});
