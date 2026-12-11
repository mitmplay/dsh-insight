/**
 * birth-chassis.ts coverage lane (2026-12-09): the registry-level chassis
 * suites judge BRANCH SELECTION through browserRegistry.open(); this file
 * drives birth-chassis' OWN exports with their real inputs - the port
 * helpers (lsof scripted), the receipt face (glassReceipt / mirrorWitness /
 * computeGlassReceipt on a seeded entry), and openViaChassis() across its
 * refusal, fallback and best-effort arms. playwright-core is mocked, the
 * companion is a scripted fetch, and the two cross-module seams (the
 * owner->conversation resolver, pageInfo) are pass-through mocks.
 */
// @vitest-environment node
// (The |dom| project claims tests/unit/**, but the node builtin mocks below
// only reach the inlined src modules under the node environment - same
// pragma as browser-registry-chassis.test.ts / browser-registry-branch-mop.)
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	connectOverCDP: vi.fn(),
	newContext: vi.fn(),
	newPage: vi.fn(),
	/** per-CDP-method script for the current test: 'throw' refuses, 'empty' answers {}, 'window' answers a windowId */
	behaviour: {} as Record<string, 'throw' | 'empty' | 'window'>,
	shot: { data: 'seedjpeg' } as Record<string, unknown> | null,
	emitFrameOnStart: false,
	resolveConversationId: vi.fn(),
	pageInfo: vi.fn(),
	real: { pageInfo: null as unknown as (...a: unknown[]) => unknown },
	/** lsof exit statuses, consumed in order; the last one repeats */
	lsof: [] as number[],
	lsofIdx: 0,
	lsofCalls: [] as string[][],
	fetches: [] as { url: string; init?: { body?: string; method?: string } }[],
	lastCdp: null as unknown as { send: ReturnType<typeof vi.fn> },
	readCfg: vi.fn(),
	realReadCfg: null as unknown as () => unknown
}));

vi.mock('playwright-core', () => ({
	chromium: { connectOverCDP: h.connectOverCDP, launchPersistentContext: vi.fn() }
}));

vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:child_process')>();
	return {
		...actual,
		spawnSync: vi.fn((cmd: string, args: string[]) => {
			if (cmd === 'lsof') {
				h.lsofCalls.push([cmd, ...args]);
				return { status: h.lsof.length ? h.lsof[h.lsofIdx < h.lsof.length ? h.lsofIdx++ : h.lsof.length - 1] : 1 };
			}
			return actual.spawnSync(cmd, args);
		})
	};
});

vi.mock('$lib/server/insight-config.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/insight-config.js')>();
	h.realReadCfg = actual.readBrowserConfig as unknown as () => unknown;
	return { ...actual, readBrowserConfig: h.readCfg };
});

vi.mock('$lib/server/browser/conversation-resolver.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/browser/conversation-resolver.js')>();
	return { ...actual, resolveConversationId: h.resolveConversationId };
});

vi.mock('$lib/server/browser/page-verbs.js', async (importOriginal) => {
	const mod = await importOriginal<typeof import('$lib/server/browser/page-verbs.js')>();
	h.real.pageInfo = mod.pageInfo as unknown as (...a: unknown[]) => unknown;
	return { ...mod, pageInfo: h.pageInfo };
});

import {
	GLASS_START_PAGE_PREFIX,
	portFree,
	freePort,
	glassReceipt,
	mirrorWitness,
	computeGlassReceipt,
	openViaChassis,
} from '$lib/server/browser/birth-chassis.js';

import { state, onBirth, type RegistryEntry } from '$lib/server/browser/entry-state.js';
import { DEFAULT_BROWSER_CONFIG, type BrowserConfig } from '$lib/server/insight-config.js';

const CHASSIS = 'http://192.168.1.9:9560';
const CFG: BrowserConfig = {
	...DEFAULT_BROWSER_CONFIG,
	headless: true,
	contentZoom: 1,
	screencastQuality: 80,
	screencastMaxFps: 12,
	brainPort: 19515
};

const companion = {
	id: 'remote-glass-1',
	cdpTarget: 'http://192.168.1.9:9560/cdp/remote-glass-1',
	pid: 4242,
	profileDir: '/Users/mac/.dsi/browser-profiles/remotegl'
};

const sent = (method: string): Array<Record<string, unknown>> =>
	h.lastCdp.send.mock.calls.filter((c: unknown[]) => c[0] === method).map((c: unknown[]) => (c[1] ?? {}) as Record<string, unknown>);

/** A scripted CDP session: per-method behaviour from h.behaviour, a frame
 *  on startScreencast when asked, the chassis' default answers otherwise. */
function makeCdp() {
	const cdp = new EventEmitter() as EventEmitter & { send: ReturnType<typeof vi.fn> };
	cdp.send = vi.fn(async (method: string) => {
		if (h.behaviour[method] === 'throw') throw new Error(method + ' refused');
		if (method === 'Target.getTargetInfo' && h.behaviour[method] !== 'empty') return { targetInfo: { targetId: 'tid-remote' } };
		if (method === 'Page.captureScreenshot') return h.shot;
		if (method === 'Browser.getWindowForTarget' && h.behaviour[method] === 'window') return { windowId: 7 };
		if (method === 'Page.startScreencast' && h.emitFrameOnStart) {
			cdp.emit('Page.screencastFrame', { data: 'live', sessionId: 1, metadata: {} });
		}
		return {};
	});
	return cdp;
}

interface RemoteShape { contexts?: boolean; pages?: boolean }

/** The remote browser over the bridge: contexts()[0] and pages()[0] exist
 *  unless the test asks for the newContext / newPage fallbacks. */
function mockRemoteBrowser(shape: RemoteShape = {}): void {
	const cdp = makeCdp();
	h.lastCdp = cdp;
	const page = { setViewportSize: vi.fn(async () => undefined) };
	const context = {
		pages: () => (shape.pages === false ? [] : [page]),
		newPage: h.newPage.mockResolvedValue(page),
		newCDPSession: vi.fn(async () => cdp),
		close: vi.fn(async () => undefined)
	};
	h.newContext.mockResolvedValue(context);
	h.connectOverCDP.mockResolvedValue({
		contexts: () => (shape.contexts === false ? [] : [context]),
		newContext: h.newContext,
		close: vi.fn(async () => undefined)
	});
}

function stubChassis(payload: unknown = companion, respond?: () => Promise<Response>): ReturnType<typeof vi.fn> {
	const fetchMock = vi.fn(async (input: string | URL, init?: { body?: string; method?: string }) => {
		h.fetches.push({ url: String(input), init });
		if (respond) return respond();
		return { ok: true, status: 200, json: async () => payload } as unknown as Response;
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

function seededEntry(over: Partial<RegistryEntry> = {}): { entry: RegistryEntry; relay: { latestFrame(): { seq: number } | null } } {
	let seq = 0;
	const relay = { latestFrame: () => (seq > 0 ? { seq } : null) };
	const entry = {
		id: 'seeded-glass',
		context: null,
		tabs: new Map([['target-1', { targetId: 'target-1', tabId: 1, cdp: null, relay, page: null }]]),
		activeTargetId: 'target-1',
		tabOrder: ['target-1'],
		tabIds: new Map([[1, 'target-1']]),
		nextTabId: 2,
		viewport: { width: 730, height: 830 },
		zoom: 1,
		headless: true,
		headedOpen: false,
		port: 19555,
		pid: 4242,
		profileDir: '/tmp/seeded-profile',
		brainPort: 19515,
		streamSubscribers: 0,
		lastMcpActivity: Date.now(),
		mcpChild: null,
		mcpInProcess: null,
		mcpHealth: 'down',
		mcpError: null,
		closed: false,
		ownerSessionId: 'session-owner',
		ownBirths: new Set<string>(),
		chassisUrl: CHASSIS,
		createdAt: new Date().toISOString(),
		...over
	} as unknown as RegistryEntry;
	state().entries.set(entry.id, entry);
	return { entry, relay };
}

beforeEach(() => {
	h.behaviour = {};
	h.shot = { data: 'seedjpeg' };
	h.emitFrameOnStart = false;
	h.lsof = [];
	h.lsofIdx = 0;
	h.lsofCalls = [];
	h.fetches = [];
	h.connectOverCDP.mockReset();
	h.newContext.mockReset();
	h.newPage.mockReset();
	h.resolveConversationId.mockReset();
	h.resolveConversationId.mockResolvedValue('session-conv-1');
	h.pageInfo.mockReset();
	h.pageInfo.mockResolvedValue({ url: 'https://example.com/page', title: 'Example' });
	h.readCfg.mockReset();
	h.readCfg.mockImplementation(() => h.realReadCfg());
	// a fresh ledger per test - no orphan sweep touches ~/.dsi from here
	(process as unknown as { __DSI_BROWSER_STATE__?: unknown }).__DSI_BROWSER_STATE__ = { entries: new Map(), closed: new Set() };
});

afterEach(() => {
	vi.unstubAllGlobals();
	delete process.env.GLASS_PORT;
});

describe('portFree / freePort (ADR-0054, ADR-0087 port helpers)', () => {
	it('portFree asks lsof for a LISTENER on that exact tcp port: status 0 = taken, non-zero = free', () => {
		h.lsof = [0, 1];
		expect(portFree(9401)).toBe(false);
		expect(portFree(9402)).toBe(true);
		expect(h.lsofCalls).toEqual([['lsof', '-ti', 'tcp:9401', '-sTCP:LISTEN'], ['lsof', '-ti', 'tcp:9402', '-sTCP:LISTEN']]);
	});

	it('a FREE preferred port is returned as-is without scanning the band', () => {
		h.lsof = [1];
		expect(freePort(9488)).toBe(9488);
		expect(h.lsofCalls).toHaveLength(1);
	});

	it('a TAKEN preferred port falls through to the 9400 scan and returns the first free one', () => {
		h.lsof = [0, 0, 0, 1];
		expect(freePort(9488)).toBe(9402);
		expect(h.lsofCalls.map((c) => c[2])).toEqual(['tcp:9488', 'tcp:9400', 'tcp:9401', 'tcp:9402']);
	});

	it('no preferred port scans from 9400; a falsy preferred (0) is not a port', () => {
		h.lsof = [1];
		expect(freePort()).toBe(9400);
		expect(freePort(0)).toBe(9400);
		expect(h.lsofCalls.every((c) => c[2] === 'tcp:9400')).toBe(true);
	});

	it('a full band throws honestly - every one of the 100 ports was probed', () => {
		h.lsof = [0];
		expect(() => freePort()).toThrow('no free debug port in 9400..9499');
		expect(h.lsofCalls).toHaveLength(100);
		expect(h.lsofCalls[99][2]).toBe('tcp:9499');
	});
});

describe('mirrorWitness / computeGlassReceipt / glassReceipt (ADR-0088 D4)', () => {
	it('mirrorWitness: the frame, the target url and the advancing-seq probe, read from the ACTIVE tab', async () => {
		const { entry, relay } = seededEntry();
		let seq = 0;
		relay.latestFrame = () => ({ seq });
		const before = Date.now();
		const first = await mirrorWitness(entry);
		expect(first).toEqual({ hasFrame: true, targetUrl: 'https://example.com/page', isStartPage: false, framesAdvancing: false });
		// no previous probe -> honest doubt; the probe is now recorded
		expect(entry.visibilityProbe?.seq).toBe(0);
		expect(entry.visibilityProbe?.at).toBeGreaterThanOrEqual(before);
		seq = 3;
		expect((await mirrorWitness(entry)).framesAdvancing).toBe(true);
		expect((await mirrorWitness(entry)).framesAdvancing).toBe(false); // frozen again
		expect(h.pageInfo).toHaveBeenCalledWith('seeded-glass', 'target-1');
	});

	it('mirrorWitness: no active target falls back to the FIRST tab\'s relay and skips pageInfo', async () => {
		const { entry, relay } = seededEntry({ activeTargetId: null });
		relay.latestFrame = () => ({ seq: 9 });
		expect(await mirrorWitness(entry)).toEqual({ hasFrame: true, targetUrl: null, isStartPage: false, framesAdvancing: false });
		expect(h.pageInfo).not.toHaveBeenCalled();
	});

	it('mirrorWitness: no tabs at all -> no frame, null url; the start page matches by PREFIX', async () => {
		const bare = seededEntry({ tabs: new Map(), activeTargetId: null });
		expect(await mirrorWitness(bare.entry)).toEqual({ hasFrame: false, targetUrl: null, isStartPage: false, framesAdvancing: false });
		expect(bare.entry.visibilityProbe).toBeUndefined(); // nothing to probe
		// an active target id with NO tab handle still probes the page by id
		bare.entry.activeTargetId = 'target-1';
		expect(await mirrorWitness(bare.entry)).toMatchObject({ hasFrame: false, targetUrl: 'https://example.com/page' });
		h.pageInfo.mockResolvedValue({ url: GLASS_START_PAGE_PREFIX + '<body>waiting</body>', title: 'Glass Browser' });
		expect((await mirrorWitness(bare.entry)).isStartPage).toBe(true);
	});

	it('mirrorWitness: a hostile page (pageInfo throws) degrades to a null url - never fails the receipt', async () => {
		const { entry } = seededEntry();
		h.pageInfo.mockRejectedValue(new Error('Execution context was destroyed'));
		expect(await mirrorWitness(entry)).toMatchObject({ hasFrame: false, targetUrl: null, isStartPage: false });
	});

	it('computeGlassReceipt: rehomed=true stamps rehomed; the default carries no such key', async () => {
		const { entry } = seededEntry();
		const plain = await computeGlassReceipt(entry);
		expect(plain).toEqual({ panelAttached: true, visibility: 'unattached' });
		expect('rehomed' in plain).toBe(false);
		expect(await computeGlassReceipt(entry, true)).toEqual({ panelAttached: true, visibility: 'unattached', rehomed: true });
		expect(h.resolveConversationId).toHaveBeenCalledWith('session-owner');
	});

	it('computeGlassReceipt: a failing owner resolver degrades to unverified and never throws', async () => {
		const { entry } = seededEntry();
		h.resolveConversationId.mockRejectedValue(new Error('dsh down'));
		expect(await computeGlassReceipt(entry)).toEqual({ panelAttached: false, visibility: 'unverified' });
	});

	it('glassReceipt(id): the public face recomputes from the ledger entry per call', async () => {
		const { entry, relay } = seededEntry();
		const a = await glassReceipt('seeded-glass');
		const b = await glassReceipt('seeded-glass');
		expect(a).toEqual(b);
		expect(h.resolveConversationId).toHaveBeenCalledTimes(2); // never cached
		void relay;
	});

	it('glassReceipt(unknown id): rethrows the ledger\'s NO_SESSION refusal', async () => {
		await expect(glassReceipt('nope')).rejects.toMatchObject({ code: 'NO_SESSION' });
		await expect(glassReceipt('nope')).rejects.toThrow(/no such browser session/);
	});
});

describe('openViaChassis (ADR-0054 D2 - the chassis branch of open())', () => {
	it('HEADLESS plain open: posts the opener contract (trailing slash trimmed), pins the emulation, registers the entry and announces', async () => {
		const fetchMock = stubChassis();
		mockRemoteBrowser();
		const births: unknown[] = [];
		const off = onBirth((b) => births.push(b));
		const info = await openViaChassis(CHASSIS + '///', { ownerSessionId: 'session-1', width: 50, height: 5000 }, CFG);
		off();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(h.fetches[0].url).toBe(CHASSIS + '/open');
		expect(h.fetches[0].init?.method).toBe('POST');
		expect(JSON.parse(h.fetches[0].init!.body!)).toEqual({ width: 50, height: 5000, ownerSessionId: 'session-1', headless: true });
		expect(h.connectOverCDP).toHaveBeenCalledWith(companion.cdpTarget);
		// the viewport contract, clamped: 50 -> 200 wide, 5000 -> 1080 tall
		const emu = sent('Emulation.setDeviceMetricsOverride');
		expect(emu).toHaveLength(1);
		expect(emu[0]).toEqual({ width: 200, height: 1080, deviceScaleFactor: 1, mobile: false });
		// the first-frame contract: enable + navigate to the starter page, then the seed
		expect(sent('Page.navigate')[0]).toEqual({ url: expect.stringContaining('<title>Glass Browser</title>') });
		expect(sent('Page.captureScreenshot')).toHaveLength(1);
		expect(sent('Page.captureScreenshot')[0]).toEqual({ format: 'jpeg', quality: 80 });
		expect(sent('Page.startScreencast')[0]).toEqual({ format: 'jpeg', quality: 80, everyNthFrame: 3 }); // 30 / 12fps
		// the registry entry: ONE identity across the bridge, truthful flags, the bridge port
		const entry = state().entries.get('remote-glass-1') as RegistryEntry;
		expect(entry).toMatchObject({
			id: 'remote-glass-1', activeTargetId: 'tid-remote', tabOrder: ['tid-remote'], nextTabId: 2,
			viewport: { width: 200, height: 1080 }, zoom: 1, headless: true, headedOpen: false,
			port: 9560, pid: 4242, profileDir: companion.profileDir, brainPort: 19515,
			ownerSessionId: 'session-1', chassisUrl: CHASSIS + '///', mcpHealth: 'down', closed: false
		});
		expect([...entry.tabIds]).toEqual([[1, 'tid-remote']]);
		expect(entry.tabs.get('tid-remote')).toMatchObject({ targetId: 'tid-remote', tabId: 1 });
		expect(entry.mcpError).toMatch(/brain does not attach across the bridge/);
		// the response: the local contract + the D4 receipt (a seeded frame, never
		// seen ADVANCING -> honest unverified); mcp honestly none
		expect(info).toMatchObject({
			id: 'remote-glass-1', port: 9560, pid: 4242, profileDir: companion.profileDir,
			headedOpen: true, ownerSessionId: 'session-1', mcp: 'none', mcpHealth: 'down',
			panelAttached: true, visibility: 'unverified', createdAt: entry.createdAt
		});
		expect('rehomed' in info).toBe(false);
		// ADR 2026-11-30 D1: one birth announcement at the successful-open termination
		expect(births).toEqual([{ id: 'remote-glass-1', ownerSessionId: 'session-1', conversationId: 'session-conv-1', headless: true }]);
	});

	it('HEADED open (Shift+click): headless:false in the post, NO emulation pin, headed flags on the entry; explicit url navigated', async () => {
		stubChassis();
		mockRemoteBrowser();
		process.env.GLASS_PORT = '19600';
		const info = await openViaChassis(CHASSIS, { ownerSessionId: 's', headedOpen: true, url: 'https://example.com/start', width: 800, height: 600 }, { ...CFG, headless: false });
		expect(JSON.parse(h.fetches[0].init!.body!)).toMatchObject({ headless: false });
		expect(sent('Emulation.setDeviceMetricsOverride')).toHaveLength(0);
		expect(sent('Page.navigate')[0]).toEqual({ url: 'https://example.com/start' });
		const entry = state().entries.get('remote-glass-1') as RegistryEntry;
		expect(entry).toMatchObject({ headless: false, headedOpen: true, viewport: { width: 800, height: 600 }, brainPort: 19600 });
		expect(info.headedOpen).toBe(true);
	});

	it('an explicit headless:false option wins over a headless config', async () => {
		stubChassis();
		mockRemoteBrowser();
		await openViaChassis(CHASSIS, { headless: false }, CFG); // cfg true, option false
		expect(JSON.parse(h.fetches[0].init!.body!).headless).toBe(false);
		expect((state().entries.get('remote-glass-1') as RegistryEntry).headless).toBe(true); // plain click stays a headless glass
	});

	it('an explicit headless:true option wins over a HEADED config', async () => {
		stubChassis();
		mockRemoteBrowser();
		await openViaChassis(CHASSIS, { headless: true }, { ...CFG, headless: false });
		expect(JSON.parse(h.fetches[0].init!.body!).headless).toBe(true);
	});

	it('default viewport when the opener names none: 730x830', async () => {
		stubChassis();
		mockRemoteBrowser();
		await openViaChassis(CHASSIS, {}, CFG);
		expect(sent('Emulation.setDeviceMetricsOverride')[0]).toMatchObject({ width: 730, height: 830 });
		expect((state().entries.get('remote-glass-1') as RegistryEntry).viewport).toEqual({ width: 730, height: 830 });
	});

	it('chassis UNREACHABLE: an Error cause rides the throw verbatim, naming the chassis and ADR-0054', async () => {
		stubChassis(companion, async () => { throw new Error('ECONNREFUSED 192.168.1.9:9560'); });
		await expect(openViaChassis(CHASSIS, {}, CFG)).rejects.toThrow(
			'glass chassis unreachable at ' + CHASSIS + ': ECONNREFUSED 192.168.1.9:9560 — the floor is chassis-stamped, so no local birth was attempted (ADR-0054)'
		);
		expect(h.connectOverCDP).not.toHaveBeenCalled();
		expect(state().entries.size).toBe(0);
	});

	it('chassis UNREACHABLE with a non-Error cause: the cause is stringified', async () => {
		stubChassis(companion, async () => { throw 'just a string'; });
		await expect(openViaChassis(CHASSIS, {}, CFG)).rejects.toThrow(/: just a string — the floor is chassis-stamped/);
	});

	it('chassis REFUSES: the status and the companion\'s message ride the throw', async () => {
		stubChassis(companion, async () => ({ ok: false, status: 409, json: async () => ({ error: 'BUSY', message: 'writer-held' }) }) as unknown as Response);
		await expect(openViaChassis(CHASSIS, {}, CFG)).rejects.toThrow('glass chassis (' + CHASSIS + ') refused open: 409 — writer-held');
		expect(h.connectOverCDP).not.toHaveBeenCalled();
	});

	it('chassis REFUSES without a message, and with an unreadable body: both degrade to status only', async () => {
		stubChassis(companion, async () => ({ ok: false, status: 503, json: async () => ({ error: 'OVERLOADED' }) }) as unknown as Response);
		await expect(openViaChassis(CHASSIS, {}, CFG)).rejects.toThrow('refused open: 503');
		stubChassis(companion, async () => ({ ok: false, status: 500, json: async () => { throw new SyntaxError('bad json'); } }) as unknown as Response);
		await expect(openViaChassis(CHASSIS, {}, CFG)).rejects.toThrow(/refused open: 500$/);
	});

	it('bridge with NO context / NO page: newContext() and newPage() are used (lines 125-126)', async () => {
		stubChassis();
		mockRemoteBrowser({ contexts: false, pages: false });
		await openViaChassis(CHASSIS, {}, CFG);
		expect(h.newContext).toHaveBeenCalledTimes(1);
		expect(h.newPage).toHaveBeenCalledTimes(1);
		expect(state().entries.get('remote-glass-1')).toBeDefined();
	});

	it('Target.getTargetInfo refused: no active target, empty tabs/tabOrder, nextTabId stays 1, no seed needed', async () => {
		stubChassis();
		h.behaviour['Target.getTargetInfo'] = 'throw';
		h.emitFrameOnStart = true; // a live frame lands at start -> no screenshot seed
		mockRemoteBrowser();
		const info = await openViaChassis(CHASSIS, {}, CFG);
		const entry = state().entries.get('remote-glass-1') as RegistryEntry;
		expect(entry.activeTargetId).toBeNull();
		expect(entry.tabs.size).toBe(0);
		expect(entry.tabOrder).toEqual([]);
		expect(entry.tabIds.size).toBe(0);
		expect(entry.nextTabId).toBe(1);
		expect(sent('Page.captureScreenshot')).toHaveLength(0);
		// no frame relayed through a tab AND no owner named -> the honest unverified
		expect(info).toMatchObject({ panelAttached: false, visibility: 'unverified' });
		expect(h.pageInfo).not.toHaveBeenCalled();
	});

	it('Target.getTargetInfo without a targetId field: activeTargetId null too', async () => {
		stubChassis();
		h.behaviour['Target.getTargetInfo'] = 'empty';
		mockRemoteBrowser();
		await openViaChassis(CHASSIS, {}, CFG);
		expect((state().entries.get('remote-glass-1') as RegistryEntry).activeTargetId).toBeNull();
	});

	it('every best-effort step may refuse: emulation pin, screencast start, enable, navigate, seed - the open still succeeds', async () => {
		stubChassis({ ...companion, pid: null, cdpTarget: 'http://[::1]/cdp/remote-glass-1' });
		for (const m of ['Emulation.setDeviceMetricsOverride', 'Page.startScreencast', 'Page.enable', 'Page.navigate', 'Page.captureScreenshot']) h.behaviour[m] = 'throw';
		mockRemoteBrowser();
		const info = await openViaChassis(CHASSIS, {}, CFG);
		for (const m of ['Emulation.setDeviceMetricsOverride', 'Page.startScreencast', 'Page.enable', 'Page.navigate', 'Page.captureScreenshot']) expect(sent(m).length, m).toBeGreaterThan(0);
		// pid null stays null; a cdpTarget without a port -> port 0 (no local handle)
		expect(info).toMatchObject({ pid: null, port: 0 });
		expect((state().entries.get('remote-glass-1') as RegistryEntry).port).toBe(0);
	});

	it('the window measure-and-compensate step (applyPanelViewport) rejecting never fails the open (line 220 catch)', async () => {
		stubChassis();
		// no page on the handle -> the WINDOW path: a windowId is found, then
		// the layout read (cfg.contentZoom unset -> readBrowserConfig()) blows up
		h.behaviour['Browser.getWindowForTarget'] = 'window';
		mockRemoteBrowser();
		h.readCfg.mockImplementation(() => { throw new Error('config unreadable'); });
		const info = await openViaChassis(CHASSIS, {}, { ...CFG, contentZoom: undefined as unknown as number });
		expect(h.readCfg).toHaveBeenCalled();
		expect(info.id).toBe('remote-glass-1');
		expect(state().entries.has('remote-glass-1')).toBe(true);
	});

	it('a screenshot WITHOUT data seeds an empty jpeg (the ring is never born empty of a frame record)', async () => {
		stubChassis();
		h.shot = {};
		mockRemoteBrowser();
		await openViaChassis(CHASSIS, {}, CFG);
		const entry = state().entries.get('remote-glass-1') as RegistryEntry;
		const frame = entry.tabs.get('tid-remote')!.relay.latestFrame();
		expect(frame).toEqual({ seq: 1, jpeg: '', metadata: { seeded: true } }); // the relay numbers the seed itself
	});

	it('a live screencast frame at start skips the seed: the relay carries the streamed frame', async () => {
		stubChassis();
		h.emitFrameOnStart = true;
		mockRemoteBrowser();
		const info = await openViaChassis(CHASSIS, { ownerSessionId: 'session-9' }, CFG);
		expect(sent('Page.captureScreenshot')).toHaveLength(0);
		const entry = state().entries.get('remote-glass-1') as RegistryEntry;
		expect(entry.tabs.get('tid-remote')!.relay.latestFrame()).toMatchObject({ seq: 1, jpeg: 'live' });
		// a frame + an unresolved owner -> unverified (ADR-0087 default)
		expect(info).toMatchObject({ panelAttached: true, visibility: 'unverified' });
	});
});
