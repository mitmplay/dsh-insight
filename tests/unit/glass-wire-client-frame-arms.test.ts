/**
 * floor/glass-wire.svelte — the `es.onmessage` frame-validation + dispatch
 * block (openWire, lines 174-192): branch mop (coverage-raise 2026-12-26).
 * The browser-panel suites drive this wire ONLY through the helper's
 * `fire('frame' | 'died')`, which always emits a well-formed
 * `{ channel: 'glass', data: { glassId, event } }` — so every drop arm and
 * the `__glass__` refusal arm are reached by no suite. THIS file pins,
 * frame by frame, that the client:
 *  - drops a torn / non-JSON data line, a `null` frame, a non-object
 *    frame (number, string), a missing / null / non-object `data`;
 *  - drops a frame whose data.glassId is a number or missing, even on
 *    channel 'glass';
 *  - on channel '__glass__' hands that glass's listeners `{ ...data,
 *    glassId, event: 'error' }` (the refusal code preserved) and does
 *    NOT advance lastSeq even when `seq` is larger;
 *  - drops any channel other than 'glass' / '__glass__';
 *  - on channel 'glass' advances lastSeq only for a numeric seq newer
 *    than the floor (proved by the NEXT wire URL's fromSeq after the
 *    deferred re-open), never for seq <= floor nor a non-number seq, and
 *    dispatches an unknown glassId to nobody without throwing;
 *  - keeps two glasses on one wire isolated: each hears only its frames.
 * The reconnect ladder (onerror) and the subscribe/detach lifecycle are
 * OTHER files' scope and are not asserted here beyond what a re-open needs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlassWireEventSource } from './helpers/floor-hub-event-source';
import { resetGlassWireForTests, subscribeGlassWire } from '$lib/services/floor/glass-wire.svelte';
import type { GlassFrame } from '$lib/services/floor/glass-wire.svelte';

const REAL_EVENT_SOURCE = globalThis.EventSource;

/** The newest wire the module opened (the one whose onmessage is live). */
function live(): GlassWireEventSource {
	const all = GlassWireEventSource.instances;
	const es = all[all.length - 1];
	if (!es) throw new Error('no glass wire opened');
	return es;
}

/** Let the deferred (setTimeout 0) wire refresh land. */
async function settle(): Promise<void> {
	await new Promise((r) => setTimeout(r, 10));
}

/** Push a raw SSE data line through the live wire's onmessage. */
function raw(data: string): void {
	live().onmessage({ data } as MessageEvent<string>);
}

function wire(channel: unknown, data: unknown): void {
	raw(JSON.stringify({ channel, data }));
}

describe('glass-wire onmessage frame arms', () => {
	let a: ReturnType<typeof vi.fn<GlassFrame>>;
	let b: ReturnType<typeof vi.fn<GlassFrame>>;
	let detachA: () => void;
	let detachB: () => void;

	beforeEach(() => {
		GlassWireEventSource.reset();
		globalThis.EventSource = GlassWireEventSource as unknown as typeof EventSource;
		a = vi.fn<GlassFrame>();
		b = vi.fn<GlassFrame>();
		detachA = subscribeGlassWire({ glassId: 'g-a', fromSeq: 0 }, a);
		detachB = subscribeGlassWire({ glassId: 'g-b', fromSeq: 0 }, b);
	});

	afterEach(() => {
		detachA();
		detachB();
		resetGlassWireForTests();
		GlassWireEventSource.reset();
		if (REAL_EVENT_SOURCE === undefined) delete globalThis.EventSource;
		else globalThis.EventSource = REAL_EVENT_SOURCE;
	});

	it('drops torn / non-JSON data without throwing or notifying', () => {
		raw('{ "channel": "glass", "data": {');
		raw('not json at all');
		raw('');
		expect(a).not.toHaveBeenCalled();
		expect(b).not.toHaveBeenCalled();
	});

	it('drops a null frame and non-object frames (number, string)', () => {
		raw('null');
		raw('42');
		raw('"x"');
		raw('true');
		expect(a).not.toHaveBeenCalled();
	});

	it('drops a frame whose data is missing, null, or not an object', () => {
		raw(JSON.stringify({ channel: 'glass' }));
		raw(JSON.stringify({ channel: 'glass', data: null }));
		raw(JSON.stringify({ channel: 'glass', data: 'g-a' }));
		raw(JSON.stringify({ channel: 'glass', data: 7 }));
		expect(a).not.toHaveBeenCalled();
	});

	it('drops a frame whose data.glassId is a number or missing, even on channel glass', () => {
		wire('glass', { glassId: 5, event: 'frame', seq: 50, jpeg: 'j' });
		wire('glass', { event: 'frame', seq: 51, jpeg: 'j' });
		wire('__glass__', { glassId: 5, code: 'NO_SESSION' });
		expect(a).not.toHaveBeenCalled();
		expect(b).not.toHaveBeenCalled();
	});

	it("channel __glass__ reaches that glass's listeners as event error with the code, lastSeq NOT advanced", async () => {
		wire('__glass__', { glassId: 'g-a', code: 'NO_SESSION', reason: 'refused', seq: 900 });
		expect(a).toHaveBeenCalledTimes(1);
		expect(a).toHaveBeenCalledWith({ glassId: 'g-a', code: 'NO_SESSION', reason: 'refused', seq: 900, event: 'error' });
		expect(b).not.toHaveBeenCalled();
		// lastSeq untouched: the re-open's subs body still carries fromSeq 0
		subscribeGlassWire({ glassId: 'g-c', fromSeq: 0 }, () => {});
		await settle();
		expect(live().subs().find((s) => s.glassId === 'g-a')?.fromSeq).toBe(0);
	});

	it('drops a refused frame for an unknown glass without throwing', () => {
		wire('__glass__', { glassId: 'g-nope', code: '403' });
		expect(() => wire('__glass__', { glassId: 'g-nope', code: '403' })).not.toThrow();
		expect(a).not.toHaveBeenCalled();
		expect(b).not.toHaveBeenCalled();
	});

	it('drops any channel other than glass / __glass__', () => {
		wire('terminal', { glassId: 'g-a', event: 'frame', seq: 5 });
		wire('', { glassId: 'g-a', event: 'frame', seq: 6 });
		wire(undefined, { glassId: 'g-a', event: 'frame', seq: 7 });
		wire(42, { glassId: 'g-a', event: 'frame', seq: 8 });
		expect(a).not.toHaveBeenCalled();
	});

	it('channel glass with a non-number seq dispatches but does not advance the floor', async () => {
		wire('glass', { glassId: 'g-a', event: 'frame', seq: 12, jpeg: 'j' });
		expect(a).toHaveBeenCalledTimes(1);
		expect(a).toHaveBeenCalledWith({ glassId: 'g-a', event: 'frame', seq: 12, jpeg: 'j' });
		expect(b).not.toHaveBeenCalled();
		subscribeGlassWire({ glassId: 'g-c', fromSeq: 0 }, () => {});
		await settle();
		expect(live().subs().find((s) => s.glassId === 'g-a')?.fromSeq).toBe(12);
		expect(live().subs().find((s) => s.glassId === 'g-b')?.fromSeq).toBe(0);
	});

	it('channel glass with seq <= lastSeq still dispatches but does not lower / repeat the floor', async () => {
		wire('glass', { glassId: 'g-a', event: 'frame', seq: 12 });
		wire('glass', { glassId: 'g-a', event: 'frame', seq: 12 });
		wire('glass', { glassId: 'g-a', event: 'died', seq: 3, reason: 'gone' });
		expect(a).toHaveBeenCalledTimes(3);
		expect(a).toHaveBeenLastCalledWith({ glassId: 'g-a', event: 'died', seq: 3, reason: 'gone' });
		subscribeGlassWire({ glassId: 'g-c', fromSeq: 0 }, () => {});
		await settle();
		expect(live().subs().find((s) => s.glassId === 'g-a')?.fromSeq).toBe(12);
	});

	it('channel glass with a non-number seq dispatches but does not advance the floor', async () => {
		wire('glass', { glassId: 'g-a', event: 'frame', seq: '99', jpeg: 'j' });
		wire('glass', { glassId: 'g-a', event: 'frame' });
		expect(a).toHaveBeenCalledTimes(2);
		subscribeGlassWire({ glassId: 'g-c', fromSeq: 0 }, () => {});
		await settle();
		expect(live().subs().find((s) => s.glassId === 'g-a')?.fromSeq).toBe(0);
	});

	it('channel glass for an unknown glassId is dispatched to nobody, no throw', async () => {
		expect(() => wire('glass', { glassId: 'g-nope', event: 'frame', seq: 400 })).not.toThrow();
		expect(a).not.toHaveBeenCalled();
		expect(b).not.toHaveBeenCalled();
		subscribeGlassWire({ glassId: 'g-c', fromSeq: 0 }, () => {});
		await settle();
		expect(live().subs().some((s) => s.glassId === 'g-nope')).toBe(false);
	});

	it('two glasses on one wire each receive only their own frames', () => {
		expect(GlassWireEventSource.instances).toHaveLength(1);
		wire('glass', { glassId: 'g-a', event: 'frame', seq: 1 });
		wire('glass', { glassId: 'g-b', event: 'frame', seq: 1 });
		wire('glass', { glassId: 'g-b', event: 'died', seq: 2 });
		wire('glass', { glassId: 'g-a', event: 'frame', seq: 2 });
		expect(a.mock.calls.map((c) => [c[0].glassId, c[0].event, c[0].seq])).toEqual([
			['g-a', 'frame', 1],
			['g-a', 'frame', 2]
		]);
		expect(b.mock.calls.map((c) => [c[0].glassId, c[0].event, c[0].seq])).toEqual([
			['g-b', 'frame', 1],
			['g-b', 'died', 2]
		]);
	});

	it("one listener's throw never breaks its neighbour nor the stream", () => {
		const boom = vi.fn<GlassFrame>(() => {
			throw new Error('consumer exploded');
		});
		const detachBoom = subscribeGlassWire({ glassId: 'g-b', fromSeq: 0 }, boom);
		try {
			expect(() => wire('glass', { glassId: 'g-b', event: 'frame', seq: 30 })).not.toThrow();
			expect(boom).toHaveBeenCalledTimes(1);
			expect(b).toHaveBeenCalledTimes(1);
		} finally {
			detachBoom();
		}
	});
});
