/**
 * floor/glass-wire.svelte — the subscribe / detach lifecycle + helpers
 * (coverage-raise 2026-12-26). No dedicated unit suite pinned the client
 * wire before; glass-wire.test.ts covers the SERVER route only. THIS file
 * drives, over a global FakeEventSource:
 *  - state() — the globalThis pin created once, reused after (84-95);
 *  - resolveSub — a plain sub, a getter, a getter that THROWS -> the
 *    { glassId: '', fromSeq: 0 } floor (97-104);
 *  - wireSubs — the attach's sub is the FIRST subscriber's (a later joiner's
 *    fromSeq ignored), a getter re-resolved per open, fromSeq =
 *    max(getter.fromSeq, lastSeq) (107-112);
 *  - notify — listener-throw isolation, an unknown glass dropped (126-137);
 *  - notifyError — one es.onerror reaches every live glass (140-144);
 *  - openWire — the EventSource-missing guard, the URL composition with the
 *    apiBase captured at the wire's FIRST subscribe (167-170);
 *  - subscribeGlassWire / detach — the three open arms, double detach, the
 *    last glass closing THE socket, a live-wire set change as ONE deferred
 *    re-open (234-271);
 *  - resetGlassWireForTests — closes the socket, a fresh wire opens anew
 *    with a fresh apiBase (274-278).
 * The onmessage validation ladder and the reconnect backoff are other
 * suites' scope (touched here only as far as the lifecycle needs them).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GlassFrame, GlassWireSub } from '$lib/services/floor/glass-wire.svelte';

const registry = vi.hoisted(() => ({
	instances: [] as FakeEventSource[]
}));

class FakeEventSource {
	readonly url: string;
	onmessage: ((m: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	close = vi.fn();
	constructor(url: string) {
		this.url = url;
		registry.instances.push(this);
	}
}

type Wire = typeof import('$lib/services/floor/glass-wire.svelte');

let wire: Wire;

const subsOf = (es: FakeEventSource): GlassWireSub[] =>
		JSON.parse(new URLSearchParams(es.url.slice(es.url.indexOf('?'))).get('subs') ?? '[]').map((s: { payload: GlassWireSub }) => s.payload);

const emit = (es: FakeEventSource, channel: string, data: Record<string, unknown>): void => {
	es.onmessage?.({ data: JSON.stringify({ channel, data }) });
};

beforeEach(async () => {
	vi.useFakeTimers();
	registry.instances = [];
	globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
	wire = await import('$lib/services/floor/glass-wire.svelte');
});

afterEach(() => {
	wire.resetGlassWireForTests();
	delete (globalThis as { EventSource?: unknown }).EventSource;
	vi.useRealTimers();
});

describe('glass wire — first subscribe opens THE wire', () => {
	it('opens exactly one EventSource with the subs body and captures apiBase once', () => {
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 3 }, () => undefined, '/base-a');
		expect(registry.instances).toHaveLength(1);
		expect(registry.instances[0].url).toBe('/base-a/api/glass/stream?subs=' + encodeURIComponent(JSON.stringify([{ channel: 'glass', payload: { glassId: 'g1', fromSeq: 3 } }])));

		// a second subscribe with a DIFFERENT apiBase rides the same base (line 240)
		wire.subscribeGlassWire({ glassId: 'g2', fromSeq: 0 }, () => undefined, '/base-b');
		vi.advanceTimersByTime(0);
		expect(registry.instances).toHaveLength(2);
		expect(registry.instances[1].url.startsWith('/base-a/api/glass/stream?')).toBe(true);
		expect(registry.instances[0].close).toHaveBeenCalledTimes(1);
	});
});

describe('glass wire — refcount per glassId', () => {
	it('two listeners share one attach; detaching one leaves the other receiving', () => {
		const gotA: GlassFrame[] = [];
		const gotB: GlassFrame[] = [];
		const offA = wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 5 }, (f) => gotA.push(f));
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 50 }, (f) => gotB.push(f));
		vi.advanceTimersByTime(0);
		const es = registry.instances[1];

		// the attach's sub is the FIRST subscriber's — the joiner's fromSeq is ignored
		expect(subsOf(es)).toEqual([{ glassId: 'g1', fromSeq: 5 }]);

		offA();
		expect(registry.instances).toHaveLength(2);
		emit(es, 'glass', { glassId: 'g1', event: 'frame', seq: 12 });
		expect(gotA).toEqual([]);
		expect(gotB).toEqual([{ glassId: 'g1', event: 'frame', seq: 12 }]);
	});
});

describe('glass wire — the subs body per (re-)open', () => {
	it('a getter sub is re-resolved per open; fromSeq = max(getter.fromSeq, lastSeq)', () => {
		let sub: GlassWireSub = { glassId: 'g1', fromSeq: 1 };
		wire.subscribeGlassWire(() => sub, () => undefined);
		wire.subscribeGlassWire({ glassId: 'g2', fromSeq: 0 }, () => undefined);
		vi.advanceTimersByTime(0);
		const es = registry.instances[1];
		expect(subsOf(es)).toEqual([{ glassId: 'g1', fromSeq: 1 }, { glassId: 'g2', fromSeq: 0 }]);

		sub = { glassId: 'g1', fromSeq: 7 };
		emit(es, 'glass', { glassId: 'g1', event: 'frame', seq: 20 });
		// refresh: the getter moved but lastSeq (20) is higher
		wire.subscribeGlassWire({ glassId: 'g3', fromSeq: 0 }, () => undefined);
		vi.advanceTimersByTime(0);
		expect(subsOf(registry.instances[2])[0]).toEqual({ glassId: 'g1', fromSeq: 20 });

		// the getter now outruns lastSeq
		sub = { glassId: 'g1', fromSeq: 30 };
		wire.subscribeGlassWire({ glassId: 'g4', fromSeq: 0 }, () => undefined);
		vi.advanceTimersByTime(0);
		expect(subsOf(registry.instances[3])[0]).toEqual({ glassId: 'g1', fromSeq: 30 });
	});
});

describe('glass wire — subscribe robustness', () => {
	it('a getter that throws resolves to the { glassId: \"\", fromSeq: 0 } floor — no throw', () => {
		const off = wire.subscribeGlassWire(
			() => {
				throw new Error('session gone');
			},
			() => undefined
		);
		expect(typeof off).toBe('function');
		expect(registry.instances).toHaveLength(1);
		expect(subsOf(registry.instances[0])).toEqual([{ glassId: '', fromSeq: 0 }]);
		expect(() => off()).not.toThrow();
		expect(registry.instances[0].close).toHaveBeenCalledTimes(1);
	});

	it('one listener\'s throw never breaks its neighbour nor the next frame', () => {
		const good: GlassFrame[] = [];
		const boom = vi.fn(() => {
			throw new Error('listener bomb');
		});
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, boom);
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, (f) => good.push(f));
		const es = registry.instances[0];
		emit(es, 'glass', { glassId: 'g1', event: 'frame', seq: 1 });
		emit(es, 'glass', { glassId: 'g1', event: 'died', reason: 'x' });
		expect(boom).toHaveBeenCalledTimes(2);
		expect(good.map((f) => f.event)).toEqual(['frame', 'died']);
	});

	it('a frame for an unknown glass is dropped, a live glass only gets its own', () => {
		const got: GlassFrame[] = [];
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, (f) => got.push(f));
		const es = registry.instances[0];
		emit(es, 'glass', { glassId: 'nope', event: 'frame' });
		expect(got).toEqual([]);
		expect(() => emit(es, 'glass', { glassId: 'nope', event: 'frame' })).not.toThrow();
	});
});

describe('glass wire — detach arms', () => {
	it('detaching twice is a no-op; the last glass closes THE socket once; a later subscribe re-opens', () => {
		const off = wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined);
		const off2 = wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined);
		off();
		off();
		expect(registry.instances[0].close).not.toHaveBeenCalled();
		off2();
		expect(registry.instances[0].close).toHaveBeenCalledTimes(1);
		off2();
		expect(registry.instances[0].close).toHaveBeenCalledTimes(1);

		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined);
		expect(registry.instances).toHaveLength(2);
		expect(registry.instances[1]).not.toBe(registry.instances[0]);
	});

	it('the last listener of ONE glass while another remains is ONE deferred re-open without it', () => {
		const off1 = wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined);
		wire.subscribeGlassWire({ glassId: 'g2', fromSeq: 0 }, () => undefined);
		vi.advanceTimersByTime(0);
		expect(registry.instances).toHaveLength(2);

		off1();
		// deferred: the old wire still serves until the timer settles
		expect(registry.instances).toHaveLength(2);
		vi.advanceTimersByTime(0);
		expect(registry.instances).toHaveLength(3);
		expect(subsOf(registry.instances[2])).toEqual([{ glassId: 'g2', fromSeq: 0 }]);
		expect(registry.instances[1].close).toHaveBeenCalledTimes(1);
	});

	it('a pending refresh absorbs further live-wire subscribes (one re-open)', () => {
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined);
		wire.subscribeGlassWire({ glassId: 'g2', fromSeq: 0 }, () => undefined);
		wire.subscribeGlassWire({ glassId: 'g3', fromSeq: 0 }, () => undefined);
		vi.advanceTimersByTime(0);
		expect(registry.instances).toHaveLength(2);
		expect(subsOf(registry.instances[1]).map((s) => s.glassId)).toEqual(['g1', 'g2', 'g3']);
	});

	it('a subscribe while the wire is dead under a pending refresh opens nothing itself', () => {
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined);
		wire.subscribeGlassWire({ glassId: 'g2', fromSeq: 0 }, () => undefined); // schedules the refresh
		// the socket dies BEFORE the refresh timer settles: es is null, wireTimer set
		registry.instances[0].onerror?.();
		wire.subscribeGlassWire({ glassId: 'g3', fromSeq: 0 }, () => undefined);
		expect(registry.instances).toHaveLength(1);
		vi.advanceTimersByTime(0);
		expect(registry.instances).toHaveLength(2);
		expect(subsOf(registry.instances[1]).map((s) => s.glassId)).toEqual(['g1', 'g2', 'g3']);
	});
});

describe('glass wire — platform safety', () => {
	it('without EventSource: subscribe returns a function, opens nothing, detach works', () => {
		delete (globalThis as { EventSource?: unknown }).EventSource;
		const got: GlassFrame[] = [];
		const off = wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, (f) => got.push(f));
		expect(typeof off).toBe('function');
		expect(registry.instances).toHaveLength(0);
		vi.advanceTimersByTime(0);
		expect(registry.instances).toHaveLength(0);
		expect(() => off()).not.toThrow();
		expect(got).toEqual([]);
		// and a re-subscribe once the platform has one opens THE wire
		globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined);
		expect(registry.instances).toHaveLength(1);
	});
});

describe('glass wire — resetGlassWireForTests', () => {
	it('closes the socket, drops attaches and the apiBase; a fresh subscribe opens anew', () => {
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, () => undefined, '/base-a');
		wire.subscribeGlassWire({ glassId: 'g2', fromSeq: 0 }, () => undefined);
		vi.advanceTimersByTime(0);
		wire.resetGlassWireForTests();
		expect(registry.instances[1].close).toHaveBeenCalledTimes(1);

		wire.subscribeGlassWire({ glassId: 'g3', fromSeq: 0 }, () => undefined, '/base-b');
		expect(registry.instances).toHaveLength(3);
		expect(registry.instances[2].url.startsWith('/base-b/api/glass/stream?subs=')).toBe(true);
		expect(subsOf(registry.instances[2])).toEqual([{ glassId: 'g3', fromSeq: 0 }]);
		vi.advanceTimersByTime(0);
		expect(registry.instances).toHaveLength(3);
	});
});

describe('glass wire — notifyError', () => {
	it('one es.onerror reaches every live glass as { event: "error" }', () => {
		const got1: GlassFrame[] = [];
		const got2: GlassFrame[] = [];
		const gone: GlassFrame[] = [];
		wire.subscribeGlassWire({ glassId: 'g1', fromSeq: 0 }, (f) => got1.push(f));
		wire.subscribeGlassWire({ glassId: 'g2', fromSeq: 0 }, (f) => got2.push(f));
		const offGone = wire.subscribeGlassWire({ glassId: 'g3', fromSeq: 0 }, (f) => gone.push(f));
		offGone(); // g3 leaves before the hiccup: it hears nothing
		vi.advanceTimersByTime(0);
		registry.instances[1].onerror?.();
		expect(got1).toEqual([{ glassId: 'g1', event: 'error' }]);
		expect(got2).toEqual([{ glassId: 'g2', event: 'error' }]);
		expect(gone).toEqual([]);
		expect(registry.instances[1].close).toHaveBeenCalledTimes(1);
	});
});
