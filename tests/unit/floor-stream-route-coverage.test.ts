/**
 * /api/floor/stream — the ROUTE layer (ADR-0088 D1): the SSE Response, its
 * headers, the cancel/abort arms, and the cold-request POST. The hub's own
 * logic is pinned by floor-stream-server.test.ts (which imports the hub
 * directly — the route file itself was never executed before this test).
 *
 * Real +server.ts + real hub; the registries behind the hub are mocked with
 * the holder idiom of floor-stream-server.test.ts; the cold tail is a
 * controllable mock so the POST arms (ok / dead-card) are both reachable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const holder = vi.hoisted(() => ({
	birthListeners: new Set<(birth: unknown) => void>(),
	cold: {
		tail: null as unknown,
		throwOnBuild: false,
		builds: [] as string[]
	}
}));

vi.mock('$lib/server/browser/registry.js', () => ({
	browserRegistry: {
		onBirth: (cb: (birth: unknown) => void) => {
			holder.birthListeners.add(cb);
			return () => holder.birthListeners.delete(cb);
		}
	}
}));

vi.mock('$lib/server/terminal/registry.js', () => ({
	TerminalRegistryRefusal: class extends Error {
		code: string;
		constructor(code: string) {
			super(code);
			this.code = code;
		}
	},
	terminalRegistry: new Proxy({}, {
		get: (_t, prop: string) => () => {
			throw new Error('terminal registry must not be touched by this test: ' + prop);
		}
	})
}));

vi.mock('$lib/server/dsh-connection.js', () => ({
	getDshConnection: () => ({ relay: { onJobRoster: () => () => {}, subscribeJobFollow: () => () => {} } })
}));

vi.mock('$lib/server/dsh-cold-tail.js', () => ({
	buildColdTail: async (sessionId: string) => {
		holder.cold.builds.push(sessionId);
		if (holder.cold.throwOnBuild) throw new Error('GONE');
		return holder.cold.tail;
	},
	probeColdHasMore: async () => false
}));

import { GET, POST } from '../../src/routes/api/floor/stream/+server.ts';
import { openFloorSubscriptions } from '../../src/lib/services/floor/stream-hub.server.js';

function ctx(subs?: unknown, request?: Request): { url: URL; request?: Request } {
	const url = new URL('http://floor.test/api/floor/stream');
	if (subs !== undefined) url.searchParams.set('subs', typeof subs === 'string' ? subs : JSON.stringify(subs));
	return request ? { url, request } : { url };
}

/** Decode the raw SSE text the route enqueued so far. */
async function readAll(res: Response): Promise<string> {
	const text = await res.text();
	return text;
}

function frames(text: string): Array<{ channel: string; data: unknown }> {
	return text
		.split('\n\n')
		.filter((c) => c.startsWith('data: '))
		.map((c) => JSON.parse(c.slice(6)));
}

function makeTail() {
	return {
		entries: [{ seq: 1, kind: 'event' }],
		lastSeq: 1,
		running: false,
		pendingAnswers: [],
		settledAnswers: [],
		permission: null,
		imageLimits: null,
		knobEvents: [],
		deliverables: []
	};
}

beforeEach(() => {
	holder.birthListeners.clear();
	holder.cold.tail = makeTail();
	holder.cold.throwOnBuild = false;
	holder.cold.builds = [];
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('GET /api/floor/stream — the SSE response and its arms', () => {
	it('answers a text/event-stream with the identity content-encoding the EventSource needs', async () => {
		const res = GET(ctx([{ channel: 'glass-born' }]));
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('text/event-stream');
		expect(res.headers.get('content-encoding')).toBe('identity');
		expect(res.headers.get('cache-control')).toBe('no-store');
		expect(res.headers.get('x-accel-buffering')).toBe('no');
		await res.body!.cancel();
	});

	it('writes one ack frame per accepted sub as "data: <json>" on the wire, and a birth afterwards', async () => {
		const res = GET(ctx([{ channel: 'glass-born' }, { channel: 'wtf' }]));
		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		// ack + the __floor__ error for the unknown channel arrive first
		let text = '';
		while (frames(text).length < 2) text += decoder.decode((await reader.read()).value, { stream: true });
		expect(frames(text)[0]).toEqual({ channel: 'glass-born', data: { ack: true } });
		expect(frames(text)[1]).toEqual({ channel: '__floor__', data: { error: 'unknown-channel', channel: 'wtf' } });
		// a registry birth is forwarded as a tagged frame
		expect(holder.birthListeners.size).toBe(1);
		for (const cb of [...holder.birthListeners]) cb({ id: 'g1', headless: true });
		let more = '';
		while (frames(more).length < 1) more += decoder.decode((await reader.read()).value, { stream: true });
		expect(frames(more)[0]).toEqual({ channel: 'glass-born', data: { id: 'g1', headless: true } });
		await reader.cancel();
	});

	it('malformed or absent subs is a legal, EMPTY stream that attaches nothing', async () => {
		for (const subs of [undefined, 'not json', JSON.stringify(['nope'])]) {
			const res = GET(ctx(subs));
			expect(res.status).toBe(200);
			await res.body!.cancel();
		}
		expect(holder.birthListeners.size).toBe(0);
	});

	it('cancel drops every channel attach — a later birth is never enqueued', async () => {
		const res = GET(ctx([{ channel: 'glass-born' }]));
		const birth = [...holder.birthListeners][0];
		expect(birth).toBeTypeOf('function');
		await res.body!.cancel();
		expect(holder.birthListeners.size).toBe(0);
		// the captured callback is now inert: no throw, no enqueue into a dead controller
		expect(() => birth({ id: 'late', headless: false })).not.toThrow();
	});

	it('a dead controller (enqueue throws) behaves like cancel: the attach is released', async () => {
		const res = GET(ctx([{ channel: 'glass-born' }]));
		const reader = res.body!.getReader();
		await reader.read(); // the ack — controller alive
		// fault injection: the client went away between our closed-flag and the enqueue
		vi.spyOn(ReadableStreamDefaultController.prototype, 'enqueue').mockImplementationOnce(() => {
			throw new TypeError('Invalid state: Controller is already closed');
		});
		for (const cb of [...holder.birthListeners]) cb({ id: 'g-dead', headless: false });
		expect(holder.birthListeners.size).toBe(0);
		await reader.cancel();
	});

	it('the request abort releases the attach AND closes the body cleanly', async () => {
		const ctrl = new AbortController();
		// a request whose signal is the controller's: the route listens for 'abort'
		const abortable = new Request('http://floor.test/api/floor/stream', { signal: ctrl.signal });
		const res = GET(ctx([{ channel: 'glass-born' }], abortable));
		const reader = res.body!.getReader();
		await reader.read(); // ack
		ctrl.abort();
		expect(holder.birthListeners.size).toBe(0);
		const last = await reader.read();
		expect(last.done).toBe(true);
	});

	it('abort after the reader already cancelled is harmless (the close() guard)', async () => {
		const ctrl = new AbortController();
		const abortable = new Request('http://floor.test/api/floor/stream', { signal: ctrl.signal });
		const res = GET(ctx([{ channel: 'glass-born' }], abortable));
		await res.body!.cancel();
		expect(() => ctrl.abort()).not.toThrow();
		expect(holder.birthListeners.size).toBe(0);
	});
});

describe('POST /api/floor/stream — the cold request (ADR-0088 D2)', () => {
	it('a non-JSON body answers 400 bad-body before any tail is built', async () => {
		const res = await POST({ request: new Request('http://floor.test/x', { method: 'POST', body: 'not json' }) });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ ok: false, error: { code: 'bad-body', message: 'a JSON body is required' } });
		expect(holder.cold.builds).toEqual([]);
	});

	it('missing / empty / non-string requestId or sessionId answers 400 bad-cold-request', async () => {
		for (const body of [{}, { requestId: 'r1' }, { sessionId: 's1' }, { requestId: '', sessionId: 's1' }, { requestId: 7, sessionId: 's1' }, { requestId: 'r1', sessionId: null }]) {
			const res = await POST({ request: new Request('http://floor.test/x', { method: 'POST', body: JSON.stringify(body) }) });
			expect(res.status).toBe(400);
			expect(await res.json()).toMatchObject({ ok: false, error: { code: 'bad-cold-request' } });
		}
		expect(holder.cold.builds).toEqual([]);
	});

	it('a good request builds the tail once and the reply rides the wire as a cold-reply frame', async () => {
		const got: Array<{ channel: string; data: Record<string, unknown> }> = [];
		const off = openFloorSubscriptions([{ channel: 'cold-reply' }], (f) => got.push(f as (typeof got)[number]));
		const res = await POST({
			request: new Request('http://floor.test/x', { method: 'POST', body: JSON.stringify({ requestId: 'r-1', sessionId: 's-1' }) })
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(holder.cold.builds).toEqual(['s-1']);
		// the subscriber's own ack frame rides the channel first — the reply is the frame carrying a requestId
		const reply = got.find((f) => f.channel === 'cold-reply' && 'requestId' in f.data);
		expect(reply?.data).toMatchObject({ requestId: 'r-1', sessionId: 's-1' });
		expect((reply?.data.load as { lastSeq: number }).lastSeq).toBe(1);
		off();
	});

	it('a failing tail answers load:null on the wire (the dead-card path) and still 200', async () => {
		holder.cold.throwOnBuild = true;
		const got: Array<{ channel: string; data: Record<string, unknown> }> = [];
		const off = openFloorSubscriptions([{ channel: 'cold-reply' }], (f) => got.push(f as (typeof got)[number]));
		const res = await POST({
			request: new Request('http://floor.test/x', { method: 'POST', body: JSON.stringify({ requestId: 'r-2', sessionId: 'ghost' }) })
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(got.find((f) => f.channel === 'cold-reply' && 'requestId' in f.data)?.data).toMatchObject({ requestId: 'r-2', sessionId: 'ghost', load: null });
		off();
	});
});
