import { describe, expect, it } from 'vitest';

import { advanceCadence, beatText, cadenceLine, dueCadences, everyLabel, MIN_EVERY_MS, parseEveryArg } from '../src/cadence.ts';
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
