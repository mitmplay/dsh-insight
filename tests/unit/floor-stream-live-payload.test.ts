/*
 * Floor stream hub — LIVE payload sources (ADR-0088 ladder + the terminal
 * resume-map regression).
 *
 * The floor hub owns the ONE EventSource and its reconnect ladder; each
 * re-open rebuilds the subs= body from wireSubs(). A payload passed as a
 * zero-arg getter is resolved at EVERY open (attach sharing is keyed on the
 * INITIAL resolved value), so a terminal attach whose resume map advanced
 * from {s1:0} to {s1:4096} re-opens with the painted offset instead of the
 * frozen mount-time value. A static payload is byte-identical across
 * reconnects — jobs-roster (undefined) and jobs-follow ({jobId}) keep their
 * behavior.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	subscribeFloorChannel,
	resetFloorStreamHubForTests,
	type FloorPayloadSource
} from '$lib/services/floor/stream-hub.svelte';

class MockEventSource {
	static instances: MockEventSource[] = [];
	url: string;
	closed = false;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		MockEventSource.instances.push(this);
	}
	close(): void {
		this.closed = true;
	}
	/** Test helper: fire one floor wire frame (unnamed data line). */
	frame(channel: string, data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel, data }) } as MessageEvent<string>);
	}
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function lastEs(): MockEventSource {
	return MockEventSource.instances[MockEventSource.instances.length - 1];
}

/** The raw, still-encoded subs= body of a connection — byte-identical pin. */
function rawSubs(es: MockEventSource): string {
	const at = es.url.indexOf('subs=');
	return at === -1 ? '' : es.url.slice(at + 'subs='.length);
}

/** The subs body the connection opened with, decoded. */
function openedSubs(es: MockEventSource): Array<{ channel: string; payload?: unknown }> {
	return JSON.parse(decodeURIComponent(rawSubs(es))) as Array<{ channel: string; payload?: unknown }>;
}

function openCount(): number {
	return MockEventSource.instances.filter((i) => !i.closed).length;
}

const typeCheck = (p: FloorPayloadSource): unknown => p;

describe('floor stream hub — live payload sources', () => {
	beforeEach(() => {
		MockEventSource.instances = [];
		vi.stubGlobal('EventSource', MockEventSource);
		resetFloorStreamHubForTests();
	});
	afterEach(() => {
		resetFloorStreamHubForTests();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('accepts a getter as a payload source (type-level)', () => {
		expect(typeCheck(() => ({ a: 1 }))).toBeTypeOf('function');
		expect(typeCheck({ a: 1 })).toEqual({ a: 1 });
	});

	it('a getter payload is resolved at open — the first URL carries the resolved value', () => {
		let resume: Record<string, number> = { s1: 0 };
		subscribeFloorChannel('terminal', () => ({ resume }), () => {});
		expect(MockEventSource.instances).toHaveLength(1);
		expect(openedSubs(lastEs())).toEqual([{ channel: 'terminal', payload: { resume: { s1: 0 } } }]);
	});

	it('THE regression: a changed getter value rides the reconnect ladder (resume {s1:0} -> {s1:4096})', () => {
		vi.useFakeTimers();
		let resume: Record<string, number> = { s1: 0 };
		const got: unknown[] = [];
		subscribeFloorChannel('terminal', () => ({ resume }), (d) => got.push(d));
		const first = lastEs();
		expect(openedSubs(first)).toEqual([{ channel: 'terminal', payload: { resume: { s1: 0 } } }]);

		// the terminal hub paints 4096 bytes and updates its desired payload
		resume = { s1: 4096 };
		first.onerror?.({});
		vi.advanceTimersByTime(1000); // the ladder's first rung (HUB_RECONNECT_MIN_MS)

		expect(MockEventSource.instances).toHaveLength(2); // ONE re-open
		expect(first.closed).toBe(true);
		const reopened = lastEs();
		expect(openedSubs(reopened)).toEqual([{ channel: 'terminal', payload: { resume: { s1: 4096 } } }]);
		expect(decodeURIComponent(rawSubs(reopened))).toContain('"s1":4096');
		expect(decodeURIComponent(rawSubs(reopened))).not.toContain('"s1":0');

		// the new wire still routes frames to the surviving listener
		reopened.frame('terminal', { type: 'output', offset: 4096 });
		expect(got).toEqual([{ type: 'output', offset: 4096 }]);

		// and again on the next rung — every re-open re-resolves
		resume = { s1: 8192 };
		reopened.onerror?.({});
		vi.advanceTimersByTime(1000); // the ladder DOUBLES: rung 2 waits 2000ms
		expect(MockEventSource.instances).toHaveLength(2);
		vi.advanceTimersByTime(1000);
		expect(MockEventSource.instances).toHaveLength(3);
		expect(openedSubs(lastEs())).toEqual([{ channel: 'terminal', payload: { resume: { s1: 8192 } } }]);
	});

	it('a static payload is byte-identical across a reconnect (jobs-roster undefined / jobs-follow {jobId})', async () => {
		subscribeFloorChannel('jobs-roster', undefined, () => {});
		subscribeFloorChannel('jobs-follow', { jobId: 'j1', owner: 's1' }, () => {});
		await tick(); // the burst settles into ONE deferred re-open
		vi.useFakeTimers();
		const first = lastEs();
		const before = rawSubs(first);
		expect(openedSubs(first)).toEqual([
			{ channel: 'jobs-roster' },
			{ channel: 'jobs-follow', payload: { jobId: 'j1', owner: 's1' } }
		]);
		const opened = MockEventSource.instances.length;

		first.onerror?.({});
		vi.advanceTimersByTime(1000);

		expect(MockEventSource.instances).toHaveLength(opened + 1); // ONE re-open
		expect(rawSubs(lastEs())).toBe(before); // byte-identical
		expect(lastEs().url).toBe(first.url);
		expect(first.closed).toBe(true);
	});

	it('two subscribes with equal getter INITIAL values share one attach; one unsubscribe keeps the wire open', async () => {
		let resume: Record<string, number> = { s1: 0 };
		const offA = subscribeFloorChannel('terminal', () => ({ resume }), () => {});
		const offB = subscribeFloorChannel('terminal', () => ({ resume }), () => {});
		await tick(); // the burst settles into ONE deferred re-open

		expect(MockEventSource.instances).toHaveLength(1); // one attach, ONE EventSource
		expect(openCount()).toBe(1);
		expect(openedSubs(lastEs())).toHaveLength(1);

		offA();
		await tick();
		expect(openCount()).toBe(1); // the refcount holds the wire open
		expect(openedSubs(lastEs())).toEqual([{ channel: 'terminal', payload: { resume: { s1: 0 } } }]);

		// the shared attach still re-resolves on reconnect after one left
		resume = { s1: 4096 };
		vi.useFakeTimers();
		lastEs().onerror?.({});
		vi.advanceTimersByTime(1000);
		expect(openedSubs(lastEs())).toEqual([{ channel: 'terminal', payload: { resume: { s1: 4096 } } }]);

		vi.useRealTimers(); // closeHub's bookkeeping runs on real timers again
		// ADR-0152 D1 (the 1.1-T shared git-pulse pin): ONE detach rule for the
		// owner and the joiner — whoever is the LAST listener of an attach
		// takes the attach off the wire (before, a joiner's leave only dropped
		// its listener and a shared attach outlived every listener: a wire,
		// and a server-side watcher, with nobody on it). The joiner is the
		// last here (the owner already left above) — its leave closes THE socket.
		offB();
		expect(openCount()).toBe(0);
		expect(lastEs().closed).toBe(true);
		offA(); // already detached — a no-op, the socket stays closed
		expect(lastEs().closed).toBe(true);
		expect(openCount()).toBe(0);
		expect(lastEs().closed).toBe(true);
		expect(openCount()).toBe(0);
	});

	it('a getter that throws is tolerated — the attach is carried with a null payload, not dropped', () => {
		vi.useFakeTimers();
		let boom = false;
		const got: unknown[] = [];
		subscribeFloorChannel('terminal', () => {
			if (boom) throw new Error('payload bomb');
			return { resume: { s1: 0 } };
		}, (d) => got.push(d));
		subscribeFloorChannel('jobs-roster', undefined, () => {});
		expect(openedSubs(lastEs())[0]).toEqual({ channel: 'terminal', payload: { resume: { s1: 0 } } });

		boom = true;
		expect(() => {
			lastEs().onerror?.({});
			vi.advanceTimersByTime(1000);
		}).not.toThrow();

		// the attach is still on the wire (as null), and its neighbour is untouched
		expect(MockEventSource.instances).toHaveLength(2);
		expect(openedSubs(lastEs())).toEqual([
			{ channel: 'terminal', payload: null },
			{ channel: 'jobs-roster' }
		]);
		lastEs().frame('terminal', { type: 'output' });
		expect(got).toEqual([{ type: 'output' }]);
	});
});