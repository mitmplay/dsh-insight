/**
 * /api/glass/stream/+server.ts — route arm mop (coverage-raise 2026-12-26).
 * tests/unit/glass-wire.test.ts pins the WIRE through the real
 * openGlassSubscriptions (two glasses, resume, death, re-bind) and only
 * touches the route once. THIS file pins the route's OWN arms over a
 * hoisted-holder openGlassSubscriptions seam (captures push, returns a
 * teardown spy) with the real parseFloorSubs and the real SSE_HEADERS:
 *  - L12 `?? null`: a request with NO subs query still opens (empty list);
 *  - L20 closed arm: push after cancel is a no-op (no re-teardown);
 *  - L21-26 try/catch: a throw inside the enqueue expression closes the
 *    stream and releases subscribers exactly once; later pushes do nothing;
 *  - L29: request.signal abort invokes the teardown;
 *  - L31-34 cancel(): body cancel closes and invokes the teardown;
 *  - L22 framing: a live frame arrives as exactly `data: <JSON>\n\n`.
 *
 * The hub's server imports are mocked inert (glass-wire.test.ts idiom) so
 * the real SSE_HEADERS can be spread from importOriginal without booting
 * the browser / terminal registries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Frame = { channel: string; data: unknown };
type Push = (frame: Frame) => void;

const holder = vi.hoisted(() => ({
	BrowserRegistryRefusal: class extends Error {
		code: string;
		constructor(code: string) {
			super(code);
			this.code = code;
		}
	},
	opens: [] as Array<{ subs: readonly unknown[]; push: Push }>,
	teardown: null as unknown
	// the teardown handed back per test; call-time delegation so a test
	// can swap the implementation (throwing, counting) per case
}));

vi.mock('$lib/server/browser/registry.js', () => ({
	BrowserRegistryRefusal: holder.BrowserRegistryRefusal,
	browserRegistry: new Proxy({}, { get: (_t, prop: string) => () => { throw new Error('browser registry must not be touched: ' + prop); } })
}));
vi.mock('$lib/server/terminal/registry.js', () => ({
	TerminalRegistryRefusal: class extends Error {},
	terminalRegistry: new Proxy({}, { get: (_t, prop: string) => () => { throw new Error('terminal registry must not be touched: ' + prop); } })
}));
vi.mock('$lib/server/dsh-connection.js', () => ({ getDshConnection: () => ({ relay: {} }) }));
vi.mock('$lib/server/git-watch.js', () => ({ acquireWatch: () => ({ release: async () => undefined }), getGeneration: () => 0, onGeneration: () => () => undefined }));
vi.mock('$lib/server/git-probe.js', () => ({ gitGateEnabled: async () => false, isInsideRoot: async () => true }));

// ONLY openGlassSubscriptions is swapped; SSE_HEADERS stays the real export
// (importOriginal) so the header assertions pin the route's pass-through.
vi.mock('$lib/services/floor/glass-wire.server.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/services/floor/glass-wire.server.js')>()),
	openGlassSubscriptions: (subs: readonly unknown[], push: Push) => {
		holder.opens.push({ subs, push });
		return holder.teardown as () => void;
	}
}));

import { GET } from '../../src/routes/api/glass/stream/+server.ts';

const decoder = new TextDecoder();

beforeEach(() => {
	holder.opens = [];
	holder.teardown = vi.fn();
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** GET the route with a real Request (live signal) and return the seam handles. */
function open(query = '') {
	const ac = new AbortController();
	const url = new URL('http://floor.test/api/glass/stream' + query);
	const res = GET({ url, request: new Request(url, { signal: ac.signal }) });
	expect(holder.opens).toHaveLength(1);
	return { res, ac, push: holder.opens[0]!.push, teardown: holder.teardown as ReturnType<typeof vi.fn> };
}

describe('glass stream route — arms', () => {
	it('NO subs query (the ?? null arm) → 200, SSE headers, opened once with an empty list', () => {
		const { res } = open();
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('text/event-stream');
		expect(res.headers.get('cache-control')).toBe('no-store');
		expect(res.headers.get('content-encoding')).toBe('identity');
		expect(holder.opens[0]!.subs).toEqual([]);
	});

	it('a subs query is parsed by the real parseFloorSubs before it reaches the wire', () => {
		const subs = [{ channel: 'glass', payload: { glassId: 'g1', fromSeq: 3 } }];
		open('?subs=' + encodeURIComponent(JSON.stringify(subs)));
		expect(holder.opens[0]!.subs).toEqual([{ channel: 'glass', payload: { glassId: 'g1', fromSeq: 3 } }]);
	});

	it('while open, a pushed frame arrives on the body as exactly `data: <JSON>\n\n`', async () => {
		const { res, push, teardown } = open();
		const reader = res.body!.getReader();
		push({ channel: 'glass', data: { glassId: 'g1', event: 'frame', seq: 1 } });
		const chunk = await reader.read();
		expect(chunk.done).toBe(false);
		const text = decoder.decode(chunk.value);
		expect(text).toBe('data: ' + JSON.stringify({ channel: 'glass', data: { glassId: 'g1', event: 'frame', seq: 1 } }) + '\n\n');
		expect(teardown).not.toHaveBeenCalled();
		await reader.cancel();
		expect(teardown).toHaveBeenCalledTimes(1);
	});

	it('body cancel() closes the stream and invokes the teardown; a later push is a no-op', async () => {
		const { res, push, teardown } = open();
		await res.body!.cancel();
		expect(teardown).toHaveBeenCalledTimes(1);
		push({ channel: 'glass', data: { seq: 2 } }); // L20 closed arm — nothing enqueued, no re-teardown
		push({ channel: 'glass', data: { seq: 3 } });
		expect(teardown).toHaveBeenCalledTimes(1);
		expect(res.body!.locked).toBe(false);
	});

	it('a throw inside the enqueue expression (circular frame) closes + releases exactly once; later pushes do nothing', async () => {
		const { res, push, teardown } = open();
		const reader = res.body!.getReader();
		const circular: Frame = { channel: 'glass', data: { self: null as unknown } };
		(circular.data as { self: unknown }).self = circular.data;
		expect(() => push(circular)).not.toThrow();
		expect(teardown).toHaveBeenCalledTimes(1); // L24-25: closed = true, teardown()
		push({ channel: 'glass', data: { seq: 9 } });
		expect(teardown).toHaveBeenCalledTimes(1);
		// NOTE: the catch never closes the controller, so the body stays open —
		// a read() here would hang forever (reported as a product smell, not fixed).
		// Nothing is enqueued: the stream is merely released.
		reader.releaseLock();
	});

	it('request.signal abort invokes the teardown returned by openGlassSubscriptions', () => {
		const { ac, push, teardown } = open();
		expect(teardown).not.toHaveBeenCalled();
		ac.abort();
		expect(teardown).toHaveBeenCalledTimes(1);
		push({ channel: 'glass', data: { seq: 1 } }); // still open per state — enqueues, no teardown
		expect(teardown).toHaveBeenCalledTimes(1);
	});
});
