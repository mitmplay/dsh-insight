/**
 * LANE 3 — function-floor coverage for src/lib/server/browser/tabs.ts.
 * All mock-based (no chromium): hand-built registry entries seeded straight
 * into the process-global ledger, a fake BrowserRelay class and a stubbed
 * page-verbs seam. Every test pins an arm the live-chromium suites cannot
 * reach (stale handles, dead cached sessions, pointer re-points, the D2
 * sort/pointer rules):
 *   - healHandles: probe with no targetId / healthy cached handle / DEAD
 *     cached handle swapped with its ordinal preserved / unknown live page /
 *     active pointer re-point (survivor + none)
 *   - listTabs: no handle at all / pointer to a vanished target falls back /
 *     dead enumeration heals then re-reads / enumeration blind -> live page
 *     probe (no id, reject, hit) + adoption (probe reject, known page,
 *     unknown page minted + tabOrder push) / tabOrder sort with an unlisted
 *     row / D2 pointer null when no survivor
 *   - activate: CLOSED tombstone / outgoing relay pause rejecting still
 *     switches / hostile pageInfo still answers
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type FakeRelay = {
	cdp: unknown;
	frame: unknown;
	pause: ReturnType<typeof vi.fn>;
	stop: ReturnType<typeof vi.fn>;
	ensureStreaming: ReturnType<typeof vi.fn>;
	seed: ReturnType<typeof vi.fn>;
	reseed: ReturnType<typeof vi.fn>;
	latestFrame: () => unknown;
};

const h = vi.hoisted(() => ({
	cfg: { screencastQuality: 80, screencastMaxFps: 12, contentZoom: 1 },
	relays: [] as FakeRelay[],
	pageInfo: vi.fn(),
	navigate: vi.fn()
}));

vi.mock('$lib/server/insight-config.js', () => ({ readBrowserConfig: () => h.cfg }));
vi.mock('$lib/server/browser/page-verbs.js', () => ({ pageInfo: h.pageInfo, navigate: h.navigate }));
vi.mock('$lib/server/browser/relay.js', () => ({
	BrowserRelay: class {
		frame: unknown = null;
		pause = vi.fn(async () => undefined);
		stop = vi.fn();
		ensureStreaming = vi.fn(async () => undefined);
		seed = vi.fn((f: unknown) => { this.frame = f; });
		reseed = vi.fn();
		constructor(public cdp: unknown) { h.relays.push(this); }
		latestFrame() { return this.frame; }
	}
}));

import { state, BrowserRegistryRefusal, mintTabId, type RegistryEntry, type TabHandle } from '$lib/server/browser/entry-state.js';
import { activate, closeTab, healHandles, listTabs, openTab } from '$lib/server/browser/tabs.js';

type FakeCdp = EventEmitter & { send: (method: string, params?: unknown) => Promise<unknown>; detach: ReturnType<typeof vi.fn> };
type FakeTabHandle = Omit<TabHandle, 'cdp' | 'relay' | 'page'> & {
	cdp: FakeCdp;
	relay: FakeRelay;
	page: ReturnType<typeof makePage>;
};
type Entry = RegistryEntry;

/** A fake CDP session whose answers come from a method table. */
function makeCdp(table: Record<string, () => unknown> = {}, opts: { detachRejects?: boolean } = {}): FakeCdp {
	const cdp = new EventEmitter() as FakeCdp;
	cdp.detach = vi.fn(async () => {
		if (opts.detachRejects) throw new Error('detach: session already gone');
		return undefined;
	});
	cdp.send = vi.fn(async (method: string) => {
		const arm = table[method];
		if (!arm) return {};
		return arm();
	});
	return cdp;
}

/** A fake page; its probe answers (newCDPSession -> Target.getTargetInfo). */
function makePage(probe: { targetId?: string; url?: string; title?: string } | 'throw' = { targetId: 'px' }) {
	return {
		url: () => probe === 'throw' ? '' : (probe.url ?? 'about:blank'),
		setViewportSize: vi.fn(async () => undefined),
		probe
	};
}

function mkHandle(targetId: string, cdp: FakeCdp, page: ReturnType<typeof makePage>): FakeTabHandle {
	// Built through the MOCKED relay module, so the handle carries the fake
	// relay (pause/stop/ensureStreaming spies + a settable latestFrame).
	const relay = new (relayCtor())(cdp);
	relay.frame = { seq: 3, jpeg: 'jpg-' + targetId, metadata: {} };
	return { targetId, tabId: 0, cdp, relay, page };
}

// Resolved lazily from the mocked module (vi.mock is hoisted above imports,
// so the namespace is complete by the time a handle is built).
import * as relayMod from '$lib/server/browser/relay.js';
function relayCtor() { return (relayMod as unknown as { BrowserRelay: new (cdp: unknown) => FakeRelay }).BrowserRelay; }

let seq = 0;
function seed(overrides: Partial<Entry> = {}): Entry {
	const id = 'tc-' + (++seq);
	const e = {
		id,
		createdAt: new Date().toISOString(),
		context: { close: vi.fn(async () => undefined), pages: () => [], newCDPSession: vi.fn(async () => makeCdp()) },
		tabs: new Map<string, TabHandle>(),
		tabOrder: [] as string[],
		tabIds: new Map<number, string>(),
		nextTabId: 1,
		activeTargetId: null as string | null,
		viewport: { width: 800, height: 600 },
		zoom: 1,
		headless: true,
		port: 9700,
		brainPort: 19599,
		streamSubscribers: 0,
		lastMcpActivity: 1,
		pid: null,
		profileDir: '/tmp/dsi-tabs-coverage-profile',
		mcpChild: null,
		mcpInProcess: null,
		mcpHealth: 'up',
		mcpError: null,
		ownerSessionId: null,
		closed: false,
		...overrides
	} as Entry;
	state().entries.set(id, e);
	return e;
}

/** Attach a KNOWN tab to the entry: ordinal minted, tabOrder appended. */
function attach(e: Entry, targetId: string, cdp: FakeCdp, page: ReturnType<typeof makePage>): FakeTabHandle {
	const handle = mkHandle(targetId, cdp, page);
	const ord = mintTabId(e, targetId);
	handle.tabId = ord;
	e.tabs.set(targetId, handle as unknown as TabHandle);
	if (!e.tabOrder.includes(targetId)) e.tabOrder.push(targetId);
	return handle;
}

const pagesOf = (e: Entry) => e.context.pages() as unknown as ReturnType<typeof makePage>[];
const probesOf = (e: Entry) => (e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>).mock.results;

beforeEach(() => {
	h.relays.length = 0;
	h.pageInfo.mockReset();
	h.pageInfo.mockResolvedValue({ url: 'https://page.test/', title: 'the page' });
	h.navigate.mockReset();
	h.navigate.mockResolvedValue(undefined);
});

describe('healHandles (BUG 2026-10-27 stale handles)', () => {
	it('a probe whose Target.getTargetInfo carries no targetId is detached and nothing changes', async () => {
		const e = seed();
		const page = makePage({});
		// the detach itself REJECTS — the heal must still swallow it and move on
		const probe = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: {} }) }, { detachRejects: true });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [page]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => probe);
		await healHandles(e);
		expect(probe.detach).toHaveBeenCalledTimes(1);
		expect(probe.send).toHaveBeenCalledTimes(1);
		expect(e.tabs.size).toBe(0);
		expect(e.activeTargetId).toBeNull();
	});

	it('a probe that THROWS (page unreachable) is skipped — left to the next poll', async () => {
		const e = seed();
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [makePage({ targetId: 'gone' })]);
		const ncs = vi.fn(async () => { throw new Error('Target closed'); });
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = ncs;
		await healHandles(e);
		expect(ncs).toHaveBeenCalledTimes(1);
		expect(e.tabs.size).toBe(0);
	});

	it('a HEALTHY cached handle is kept: the probe session is detached, the original stays', async () => {
		const e = seed();
		const live = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) });
		const pageA = makePage({ targetId: 'A' });
		const old = attach(e, 'A', live, pageA);
		e.activeTargetId = 'A';
		const probe = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) }, { detachRejects: true });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => probe);
		await healHandles(e);
		expect(probe.detach).toHaveBeenCalledTimes(1);
		expect(e.tabs.get('A')).toBe(old);
		expect(old.relay.stop).not.toHaveBeenCalled();
		expect(live.detach).not.toHaveBeenCalled();
	});

	it('a DEAD cached handle is swapped: relay stopped, old session detached, ordinal kept, new session under the same key', async () => {
		const e = seed();
		const dead = makeCdp({ 'Target.getTargetInfo': () => { throw new Error('Session closed'); } }, { detachRejects: true });
		const pageA = makePage({ targetId: 'A' });
		const old = attach(e, 'A', dead, pageA);
		e.activeTargetId = 'A';
		const fresh = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => fresh);
		await healHandles(e);
		expect(old.relay.stop).toHaveBeenCalledTimes(1);
		expect(dead.detach).toHaveBeenCalledTimes(1);
		expect(fresh.detach).not.toHaveBeenCalled();
		const now = e.tabs.get('A')!;
		expect(now).not.toBe(old);
		expect(now.cdp).toBe(fresh);
		expect(now.tabId).toBe(1); // heal PRESERVES the ordinal
		expect(e.tabIds.get(1)).toBe('A');
		expect(now.page).toBe(pageA);
	});

	it('a swapped handle missing from tabOrder is appended (self-heal of hand-built entries)', async () => {
		const e = seed();
		const dead = makeCdp({ 'Target.getTargetInfo': () => { throw new Error('Session closed'); } });
		const pageA = makePage({ targetId: 'A' });
		attach(e, 'A', dead, pageA);
		e.tabOrder = []; // hand-built: no creation record
		const fresh = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => fresh);
		await healHandles(e);
		expect(e.tabOrder).toEqual(['A']);
	});

	it('an UNKNOWN live page is dropped (handleOf attaches lazily) — probe detached, map untouched', async () => {
		const e = seed();
		const pageX = makePage({ targetId: 'X' });
		const probe = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'X' } }) }, { detachRejects: true });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageX]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => probe);
		await healHandles(e);
		expect(probe.detach).toHaveBeenCalledTimes(1);
		expect(e.tabs.size).toBe(0);
	});

	it('re-points a pointer whose target is gone to the first surviving key; zero survivors -> null; a valid pointer stays', async () => {
		const e = seed();
		const cdpB = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'B' } }) });
		const pageB = makePage({ targetId: 'B' });
		attach(e, 'B', cdpB, pageB);
		e.activeTargetId = 'vanished';
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageB]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'B' } }) }));
		await healHandles(e);
		expect(e.activeTargetId).toBe('B');
		// valid pointer: untouched
		await healHandles(e);
		expect(e.activeTargetId).toBe('B');
		// no survivors at all
		const e2 = seed({ activeTargetId: 'vanished' });
		await healHandles(e2);
		expect(e2.activeTargetId).toBeNull();
	});
});

describe('listTabs (ADR-0040 D1/D2/D5)', () => {
	it('no handle at all answers an honest empty strip (no source, no pages)', async () => {
		const e = seed();
		expect(await listTabs(e.id)).toEqual([]);
		expect(e.context.newCDPSession).not.toHaveBeenCalled();
	});

	it('an EMPTY map with a live page: heal finds nothing to swap (no source after it), the probe path adopts the page', async () => {
		const e = seed();
		const pageA = makePage({ targetId: 'A', url: 'https://a.test/', title: 'ay' });
		const probe = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A', url: 'https://a.test/', title: 'ay' } }) });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => probe);
		// heal drops the unknown page's probe; the probe pass detaches its own; adoption keeps the third
		const out = await listTabs(e.id);
		expect(probe.detach).toHaveBeenCalledTimes(2); // heal + probe pass; the adoption session stays attached
		expect(out).toEqual([{ tabId: 1, targetId: 'A', url: 'https://a.test/', title: 'ay', active: false }]);
		expect(e.tabs.get('A')?.tabId).toBe(1);
		expect(e.tabOrder).toEqual(['A']);
	});

	it('a pointer to a vanished target falls back to the FIRST known handle to read the target list', async () => {
		const e = seed({ activeTargetId: 'vanished' });
		const cdpA = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [{ targetId: 'A', type: 'page', url: 'u-a', title: 'A' }] }) });
		attach(e, 'A', cdpA, makePage({ targetId: 'A' }));
		const out = await listTabs(e.id);
		expect(out).toEqual([{ tabId: 1, targetId: 'A', url: 'u-a', title: 'A', active: true }]);
		expect(e.activeTargetId).toBe('A');
	});

	it('DEAD enumeration (getTargets rejects) heals known handles once, then re-reads through the fresh handle', async () => {
		const e = seed();
		const dead = makeCdp({
			'Target.getTargets': () => { throw new Error('Session closed'); },
			'Target.getTargetInfo': () => { throw new Error('Session closed'); }
		});
		const pageA = makePage({ targetId: 'A' });
		attach(e, 'A', dead, pageA);
		e.activeTargetId = 'A';
		const fresh = makeCdp({
			'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }),
			'Target.getTargets': () => ({ targetInfos: [{ targetId: 'A', type: 'page', url: 'fresh', title: 'F' }] })
		});
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => fresh);
		const out = await listTabs(e.id);
		expect(dead.send).toHaveBeenCalledWith('Target.getTargets');
		expect(e.tabs.get('A')!.cdp).toBe(fresh);
		expect(out).toEqual([{ tabId: 1, targetId: 'A', url: 'fresh', title: 'F', active: true }]);
		// after the swap there was still a source -> no live-page probe needed
		expect(fresh.send).toHaveBeenCalledWith('Target.getTargets');
	});

	it('enumeration blind (empty) but pages alive: probes LIVE pages — a probe with no id is skipped, a hit lists with url/title', async () => {
		const e = seed();
		const blind = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [] }) });
		const pageA = makePage({ targetId: 'A' });
		attach(e, 'A', blind, pageA);
		e.activeTargetId = 'A';
		const pageNoId = makePage({});
		const pageB = makePage({ targetId: 'B', url: 'https://b.test/', title: 'bee' });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA, pageNoId, pageB]);
		const byPage = new Map<unknown, FakeCdp>([
			[pageA, makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A', url: 'a', title: 'a' } }) })],
			// the no-id probe's detach REJECTS — the probe pass swallows it
			[pageNoId, makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: {} }) }, { detachRejects: true })],
			[pageB, makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'B', url: 'https://b.test/', title: 'bee' } }) })]
		]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async (p: unknown) => byPage.get(p)!);
		const out = await listTabs(e.id);
		expect(out).toEqual([
			{ tabId: 1, targetId: 'A', url: 'a', title: 'a', active: true },
			{ tabId: 2, targetId: 'B', url: 'https://b.test/', title: 'bee', active: false }
		]);
		// the blind handle was healthy: no heal, the probe path did the work
		expect(e.tabs.get('A')!.cdp).toBe(blind);
		// B was ADOPTED: minted ordinal 2, tabOrder appended, handle attached with its probe session
		expect(e.tabs.get('B')?.tabId).toBe(2);
		expect(e.tabOrder).toEqual(['A', 'B']);
		// the no-id probe session was detached
		expect(byPage.get(pageNoId)!.detach).toHaveBeenCalled();
	});

	it('probe path: an unreachable page (newCDPSession throws) is skipped this poll; a probe with no targetId is detached', async () => {
		const e = seed();
		const blind = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [] }) });
		const pageA = makePage({ targetId: 'A' });
		attach(e, 'A', blind, pageA);
		e.activeTargetId = 'A';
		const pageThrow = makePage('throw');
		const pageNoId = makePage({});
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA, pageThrow, pageNoId]);
		const cdpNoId = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: {} }) });
		const byPage = new Map<unknown, FakeCdp | 'throw'>([
			[pageA, makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A', url: 'a', title: 'a' } }) })],
			[pageThrow, 'throw'],
			[pageNoId, cdpNoId]
		]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async (p: unknown) => {
			const c = byPage.get(p);
			if (c === 'throw') throw new Error('Target closed');
			return c;
		});
		const out = await listTabs(e.id);
		expect(out.map((r) => r.targetId)).toEqual(['A']);
		expect(cdpNoId.detach).toHaveBeenCalled();
	});

	it('adoption loop: a page whose probe rejects is skipped, a KNOWN page is detached, only the unknown one is minted', async () => {
		const e = seed();
		const blind = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [{ targetId: 'B', type: 'page', url: 'ub', title: 'B' }] }) });
		const pageA = makePage({ targetId: 'A' });
		attach(e, 'A', blind, pageA);
		e.activeTargetId = 'A';
		// the target list is EMPTY so the probe path runs; the probe only sees B
		(blind.send as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (m: string) => (m === 'Target.getTargets' ? { targetInfos: [] } : {}));
		const pageThrow = makePage('throw');
		const pageB = makePage({ targetId: 'B', url: 'ub', title: 'B' });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageThrow, pageA, pageB]);
		let call = 0;
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async (p: unknown) => {
			call += 1;
			if (p === pageThrow) throw new Error('Target closed');
			// the KNOWN page's probe is detached — and that detach REJECTS
			if (p === pageA) return makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) }, { detachRejects: true });
			return makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'B', url: 'ub', title: 'B' } }) });
		});
		const out = await listTabs(e.id);
		expect(out.map((r) => r.targetId)).toEqual(['A', 'B']);
		expect(e.tabs.has('A')).toBe(true);
		expect(e.tabs.get('B')!.tabId).toBe(2);
		expect(e.tabOrder).toEqual(['A', 'B']);
		// probe pass (3 pages: throw, A-no-id?, B hit) then adoption pass (throw, A known, B mint)
		expect(call).toBeGreaterThanOrEqual(5);
	});

	it('adoption keeps an existing tabOrder record (no duplicate append)', async () => {
		const e = seed();
		const blind = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [] }) });
		const pageA = makePage({ targetId: 'A' });
		attach(e, 'A', blind, pageA);
		e.activeTargetId = 'A';
		const pageB = makePage({ targetId: 'B', url: 'ub', title: 'B' });
		e.tabOrder.push('B'); // guest birth already recorded the order
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageA, pageB]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async (p: unknown) => makeCdp({
			'Target.getTargetInfo': () => ({ targetInfo: p === pageA ? { targetId: 'A' } : { targetId: 'B', url: 'ub', title: 'B' } })
		}));
		const out = await listTabs(e.id);
		expect(out.map((r) => r.targetId)).toEqual(['A', 'B']);
		expect(e.tabOrder).toEqual(['A', 'B']);
	});

	it('strip order follows tabOrder, not enumeration order — a row missing from tabOrder lands LAST', async () => {
		const e = seed();
		const cdp = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [
			{ targetId: 'M', type: 'page', url: 'm', title: 'M' },
			{ targetId: 'A', type: 'page', url: 'a', title: 'A' },
			{ targetId: 'Z', type: 'page', url: 'z', title: 'Z' }
		] }) });
		const page = makePage({ targetId: 'Z' });
		attach(e, 'M', cdp, page);
		attach(e, 'A', cdp, page);
		attach(e, 'Z', cdp, page);
		e.tabOrder = ['M', 'A']; // Z has no creation record -> last
		e.activeTargetId = 'A';
		const out = await listTabs(e.id);
		expect(out.map((r) => r.targetId)).toEqual(['M', 'A', 'Z']);
		expect(out.map((r) => r.active)).toEqual([false, true, false]);
	});

	it('strip order: an unlisted row enumerated FIRST still sinks below every recorded row', async () => {
		const e = seed();
		const cdp = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [
			{ targetId: 'Z', type: 'page', url: 'z', title: 'Z' },
			{ targetId: 'M', type: 'page', url: 'm', title: 'M' }
		] }) });
		const page = makePage({ targetId: 'Z' });
		attach(e, 'Z', cdp, page);
		attach(e, 'M', cdp, page);
		e.tabOrder = ['M'];
		e.activeTargetId = 'M';
		const out = await listTabs(e.id);
		expect(out.map((r) => r.targetId)).toEqual(['M', 'Z']);
	});

	it('D2: a pointer whose target is no longer listed re-points to the first survivor through activate', async () => {
		const e = seed({ activeTargetId: 'dead' });
		const cdp = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [{ targetId: 'S', type: 'page', url: 's', title: 'S' }] }) });
		attach(e, 'S', cdp, makePage({ targetId: 'S' }));
		const out = await listTabs(e.id);
		expect(out).toEqual([{ tabId: 1, targetId: 'S', url: 's', title: 'S', active: true }]);
		expect(e.activeTargetId).toBe('S');
		expect(h.pageInfo).toHaveBeenCalledWith(e.id, 'S');
	});

	it('D2: zero survivors null the pointer — the empty strip is the honest answer', async () => {
		const e = seed({ activeTargetId: 'dead' });
		attach(e, 'dead', makeCdp({ 'Target.getTargets': () => ({ targetInfos: [] }) }), makePage({ targetId: 'dead' }));
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => []);
		expect(await listTabs(e.id)).toEqual([]);
		expect(e.activeTargetId).toBeNull();
	});

	it('D2: a survivor that CANNOT be re-activated is swallowed — the strip still lists, rows stay inactive, pointer untouched', async () => {
		const e = seed({ activeTargetId: 'dead' });
		const cdp = makeCdp({ 'Target.getTargets': () => ({ targetInfos: [{ targetId: 'S', type: 'page', url: 's', title: 'S' }] }) });
		attach(e, 'S', cdp, makePage({ targetId: 'S' }));
		// a hand-built entry without a viewport: applyPanelViewport throws, so activate() rejects
		(e as unknown as { viewport: unknown }).viewport = undefined;
		const out = await listTabs(e.id);
		expect(out).toEqual([{ tabId: 1, targetId: 'S', url: 's', title: 'S', active: false }]);
		expect(e.activeTargetId).toBe('dead');
	});
});

describe('activate (ADR-0040 D1/D2/D4)', () => {
	it('refuses a CLOSED tombstone entry', async () => {
		const e = seed({ closed: true });
		await expect(activate(e.id, 'A')).rejects.toMatchObject({ code: 'CLOSED' });
	});

	it('an outgoing relay whose pause() REJECTS still yields the throne — pointer moves, listeners fire, frame answered', async () => {
		const e = seed();
		const pageA = makePage({ targetId: 'A' });
		const pageB = makePage({ targetId: 'B' });
		const a = attach(e, 'A', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) }), pageA);
		const b = attach(e, 'B', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'B' } }) }), pageB);
		a.relay.pause.mockRejectedValue(new Error('relay is closed'));
		e.activeTargetId = 'A';
		const seen: string[] = [];
		e.activeListeners = new Set([(t: string) => { seen.push(t); }, () => { throw new Error('dead listener'); }]);
		const res = await activate(e.id, 'B');
		expect(res).toEqual({ targetId: 'B', seq: 3, jpeg: 'jpg-B', url: 'https://page.test/', title: 'the page' });
		expect(a.relay.pause).toHaveBeenCalledTimes(1);
		expect(b.relay.pause).not.toHaveBeenCalled();
		expect(b.relay.ensureStreaming).toHaveBeenCalledTimes(1);
		expect(e.activeTargetId).toBe('B');
		expect(seen).toEqual(['B']);
		expect(b.cdp.send).toHaveBeenCalledWith('Page.bringToFront');
		expect(pageB.setViewportSize).toHaveBeenCalled();
	});

	it('a hostile page (pageInfo rejects) still answers the switch with empty url/title', async () => {
		const e = seed();
		attach(e, 'A', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) }), makePage({ targetId: 'A' }));
		e.activeTargetId = 'A';
		h.pageInfo.mockRejectedValue(new Error('evaluation failed'));
		const res = await activate(e.id, 'A');
		expect(res).toMatchObject({ targetId: 'A', url: '', title: '', seq: 3 });
	});

	it('a SILENT relay waits the bounded first-frame grace, then a captureScreenshot seed lands (D4)', async () => {
		const e = seed();
		const pageB = makePage({ targetId: 'B' });
		const b = attach(e, 'B', makeCdp({ 'Page.captureScreenshot': () => ({ data: 'seeded-jpeg' }) }), pageB);
		b.relay.frame = null;
		const t0 = Date.now();
		const res = await activate(e.id, 'B');
		expect(Date.now() - t0).toBeGreaterThanOrEqual(900); // 10 x 100ms grace, bounded
		expect(b.relay.seed).toHaveBeenCalledWith({ seq: 0, jpeg: 'seeded-jpeg', metadata: { seeded: true } });
		expect(res).toEqual({ targetId: 'B', seq: 0, jpeg: 'seeded-jpeg', url: 'https://page.test/', title: 'the page' });
	}, 5000);

	it('every CDP call on the new face may FAIL — the switch still moves the pointer and answers jpeg null', async () => {
		const e = seed();
		const pageA = makePage({ targetId: 'A' });
		const a = attach(e, 'A', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) }), pageA);
		e.activeTargetId = 'A';
		const hostile = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'B' } }), '*': () => { throw new Error('send: target crashed'); } });
		// make every OTHER method reject too (Page.enable / bringToFront / captureScreenshot)
		(hostile.send as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (method: string) => {
			if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'B' } };
			throw new Error('send: target crashed');
		});
		const b = attach(e, 'B', hostile, makePage({ targetId: 'B' }));
		b.relay.frame = null;
		b.relay.ensureStreaming.mockRejectedValue(new Error('screencast refused'));
		const res = await activate(e.id, 'B');
		expect(a.relay.pause).toHaveBeenCalledTimes(1);
		expect(b.relay.ensureStreaming).toHaveBeenCalledTimes(1);
		expect(hostile.send).toHaveBeenCalledWith('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
		expect(b.relay.seed).not.toHaveBeenCalled();
		expect(res).toEqual({ targetId: 'B', seq: 0, jpeg: null, url: 'https://page.test/', title: 'the page' });
		expect(e.activeTargetId).toBe('B');
	}, 5000);
});

describe('openTab (ADR-0042 D2 — createTarget ONLY, navigate through the verb seam)', () => {
	function withSource() {
		const e = seed();
		const src = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }), 'Target.createTarget': () => ({ targetId: 'NEW' }) });
		attach(e, 'A', src, makePage({ targetId: 'A' }));
		e.activeTargetId = 'A';
		return { e, src };
	}

	it('with activate:false the fresh face is NOT attached — reports its ordinal, about:blank, and no frame yet', async () => {
		const { e, src } = withSource();
		const res = await openTab(e.id, undefined, { activate: false });
		expect(src.send).toHaveBeenCalledWith('Target.createTarget', { url: 'about:blank' });
		expect(h.navigate).not.toHaveBeenCalled();
		expect(res).toEqual({ tabId: 2, targetId: 'NEW', seq: 0, jpeg: null, url: 'about:blank', title: '' });
		expect(e.activeTargetId).toBe('A');
		expect(e.tabs.has('NEW')).toBe(false);
	});

	it('with activate:false and a url: navigates through the seam, reports the url, pointer unmoved', async () => {
		const { e, src } = withSource();
		const res = await openTab(e.id, 'https://x.test/', { activate: false });
		expect(h.navigate).toHaveBeenCalledWith(e.id, 'https://x.test/', { waitLoad: true, targetId: 'NEW' });
		expect(res).toMatchObject({ tabId: 2, targetId: 'NEW', url: 'https://x.test/', jpeg: null });
		expect(src.send).toHaveBeenCalledTimes(1);
	});

	it('default: activates the new face and answers the boundary payload with the opener-learned tabId', async () => {
		const { e } = withSource();
		// the newborn appears in the context: activate's LAZY ATTACH (handleOf) names it by probe
		const pageNew = makePage({ targetId: 'NEW' });
		const cdpNew = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'NEW' } }) });
		(e.context.pages as unknown as ReturnType<typeof vi.fn>) = vi.fn(() => [pageNew]);
		(e.context.newCDPSession as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => cdpNew);
		const res = await openTab(e.id);
		expect(res.targetId).toBe('NEW');
		expect(res.tabId).toBe(2); // idempotent mint: opener and lazy attach agree on the ordinal
		expect(e.tabs.get('NEW')?.cdp).toBe(cdpNew);
		expect(e.tabOrder).toEqual(['A', 'NEW']);
		expect(e.activeTargetId).toBe('NEW');
		expect(res.url).toBe('https://page.test/');
		expect(h.pageInfo).toHaveBeenCalledWith(e.id, 'NEW');
	});

	it('refuses a CLOSED entry and an entry with no handle to create from', async () => {
		const closed = seed({ closed: true });
		await expect(openTab(closed.id)).rejects.toMatchObject({ code: 'CLOSED', message: 'session is closing' });
		const empty = seed();
		await expect(openTab(empty.id)).rejects.toMatchObject({ code: 'CLOSED', message: 'no tab handle to create from' });
	});

	it('a createTarget that answers no id is an explicit NO_TARGET', async () => {
		const e = seed();
		attach(e, 'A', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }), 'Target.createTarget': () => ({}) }), makePage({ targetId: 'A' }));
		e.activeTargetId = 'A';
		await expect(openTab(e.id)).rejects.toMatchObject({ code: 'NO_TARGET', message: 'Target.createTarget returned no id' });
	});
});

describe('closeTab guard (the kill ladder owns the last tab)', () => {
	it('the LAST tab is never closed — NO_TARGET, handle intact', async () => {
		const e = seed({ activeTargetId: 'A' });
		attach(e, 'A', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) }), makePage({ targetId: 'A' }));
		await expect(closeTab(e.id, 1)).rejects.toMatchObject({ code: 'NO_TARGET' });
		await expect(closeTab(e.id, 'A')).rejects.toMatchObject({ code: 'NO_TARGET', message: expect.stringContaining('cannot close the last tab') });
		expect(e.tabs.size).toBe(1);
	});

	it('refusals: a CLOSED entry, a retired/unknown ordinal, an unknown raw id — explicit NO_TARGET, nothing closed', async () => {
		const closed = seed({ closed: true });
		await expect(closeTab(closed.id, 1)).rejects.toMatchObject({ code: 'CLOSED', message: 'session is closing' });
		const e = seed();
		const cdp = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) });
		attach(e, 'A', cdp, makePage({ targetId: 'A' }));
		attach(e, 'B', cdp, makePage({ targetId: 'B' }));
		e.activeTargetId = 'A';
		await expect(closeTab(e.id, 99)).rejects.toMatchObject({ code: 'NO_TARGET', message: 'unknown or retired tab ordinal: 99' });
		await expect(closeTab(e.id, '7')).rejects.toMatchObject({ code: 'NO_TARGET', message: 'unknown or retired tab ordinal: 7' });
		await expect(closeTab(e.id, 'nope')).rejects.toMatchObject({ code: 'NO_TARGET', message: 'no such tab: nope' });
		expect(e.tabs.size).toBe(2);
		expect(cdp.send).not.toHaveBeenCalledWith('Target.closeTarget', expect.anything());
	});

	it('closing a NON-active face leaves the pointer alone — no re-activation, no listener fire', async () => {
		const e = seed();
		const cdp = makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }) });
		const a = attach(e, 'A', cdp, makePage({ targetId: 'A' }));
		const b = attach(e, 'B', cdp, makePage({ targetId: 'B' }));
		e.activeTargetId = 'A';
		const seen: string[] = [];
		e.activeListeners = new Set([(t) => seen.push(t)]);
		const res = await closeTab(e.id, 2);
		expect(res).toEqual({ ok: true, activeTargetId: 'A' });
		expect(cdp.send).toHaveBeenCalledWith('Target.closeTarget', { targetId: 'B' });
		expect(b.relay.stop).toHaveBeenCalledTimes(1);
		expect(a.relay.stop).not.toHaveBeenCalled();
		expect(h.pageInfo).not.toHaveBeenCalled();
		expect(seen).toEqual([]);
		expect(e.tabOrder).toEqual(['A']);
	});

	it('closing the ACTIVE face: relay stopped, ordinal retired, order record dropped, pointer to the survivor — even when the wire fights back', async () => {
		const e = seed();
		const pageA = makePage({ targetId: 'A' });
		const pageB = makePage({ targetId: 'B' });
		// closeTarget AND detach reject on the victim
		const a = attach(e, 'A', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'A' } }), 'Target.closeTarget': () => { throw new Error('close: gone'); } }, { detachRejects: true }), pageA);
		attach(e, 'B', makeCdp({ 'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'B' } }) }), pageB);
		e.activeTargetId = 'A';
		// the survivor's re-activation REJECTS (no viewport on this hand-built entry)
		(e as unknown as { viewport: unknown }).viewport = undefined;
		const res = await closeTab(e.id, 1);
		expect(res).toEqual({ ok: true, activeTargetId: 'B' });
		expect(a.relay.stop).toHaveBeenCalledTimes(1);
		expect(e.tabs.has('A')).toBe(false);
		// ordinal 1 is RETIRED with its target and is never reused
		expect(e.tabIds.has(1)).toBe(false);
		expect([...e.tabIds.values()]).toEqual(['B']);
		expect(mintTabId(e, 'C')).toBe(3);
		expect(e.tabOrder).toEqual(['B']);
	});
});
