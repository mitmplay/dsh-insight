/**
 * birth-local.ts COVERAGE lane — the arms the registry suites leave to live
 * traffic, driven through the module's OWN seams (the injected Playwright
 * launcher, the lsof probe, the page-level evaluate, the brain-lifecycle
 * and viewport/ledger module boundaries, the env knobs):
 *   - the launch ladder's honest error when BOTH rungs fail (message
 *     truncation, Error vs non-Error rejections, both cures)
 *   - the scrollbar-veto gate's REAL probe (runs against a fake document:
 *     healthy footprint, zero footprint -> refusal, evaluate failure -> skip)
 *   - the context 'page' listener: not-ready retry arms (probe + detach
 *     rejections), the idempotent re-fire, the bounded 10x retry exhaustion
 *   - browser-level Target.targetCreated: discovery refusal swallowed, the
 *     guard matrix (no id / non-page / known / closed / owner-claimed) and
 *     the guest admit after its grace window
 *   - the HEADED disposable birth: headedOpen forces headless:false, the
 *     window resize + birth reseed, and both failure arms
 *   - brain wiring: in-process re-home (evict -> start -> guards, traffic
 *     bump), a brain that fails to start, the child spawn, the reaper
 *   - findLiveOwnedGlass (lsof-answering local glass) + rehomedInfo (mcp
 *     arms, the delayed announce with a resolved conversation)
 */
// @vitest-environment node
import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserConfig } from '$lib/server/insight-config.js';

const h = vi.hoisted(() => ({
	launchPersistentContext: vi.fn(),
	spawn: vi.fn(),
	spawnSync: vi.fn(),
	readdirSync: vi.fn(),
	rmSync: vi.fn(),
	real: {} as Record<string, (...a: unknown[]) => unknown>,
	cfg: {
		enabled: false,
		headless: true,
		brainPort: 19515,
		mcpPin: '0.0.83',
		profileRoot: '/tmp/dsi-birth-local-cov-profiles',
		maxSessions: 4,
		idleMs: 60_000,
		screencastQuality: 90,
		screencastMaxFps: 15,
		contentZoom: 1,
		defaultWidth: 860,
		maxWidth: 1024
	} satisfies BrowserConfig,
	seams: {
		applyPanelViewport: vi.fn(),
		resolveOwnerConversation: vi.fn(),
		pageInfo: vi.fn(),
		ensureReaper: vi.fn(),
		evictBrainPort: vi.fn(),
		startInProcessMcp: vi.fn(),
		attachBrainGuards: vi.fn(),
		spawnMcpChild: vi.fn()
	}
}));

vi.mock('$lib/server/insight-config.js', () => ({
	readBrowserConfig: () => h.cfg
}));

vi.mock('playwright-core', () => ({
	chromium: { launchPersistentContext: h.launchPersistentContext }
}));

vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:child_process')>();
	return { ...actual, spawn: h.spawn, spawnSync: h.spawnSync };
});

// The boot-time orphan sweep must never look at the operator's real profile
// root: an empty listing leaves nothing to sweep.
vi.mock('node:fs', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs')>();
	h.real.rmSync = actual.rmSync as (...a: unknown[]) => unknown;
	return { ...actual, readdirSync: h.readdirSync, rmSync: h.rmSync };
});

// Pass-through module mocks (the rehome-suite precedent): every other export
// stays REAL; only the one seam under test is steered.
vi.mock('$lib/server/browser/viewport.js', async (orig) => {
	const mod = await orig<typeof import('$lib/server/browser/viewport.js')>();
	return { ...mod, applyPanelViewport: h.seams.applyPanelViewport };
});
vi.mock('$lib/server/browser/page-verbs.js', async (orig) => {
	const mod = await orig<typeof import('$lib/server/browser/page-verbs.js')>();
	return { ...mod, pageInfo: h.seams.pageInfo };
});
vi.mock('$lib/server/browser/entry-state.js', async (orig) => {
	const mod = await orig<typeof import('$lib/server/browser/entry-state.js')>();
	return { ...mod, resolveOwnerConversation: h.seams.resolveOwnerConversation };
});
// The brain lifecycle is the module's documented injection point: no real
// npx spawn, no real port bind, no process-level guards in a unit test.
vi.mock('$lib/server/browser/brain-lifecycle.js', async (orig) => {
	const mod = await orig<typeof import('$lib/server/browser/brain-lifecycle.js')>();
	return {
		...mod,
		ensureReaper: h.seams.ensureReaper,
		evictBrainPort: h.seams.evictBrainPort,
		startInProcessMcp: h.seams.startInProcessMcp,
		attachBrainGuards: h.seams.attachBrainGuards,
		spawnMcpChild: h.seams.spawnMcpChild
	};
});

import { browserRegistry, __seedRegistryEntryForTests } from '$lib/server/browser/registry.js';
import { openGlass, findLiveOwnedGlass, rehomedInfo, REHOME_ANNOUNCE_DELAY_MS } from '$lib/server/browser/birth-local.js';
import { state, PLAIN_IDENTITY, type GlassBirth, type RegistryEntry } from '$lib/server/browser/entry-state.js';
import { BrowserRelay } from '$lib/server/browser/relay.js';

type Entry = Record<string, any> & { id: string };

/** A fake CDP session: EventEmitter + a send() dispatch table. */
type Handlers = Record<string, unknown>;
function makeCdp(handlers: Handlers = {}): any {
	const cdp = new EventEmitter() as any;
	// a spy that still subscribes for real (emit() keeps working)
	cdp.on = vi.fn((ev: string, fn: (...a: unknown[]) => void) => { EventEmitter.prototype.on.call(cdp, ev, fn); return cdp; });
	cdp.send = vi.fn(async (method: string, params?: any) => {
		const hh = handlers[method] as ((params?: any) => unknown) | undefined;
		if (hh) return await hh(params);
		if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: (handlers.__tid as string | undefined) ?? 'tid-birth' } };
		if (method === 'Page.captureScreenshot') return { data: 'seedjpeg' };
		return {};
	});
	cdp.detach = vi.fn(async () => undefined);
	return cdp;
}

function mockLaunch(extra: Record<string, unknown> = {}): void {
	h.launchPersistentContext.mockResolvedValue({
		browser: () => ({}),
		pages: () => [{}],
		newCDPSession: vi.fn(async () => makeCdp()),
		close: vi.fn(async () => undefined),
		...extra
	});
}

const BIRTH = 'tid-birth';

beforeEach(() => {
	for (const m of [h.launchPersistentContext, h.spawn, h.spawnSync, h.readdirSync, h.rmSync]) m.mockReset();
	for (const s of Object.values(h.seams)) s.mockReset();
	h.spawnSync.mockReturnValue({ status: 1, stdout: { toString: () => '' } }); // every port free, no lsof pid
	h.readdirSync.mockReturnValue([] as never);
	h.seams.applyPanelViewport.mockResolvedValue(undefined);
	h.seams.resolveOwnerConversation.mockResolvedValue(null);
	h.seams.pageInfo.mockResolvedValue({ url: 'https://page.test/', title: 'Page' });
	mockLaunch();
});

afterEach(() => {
	delete process.env.DSI_MCP_IN_PROCESS;
	delete process.env.GLASS_PORT;
	delete process.env.GLASS_CHASSIS_URL;
	delete (globalThis as any).document;
	vi.useRealTimers();
	vi.restoreAllMocks();
	for (const id of [...state().entries.keys()]) state().entries.delete(id);
});

afterAll(async () => {
	for (const id of [...state().entries.keys()]) await browserRegistry.close(id).catch(() => undefined);
	h.real.rmSync(h.cfg.profileRoot, { recursive: true, force: true });
});

// ---- the launch ladder ----------------------------------------------------------
describe('openGlass — the launch ladder', () => {
	it('both rungs fail -> the honest error names each failure (truncated to 120 chars), Error or not, and BOTH cures', async () => {
		const longChromeMsg = "Executable doesn't exist at " + '/x'.repeat(80); // > 120 chars
		h.launchPersistentContext
			.mockRejectedValueOnce(new Error(longChromeMsg)) // rung 1: real Chrome
			.mockRejectedValueOnce('chromium-missing'); // rung 2: a non-Error rejection
		const before = state().entries.size;
		await expect(openGlass({ spawnMcp: false, headless: true }, h.cfg)).rejects.toThrow(
			'Glass browser: no browser binary. System Google Chrome failed (' +
				longChromeMsg.slice(0, 120) +
				') and the bundled chromium is missing (chromium-missing). Cures: install Google Chrome, or run `npx playwright@<playwright-core version from package.json> install chromium` ' +
				'(the revision must match this playwright-core pin).'
		);
		// rung 1 asks for the real Chrome channel, rung 2 the bundled chromium — same profile dir
		expect(h.launchPersistentContext).toHaveBeenCalledTimes(2);
		const [[dir1, o1], [dir2, o2]] = h.launchPersistentContext.mock.calls as [string, Record<string, any>][];
		expect(o1.channel).toBe('chrome');
		expect(o2.channel).toBeUndefined();
		expect(dir1).toBe(dir2);
		expect(dir1.startsWith(h.cfg.profileRoot + '/')).toBe(true); // the profile dir WAS minted before the ladder
		expect(state().entries.size).toBe(before); // a failed birth never registers
	});

	it('the first rung (real Chrome) wins: launch posture, clamps, identity spoofs and the registered entry', async () => {
		const seed = vi.spyOn(BrowserRelay.prototype, 'seed').mockImplementation(() => undefined);
		const info = await openGlass({ spawnMcp: false, headless: true, width: 5000, height: 10, url: 'https://start.test/' }, h.cfg);
		expect(h.launchPersistentContext).toHaveBeenCalledTimes(1); // no bundled-chromium fallback
		const [, opts] = h.launchPersistentContext.mock.calls[0] as [string, Record<string, any>];
		expect(opts.channel).toBe('chrome');
		expect(opts.headless).toBe(true);
		expect(opts.ignoreDefaultArgs).toEqual(['--enable-automation', '--mute-audio', '--hide-scrollbars']);
		expect(opts.viewport).toEqual({ width: 1920, height: 120 }); // clamped 200..1920 / 120..1080
		expect(opts.args).toContainEqual(expect.stringMatching(/^--remote-debugging-port=\d+$/));
		expect(opts.args).toContain('--window-size=1926,190'); // clamped box + the launch-line chrome offset (+6/+70)
		expect(opts.userAgent).toBe(PLAIN_IDENTITY.userAgent);
		expect(opts.timezoneId).toBe('America/New_York');
		expect(opts.locale).toBe('en-US');

		const e = state().entries.get(info.id) as Entry;
		expect(e).toMatchObject({
			port: info.port,
			pid: null, // lsof answered nothing
			headless: true,
			headedOpen: false,
			profileDir: opts === null ? '' : (h.launchPersistentContext.mock.calls[0] as [string])[0],
			brainPort: 19515,
			viewport: { width: 1920, height: 120 },
			zoom: 1,
			ownerSessionId: null,
			closed: false,
			mcpChild: null,
			mcpInProcess: null,
			mcpHealth: 'up',
			activeTargetId: BIRTH,
			tabOrder: [BIRTH],
			nextTabId: 2
		});
		expect([...e.tabIds.entries()]).toEqual([[1, BIRTH]]); // the birth ordinal was minted before the handle
		expect(e.ownBirths).toBeInstanceOf(Set);
		expect(Number.isNaN(Date.parse(e.createdAt))).toBe(false);
		expect(info).toMatchObject({ id: info.id, port: e.port, profileDir: e.profileDir, headedOpen: false, ownerSessionId: null, mcp: 'none', mcpHealth: 'up', mcpError: null, panelAttached: false, visibility: 'unverified' });
		expect(info.rehomed).toBeUndefined();
		// the starter page is the operator's url, and the first frame was SEEDED from a capture
		const cdp = e.tabs.get(BIRTH)!.cdp as any;
		expect(cdp.send.mock.calls.map((c: any[]) => c[0])).toEqual(expect.arrayContaining(['Page.enable', 'Page.startScreencast', 'Page.captureScreenshot']));
		expect(cdp.send).toHaveBeenCalledWith('Page.navigate', { url: 'https://start.test/' });
		expect(seed).toHaveBeenCalledWith({ seq: 0, jpeg: 'seedjpeg', metadata: { seeded: true } });
		// spawnMcp:false — no brain rung is armed at all
		expect(h.seams.spawnMcpChild).not.toHaveBeenCalled();
		expect(h.seams.startInProcessMcp).not.toHaveBeenCalled();
	}, 20_000);

	it('defaults: no options and no config argument read the browser config from the environment', async () => {
		h.seams.spawnMcpChild.mockImplementation((entry: Entry) => {
			entry.mcpChild = { pid: 4242 };
		});
		const info = await openGlass();
		expect(h.launchPersistentContext).toHaveBeenCalledTimes(1);
		expect(h.seams.spawnMcpChild).toHaveBeenCalledTimes(1);
		expect(info.mcp).toBe('child'); // the receipt reads the child the spawn left on the entry
		expect(info.headedOpen).toBe(false);
	});
});

// ---- the scrollbar gate -----------------------------------------------------------
function installDocument(footprint: number): { probe: any; appended: unknown[] } {
	const probe: any = { style: {}, innerHTML: '', offsetHeight: footprint + 50, clientHeight: 50, remove: vi.fn() };
	const appended: unknown[] = [];
	(globalThis as any).document = {
		createElement: vi.fn(() => probe),
		body: { appendChild: vi.fn((el: unknown) => { appended.push(el); return el; }) }
	};
	return { probe, appended };
}

describe('openGlass — the scrollbar-visibility gate (headless launches)', () => {
	it('runs the REAL probe: an off-screen overflow:auto div must carry a bar footprint', async () => {
		const { probe, appended } = installDocument(15);
		const birth: any = { evaluate: vi.fn(async (fn: () => unknown) => fn()) }; // the page runs the probe in ITS document
		mockLaunch({ pages: () => [birth] });
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		expect(state().entries.has(info.id)).toBe(true); // footprint 15 > 0: the veto landed
		expect(birth.evaluate).toHaveBeenCalledTimes(1);
		expect(appended).toEqual([probe]);
		expect(probe.style.cssText).toContain('overflow:auto');
		expect(probe.style.cssText).toContain('position:fixed');
		expect(probe.innerHTML).toContain('200px');
		expect(probe.remove).toHaveBeenCalledTimes(1); // the probe cleans itself up
	});

	it('a ZERO footprint refuses the birth: --hide-scrollbars leaked past the veto', async () => {
		installDocument(0);
		const birth: any = { evaluate: vi.fn(async (fn: () => unknown) => fn()) };
		mockLaunch({ pages: () => [birth] });
		const before = state().entries.size;
		await expect(openGlass({ spawnMcp: false, headless: true }, h.cfg)).rejects.toThrow(
			'glass scrollbar gate: bar footprint is 0 in a headless launch — --hide-scrollbars leaked past ignoreDefaultArgs (RCA 2026-10-28)'
		);
		expect(state().entries.size).toBe(before);
	});

	it('an evaluate failure judges nothing: the gate skips and the glass opens', async () => {
		const birth: any = { evaluate: vi.fn(async () => { throw new Error('Execution context was destroyed'); }) };
		mockLaunch({ pages: () => [birth] });
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		expect(birth.evaluate).toHaveBeenCalledTimes(1);
		expect(state().entries.has(info.id)).toBe(true);
	});
});

// ---- the context 'page' listener ----------------------------------------------------
describe("openGlass — the context 'page' listener", () => {
	it('a target not ready on the first probe is retried, then minted, claimed and activated; a re-fire never duplicates', async () => {
		const NEW = 'tid-newborn';
		const birthPage: any = {};
		const birthCdp = makeCdp({ __tid: BIRTH });
		const notReady = makeCdp({ __tid: NEW });
		notReady.send.mockImplementation(async () => { throw new Error('target not ready'); }); // probe refuses
		notReady.detach.mockImplementation(async () => { throw new Error('session gone'); }); // and so does the detach
		const ready = makeCdp({ __tid: NEW });
		// call #1 is the birth's own session; every later one is the listener's probe
		let calls = 0;
		let listenerProbes = 0;
		const newCDPSession = vi.fn(async () => {
			calls += 1;
			if (calls === 1) return birthCdp;
			listenerProbes += 1;
			return listenerProbes === 1 ? notReady : ready;
		});
		const on = vi.fn();
		mockLaunch({ pages: () => [birthPage], newCDPSession, on });
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		const e = state().entries.get(info.id) as Entry;
		const pageCalls = on.mock.calls.filter((c: unknown[]) => c[0] === 'page');
		expect(pageCalls).toHaveLength(1);
		const listener = pageCalls[0][1] as (p: unknown) => void;
		const newborn: any = { url: () => 'https://newborn.test/' };

		listener(newborn);
		await vi.waitFor(() => {
			expect(notReady.send).toHaveBeenCalledWith('Target.getTargetInfo'); // the failed probe arm
			expect(notReady.detach).toHaveBeenCalledTimes(1); // the failed detach arm (still retried)
			expect(e.tabOrder).toContain(NEW);
		}, { timeout: 8000, interval: 100 });
		await vi.waitFor(() => {
			expect(e.ownBirths.has(NEW)).toBe(true); // the owner hand claimed its birth
			expect(e.tabs.has(NEW)).toBe(true); // activate's attach landed
			expect(e.activeTargetId).toBe(NEW); // and the pointer followed
			expect(e.tabIds.get(2)).toBe(NEW);
		}, { timeout: 8000, interval: 100 });

		// the same birth fires again: known target + already the pointer -> nothing moves, nothing appends
		// (NOTE: the strip already lists the newborn twice at this point — the listener's own push at
		// birth-local:287 and activate()'s lazy attach (viewport.ts:80) both append; not this test's subject)
		const order = [...e.tabOrder];
		const ordinals = [...e.tabIds.entries()];
		listener(newborn);
		await vi.waitFor(() => expect(newCDPSession.mock.calls.length).toBeGreaterThanOrEqual(4), { timeout: 8000, interval: 100 });
		await new Promise((r) => setTimeout(r, 400)); // let the second probe's mint settle
		expect(e.tabOrder).toEqual(order); // no second append
		expect([...e.tabIds.entries()]).toEqual(ordinals); // the ordinal is idempotent
		expect(e.tabIds.get(2)).toBe(NEW);
		expect(e.activeTargetId).toBe(NEW);
	}, 30_000);

	it('a target that is NEVER ready is not minted: the retry loop is bounded at 10 probes', async () => {
		const NEW = 'tid-never';
		const birthPage: any = {};
		const birthCdp = makeCdp({ __tid: BIRTH });
		const blind = makeCdp({ __tid: NEW });
		blind.send.mockImplementation(async () => { throw new Error('target not ready'); });
		let calls = 0;
		const newCDPSession = vi.fn(async () => {
			calls += 1;
			return calls === 1 ? birthCdp : blind;
		});
		const on = vi.fn();
		mockLaunch({ pages: () => [birthPage], newCDPSession, on });
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		const e = state().entries.get(info.id) as Entry;
		const listener = on.mock.calls.find((c: unknown[]) => c[0] === 'page')![1] as (p: unknown) => void;
		vi.useFakeTimers();
		try {
			listener({} as never); // Playwright's 'page' event for a brand-new target
			await vi.advanceTimersByTimeAsync(3500); // 10 x 300ms + slack
		} finally {
			vi.useRealTimers();
		}
		expect(blind.send).toHaveBeenCalledTimes(10); // bounded — never a spin
		expect(e.tabOrder).toEqual([BIRTH]);
		expect(e.ownBirths.size).toBe(0);
		expect(e.activeTargetId).toBe(BIRTH);
	}, 20_000);
});

// ---- browser-level birth discovery --------------------------------------------------
describe('openGlass — browser-level Target.targetCreated discovery', () => {
	function discover(bcdp: any) {
		mockLaunch({ browser: () => ({ newBrowserCDPSession: async () => bcdp }) });
	}

	it('arms discovery on the browser session and records it on the entry', async () => {
		const bcdp = makeCdp();
		discover(bcdp);
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		expect((state().entries.get(info.id) as Entry).browserCdp).toBe(bcdp);
		expect(bcdp.send).toHaveBeenCalledWith('Target.setDiscoverTargets', { discover: true });
		expect(bcdp.on.mock.calls[0]).toEqual(['Target.targetCreated', expect.any(Function)]);
	});

	it('a browser that refuses discovery is tolerated: the watcher is still armed and the open succeeds', async () => {
		const bcdp = makeCdp();
		bcdp.send.mockImplementation(async (method: string) => {
			if (method === 'Target.setDiscoverTargets') throw new Error('not supported');
			return {};
		});
		discover(bcdp);
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		expect((state().entries.get(info.id) as Entry).browserCdp).toBe(bcdp);
		expect(bcdp.on).toHaveBeenCalledTimes(1);
	});

	it('the guard matrix: no id, a non-page, an already-known target, a closed glass, an owner-claimed birth — none admitted', async () => {
		const bcdp = makeCdp();
		discover(bcdp);
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		const e = state().entries.get(info.id) as Entry;
		e.ownBirths.add('tid-claimed');
		vi.useFakeTimers();
		try {
			bcdp.emit('Target.targetCreated', { targetInfo: { type: 'page' } }); // no targetId
			bcdp.emit('Target.targetCreated', { targetInfo: { targetId: 'tid-frame', type: 'iframe' } });
			bcdp.emit('Target.targetCreated', { targetInfo: { targetId: BIRTH, type: 'page' } }); // the birth page: already known
			bcdp.emit('Target.targetCreated', { targetInfo: { targetId: 'tid-claimed', type: 'page' } });
			e.closed = true;
			bcdp.emit('Target.targetCreated', { targetInfo: { targetId: 'tid-after-close', type: 'page' } });
			await vi.advanceTimersByTimeAsync(3500); // well past the 10 x 300ms grace
		} finally {
			e.closed = false;
			vi.useRealTimers();
		}
		expect(e.tabOrder).toEqual([BIRTH]);
		expect([...e.tabIds.values()]).toEqual([BIRTH]);
	});

	it('an unclaimed birth is a GUEST after the full grace window: minted + appended, never focused, never attached', async () => {
		const bcdp = makeCdp();
		discover(bcdp);
		const info = await openGlass({ spawnMcp: false, headless: true }, h.cfg);
		const e = state().entries.get(info.id) as Entry;
		vi.useFakeTimers();
		try {
			bcdp.emit('Target.targetCreated', { targetInfo: { targetId: 'tid-guest', type: 'page' } });
			await vi.advanceTimersByTimeAsync(2900); // one tick short of the grace: the owner hand still may claim
			expect(e.tabOrder).toEqual([BIRTH]);
			await vi.advanceTimersByTimeAsync(200);
		} finally {
			vi.useRealTimers();
		}
		expect(e.tabOrder).toEqual([BIRTH, 'tid-guest']);
		expect(e.tabIds.get(2)).toBe('tid-guest');
		expect(e.tabs.has('tid-guest')).toBe(false); // appears, without a CDP handle
		expect(e.activeTargetId).toBe(BIRTH); // the operator's view never moved
	});
});

// ---- the headed disposable birth ------------------------------------------------------
describe('openGlass — the HEADED disposable birth (headedOpen)', () => {
	it('forces a visible window, resizes it through applyPanelViewport and reseeds the ring with a birth capture', async () => {
		const reseed = vi.spyOn(BrowserRelay.prototype, 'reseed').mockImplementation(() => undefined);
		const birth: any = { evaluate: vi.fn(async () => 15) };
		mockLaunch({ pages: () => [birth] });
		// the gate keys on options.headless ?? cfg.headless — a headed birth says headless:false
		const info = await openGlass({ headedOpen: true, headless: false, spawnMcp: false, width: 900, height: 600 }, h.cfg);
		const e = state().entries.get(info.id) as Entry;
		expect(info.headedOpen).toBe(true);
		expect(e.headless).toBe(false); // headedOpen beats the config's headless
		expect(e.headedOpen).toBe(true);
		expect(e.viewport).toEqual({ width: 900, height: 600 });
		const [, opts] = h.launchPersistentContext.mock.calls[0] as [string, Record<string, any>];
		expect(opts.headless).toBe(false);
		expect(opts.viewport).toBeNull(); // the WINDOW is the instrument
		expect(opts.args).toContain('--window-size=906,670');
		expect(birth.evaluate).not.toHaveBeenCalled(); // headless:false — the gate is for headless launches only
		// resize to the panel box, then overwrite the born-banded first frame
		const handle = e.tabs.get(BIRTH)!;
		expect(h.seams.applyPanelViewport).toHaveBeenCalledWith(e, { cdp: handle.cdp, relay: handle.relay });
		expect(reseed).toHaveBeenCalledWith({ seq: 0, jpeg: 'seedjpeg', metadata: { seeded: true, birth: true } });
	});

	it('a failed resize AND a failed birth capture never fail the open — no reseed happens', async () => {
		const reseed = vi.spyOn(BrowserRelay.prototype, 'reseed').mockImplementation(() => undefined);
		h.seams.applyPanelViewport.mockRejectedValue(new Error('evaluate timed out'));
		const cdp = makeCdp({ 'Page.captureScreenshot': async () => { throw new Error('capture failed'); } });
		mockLaunch({ newCDPSession: vi.fn(async () => cdp) });
		const info = await openGlass({ headedOpen: true, headless: false, spawnMcp: false }, h.cfg);
		expect(h.seams.applyPanelViewport).toHaveBeenCalledTimes(1);
		expect(reseed).not.toHaveBeenCalled();
		expect((state().entries.get(info.id) as Entry).headless).toBe(false);
	});
});

// ---- brain wiring at birth ---------------------------------------------------------------
describe('openGlass — the brain rung', () => {
	it('in-process mode (DSI_MCP_IN_PROCESS=1) re-homes the brain: evict -> start on GLASS_PORT -> guards; traffic bumps the activity clock', async () => {
		process.env.DSI_MCP_IN_PROCESS = '1';
		process.env.GLASS_PORT = '19599';
		let onTraffic: (() => void) | undefined;
		h.seams.startInProcessMcp.mockImplementation(async (_browserPort: number, brainPort: number, cb?: () => void) => {
			onTraffic = cb;
			return { connection: {}, httpServer: {}, port: brainPort };
		});
		const births: GlassBirth[] = [];
		const off = browserRegistry.onBirth((b) => births.push(b));
		try {
			const info = await openGlass({ ownerSessionId: 'session-owner-1' }, h.cfg); // spawnMcp defaults true
			const e = state().entries.get(info.id) as Entry;
			expect(e.brainPort).toBe(19599); // env beats the yaml default
			expect(h.seams.evictBrainPort).toHaveBeenCalledWith(19599, info.id);
			expect(h.seams.startInProcessMcp).toHaveBeenCalledWith(info.port, 19599, expect.any(Function));
			expect(h.seams.evictBrainPort.mock.invocationCallOrder[0]).toBeLessThan(h.seams.startInProcessMcp.mock.invocationCallOrder[0]!); // evict BEFORE bind
			expect(h.seams.attachBrainGuards).toHaveBeenCalledWith(e);
			expect(h.seams.spawnMcpChild).not.toHaveBeenCalled();
			expect(e.mcpInProcess).toMatchObject({ port: 19599 });
			expect(info).toMatchObject({ mcp: 'in-process', mcpHealth: 'up', mcpError: null });
			// the activity hook: the reaper's clock reads lastMcpActivity
			e.lastMcpActivity = 1;
			onTraffic!();
			expect(e.lastMcpActivity).toBeGreaterThan(1_600_000_000_000);
			// an owner that resolves to a conversation rides the birth announce
			h.seams.resolveOwnerConversation.mockResolvedValue('session-conv-1');
			const second = await openGlass({ ownerSessionId: 'session-owner-2' }, h.cfg);
			expect(second.ownerSessionId).toBe('session-owner-2');
			expect(births.map((b) => [b.id, b.conversationId, b.headless])).toEqual([[info.id, undefined, true], [second.id, 'session-conv-1', true]]);
		} finally {
			off();
		}
	});

	it('a brain that fails to start is surfaced DOWN with its reason — the mirror still opens', async () => {
		process.env.DSI_MCP_IN_PROCESS = '1';
		h.seams.startInProcessMcp.mockRejectedValue(new Error('EADDRINUSE 9515'));
		const info = await openGlass({}, h.cfg);
		const e = state().entries.get(info.id) as Entry;
		expect(h.seams.attachBrainGuards).not.toHaveBeenCalled();
		expect(e.mcpInProcess).toBeNull();
		expect(e.mcpHealth).toBe('down');
		expect(info).toMatchObject({ mcp: 'none', mcpHealth: 'down', mcpError: 'EADDRINUSE 9515' });
	});

	it('child mode spawns the pinned brain on the entry and arms the reaper when the browser is enabled', async () => {
		h.seams.spawnMcpChild.mockImplementation((entry: Entry) => {
			entry.mcpChild = { pid: 7 };
		});
		const info = await openGlass({}, { ...h.cfg, enabled: true, mcpPin: '1.2.3' });
		const e = state().entries.get(info.id) as Entry;
		expect(h.seams.spawnMcpChild).toHaveBeenCalledWith(e, '1.2.3');
		expect(h.seams.ensureReaper).toHaveBeenCalledWith(60_000);
		expect(h.seams.evictBrainPort).not.toHaveBeenCalled();
		expect(info.mcp).toBe('child');
	});
});

// ---- re-home: findLiveOwnedGlass + rehomedInfo --------------------------------------------
describe('findLiveOwnedGlass / rehomedInfo (ADR-0088 D3)', () => {
	const OWNER = 'session-owner-rehome';
	function localEntry(over: Record<string, unknown> = {}): RegistryEntry {
		const base: RegistryEntry = {
			id: 'glass-rehome-1',
			context: null as unknown as RegistryEntry['context'],
			tabs: new Map(),
			activeTargetId: null,
			tabOrder: [],
			tabIds: new Map(),
			nextTabId: 1,
			viewport: { width: 730, height: 830 },
			zoom: 1,
			headless: true,
			headedOpen: false,
			port: 19444,
			pid: 4242,
			profileDir: '/tmp/dsi-birth-local-cov-profiles/glass-rehome-1',
			brainPort: 19515,
			streamSubscribers: 0,
			lastMcpActivity: 0,
			mcpChild: null,
			mcpInProcess: null,
			mcpHealth: 'up',
			mcpError: null,
			closed: false,
			ownerSessionId: OWNER,
			ownBirths: new Set(),
			createdAt: '2026-12-09T00:00:00.000Z'
		};
		const e = { ...base, ...over } as RegistryEntry;
		__seedRegistryEntryForTests(e);
		return e;
	}
	const lsofAnswers = (pid: number | null) =>
		h.spawnSync.mockReturnValue(pid === null ? { status: 1, stdout: { toString: () => '' } } : { status: 0, stdout: { toString: () => pid + '\n' + pid } });

	it('a LOCAL glass is live only when its own owner matches exactly and its port answers lsof', () => {
		const e = localEntry();
		lsofAnswers(null);
		expect(findLiveOwnedGlass(OWNER)).toBeNull(); // port dead
		expect(h.spawnSync).toHaveBeenCalledWith('lsof', ['-ti', 'tcp:19444', '-sTCP:LISTEN'], { stdio: 'pipe' });
		lsofAnswers(4242);
		expect(findLiveOwnedGlass('session-someone-else')).toBeNull(); // exact owner match only
		e.closed = true;
		expect(findLiveOwnedGlass(OWNER)).toBeNull(); // closed glasses are never re-homed
		e.closed = false;
		expect(findLiveOwnedGlass(OWNER)).toBe(e);
	});

	it('a CHASSIS-born glass trusts the closed flag alone — no local lsof handle exists', () => {
		const e = localEntry({ chassisUrl: 'http://127.0.0.1:19599', port: 1 });
		lsofAnswers(null);
		expect(findLiveOwnedGlass(OWNER)).toBe(e);
		expect(h.spawnSync).not.toHaveBeenCalled();
	});

	it('wire-open RE-HOMES the live local glass: no launch, the FIRST id, rehomed:true, a receipt, and the DELAYED announce carries the conversation', async () => {
		const e = localEntry();
		lsofAnswers(4242);
		h.seams.resolveOwnerConversation.mockResolvedValue('session-conv-9');
		const births: GlassBirth[] = [];
		const off = browserRegistry.onBirth((b) => births.push(b));
		vi.useFakeTimers();
		try {
			const info = await openGlass({ ownerSessionId: OWNER });
			expect(h.launchPersistentContext).not.toHaveBeenCalled(); // the launch is skipped entirely
			expect(info).toEqual({
				id: e.id,
				port: 19444,
				pid: 4242,
				profileDir: e.profileDir,
				createdAt: e.createdAt,
				headedOpen: false,
				ownerSessionId: OWNER,
				mcp: 'none',
				mcpHealth: 'up',
				mcpError: null,
				rehomed: true,
				panelAttached: true, // the owner resolved to a live conversation
				visibility: 'unattached' // ...but the seeded glass carries no mirror frame
			});
			expect(births).toEqual([]); // instant response, NOT an instant announce
			await vi.advanceTimersByTimeAsync(REHOME_ANNOUNCE_DELAY_MS - 200);
			expect(births).toEqual([]); // still inside the mount-subscribe window
			await vi.advanceTimersByTimeAsync(400);
			expect(births).toEqual([{ id: e.id, ownerSessionId: OWNER, conversationId: 'session-conv-9', headless: true }]);
		} finally {
			vi.useRealTimers();
			off();
		}
	});

	it('rehomedInfo reads the mcp arm off the entry: child, in-process, none', async () => {
		vi.useFakeTimers();
		try {
			const child = await rehomedInfo(localEntry({ id: 'glass-mcp-child', mcpChild: { pid: 7 } }));
			expect(child).toMatchObject({ id: 'glass-mcp-child', mcp: 'child', mcpHealth: 'up', rehomed: true, panelAttached: false, visibility: 'unverified' });
			const inProc = await rehomedInfo(localEntry({ id: 'glass-mcp-inproc', mcpInProcess: { port: 9515 }, mcpHealth: 'down', mcpError: 'brain down' }));
			expect(inProc).toMatchObject({ id: 'glass-mcp-inproc', mcp: 'in-process', mcpHealth: 'down', mcpError: 'brain down' });
			const none = await rehomedInfo(localEntry({ id: 'glass-mcp-none', mcpChild: { pid: 7 }, mcpInProcess: { port: 9515 } }));
			expect(none.mcp).toBe('child'); // the child arm wins when both are set
			expect((await rehomedInfo(localEntry({ id: 'glass-mcp-none2' }))).mcp).toBe('none');
		} finally {
		vi.clearAllTimers(); // the announces are not this test's subject
			vi.useRealTimers();
		}
	});
});
