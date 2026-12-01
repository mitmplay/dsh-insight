/**
 * ADR-0088 D2 — Wave 2 task 2.4-T: fetchColdFromWire is a cold-request/
 * cold-reply round trip on THE floor wire. Pins: the reply is returned
 * as-is; a null reply gives null; a mismatched requestId is ignored; a
 * lost/timed-out reply gives null (never a hung loader); the HTTP dual
 * fetch survives ONLY behind the no-EventSource platform guard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	fetchColdFromWire,
	fetchColdOverHttp,
	COLD_REPLY_TIMEOUT_MS
} from '$lib/services/panels/floor-registry/drag.svelte';

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	closed = false;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	close(): void {
		this.closed = true;
	}
	frame(channel: string, data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel, data }) } as unknown as MessageEvent<string>);
	}
}

interface ColdShape {
	title: null;
	entries: unknown[];
	lastSeq: number;
	running: boolean;
	hasMore: boolean;
}

const load = (over: Partial<ColdShape> = {}): ColdShape => ({
	title: null,
	entries: [{ seq: 7 }],
	lastSeq: 7,
	running: true,
	hasMore: true,
	...over
} as ColdShape);

let posted: Array<string> = []; // the JSON bodies of cold-request POSTs

beforeEach(() => {
	FakeEventSource.instances = [];
	posted = [];
	vi.stubGlobal('EventSource', FakeEventSource);
	vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(_input);
		if (url === '/api/floor/stream' && init?.method === 'POST') {
			posted.push(String(init.body));
			return { ok: true, json: async () => ({ ok: true }) } as Response;
		}
		throw new Error('unexpected fetch ' + url);
	}));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

/** The requestId the CURRENT in-flight round trip posted. */
function postedRequestId(): string {
	return (JSON.parse(posted[posted.length - 1]) as { requestId: string }).requestId;
}

describe('fetchColdFromWire — the cold wire round trip (ADR-0088 D2, 2.4-T)', () => {
	it('the reply frame is returned as-is; the request rides one tiny POST', async () => {
		const pending = fetchColdFromWire('s1');
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('/api/floor/stream'); // the reply rides THE wire
		const req = JSON.parse(posted[0]) as { requestId: string; sessionId: string };
		expect(req.sessionId).toBe('s1');
		expect(req.requestId).toBeTypeOf('string');
		es.frame('cold-reply', { requestId: req.requestId, sessionId: 's1', load: load() });
		const cold = (await pending) as unknown as ColdShape;
		expect(cold).toEqual(load()); // the reply as-is
	});

	it('a null reply gives null (the dead-card path, never a throw)', async () => {
		const pending = fetchColdFromWire('ghost');
		FakeEventSource.instances[0].frame('cold-reply', { requestId: postedRequestId(), sessionId: 'ghost', load: null });
		expect(await pending).toBeNull();
	});

	it('a mismatched requestId is ignored; the matching reply still resolves', async () => {
		const pending = fetchColdFromWire('s1');
		const es = FakeEventSource.instances[0];
		es.frame('cold-reply', { requestId: 'not-mine', load: load({ lastSeq: 1 }) });
		es.frame('cold-reply', { requestId: 'also-not-mine', load: null });
		es.frame('cold-reply', { requestId: postedRequestId(), load: load() });
		const cold = (await pending) as unknown as ColdShape;
		expect(cold.lastSeq).toBe(7); // only MY reply ever resolved
	});

	it('a lost reply gives null on the timeout — never a hung loader', async () => {
		vi.useFakeTimers();
		const pending = fetchColdFromWire('s1');
		// NO reply ever arrives
		await vi.advanceTimersByTimeAsync(COLD_REPLY_TIMEOUT_MS - 1);
		let settled = false;
		void pending.then(() => {
			settled = true;
		});
		await vi.advanceTimersByTimeAsync(1);
		expect(settled).toBe(true); // it DID settle
		expect(await pending).toBeNull();
	});

	it('a refused cold request gives null immediately', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) }) as Response));
		expect(await fetchColdFromWire('s1')).toBeNull();
	});

	it('fallback: with NO EventSource the platform guard keeps the HTTP dual fetch', async () => {
		vi.unstubAllGlobals(); // happy-dom carries no EventSource
		const calls: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
			calls.push(String(input));
			if (String(input).includes('/events?full=1')) {
				return { ok: true, json: async () => ({ ok: true, entries: [{ seq: 7 }], lastSeq: 7, running: true }) } as Response;
			}
			return { ok: true, json: async () => ({ ok: true, entries: [], hasMore: false }) } as Response;
		}));
		const cold = (await fetchColdFromWire('s1')) as unknown as ColdShape;
		expect(calls[0]).toContain('/events?full=1');
		expect(calls[1]).toContain('/history?beforeSeq=8');
		expect(cold.lastSeq).toBe(7);
		expect(FakeEventSource.instances).toHaveLength(0); // no wire round trip happened
	});

	it('fetchColdOverHttp keeps the dual-fetch semantics directly (the guard body)', async () => {
		const calls: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
			calls.push(String(input));
			if (String(input).includes('/events?full=1')) {
				return { ok: false, json: async () => ({}) } as Response;
			}
			throw new Error('history must not be touched');
		}));
		expect(await fetchColdOverHttp('s1')).toBeNull();
		expect(calls).toHaveLength(1);
	});
});