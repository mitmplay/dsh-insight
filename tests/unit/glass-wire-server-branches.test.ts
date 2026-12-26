/**
 * glass-wire.server — the BRANCH-MARGIN arms (perFile gate, vitest.config.ts):
 * the arms tests/unit/glass-wire.test.ts leaves uncovered and why it cannot
 * reach them without diluting its own contract:
 *  - L76: the DEFAULT onDrop (`() => undefined`) — the suite always passes one;
 *  - L95: peek throwing a NON-refusal error propagates out of attach (never
 *    swallowed as a __glass__ frame) and leaves no stream open;
 *  - L111: relay() throwing inside bind() — at first attach (no handle yet: no
 *    face, sub still live for the pointer switch / death) and AFTER a face was
 *    bound (closing: keeps the old face subscribed, no re-subscribe);
 *  - L113: an active-pointer change that resolves to the SAME relay is a no-op
 *    (no duplicate latest replay, still one subscriber);
 *  - L142-143: a sub whose channel is not 'glass' answers ONE unknown-channel
 *    __glass__ frame and the loop CONTINUES to the next sub;
 *  - L117 false arm: a face with NO latest frame binds without a replay.
 * Same holder idiom / inert hub-import mocks as tests/unit/glass-wire.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeRelay {
	latest: { seq: number; jpeg: string } | null;
	subs: Set<(f: { seq: number; jpeg: string }) => void>;
}

const reg = vi.hoisted(() => ({
	relays: new Map<string, FakeRelay | Error>(),
	activeCbs: new Map<string, Set<() => void>>(),
	deathCbs: new Map<string, Set<(reason: string) => void>>(),
	opens: new Map<string, number>(),
	closes: new Map<string, number>(),
	// the real registry hands back ONE relay instance per face; the wrapper is
	// cached so `relay === current` (L113) can hold like in production
	wrappers: new Map<FakeRelay, unknown>(),
	peekError: null as Error | null,
	BrowserRegistryRefusal: class extends Error {
		code: string;
		constructor(code: string) {
			super(code);
			this.code = code;
		}
	}
}));

vi.mock('$lib/server/browser/registry.js', () => ({
	BrowserRegistryRefusal: reg.BrowserRegistryRefusal,
	browserRegistry: {
		peek: () => {
			if (reg.peekError) throw reg.peekError;
		},
		noteStreamOpen: (id: string) => reg.opens.set(id, (reg.opens.get(id) ?? 0) + 1),
		noteStreamClose: (id: string) => reg.closes.set(id, (reg.closes.get(id) ?? 0) + 1),
		relay: (id: string) => {
			const r = reg.relays.get(id);
			if (!r) throw new Error('closing / no handle');
			if (r instanceof Error) throw r;
			let w = reg.wrappers.get(r);
			if (!w) {
				w = {
				latestFrame: () => r.latest,
				subscribe: (cb: (f: { seq: number; jpeg: string }) => void) => {
					r.subs.add(cb);
					return () => r.subs.delete(cb);
				}
				};
				reg.wrappers.set(r, w);
			}
			return w;
		},
		onActiveChange: (id: string, cb: () => void) => {
			const set = reg.activeCbs.get(id) ?? new Set<() => void>();
			reg.activeCbs.set(id, set);
			set.add(cb);
			return () => set.delete(cb);
		},
		onDeath: (id: string, cb: (reason: string) => void) => {
			const set = reg.deathCbs.get(id) ?? new Set<(reason: string) => void>();
			reg.deathCbs.set(id, set);
			set.add(cb);
			return () => set.delete(cb);
		}
	}
}));

vi.mock('$lib/server/terminal/registry.js', () => ({
	TerminalRegistryRefusal: class extends Error {},
	terminalRegistry: new Proxy({}, { get: (_t, prop: string) => () => { throw new Error('terminal registry must not be touched: ' + prop); } })
}));
vi.mock('$lib/server/dsh-connection.js', () => ({ getDshConnection: () => ({ relay: {} }) }));
vi.mock('$lib/server/git-watch.js', () => ({ acquireWatch: () => ({ release: async () => undefined }), getGeneration: () => 0, onGeneration: () => () => undefined }));
vi.mock('$lib/server/git-probe.js', () => ({ gitGateEnabled: async () => false, isInsideRoot: async () => true }));

import { openGlassSubscriptions } from '../../src/lib/services/floor/glass-wire.server.js';

type Frame = { channel: string; data: { glassId?: string; event?: string; seq?: number; error?: string; channel?: string; [k: string]: unknown } };

function relay(id: string, latest: { seq: number; jpeg: string } | null = null): FakeRelay {
	const r: FakeRelay = { latest, subs: new Set() };
	reg.relays.set(id, r);
	return r;
}

interface SubLike { channel: string; payload?: unknown }
const sub = (glassId: string, fromSeq = 0): SubLike => ({ channel: 'glass', payload: { glassId, fromSeq } });

function open(subs: SubLike[], onDrop?: (id: string) => void) {
	const frames: Frame[] = [];
	const dropped: string[] = [];
	const off = onDrop ? openGlassSubscriptions(subs, (f) => frames.push(f as Frame), onDrop) : openGlassSubscriptions(subs, (f) => frames.push(f as Frame));
	return { frames, dropped, off };
}

const push = (r: FakeRelay, seq: number): void => {
	for (const cb of [...r.subs]) cb({ seq, jpeg: 'j' + seq });
};

beforeEach(() => {
	reg.relays.clear();
	reg.activeCbs.clear();
	reg.deathCbs.clear();
	reg.opens.clear();
	reg.closes.clear();
	reg.wrappers.clear();
	reg.peekError = null;
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe('glass wire — server branch margin', () => {
	it('L76: onDrop defaults to a no-op — a death without a route callback does not throw', () => {
		const g = relay('g');
		const { frames, off } = open([sub('g')]); // two args only: the default arm
		for (const cb of [...reg.deathCbs.get('g')!]) cb('reaped');
		expect(frames.at(-1)).toMatchObject({ channel: 'glass', data: { event: 'died', glassId: 'g' } });
		expect(reg.closes.get('g')).toBe(1);
		expect(g.subs.size).toBe(0);
		off();
		expect(reg.closes.get('g')).toBe(1); // the slot removed itself: teardown releases nothing twice
	});

	it('L95: a NON-refusal peek error propagates — never masked as a __glass__ refusal frame', () => {
		const g = relay('g');
		reg.peekError = new TypeError('registry exploded');
		const frames: Frame[] = [];
		expect(() => openGlassSubscriptions([sub('g')], (f) => frames.push(f as Frame))).toThrow(TypeError);
		expect(frames).toEqual([]);
		expect(reg.opens.has('g')).toBe(false);
		expect(g.subs.size).toBe(0);
		expect(reg.activeCbs.get('g')).toBeUndefined();
	});

	it('L111 (first bind): no handle yet — no face, sub stays open and follows the pointer switch', () => {
		reg.relays.set('g', new Error('closing')); // peek is fine, relay() has no handle yet
		const { frames, off } = open([sub('g')]);
		expect(frames).toHaveLength(0);
		expect(reg.opens.get('g')).toBe(1);
		expect(reg.activeCbs.get('g')!.size).toBe(1);
		const g = relay('g', { seq: 2, jpeg: 'late' });
		for (const cb of [...reg.activeCbs.get('g')!]) cb();
		expect(g.subs.size).toBe(1);
		expect(frames.map((f) => f.data.seq)).toEqual([2]); // the boundary frame arrives on the re-bind
		off();
		expect(g.subs.size).toBe(0);
		expect(reg.activeCbs.get('g')!.size).toBe(0);
		expect(reg.deathCbs.get('g')!.size).toBe(0);
		expect(reg.closes.get('g')).toBe(1);
	});

	it('L111 (re-bind): relay() throwing after a face is bound keeps the OLD face subscribed', () => {
		const g = relay('g', { seq: 1, jpeg: 'face1' });
		const { frames, off } = open([sub('g')]);
		expect(frames.map((f) => f.data.seq)).toEqual([1]);
		reg.relays.set('g', new Error('closing'));
		for (const cb of [...reg.activeCbs.get('g')!]) cb();
		expect(g.subs.size).toBe(1);
		push(g, 7);
		expect(frames.at(-1)!.data).toMatchObject({ glassId: 'g', seq: 7 });
		expect(reg.closes.has('g')).toBe(false);
		off();
		expect(g.subs.size).toBe(0);
	});

	it('L113: an active change resolving to the SAME relay is a no-op (one subscriber, no replay)', () => {
		const g = relay('g', { seq: 4, jpeg: 'late' });
		const { frames, off } = open([sub('g')]);
		expect(frames).toHaveLength(1);
		for (const cb of [...reg.activeCbs.get('g')!]) cb();
		for (const cb of [...reg.activeCbs.get('g')!]) cb();
		expect(frames).toHaveLength(1);
		expect(g.subs.size).toBe(1);
		push(g, 5);
		expect(frames.filter((f) => f.data.seq === 5)).toHaveLength(1); // exactly once
		off();
	});

	it('L117 false arm + L117 true arm past fromSeq: a face with no latest binds silently; an older latest is not replayed', () => {
		const bare = relay('bare', null);
		const old = relay('old', { seq: 3, jpeg: 'old' });
		const { frames, off } = open([sub('bare'), sub('old', 9)]);
		expect(frames).toHaveLength(0);
		expect(bare.subs.size).toBe(1);
		expect(old.subs.size).toBe(1);
		push(bare, 1);
		push(old, 10);
		expect(frames.map((f) => f.data.glassId + ':' + f.data.seq)).toEqual(['bare:1', 'old:10']);
		off();
	});

	it('L142-143: an unknown channel answers ONE unknown-channel frame and the loop continues', () => {
		const g = relay('g');
		const { frames, off } = open([{ channel: 'terminal', payload: { id: 't-1' } }, { channel: 'glass', payload: { glassId: 'g', fromSeq: 0 } }, { channel: '', payload: null }]);
		expect(frames).toEqual([
			{ channel: '__glass__', data: { error: 'unknown-channel', channel: 'terminal' } },
			{ channel: '__glass__', data: { error: 'unknown-channel', channel: '' } }
		]);
		expect(reg.opens.size).toBe(1); // only the glass sub opened a stream
		expect(reg.activeCbs.size).toBe(1);
		push(g, 3);
		expect(frames.at(-1)!.data).toMatchObject({ glassId: 'g', seq: 3 });
		off();
		expect(reg.closes.get('g')).toBe(1);
		expect([...reg.closes.values()].reduce((a, b) => a + b, 0)).toBe(1);
	});

	it('L121: a death that lands before any face binds (no handle) still releases the sub once', () => {
		reg.relays.set('g', new Error('closing'));
		const { frames, dropped, off } = open([sub('g')], (id) => dropped.push(id));
		for (const cb of [...reg.deathCbs.get('g')!]) cb('reaped');
		expect(frames.at(-1)).toMatchObject({ data: { event: 'died', reason: 'reaped' } });
		expect(dropped).toEqual(['g']);
		expect(reg.closes.get('g')).toBe(1);
		off();
		expect(reg.closes.get('g')).toBe(1);
	});
});
