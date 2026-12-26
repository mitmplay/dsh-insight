/**
 * /api/glass/stream — the glass WIRE (ADR-0152 D2, task 2.1-T): one SSE
 * per tab for every glass. Pins: two glasses on one connection each receive
 * ONLY their frames; the fromSeq resume rule (latest replayed only when
 * newer); death removes one sub and leaves the other; teardown and the
 * request abort / body cancel drop every subscriber (registry stream count
 * back to 0 — the crash RCA 2026-09-24 rule); a refused glass answers ONE
 * __glass__ frame and the stream survives; the active-pointer re-bind; the
 * identity-encoding headers.
 *
 * The browser registry is mocked (holder idiom); the hub's own imports are
 * mocked inert because the route reuses parseFloorSubs from the hub module.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeRelay {
	latest: { seq: number; jpeg: string } | null;
	subs: Set<(f: { seq: number; jpeg: string }) => void>;
}

const reg = vi.hoisted(() => ({
	relays: new Map<string, FakeRelay>(),
	activeCbs: new Map<string, Set<() => void>>(),
	deathCbs: new Map<string, Set<(reason: string) => void>>(),
	opens: new Map<string, number>(),
	closes: new Map<string, number>(),
	refusals: new Map<string, string>(),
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
		peek: (id: string) => {
			const code = reg.refusals.get(id);
			if (code !== undefined) throw new reg.BrowserRegistryRefusal(code);
		},
		noteStreamOpen: (id: string) => reg.opens.set(id, (reg.opens.get(id) ?? 0) + 1),
		noteStreamClose: (id: string) => reg.closes.set(id, (reg.closes.get(id) ?? 0) + 1),
		relay: (id: string) => {
			const r = reg.relays.get(id);
			if (!r) throw new Error('closing / no handle');
			return {
				latestFrame: () => r.latest,
				subscribe: (cb: (f: { seq: number; jpeg: string }) => void) => {
					r.subs.add(cb);
					return () => r.subs.delete(cb);
				}
			};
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

import { openGlassSubscriptions, parseGlassSub } from '../../src/lib/services/floor/glass-wire.server.js';
import { GET } from '../../src/routes/api/glass/stream/+server.ts';

type Frame = { channel: string; data: { glassId?: string; event?: string; seq?: number; error?: string; [k: string]: unknown } };

function relay(id: string, latest: { seq: number; jpeg: string } | null = null): FakeRelay {
	const r: FakeRelay = { latest, subs: new Set() };
	reg.relays.set(id, r);
	return r;
}

interface SubLike { channel: string; payload?: unknown }
const sub = (glassId: string, fromSeq: number): SubLike => ({ channel: 'glass', payload: { glassId, fromSeq } });

function open(subs: SubLike[]) {
	const frames: Frame[] = [];
	const dropped: string[] = [];
	const off = openGlassSubscriptions(subs, (f) => frames.push(f as Frame), (id) => dropped.push(id));
	return { frames, dropped, off };
}

const subscribers = (): number => [...reg.relays.values()].reduce((n, r) => n + r.subs.size, 0);
const push = (r: FakeRelay, seq: number): void => {
	for (const cb of [...r.subs]) cb({ seq, jpeg: 'j' + seq });
};

beforeEach(() => {
	reg.relays.clear();
	reg.activeCbs.clear();
	reg.deathCbs.clear();
	reg.opens.clear();
	reg.closes.clear();
	reg.refusals.clear();
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe('glass wire — server (ADR-0152 D2, 2.1-T)', () => {
	it('two glasses on ONE connection each receive only their frames, tagged by glassId', () => {
		const g1 = relay('g1'), g2 = relay('g2');
		const { frames, off } = open([sub('g1', 0), sub('g2', 0)]);
		push(g1, 1);
		push(g2, 1);
		push(g1, 2);
		expect(frames.map((f) => f.data.glassId + ':' + f.data.seq)).toEqual(['g1:1', 'g2:1', 'g1:2']);
		expect(frames.every((f) => f.channel === 'glass' && f.data.event === 'frame' && f.data.jpeg === 'j' + f.data.seq)).toBe(true);
		expect(subscribers()).toBe(2);
		off();
		expect(subscribers()).toBe(0);
	});

	it('fromSeq resume per sub: the latest frame replays only when newer than fromSeq', () => {
		relay('a', { seq: 5, jpeg: 'late' });
		relay('b', { seq: 5, jpeg: 'late' });
		const { frames, off } = open([sub('a', 0), sub('b', 7)]);
		expect(frames.map((f) => f.data.glassId)).toEqual(['a']); // b's fromSeq is past its latest
		expect(frames[0]!.data).toMatchObject({ glassId: 'a', event: 'frame', seq: 5, jpeg: 'late' });
		expect(parseGlassSub({ glassId: 'x', fromSeq: '3' })).toEqual({ glassId: 'x', fromSeq: 3 });
		expect(parseGlassSub(null)).toEqual({ glassId: '', fromSeq: 0 });
		off();
	});

	it('death removes ONE sub (announced first) and leaves the other flowing', () => {
		const g1 = relay('g1'), g2 = relay('g2');
		const { frames, dropped, off } = open([sub('g1', 0), sub('g2', 0)]);
		for (const cb of [...reg.deathCbs.get('g1')!]) cb('reaped');
		expect(frames.at(-1)).toEqual({ channel: 'glass', data: { reason: 'reaped', glassId: 'g1', event: 'died' } });
		expect(dropped).toEqual(['g1']);
		expect(g1.subs.size).toBe(0);
		expect(g2.subs.size).toBe(1);
		expect(reg.closes.get('g1')).toBe(1);
		push(g2, 9);
		expect(frames.at(-1)!.data).toMatchObject({ glassId: 'g2', seq: 9 });
		off();
		expect(subscribers()).toBe(0);
		expect(reg.closes.get('g1')).toBe(1); // never released twice
		expect(reg.closes.get('g2')).toBe(1);
	});

	it('a refused glass answers ONE __glass__ frame and the stream stays alive', () => {
		relay('ok');
		reg.refusals.set('ghost', 'NO_SESSION');
		reg.refusals.set('foreign', 'FORBIDDEN');
		const { frames, off } = open([sub('ghost', 0), sub('foreign', 0), sub('ok', 0), { channel: 'glass', payload: {} }]);
		expect(frames).toEqual([
			{ channel: '__glass__', data: { error: 'NO_SESSION', glassId: 'ghost' } },
			{ channel: '__glass__', data: { error: 'FORBIDDEN', glassId: 'foreign' } },
			{ channel: '__glass__', data: { error: 'bad-sub', glassId: '' } }
		]);
		expect(reg.opens.has('ghost')).toBe(false);
		push(reg.relays.get('ok')!, 1);
		expect(frames.at(-1)!.data).toMatchObject({ glassId: 'ok', event: 'frame' });
		off();
	});

	it('the wire follows the ACTIVE pointer: a registry switch re-binds and pushes the new face', () => {
		const r1 = relay('g', { seq: 3, jpeg: 'face1' });
		const { frames, off } = open([{ channel: 'glass', payload: { glassId: 'g', fromSeq: 3 } }]);
		expect(frames).toHaveLength(0); // latest equals fromSeq — nothing replayed
		const r2: FakeRelay = { latest: { seq: 4, jpeg: 'face2' }, subs: new Set() };
		reg.relays.set('g', r2);
		for (const cb of [...reg.activeCbs.get('g')!]) cb();
		expect(r1.subs.size).toBe(0);
		expect(r2.subs.size).toBe(1);
		expect(frames.at(-1)!.data).toMatchObject({ glassId: 'g', seq: 4, jpeg: 'face2' });
		push(r2, 5);
		expect(frames.at(-1)!.data).toMatchObject({ seq: 5 });
		off();
		expect(r2.subs.size).toBe(0);
	});

	it('the route answers text/event-stream with identity encoding; abort and body cancel drop every subscriber', async () => {
		relay('g1');
		relay('g2');
		const subs = JSON.stringify([sub('g1', 0), sub('g2', 0)]);
		const url = new URL('http://floor.test/api/glass/stream?subs=' + encodeURIComponent(subs));
		const ac = new AbortController();
		const res = GET({ url, request: new Request(url, { signal: ac.signal }) });
		expect(res.headers.get('content-type')).toBe('text/event-stream');
		expect(res.headers.get('content-encoding')).toBe('identity');
		expect(res.headers.get('cache-control')).toBe('no-store');
		// the stream is lazy-pulled: subscribe, then read what is buffered
		const reader = res.body!.getReader();
		push(reg.relays.get('g1')!, 1);
		const first = await reader.read();
		const text = new TextDecoder().decode(first.value);
		expect(text).toContain('"glassId":"g1"');
		expect(subscribers()).toBe(2);
		ac.abort();
		expect(subscribers()).toBe(0);
		expect(reg.closes.get('g1')).toBe(1);
		expect(reg.closes.get('g2')).toBe(1);

		const res2 = GET({ url, request: new Request(url) });
		expect(subscribers()).toBe(2);
		await res2.body!.cancel();
		expect(subscribers()).toBe(0);
	});
});
