/**
 * The Job Bridge (ADR-0081 D1, the PUSH stage), Task 2.2-T — migrated to the
 * ADR-0088 D1 floor wire: subscribeRosterPush joins THE page EventSource via
 * the floor stream hub's jobs-roster channel (no private socket, no
 * STREAM_URL of its own).
 *   - lazy: nothing opens before the first subscriber
 *   - the first subscriber opens exactly one; later ones reuse it (ONE LIVE
 *     connection — live counts, re-opens close the old instance)
 *   - the last unsubscribe closes it; a later subscriber opens a fresh one
 *   - a frame reaches every subscriber as (sessionId, jobs), verbatim
 *   - a malformed frame is dropped without throwing (never rendered)
 *   - one throwing subscriber breaks neither its neighbours nor the stream
 *   - D-f: with NO EventSource on the platform the push degrades
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeRosterPush, __resetRosterPushForTests } from '$lib/services/jobs/roster-push-client.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';
import type { DsiJobView } from '$lib/types';

/** The floor wire's scriptable EventSource (unnamed data lines, ADR-0088 D1). */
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
	/** Fire ONE floor wire frame on the given channel. */
	frame(channel: string, data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel, data }) } as MessageEvent<string>);
	}
	/** A raw SSE data line — torn or hand-written, exactly as the wire delivers it. */
	raw(line: string): void {
		this.onmessage?.({ data: line } as MessageEvent<string>);
	}
}

const running: DsiJobView = {
	id: 'bash-1',
	kind: 'bash',
	label: 'npm test',
	owner: 'conv-1',
	status: 'running',
	startedAt: 1,
	output: { total: 0, earliest: 0 }
};

/** A roster frame's DATA leg (the wire wraps it in { channel, data }). */
const frame = (sessionId: string, jobs: unknown[]): { sessionId: string; jobs: unknown[] } => ({ sessionId, jobs });

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Live (non-closed) EventSource count — the ONE-connection pin. */
function liveCount(): number {
	return MockEventSource.instances.filter((i) => !i.closed).length;
}

function lastEs(): MockEventSource {
	return MockEventSource.instances[MockEventSource.instances.length - 1];
}

/** The subs body the CURRENT connection opened with. */
function openedSubs(es: MockEventSource): Array<{ channel: string; payload?: unknown }> {
	const marker = 'subs=';
	const at = es.url.indexOf(marker);
	const raw = at === -1 ? '[]' : es.url.slice(at + marker.length);
	return JSON.parse(decodeURIComponent(raw)) as Array<{ channel: string; payload?: unknown }>;
}

beforeEach(() => {
	MockEventSource.instances = [];
	vi.stubGlobal('EventSource', MockEventSource as unknown as typeof EventSource);
	resetFloorStreamHubForTests();
});

afterEach(() => {
	__resetRosterPushForTests();
	resetFloorStreamHubForTests();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('subscribeRosterPush — one refcounted attach on THE floor wire (The Job Bridge 2.2-T)', () => {
	it('opens nothing before the first subscriber (lazy)', () => {
		expect(MockEventSource.instances).toHaveLength(0);
	});

	it('the first subscriber opens exactly ONE EventSource carrying the jobs-roster channel', () => {
		subscribeRosterPush(() => {});
		expect(MockEventSource.instances).toHaveLength(1);
		expect(lastEs().url).toContain('/api/floor/stream?subs=');
		expect(decodeURIComponent(lastEs().url)).toContain('jobs-roster');
		expect(openedSubs(lastEs())).toEqual([{ channel: 'jobs-roster' }]); // no payload leg
		expect(lastEs().closed).toBe(false);
	});

	it('a second (and third) subscriber REUSES the one attach — ONE live connection', async () => {
		const offA = subscribeRosterPush(() => {});
		subscribeRosterPush(() => {});
		subscribeRosterPush(() => {});
		await tick(); // the deferred wire refresh settles
		expect(liveCount()).toBe(1);
		offA();
		await tick();
		expect(liveCount()).toBe(1); // two still listening
		expect(lastEs().closed).toBe(false);
	});

	it('the LAST unsubscribe closes THE wire', () => {
		const offA = subscribeRosterPush(() => {});
		const offB = subscribeRosterPush(() => {});
		offA();
		expect(lastEs().closed).toBe(false);
		offB();
		expect(lastEs().closed).toBe(true);
		expect(liveCount()).toBe(0);
	});

	it('re-opens: after the last unsubscribe, a new subscriber gets a FRESH connection', async () => {
		const off = subscribeRosterPush(() => {});
		off();
		expect(MockEventSource.instances).toHaveLength(1);
		off(); // idempotent — a second call closes nothing twice
		expect(MockEventSource.instances).toHaveLength(1);
		const heard: string[] = [];
		subscribeRosterPush((sessionId) => heard.push(sessionId));
		expect(MockEventSource.instances).toHaveLength(2);
		expect(lastEs().closed).toBe(false);
		lastEs().frame('jobs-roster', frame('s9', []));
		expect(heard).toEqual(['s9']);
		// the OLD connection is superseded: closed, inert
		expect(MockEventSource.instances[0].closed).toBe(true);
	});

	it('subscribing the same listener twice counts once', () => {
		const heard: string[] = [];
		const listener = (sessionId: string): void => {
			heard.push(sessionId);
		};
		const off1 = subscribeRosterPush(listener);
		const off2 = subscribeRosterPush(listener);
		lastEs().frame('jobs-roster', frame('s1', []));
		expect(heard).toEqual(['s1']);
		off1();
		expect(lastEs().closed).toBe(true); // one registration, one release
		off2();
	});

	it('a message reaches BOTH subscribers as (sessionId, jobs), verbatim', () => {
		const a: Array<[string, DsiJobView[]]> = [];
		const b: Array<[string, DsiJobView[]]> = [];
		subscribeRosterPush((s, j) => a.push([s, j]));
		subscribeRosterPush((s, j) => b.push([s, j]));
		lastEs().frame('jobs-roster', frame('conv-1', [running]));
		expect(a).toEqual([['conv-1', [running]]]);
		expect(b).toEqual([['conv-1', [running]]]);
	});

	it('a malformed frame is dropped without throwing — never rendered', () => {
		const heard: unknown[] = [];
		subscribeRosterPush((sessionId, jobs) => {
			heard.push([sessionId, jobs]);
		});
		const es = lastEs();
		const malformed = [
			'not json',
			'',
			JSON.stringify({ channel: 'jobs-roster', data: null }),
			JSON.stringify({ channel: 'jobs-roster', data: 42 }),
			JSON.stringify({ channel: 'jobs-roster', data: 'text' }),
			JSON.stringify({ channel: 'jobs-roster', data: [] }),
			JSON.stringify({ channel: 'jobs-roster', data: {} }),
			JSON.stringify({ channel: 'jobs-roster', data: { sessionId: 's' } }), // no jobs
			JSON.stringify({ channel: 'jobs-roster', data: { jobs: [] } }), // no sessionId
			JSON.stringify({ channel: 'jobs-roster', data: { sessionId: 7, jobs: [] } }), // non-string id
			JSON.stringify({ channel: 'jobs-roster', data: { sessionId: 's', jobs: {} } }), // jobs not an array
			JSON.stringify({ channel: 'jobs-roster', data: { sessionId: 's', jobs: null } }),
			JSON.stringify({ channel: 'wtf-channel', data: { sessionId: 's', jobs: [] } }) // a foreign channel
		];
		for (const bad of malformed) {
			expect(() => es.raw(bad)).not.toThrow();
		}
		expect(heard).toEqual([]);
		// the wire is still alive and still delivers a good frame afterwards
		es.frame('jobs-roster', frame('s', []));
		expect(heard).toEqual([['s', []]]);
	});

	it('entries inside jobs that are not objects are dropped; real jobs pass through', () => {
		const heard: DsiJobView[][] = [];
		subscribeRosterPush((_s, jobs) => heard.push(jobs));
		lastEs().frame('jobs-roster', {
			sessionId: 'conv-1',
			jobs: [running, null, 'x', 3, { ...running, id: 'bash-2' }]
		});
		expect(heard).toHaveLength(1);
		expect(heard[0].map((j) => j.id)).toEqual(['bash-1', 'bash-2']);
		// verbatim: the first job object is byte-for-byte what the route sent
		expect(heard[0][0]).toEqual(running);
	});

	it('one throwing subscriber breaks neither its neighbours nor the stream', () => {
		const heard: string[] = [];
		subscribeRosterPush(() => {
			throw new Error('desk blew up');
		});
		subscribeRosterPush((sessionId) => heard.push(sessionId));
		const es = lastEs();
		expect(() => es.frame('jobs-roster', frame('s1', []))).not.toThrow();
		es.frame('jobs-roster', frame('s2', []));
		expect(heard).toEqual(['s1', 's2']);
		expect(es.closed).toBe(false);
	});

	it('a listener that unsubscribes mid-frame is not re-visited; a new one waits for the next frame', () => {
		const order: string[] = [];
		let offSelf: (() => void) | null = null;
		offSelf = subscribeRosterPush(() => {
			order.push('self');
			offSelf?.();
		});
		subscribeRosterPush((s) => order.push('neighbour:' + s));
		lastEs().frame('jobs-roster', frame('a', []));
		expect(order).toEqual(['self', 'neighbour:a']);
		expect(lastEs().closed).toBe(false); // one listener remains
		lastEs().frame('jobs-roster', frame('b', []));
		expect(order).toEqual(['self', 'neighbour:a', 'neighbour:b']);
	});
});

describe('subscribeRosterPush — no platform push (The Job Bridge, Wave 3 D-f)', () => {
	it('with NO EventSource on the platform: nothing registers, nothing opens, it never throws, and the unsubscribe is callable', () => {
		// the browser API is simply absent (a unit environment, an old engine):
		// the global exists as a property but is undefined — typeof reads 'undefined'
		vi.stubGlobal('EventSource', undefined);
		let heard = 0;
		let off: (() => void) | null = null;
		expect(() => {
			off = subscribeRosterPush(() => {
				heard += 1;
			});
		}).not.toThrow();
		expect(MockEventSource.instances).toHaveLength(0); // opened nothing
		expect(typeof off).toBe('function');
		expect(() => off!()).not.toThrow(); // the no-op unsubscribe is callable
		expect(heard).toBe(0);
		// and it registered nothing: the NEXT subscribe (platform restored) is the first
		vi.stubGlobal('EventSource', MockEventSource as unknown as typeof EventSource);
		const seen: string[] = [];
		subscribeRosterPush((sessionId) => seen.push(sessionId));
		expect(MockEventSource.instances).toHaveLength(1); // a fresh connection — no listener was parked
		lastEs().frame('jobs-roster', frame('s1', []));
		expect(seen).toEqual(['s1']);
	});
});