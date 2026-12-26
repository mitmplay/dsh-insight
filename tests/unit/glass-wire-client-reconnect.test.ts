/**
 * floor/glass-wire.svelte — the client wire's RECONNECT LADDER and the
 * deferred refresh (coverage-raise 2026-12-26, ADR-0152 D2). glass-wire.test.ts
 * pins the SERVER route; the browser-panel / glass-session suites only call
 * resetGlassWireForTests() and never drive an onerror. THIS file owns a global
 * fake EventSource + fake timers and pins the arms nothing else reaches:
 *  - es.onerror: every live glass's listener gets {glassId, event:'error'} (no
 *    code), the failing socket is closed, ONE reconnect re-opens the wire with
 *    fromSeq = the newest seq seen per glass;
 *  - the ladder doubles 1000 -> 2000 -> 4000 -> 8000 -> 8000 and a deliberate
 *    close (the last detach) resets it to 1000;
 *  - the generation guard: a STALE socket's error after a refresh built a newer
 *    one schedules nothing; a second error before the timer fires adds no timer;
 *  - the attach.size === 0 guards at onerror and inside the timer callback;
 *  - clearTimers: a pending reconnect timer AND a pending wire timer are both
 *    dropped by openWire / closeWire (no extra socket later);
 *  - subscribe mid-backoff opens nothing and adds no timer, the pending
 *    re-open carries the new glass; a live-wire subscribe and a detach with
 *    siblings left both collapse into ONE deferred re-open; the callback's
 *    false arm re-opens nothing when nothing is attached.
 *
 * Two arms are reachable ONLY through the globalThis state pin (attach cleared
 * without a closeWire — a detach-all always bumps the generation first): the
 * `attach.size === 0` returns at onerror and in the timer callback. Those two
 * cases clear the pin's attach map directly and say so in their titles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeES {
	url: string;
	onmessage: ((m: { data: string }) => void) | null;
	onerror: (() => void) | null;
	closes: number;
	close(): void;
}

/** Records every constructed socket; close() is a counted spy. */
class FakeEventSource {
	static made: FakeES[] = [];
	onmessage: ((m: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	closes = 0;
	constructor(public url: string) {
		FakeEventSource.made.push(this);
	}
	close(): void {
		this.closes += 1;
	}
}

type Wire = typeof import('$lib/services/floor/glass-wire.svelte');
type Sub = { channel: string; payload: { glassId: string; fromSeq: number } };

let wire: Wire;

const made = (): FakeES[] => FakeEventSource.made;
const pin = () => (globalThis as unknown as { __DSI_GLASS_WIRE__?: { attach: Map<string, unknown> } }).__DSI_GLASS_WIRE__!;
/** The decoded subs body of a built socket's URL. */
const subs = (es: FakeES): Sub[] =>
	JSON.parse(new URL(es.url, 'http://floor.test').searchParams.get('subs')!) as Sub[];
/** Drive one glass frame down a socket (the onmessage side is not under test). */
const frame = (es: FakeES, glassId: string, seq: number): void =>
	es.onmessage!({ data: JSON.stringify({ channel: 'glass', data: { glassId, event: 'frame', seq, jpeg: 'j' } }) });

/** Subscribe one glass; returns its frames and the detach. */
function sub(w: Wire, glassId: string) {
	const frames: unknown[] = [];
	const off = w.subscribeGlassWire({ glassId, fromSeq: 0 }, (f) => frames.push(f));
	return { frames, off };
}

beforeEach(async () => {
	vi.useFakeTimers();
	FakeEventSource.made = [];
	vi.stubGlobal('EventSource', FakeEventSource);
	wire = await import('$lib/services/floor/glass-wire.svelte');
});

afterEach(() => {
	wire.resetGlassWireForTests();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('es.onerror — the error fan-out and the ONE reconnect', () => {
	it('every live glass gets {glassId, event:"error"} with no code; the socket is closed; ONE new socket resumes from the newest seq', () => {
		const g1 = sub(wire, 'g1');
		const g2 = sub(wire, 'g2');
		expect(made()).toHaveLength(1);
		vi.advanceTimersByTime(0); // g2's live-wire subscribe settles into ONE re-open carrying both
		expect(made()).toHaveLength(2);
		const live = made()[1]!;
		frame(live, 'g1', 5);
		frame(live, 'g2', 2);
		frame(live, 'g2', 1); // older than the seen seq — not a resume floor
		live.onerror!();
		expect(live.closes).toBe(1);
		expect(g1.frames).toEqual([{ glassId: 'g1', event: 'frame', seq: 5, jpeg: 'j' }, { glassId: 'g1', event: 'error' }]);
		expect(g2.frames.slice(-1)).toEqual([{ glassId: 'g2', event: 'error' }]);
		expect(Object.keys(g1.frames.at(-1) as object)).toEqual(['glassId', 'event']); // no code
		vi.advanceTimersByTime(999);
		expect(made()).toHaveLength(2);
		vi.advanceTimersByTime(1);
		expect(made()).toHaveLength(3);
		expect(made()[2]!.url).toContain('/api/glass/stream?subs=');
		expect(subs(made()[2]!)).toEqual([
			{ channel: 'glass', payload: { glassId: 'g1', fromSeq: 5 } },
			{ channel: 'glass', payload: { glassId: 'g2', fromSeq: 2 } }
		]);
		g1.off();
		g2.off();
	});

	it('the ladder doubles: 1000, 2000, 4000, 8000, then stays at 8000 (no socket at delay-1, one at delay)', () => {
		const g = sub(wire, 'g');
		for (const delay of [1000, 2000, 4000, 8000, 8000]) {
			const before = made().length;
			made().at(-1)!.onerror!();
			expect(made()).toHaveLength(before); // never synchronous
			vi.advanceTimersByTime(delay - 1);
			expect(made()).toHaveLength(before);
			vi.advanceTimersByTime(1);
			expect(made()).toHaveLength(before + 1);
		}
		vi.advanceTimersByTime(60_000); // the socket is healthy: no further retries
		expect(made()).toHaveLength(6);
		g.off();
	});

	it('a deliberate close (the last detach) resets the ladder to 1000', () => {
		const g = sub(wire, 'g');
		made()[0]!.onerror!();
		vi.advanceTimersByTime(1000); // 2nd socket; the next backoff would be 4000
		made()[1]!.onerror!();
		vi.advanceTimersByTime(2000); // 3rd socket; the next backoff would be 8000
		expect(made()).toHaveLength(3);
		g.off(); // closeWire: ladder back to RECONNECT_MIN_MS
		expect(vi.getTimerCount()).toBe(0);
		const again = sub(wire, 'g');
		expect(made()).toHaveLength(4); // immediate — no wire, no timers
		made()[3]!.onerror!();
		vi.advanceTimersByTime(999);
		expect(made()).toHaveLength(4);
		vi.advanceTimersByTime(1);
		expect(made()).toHaveLength(5); // re-opened after 1000, not 8000
		again.off();
	});
});

describe('es.onerror — the generation and single-timer guards', () => {
	it('a STALE socket\'s error after the refresh built a newer one schedules NO reconnect', () => {
		const g = sub(wire, 'g');
		made()[0]!.onerror!();
		vi.advanceTimersByTime(1000);
		expect(made()).toHaveLength(2);
		made()[0]!.onerror!(); // the dead socket speaks again
		expect(made()[0]!.closes).toBe(2); // closed again (harmless), never nulled the live one
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(2);
		g.off();
	});

	it('a second error on the same live socket before the timer fires adds no second timer', () => {
		const g = sub(wire, 'g');
		made()[0]!.onerror!();
		expect(vi.getTimerCount()).toBe(1);
		made()[0]!.onerror!();
		made()[0]!.onerror!();
		expect(vi.getTimerCount()).toBe(1);
		vi.advanceTimersByTime(1000);
		expect(made()).toHaveLength(2); // exactly ONE reconnect
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(2);
		g.off();
	});

	it('attach.size === 0 at onerror schedules nothing (pin-only arm: the attach map emptied without a closeWire)', () => {
		const g = sub(wire, 'g');
		pin().attach.clear(); // same generation, no attach — only the state pin can do this
		made()[0]!.onerror!();
		expect(g.frames).toEqual([]); // nobody to tell
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(1);
		g.off(); // the attach is gone: a no-op detach
	});
});

describe('the reconnect timer callback — guards before re-opening', () => {
	it('a closeWire bumping the generation before it fires -> no re-open, the timer is gone', () => {
		const g = sub(wire, 'g');
		made()[0]!.onerror!();
		expect(vi.getTimerCount()).toBe(1);
		g.off(); // the last detach: closeWire (generation + 1, timers cleared, es null)
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(1);
	});

	it('every attach removed before it fires -> no re-open (and resetGlassWireForTests does the same)', () => {
		const g1 = sub(wire, 'g1');
		const g2 = sub(wire, 'g2');
		made()[0]!.onerror!();
		g1.off();
		g2.off();
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(1);

		const g3 = sub(wire, 'g3');
		made()[1]!.onerror!();
		wire.resetGlassWireForTests();
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(2);
		g3.off();
	});

	it('attach.size === 0 with the generation intact -> no re-open (pin-only false arm)', () => {
		const g = sub(wire, 'g');
		made()[0]!.onerror!();
		pin().attach.clear(); // bypass detach: the generation stays, the attach set empties
		vi.advanceTimersByTime(1000);
		expect(made()).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(0); // the callback still ran: the timer was released
		g.off();
	});
});

describe('clearTimers — openWire / closeWire drop every pending timer', () => {
	it('a pending reconnect timer AND a pending wire timer: the 0 ms refresh re-opens once and the stale reconnect never fires', () => {
		const g1 = sub(wire, 'g1');
		const g2 = sub(wire, 'g2');
		made()[0]!.onerror!(); // reconnect timer, 1000 ms
		g2.off(); // siblings remain: a wire timer, 0 ms
		expect(vi.getTimerCount()).toBe(2);
		vi.advanceTimersByTime(0);
		expect(made()).toHaveLength(2); // ONE re-open
		expect(subs(made()[1]!)).toEqual([{ channel: 'glass', payload: { glassId: 'g1', fromSeq: 0 } }]);
		expect(vi.getTimerCount()).toBe(0); // the reconnect timer was cleared by openWire
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(2);
		g1.off();
	});

	it('a pending reconnect timer alone: the last detach\'s closeWire clears it (es already null mid-backoff)', () => {
		const g = sub(wire, 'g');
		made()[0]!.onerror!();
		expect(made()[0]!.closes).toBe(1);
		g.off(); // closeWire with es === null (the false arm) — nothing to close again
		expect(made()[0]!.closes).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(1);
	});

	it('a pending wire timer alone: the last detach\'s closeWire clears it -> no post-close socket', () => {
		const g1 = sub(wire, 'g1');
		const g2 = sub(wire, 'g2');
		g2.off(); // wire timer pending
		expect(vi.getTimerCount()).toBe(1);
		g1.off(); // closeWire: generation bump + the wire timer dropped
		expect(vi.getTimerCount()).toBe(0);
		expect(made()[0]!.closes).toBe(1);
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(1);
	});
});

describe('subscribe-time arms — mid-backoff, live wire, deferred refresh', () => {
	it('mid-backoff: a new subscribe opens nothing and adds no timer; the pending re-open carries it', () => {
		const g1 = sub(wire, 'g1');
		made()[0]!.onerror!();
		expect(vi.getTimerCount()).toBe(1);
		const g2 = sub(wire, 'g2');
		expect(made()).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(1);
		vi.advanceTimersByTime(1000);
		expect(made()).toHaveLength(2);
		expect(subs(made()[1]!).map((s) => s.payload.glassId)).toEqual(['g1', 'g2']);
		g1.off();
		g2.off();
	});

	it('live wire: a synchronous burst of 3 subscribes yields exactly ONE deferred re-open carrying all three', () => {
		const g1 = sub(wire, 'g1');
		const g2 = sub(wire, 'g2');
		const g3 = sub(wire, 'g3');
		expect(made()).toHaveLength(1); // the first attach rode the wire synchronously
		expect(vi.getTimerCount()).toBe(1); // g2 + g3 collapsed into ONE wire timer
		vi.advanceTimersByTime(0);
		expect(made()).toHaveLength(2);
		expect(made()[0]!.closes).toBe(1);
		expect(subs(made()[1]!).map((s) => s.payload.glassId)).toEqual(['g1', 'g2', 'g3']);
		g1.off();
		g2.off();
		g3.off();
	});

	it('a detach with siblings left re-opens once without the departed glass', () => {
		const g1 = sub(wire, 'g1');
		const g2 = sub(wire, 'g2');
		g2.off();
		expect(made()).toHaveLength(1); // deferred
		vi.advanceTimersByTime(0);
		expect(made()).toHaveLength(2);
		expect(subs(made()[1]!)).toEqual([{ channel: 'glass', payload: { glassId: 'g1', fromSeq: 0 } }]);
		g1.off();
	});

	it('everything detached before the 0 ms timer ran -> no re-open (closeWire dropped the timer); with the pin emptied alone -> the false arm', () => {
		const g1 = sub(wire, 'g1');
		const g2 = sub(wire, 'g2');
		g2.off();
		g1.off();
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(60_000);
		expect(made()).toHaveLength(1);

		const g3 = sub(wire, 'g3');
		const g4 = sub(wire, 'g4'); // live-wire subscribe: a wire timer is pending
		pin().attach.clear(); // the callback runs with the generation intact and nothing attached
		vi.advanceTimersByTime(0);
		expect(made()).toHaveLength(2);
		expect(vi.getTimerCount()).toBe(0);
		g3.off();
		g4.off();
	});
});
