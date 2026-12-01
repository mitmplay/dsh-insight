/**
 * Wave 1 unit tests for the multiplexed hub endpoint
 * /api/terminal/stream (ADR-0053) over a MOCKED registry — the real
 * TerminalSession is PTY-bound and is NEVER instantiated in tests
 * (probe-corrected fact, karpathy-context 1.8).
 *
 * Pins the ACs this endpoint owns:
 * - AC5: a dead id emits a per-session error frame and the hub survives;
 * - AC7: client cancel drops ALL per-session listeners (crash RCA
 *   2026-09-24 — no listener may survive into a dead controller);
 * - tagging: every frame carries its sessionId (no cross-delivery shape);
 * - resume: the per-id resume offset is honored on the tail read;
 * - the per-session endpoint stays untouched (D6) — nothing here imports it.
 *
 * Wave 2 (appended): the CLIENT hub service suite — refcount, debounce,
 * resume map, dispatch isolation, the ONE hub ladder (FakeEventSource).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { peekMock, eventsMock, readFromMock, exitOutcomeMock, listMock, onBornMock } = vi.hoisted(() => ({
	peekMock: vi.fn(),
	eventsMock: vi.fn(),
	readFromMock: vi.fn(),
	exitOutcomeMock: vi.fn(),
	listMock: vi.fn(),
	// variadic signature so mock.calls[0][0] is a typed listener arg, not `never`/`undefined`
	onBornMock: vi.fn((..._args: unknown[]) => () => undefined)
}));

vi.mock('$lib/server/terminal/registry.js', () => {
	class TerminalRegistryRefusal extends Error {
		code: string;
		constructor(code: string, message: string) {
			super(message);
			this.name = 'TerminalRegistryRefusal';
			this.code = code;
		}
	}
	return {
		TerminalRegistryRefusal,
		terminalRegistry: {
			peek: peekMock,
			events: eventsMock,
			readFrom: readFromMock,
			exitOutcome: exitOutcomeMock,
			list: listMock,
			onSessionBorn: onBornMock
		}
	};
});

import { GET as hubRoute } from '../../src/routes/api/terminal/stream/+server';
import { TerminalRegistryRefusal } from '$lib/server/terminal/registry.js';

type Listener = (event: Record<string, unknown>) => void;

interface FakeSession {
	listener: Listener | null;
	isExited: () => boolean;
}

function fakeSession(): FakeSession & { on: unknown; off: unknown } {
	const s = {
		listener: null as Listener | null,
		isExited: () => false,
		on(_kind: string, fn: Listener) {
			s.listener = fn;
		},
		off(_kind: string, fn: Listener) {
			if (s.listener === fn) s.listener = null;
		}
	};
	return s as unknown as FakeSession & { on: unknown; off: unknown };
}

function url(ids: string[], resume?: Record<string, number>): URL {
	const p = new URLSearchParams();
	p.set('ids', JSON.stringify(ids));
	if (resume) p.set('resume', JSON.stringify(resume));
	return new URL('http://localhost/api/terminal/stream?' + p.toString());
}

/** Scriptable controller handed to start() (extends the REAL ReadableStream). */
interface ScriptableController {
	enqueue: ReturnType<typeof vi.fn>;
	close: ReturnType<typeof vi.fn>;
}
const closeRef: { realClose: () => void } = { realClose: () => undefined };
const controller: ScriptableController = {
	enqueue: vi.fn((_chunk: Uint8Array) => undefined),
	close: vi.fn(() => undefined)
};

beforeEach(() => {
	peekMock.mockReset();
	eventsMock.mockReset();
	readFromMock.mockReset();
	exitOutcomeMock.mockReset();
	listMock.mockReset();
	controller.enqueue.mockReset().mockImplementation(() => undefined);
	controller.close.mockReset().mockImplementation(() => closeRef.realClose());
	class FakeReadableStream extends ReadableStream<Uint8Array> {
		constructor(spec: { start: (c: ScriptableController) => void; cancel: () => void }) {
			super({ start: (c) => spec.start(controller), cancel: spec.cancel });
		}
	}
	vi.stubGlobal('ReadableStream', FakeReadableStream);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function frames(): string[] {
	const dec = new TextDecoder();
	return controller.enqueue.mock.calls.map((c) => dec.decode(c[0] as Uint8Array));
}

describe('terminal stream hub route — mock registry', () => {
	it('empty/invalid ids -> 400 NO_IDS (nothing to multiplex, no stream held)', () => {
		expect((hubRoute({ url: url([]) }) as Response).status).toBe(400);
		const bad = new URL('http://localhost/api/terminal/stream?ids=not-json');
		expect((hubRoute({ url: bad }) as Response).status).toBe(400);
		// non-string entries are FILTERED, not crashed on: [1,"t-1"] -> ["t-1"] streams
		peekMock.mockReturnValue({ id: 'x', exited: false });
		eventsMock.mockReturnValue(fakeSession());
		readFromMock.mockReturnValue({ text: '', nextOffset: 0, lossy: false });
		const mixed = new URL('http://localhost/api/terminal/stream?ids=' + encodeURIComponent('[1,"t-1"]'));
		expect((hubRoute({ url: mixed }) as Response).status).toBe(200);
		expect(readFromMock).toHaveBeenCalledWith('t-1', 0);
	});

	it('N ids -> tail frame per id, each tagged with its sessionId (no cross-delivery shape)', () => {
		peekMock.mockReturnValue({ id: 'x', exited: false });
		const s1 = fakeSession();
		const s2 = fakeSession();
		eventsMock.mockImplementation((id: string) => (id === 't-1' ? s1 : s2));
		readFromMock.mockImplementation((id: string, from: number) => ({ text: id + ':' + from, nextOffset: from + 4, lossy: false }));

		const res = hubRoute({ url: url(['t-1', 't-2']) }) as Response;
		expect(res).toBeInstanceOf(Response);
		const all = frames().join('');
		expect(all).toContain('"sessionId":"t-1"');
		expect(all).toContain('"sessionId":"t-2"');
		// each tail was read from offset 0 with its OWN id
		expect(readFromMock).toHaveBeenCalledWith('t-1', 0);
		expect(readFromMock).toHaveBeenCalledWith('t-2', 0);
		// one listener per id attached
		expect(s1.listener).not.toBeNull();
		expect(s2.listener).not.toBeNull();
	});

	it('resume offsets ride the tail read per id (AC4 shape)', () => {
		peekMock.mockReturnValue({ id: 'x', exited: false });
		const s = fakeSession();
		eventsMock.mockReturnValue(s);
		readFromMock.mockReturnValue({ text: 'tail', nextOffset: 99, lossy: false });

		hubRoute({ url: url(['t-1', 't-2'], { 't-1': 42 }) }) as Response;
		expect(readFromMock).toHaveBeenCalledWith('t-1', 42);
		expect(readFromMock).toHaveBeenCalledWith('t-2', 0);
	});

	it('live output events are forwarded tagged by sessionId (dispatch key on the wire)', () => {
		peekMock.mockReturnValue({ id: 'x', exited: false });
		const s1 = fakeSession();
		const s2 = fakeSession();
		eventsMock.mockImplementation((id: string) => (id === 't-1' ? s1 : s2));
		readFromMock.mockReturnValue({ text: '', nextOffset: 0, lossy: false });

		hubRoute({ url: url(['t-1', 't-2']) }) as Response;
		controller.enqueue.mockClear();

		s1.listener!({ type: 'output', bytes: 'from-one', nextOffset: 7 });
		s2.listener!({ type: 'settled', reason: 'stdin_read' });
		const all = frames().join('');
		expect(all).toContain('event: output');
		expect(all).toContain('"sessionId":"t-1","text":"from-one","nextOffset":7');
		expect(all).toContain('"sessionId":"t-2","reason":"stdin_read"');
		// t-1's event never landed under t-2's tag
		expect(all.match(/"sessionId":"t-2"[^}]*from-one/g)).toBeNull();
	});

	it('AC5: a dead id emits ONE per-session error frame and the hub keeps serving the live id', () => {
		peekMock.mockImplementation((id: string) => {
			if (id === 'dead') throw new TerminalRegistryRefusal('NO_SESSION', 'gone');
			return { id, exited: false };
		});
		const live = fakeSession();
		eventsMock.mockImplementation((id: string) => (id === 'live' ? live : undefined));
		readFromMock.mockReturnValue({ text: 'tail', nextOffset: 3, lossy: false });

		const res = hubRoute({ url: url(['dead', 'live']) }) as Response;
		expect(res).toBeInstanceOf(Response);
		const all = frames().join('');
		expect(all).toContain('"sessionId":"dead","error":"NO_SESSION"');
		// the live id still got its tail and its listener
		expect(all).toContain('"sessionId":"live"');
		expect(live.listener).not.toBeNull();
	});

	it('AC7: client cancel drops ALL per-session listeners', async () => {
		peekMock.mockReturnValue({ id: 'x', exited: false });
		const s1 = fakeSession();
		const s2 = fakeSession();
		eventsMock.mockImplementation((id: string) => (id === 't-1' ? s1 : s2));
		readFromMock.mockReturnValue({ text: '', nextOffset: 0, lossy: false });

		const res = hubRoute({ url: url(['t-1', 't-2']) }) as Response;
		expect(s1.listener).not.toBeNull();
		expect(s2.listener).not.toBeNull();

		await res.body!.cancel();
		expect(s1.listener).toBeNull();
		expect(s2.listener).toBeNull();
	});

	it('session closed frame: ONLY that id detaches; other listeners survive (AC5 survival shape)', () => {
		peekMock.mockReturnValue({ id: 'x', exited: false });
		const s1 = fakeSession();
		const s2 = fakeSession();
		eventsMock.mockImplementation((id: string) => (id === 't-1' ? s1 : s2));
		readFromMock.mockReturnValue({ text: '', nextOffset: 0, lossy: false });

		hubRoute({ url: url(['t-1', 't-2']) }) as Response;
		s1.listener!({ type: 'closed', quiescent: true });
		expect(s1.listener).toBeNull();
		expect(s2.listener).not.toBeNull();
		// closed frame went out tagged
		expect(frames().join('')).toContain('"sessionId":"t-1","quiescent":true');
	});

	it('enqueue throws mid-stream (cancel race): later events are swallowed, no server crash', () => {
		peekMock.mockReturnValue({ id: 'x', exited: false });
		const s = fakeSession();
		eventsMock.mockReturnValue(s);
		readFromMock.mockReturnValue({ text: '', nextOffset: 0, lossy: false });
		controller.enqueue.mockImplementation(() => {
			throw new Error('dead controller (simulated cancel race)');
		});

		const res = hubRoute({ url: url(['t-1']) }) as Response;
		expect(res).toBeInstanceOf(Response);
		expect(() => {
			s.listener!({ type: 'output', bytes: 'x', nextOffset: 1 });
			s.listener!({ type: 'closed', quiescent: true });
		}).not.toThrow();
	});

	it('vanishing session between peek and subscribe: error frame for that id, other ids keep listeners', () => {
		peekMock.mockReturnValue({ id: 'x', exited: true });
		const vanishing = fakeSession();
		vanishing.isExited = () => true;
		const healthy = fakeSession();
		eventsMock.mockImplementation((id: string) => (id === 'gone' ? vanishing : healthy));
		readFromMock.mockReturnValue({ text: '', nextOffset: 0, lossy: false });
		exitOutcomeMock.mockReturnValue('normal');
		listMock.mockReturnValue([{ id: 'other' }]);

		hubRoute({ url: url(['gone', 'here']) }) as Response;
		const all = frames().join('');
		expect(all).toContain('"sessionId":"gone","error":"NO_SESSION"');
		expect(vanishing.listener).toBeNull();
		expect(healthy.listener).not.toBeNull();
	});

	it('a peek throwing a non-refusal error rethrows (real registry bug, not a dead session)', () => {
		peekMock.mockImplementation(() => {
			throw new TypeError('registry blew up');
		});
		expect(() => hubRoute({ url: url(['t-1']) })).toThrow(TypeError);
	});

	describe('session-born route arm (ADR 2026-11-24 D1)', () => {
		function bornUrl(emptyIds: boolean): URL {
			const p = new URLSearchParams();
			p.set('ids', JSON.stringify(emptyIds ? [] : ['t-1']));
			p.set('born', '1');
			return new URL('http://localhost/api/terminal/stream?' + p.toString());
		}

		it('empty ids WITH born=1 is a legal stream (the desk with zero rows)', () => {
			onBornMock.mockClear();
			const res = hubRoute({ url: bornUrl(true) }) as Response;
			expect(res).toBeInstanceOf(Response);
			expect(res.status).toBe(200);
			expect(onBornMock).toHaveBeenCalledTimes(1);
		});

		it('a registry birth is fanned as an SSE session-born frame, token-free', () => {
			hubRoute({ url: bornUrl(true) }) as Response;
			const bornListener = onBornMock.mock.calls[0][0] as unknown as (e: Record<string, unknown>) => void;
			bornListener({ sessionId: 't-9', deskIntent: 'new-tab', baton: { holder: 'operator', holderId: null, since: 5 } });
			const all = frames().join('');
			expect(all).toContain('event: session-born');
			expect(all).toContain('"sessionId":"t-9","deskIntent":"new-tab"');
			expect(all).not.toContain('"token"');
		});

		it('empty ids WITHOUT born=1 still answers 400 NO_IDS (pin unchanged)', () => {
			onBornMock.mockClear();
			expect((hubRoute({ url: url([]) }) as Response).status).toBe(400);
			expect(onBornMock).not.toHaveBeenCalled();
		});
	});
});

/* ============================================================
 * Wave 2 — the CLIENT hub service (stream-hub.svelte.ts)
 * REWRITTEN for ADR-0088 D1: the terminal channel rides THE page floor
 * wire — the fake EventSource count stays pinned at ONE LIVE connection
 * regardless of rows/desks; the module owns the payload (ids/resume/born)
 * and its debounced swap; the ladder is the floor hub's. The behavioral
 * pins carry over: dispatch isolation, resume authority from painted
 * offsets, row-side dedupe, born fanout, BC-7 teardown.
 * ============================================================ */

import { subscribeTerminalStream, subscribeSessionBorn, resetStreamHubForTests } from '../../src/lib/services/terminal/stream-hub.svelte';

/** The scriptable EventSource the FLOOR hub opens (unnamed data lines). */
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	closed = false;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	close(): void {
		this.closed = true;
	}
	/** Fire ONE floor wire frame on the given channel. */
	frame(channel: string, data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel, data }) } as unknown as MessageEvent<string>);
	}
	fireError(): void {
		this.onerror?.({});
	}
}

/** The terminal payload the CURRENT live connection carries. */
function livePayload(): { ids: string[]; resume?: Record<string, number>; born?: boolean } {
	const es = FakeEventSource.instances[FakeEventSource.instances.length - 1];
	const marker = 'subs=';
	const at = es.url.indexOf(marker);
	const subs = JSON.parse(decodeURIComponent(es.url.slice(at + marker.length))) as Array<{ channel: string; payload?: unknown }>;
	return subs.find((s) => s.channel === 'terminal')?.payload as { ids: string[]; resume?: Record<string, number>; born?: boolean };
}

function tick(ms = 0): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function liveCount(): number {
	return FakeEventSource.instances.filter((i) => !i.closed).length;
}

describe('terminal stream hub service — one floor wire attach (ADR-0088 D1, 2.3-T)', () => {
	beforeEach(() => {
		FakeEventSource.instances = [];
		vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);
		resetStreamHubForTests();
	});

	afterEach(() => {
		resetStreamHubForTests();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('AC1 shape: the first row attaches with its id; a burst of rows settles into ONE live connection', async () => {
		const off1 = subscribeTerminalStream('t-1', 0, { onFrame: () => undefined });
		expect(FakeEventSource.instances).toHaveLength(1);
		expect(livePayload()).toMatchObject({ ids: ['t-1'] });
		subscribeTerminalStream('t-2', 0, { onFrame: () => undefined });
		await tick(1); // the debounced swap settles
		await tick(301);
		expect(liveCount()).toBe(1); // THE pin: one LIVE connection however many rows
		expect(livePayload()).toMatchObject({ ids: ['t-1', 't-2'] });
		off1();
	});

	it('AC3: frames dispatch ONLY to the subscriber owning the sessionId', async () => {
		const seen1: string[] = [];
		const seen2: string[] = [];
		subscribeTerminalStream('t-1', 0, { onFrame: (k, d) => seen1.push(k + ':' + String(d.text ?? d.reason ?? '')) });
		subscribeTerminalStream('t-2', 0, { onFrame: (k, d) => seen2.push(k + ':' + String(d.text ?? d.reason ?? '')) });
		await tick(301);
		const es = FakeEventSource.instances[FakeEventSource.instances.length - 1];
		es.frame('terminal', { event: 'output', sessionId: 't-1', text: 'one', nextOffset: 5 });
		es.frame('terminal', { event: 'output', sessionId: 't-2', text: 'two', nextOffset: 7 });
		es.frame('terminal', { event: 'settled', sessionId: 't-2', reason: 'stdin_read' });
		expect(seen1).toEqual(['output:one']);
		expect(seen2).toEqual(['output:two', 'settled:stdin_read']);
	});

	it('row-side dedupe: a frame at/below the painted offset is NOT painted twice (re-open window pin)', () => {
		const texts: string[] = [];
		subscribeTerminalStream('t-1', 0, {
			onFrame: (k, d) => {
				if (k === 'output') texts.push(String(d.text));
			}
		});
		const es = FakeEventSource.instances[0];
		es.frame('terminal', { event: 'output', sessionId: 't-1', text: 'fresh', nextOffset: 10 });
		es.frame('terminal', { event: 'output', sessionId: 't-1', text: 'stale', nextOffset: 10 });
		es.frame('terminal', { event: 'output', sessionId: 't-1', text: 'older', nextOffset: 4 });
		expect(texts).toEqual(['fresh']);
	});

	it('AC4: a payload swap carries the ROWS painted offsets in the resume map', async () => {
		const off1 = subscribeTerminalStream('t-1', 0, { onFrame: () => undefined });
		subscribeTerminalStream('t-2', 42, { onFrame: () => undefined });
		await tick(301);
		FakeEventSource.instances[FakeEventSource.instances.length - 1].frame('terminal', { event: 'output', sessionId: 't-1', text: 'x', nextOffset: 100 });
		const off3 = subscribeTerminalStream('t-3', 0, { onFrame: () => undefined });
		await tick(301);
		expect(livePayload()?.resume).toEqual({ 't-1': 100, 't-2': 42, 't-3': 0 });
		off1();
		off3();
	});

	it('BC-7: the LAST unsubscribe releases the attach; a floor error after teardown never resurrects', async () => {
		vi.useFakeTimers();
		const off1 = subscribeTerminalStream('t-1', 0, { onFrame: () => undefined });
		const off2 = subscribeTerminalStream('t-2', 0, { onFrame: () => undefined });
		await vi.advanceTimersByTimeAsync(301);
		off1();
		await vi.advanceTimersByTimeAsync(301);
		expect(liveCount()).toBe(1); // the set shrank, the wire lives
		const live = FakeEventSource.instances[FakeEventSource.instances.length - 1];
		off2();
		expect(live.closed).toBe(true);
		expect(liveCount()).toBe(0);
		// a floor error after teardown must NOT resurrect the attach
		live.fireError();
		await vi.advanceTimersByTimeAsync(8000);
		expect(liveCount()).toBe(0);
	});

	it('two desks (refcount 2) on one row: the attach survives one desk leaving, releases at zero', () => {
		const deskA = subscribeTerminalStream('t-1', 0, { onFrame: () => undefined });
		const deskB = subscribeTerminalStream('t-1', 0, { onFrame: () => undefined });
		expect(FakeEventSource.instances).toHaveLength(1); // same payload — no swap
		deskA();
		expect(FakeEventSource.instances[0].closed).toBe(false); // still one subscriber
		deskB();
		expect(FakeEventSource.instances[0].closed).toBe(true); // BC-7 at 0
	});

	it('born fanout: a session-born frame reaches the listener, never the rows; torn frames drop', async () => {
		const seen: unknown[] = [];
		const rowFrames: string[] = [];
		subscribeSessionBorn((f) => seen.push(f));
		subscribeTerminalStream('t-1', 0, { onFrame: (k, d) => rowFrames.push(k + ':' + String(d.sessionId)) });
		await tick(301);
		expect(livePayload()?.born).toBe(true);
		const es = FakeEventSource.instances[FakeEventSource.instances.length - 1];
		es.frame('terminal', { event: 'session-born', sessionId: 't-9', deskIntent: 'split-down', baton: { holder: 'automation', holderId: 'lead', since: 1 } });
		expect(seen).toEqual([{ sessionId: 't-9', deskIntent: 'split-down', baton: { holder: 'automation', holderId: 'lead', since: 1 } }]);
		expect(rowFrames).toEqual([]);
		es.onmessage?.({ data: 'not-json{' } as unknown as MessageEvent<string>);
		expect(seen).toHaveLength(1);
	});

	it('torn/untagged frames are dropped, never dispatched (AC3 guard)', () => {
		const seen: unknown[] = [];
		subscribeTerminalStream('t-1', 0, { onFrame: (k, d) => seen.push([k, d]) });
		const es = FakeEventSource.instances[0];
		es.frame('terminal', { event: 'output', text: 'no-owner' }); // no sessionId
		es.frame('terminal', { sessionId: 't-1' }); // no event kind
		expect(seen).toEqual([]);
	});

	it('rapid join/leave bursts settle into ONE debounced payload swap (risk register pin)', async () => {
		const offs: Array<() => void> = [];
		offs.push(subscribeTerminalStream('t-1', 0, { onFrame: () => undefined }));
		for (const id of ['t-2', 't-3']) offs.push(subscribeTerminalStream(id, 0, { onFrame: () => undefined }));
		offs[2](); // t-3 leaves before the debounce fires
		offs.pop();
		await tick(301);
		expect(liveCount()).toBe(1);
		expect(livePayload()?.ids).toEqual(['t-1', 't-2']);
		// a leaving id that was the LAST subscriber still releases
		const solo = subscribeTerminalStream('t-9', 0, { onFrame: () => undefined });
		await tick(301);
		expect(livePayload()?.ids).toContain('t-9');
		solo();
		await tick(301);
		expect(livePayload()?.ids).not.toContain('t-9');
	});

	describe('session-born lifecycle (ADR 2026-11-29 The Desk That Opens Itself, on the floor wire)', () => {
		it('AC1 (D1/D2): a born listener with ZERO rows attaches births-only (ids=[] + born)', async () => {
			const seen: unknown[] = [];
			const offA = subscribeSessionBorn((f) => seen.push(f));
			expect(FakeEventSource.instances).toHaveLength(1);
			expect(livePayload()).toMatchObject({ ids: [], born: true });
			const offB = subscribeSessionBorn(() => undefined);
			await tick(301);
			expect(liveCount()).toBe(1); // the same attach serves both listeners
			FakeEventSource.instances[0].frame('terminal', { event: 'session-born', sessionId: 't-7', deskIntent: 'new-tab' });
			expect(seen).toEqual([{ sessionId: 't-7', deskIntent: 'new-tab' }]);
			offA();
			expect(FakeEventSource.instances[0].closed).toBe(false); // B still listens
			offB();
			expect(FakeEventSource.instances[0].closed).toBe(true);
		});

		it('AC2 (D2): the last ROW leaving keeps the births-only attach for a listener', async () => {
			const offBorn = subscribeSessionBorn(() => undefined);
			const offRow = subscribeTerminalStream('t-1', 0, { onFrame: () => undefined });
			await tick(301);
			expect(livePayload()).toMatchObject({ ids: ['t-1'], born: true });
			offRow();
			await tick(301);
			expect(liveCount()).toBe(1);
			expect(livePayload()).toMatchObject({ ids: [], born: true });
			offBorn();
			expect(liveCount()).toBe(0);
		});

		it('the last listener leaving while rows remain swaps to a born-less payload', async () => {
			const offBorn = subscribeSessionBorn(() => undefined);
			const offRow = subscribeTerminalStream('t-1', 0, { onFrame: () => undefined });
			await tick(301);
			offBorn();
			await tick(301);
			expect(liveCount()).toBe(1);
			expect(livePayload()).toMatchObject({ ids: ['t-1'], born: false });
			offRow();
		});
	});
});