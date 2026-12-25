/**
 * ADR-0088 D2 + ADR-0145 D4 — Wave 2 tasks 2.1-T/2.2-T: the fetchers
 * classify their own failures. Pins: the wire round trip (reply as-is;
 * a mismatched requestId ignored; refused/thrown POST, timer win and a
 * stale-server frame with neither leg → wire-lost; a host-refused frame
 * passes through with its code; the cold-request gate fcbf0e5b); the
 * HTTP twin (route !ok → wire-lost; ok:false with session/not-found →
 * session-unknown; with another code → host-refused carrying the code;
 * with no error shape → tail-failed; the no-EventSource platform guard).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	fetchColdFromWire,
	fetchColdOverHttp,
	COLD_REPLY_TIMEOUT_MS
} from '$lib/services/panels/floor-registry/drag.svelte';

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	/** The hub's readyState (0 connecting / 1 open). The cold request's
	 *  gate (whenFloorWireOpen, fcbf0e5b) waits for OPEN before the POST —
	 *  a test sets 0 to pin the bounded-wait behaviour. */
	static readyState = 1;
	url: string;
	readyState: number;
	closed = false;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		this.readyState = FakeEventSource.readyState;
		FakeEventSource.instances.push(this);
	}
	close(): void {
		this.readyState = 2;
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
	FakeEventSource.readyState = 1;
	posted = [];
	vi.stubGlobal('EventSource', FakeEventSource);
	vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(_input);
		if (url === '/api/floor/stream' && init?.method === 'POST') {
			posted.push(String(init.body));
			return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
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

/** The gate (whenFloorWireOpen) resolves a tick after the subscribe — wait
 *  for the POST to actually leave before reading it. */
async function untilPosted(n = 1): Promise<void> {
	await vi.waitFor(() => expect(posted).toHaveLength(n));
}

describe('fetchColdFromWire — the cold wire round trip (ADR-0088 D2)', () => {
	it('the reply frame is returned as-is; the request rides one tiny POST', async () => {
		const pending = fetchColdFromWire('s1');
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('/api/floor/stream'); // the reply rides THE wire
		await untilPosted();
		const req = JSON.parse(posted[0]) as { requestId: string; sessionId: string };
		expect(req.sessionId).toBe('s1');
		expect(req.requestId).toBeTypeOf('string');
		es.frame('cold-reply', { requestId: req.requestId, sessionId: 's1', load: load(), failure: null });
		const cold = (await pending) as unknown as ColdShape;
		expect(cold).toEqual(load()); // the reply as-is
	});

	it('a mismatched requestId is ignored; the matching reply still resolves', async () => {
		const pending = fetchColdFromWire('s1');
		const es = FakeEventSource.instances[0];
		await untilPosted();
		es.frame('cold-reply', { requestId: 'not-mine', load: load({ lastSeq: 1 }) });
		es.frame('cold-reply', { requestId: 'also-not-mine', load: null });
		es.frame('cold-reply', { requestId: postedRequestId(), load: load() });
		const cold = (await pending) as unknown as ColdShape;
		expect(cold.lastSeq).toBe(7); // only MY reply ever resolved
	});

	it('the cold-request gate (fcbf0e5b): a wire still handshaking holds the POST until OPEN — then the request leaves once', async () => {
		vi.useFakeTimers();
		FakeEventSource.readyState = 0; // connecting — the server does not hold our sink yet
		const pending = fetchColdFromWire('s1');
		await vi.advanceTimersByTimeAsync(100);
		expect(posted).toHaveLength(0); // no POST into a wire that cannot carry the reply
		const es = FakeEventSource.instances[0];
		es.readyState = 1; // the handshake lands
		await vi.advanceTimersByTimeAsync(50); // the gate's poll tick → the POST leaves
		expect(posted).toHaveLength(1);
		es.frame('cold-reply', { requestId: postedRequestId(), sessionId: 's1', load: load() });
		expect(((await pending) as unknown as ColdShape).lastSeq).toBe(7);
	});

	it('the gate is BOUNDED: a wire that never opens still posts after 2 s, and the lost-reply backstop starts after it', async () => {
		vi.useFakeTimers();
		FakeEventSource.readyState = 0;
		const pending = fetchColdFromWire('s1');
		await vi.advanceTimersByTimeAsync(1999);
		expect(posted).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(posted).toHaveLength(1); // the POST left at the 2 s bound
		let settled = false;
		void pending.then(() => {
			settled = true;
		});
		await vi.advanceTimersByTimeAsync(COLD_REPLY_TIMEOUT_MS - 1);
		expect(settled).toBe(false); // the backstop is a FULL 8 s from the POST, not from the gate
		await vi.advanceTimersByTimeAsync(1);
		expect(await pending).toMatchObject({ kind: 'wire-lost' }); // never a hung loader
	});
});

describe('fetchColdFromWire — every client-side failure names itself wire-lost (ADR-0145 D4, 2.1-T)', () => {
	it('a refused POST answers wire-lost, never null', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response));
		expect(await fetchColdFromWire('s1')).toEqual({
			kind: 'wire-lost',
			message: 'the floor wire refused the cold request: HTTP 503'
		});
	});

	it('a thrown POST answers wire-lost carrying the throw message', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => {
			throw new Error('socket pool starved');
		}));
		expect(await fetchColdFromWire('s1')).toEqual({
			kind: 'wire-lost',
			message: 'the cold-request POST failed: socket pool starved'
		});
	});

	it('the timer winning answers wire-lost with the timeout fact', async () => {
		vi.useFakeTimers();
		const pending = fetchColdFromWire('s1');
		await vi.advanceTimersByTimeAsync(0); // the OPEN gate resolves on the first tick → the POST leaves
		expect(posted).toHaveLength(1);
		// NO reply ever arrives
		await vi.advanceTimersByTimeAsync(COLD_REPLY_TIMEOUT_MS - 1);
		let settled = false;
		void pending.then(() => {
			settled = true;
		});
		await vi.advanceTimersByTimeAsync(1);
		expect(settled).toBe(true); // it DID settle
		expect(await pending).toEqual({
			kind: 'wire-lost',
			message: `the cold reply never landed within ${COLD_REPLY_TIMEOUT_MS} ms`
		});
	});

	it('a stale-server frame (load:null, failure:null — old server mid-HMR) answers wire-lost', async () => {
		const pending = fetchColdFromWire('ghost');
		await untilPosted();
		FakeEventSource.instances[0].frame('cold-reply', { requestId: postedRequestId(), sessionId: 'ghost', load: null, failure: null });
		expect(await pending).toEqual({
			kind: 'wire-lost',
			message: 'the cold-reply frame carried neither load nor failure'
		});
	});

	it('a host-refused frame passes through WITH its code (verbatim, no re-classification)', async () => {
		const pending = fetchColdFromWire('s1');
		await untilPosted();
		FakeEventSource.instances[0].frame('cold-reply', {
			requestId: postedRequestId(),
			sessionId: 's1',
			load: null,
			failure: { kind: 'host-refused', code: 'session/frozen', message: 'DSH RPC session/frozen: frostbitten' }
		});
		expect(await pending).toEqual({
			kind: 'host-refused',
			code: 'session/frozen',
			message: 'DSH RPC session/frozen: frostbitten'
		});
	});
});

describe('fetchColdOverHttp — the twin classifies the code it already has (ADR-0145 D4, 2.2-T)', () => {
	it('route !ok answers wire-lost (and never touches the /history leg)', async () => {
		const calls: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
			calls.push(String(input));
			if (String(input).includes('/events?full=1')) {
				return { ok: false, status: 503, json: async () => ({}) } as Response;
			}
			throw new Error('history must not be touched');
		}));
		expect(await fetchColdOverHttp('s1')).toEqual({
			kind: 'wire-lost',
			message: "the cold twin's /events route answered HTTP 503"
		});
		expect(calls).toHaveLength(1);
	});

	it('body ok:false with session/not-found answers session-unknown (the ONLY reaped kind)', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ ok: false, error: { code: 'session/not-found', message: 'no such session' } })
		}) as Response));
		expect(await fetchColdOverHttp('s1')).toEqual({ kind: 'session-unknown', message: 'no such session' });
	});

	it('body ok:false with any other code answers host-refused carrying the code', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ ok: false, error: { code: 'session/frozen', message: 'frostbitten' } })
		}) as Response));
		expect(await fetchColdOverHttp('s1')).toEqual({
			kind: 'host-refused',
			code: 'session/frozen',
			message: 'frostbitten'
		});
	});

	it('body ok:false with NO error shape answers tail-failed', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ ok: false })
		}) as Response));
		expect(await fetchColdOverHttp('s1')).toEqual({
			kind: 'tail-failed',
			message: 'the cold twin answered ok:false with no error shape (HTTP 200)'
		});
	});

	it('fallback: with NO EventSource the platform guard keeps the HTTP dual fetch (happy path intact)', async () => {
		vi.unstubAllGlobals(); // happy-dom carries no EventSource
		const calls: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
			calls.push(String(input));
			if (String(input).includes('/events?full=1')) {
				return { ok: true, status: 200, json: async () => ({ ok: true, entries: [{ seq: 7 }], lastSeq: 7, running: true }) } as Response;
			}
			return { ok: true, status: 200, json: async () => ({ ok: true, entries: [], hasMore: false }) } as Response;
		}));
		const cold = (await fetchColdFromWire('s1')) as unknown as ColdShape;
		expect(calls[0]).toContain('/events?full=1');
		expect(calls[1]).toContain('/history?beforeSeq=8');
		expect(cold.lastSeq).toBe(7);
		expect(FakeEventSource.instances).toHaveLength(0); // no wire round trip happened
	});
});
