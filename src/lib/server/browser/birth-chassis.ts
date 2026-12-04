/**
 * ADR-0095 D1/D2 — remote birth, receipts, the mirror witness and the port
 * helpers (ADR-0054, ADR-0087, ADR-0088 D4). Free functions; imports the
 * ledger, viewport and the page verbs only — never brain-lifecycle or a
 * birth module. (The boot-time orphan sweep lives in entry-state.ts: the
 * ledger's own init calls it.)
 */
import { spawnSync } from 'node:child_process';

import { chromium } from 'playwright-core';

import type { BrowserConfig } from '$lib/server/insight-config.js';
import { glassVisibilityReceipt, type GlassReceipt, type MirrorWitness } from './conversation-resolver.js';
import { BrowserRelay } from './relay.js';
import { state, peekEntry, resolveOwnerConversation, announceBirth, type OpenOptions, type BrowserSessionInfo, type RegistryEntry, type TabHandle } from './entry-state.js';
import { applyPanelViewport } from './viewport.js';
import { pageInfo } from './page-verbs.js';

/** ADR-0088 D4 — the birth start-page literal's PREFIX (the full literal
 *  lives at the two launch sites and stays there — it is the mirror
 *  placeholder AND the visibility detector's key). */
export const GLASS_START_PAGE_PREFIX = 'data:text/html,<title>Glass Browser</title>';

export function portFree(port: number): boolean {
	return spawnSync('lsof', ['-ti', 'tcp:' + port, '-sTCP:LISTEN'], { stdio: 'pipe' }).status !== 0;
}

export function freePort(preferred?: number): number {
	if (preferred && portFree(preferred)) return preferred;
	for (let p = 9400; p < 9500; p++) if (portFree(p)) return p;
	throw new Error('no free debug port in 9400..9499');
}

/** ADR-0088 D4: the public receipt face the command response carries —
 *  recomputed per call (peek throws NO_SESSION for a dead id; the route
 *  degrades to unverified). */
export async function glassReceipt(id: string): Promise<GlassReceipt & { rehomed?: boolean }> {
	return await computeGlassReceipt(peekEntry(id));
}

/** The mirror witness from the entry's active target: frame presence,
 *  advancing frames (the seq moved since the previous probe), and the
 *  start-page check against the birth literal's prefix. */
export async function mirrorWitness(entry: RegistryEntry): Promise<Omit<MirrorWitness, 'conversationId'>> {
	const handle = entry.activeTargetId !== null ? entry.tabs.get(entry.activeTargetId) : undefined;
	const relay = handle?.relay ?? [...entry.tabs.values()][0]?.relay ?? null;
	const frame = relay?.latestFrame() ?? null;
	// frames ADVANCING: the seq moved since the previous receipt — a
	// frozen screencast is NOT live, however pretty the last frame is
	const probe = entry.visibilityProbe;
	const framesAdvancing = frame !== null && probe !== undefined && frame.seq > probe.seq;
	if (frame !== null) entry.visibilityProbe = { seq: frame.seq, at: Date.now() };
	let targetUrl: string | null = null;
	if (entry.activeTargetId !== null) {
		try {
			targetUrl = (await pageInfo(entry.id, entry.activeTargetId)).url;
		} catch {
			targetUrl = null; // a hostile page must not fail the receipt
		}
	}
	const isStartPage = targetUrl !== null && targetUrl.startsWith(GLASS_START_PAGE_PREFIX);
	return { hasFrame: frame !== null, targetUrl, isStartPage, framesAdvancing };
}

/** ADR-0088 D4: the receipt computed from the entry's OWN mirror —
 *  per call, never cached (a stale receipt is a lie about pixels).
 *  Resolver failure degrades honestly; this never throws. */
export async function computeGlassReceipt(entry: RegistryEntry, rehomed = false): Promise<GlassReceipt & { rehomed?: boolean }> {
	const conversationId = await resolveOwnerConversation(entry.ownerSessionId);
	const witness = await mirrorWitness(entry);
	const receipt = glassVisibilityReceipt({ ...witness, conversationId });
	return rehomed ? { ...receipt, rehomed: true } : receipt;
}

/**
 * ADR-0054 D2 — the chassis branch of open(): the glass is born on the
 * machine the stamp names. The companion enforces the birth rules on the
 * host side (disposable profile, one owner, writer-held); this side
 * attaches the SAME relay/screencast the local branch uses, so the
 * panel, tabs, zoom and stream modules move unchanged. Failures are
 * HONEST: an unreachable or refusing chassis throws a message naming
 * the chassis — never a silent local fallback (the operator stamped a
 * topology; hiding it would lie about where their glass lives).
 */
export async function openViaChassis(chassisUrl: string, options: OpenOptions, cfg: BrowserConfig): Promise<BrowserSessionInfo> {
	const base = chassisUrl.replace(/\/+$/, '');
	let res: Response;
	try {
		res = await fetch(base + '/open', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				width: options.width,
				height: options.height,
				ownerSessionId: options.ownerSessionId,
				// ADR-0054 D2 + operator correction (2026-11-08): the chassis
				// is where glasses are BORN, not automatically a headed
				// window factory — only the Shift+click headed open asks for
				// a visible window; a plain click stays headless (no OS
				// window, mirror only), exactly like the local path.
				headless: options.headedOpen ? false : (options.headless ?? cfg.headless)
			})
		});
	} catch (cause) {
		throw new Error(
			'glass chassis unreachable at ' + chassisUrl + ': ' +
			(cause instanceof Error ? cause.message : String(cause)) +
			' — the floor is chassis-stamped, so no local birth was attempted (ADR-0054)'
		);
	}
	if (!res.ok) {
		const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
		throw new Error(
			'glass chassis (' + chassisUrl + ') refused open: ' + res.status +
			(body?.message ? ' — ' + body.message : '')
		);
	}
	const remote = (await res.json()) as { id: string; cdpTarget: string; pid: number | null; profileDir: string };
	// ONE identity across the machine boundary: the companion's id IS the
	// registry id, so close()'s /close post addresses the right glass.
	const id = remote.id;
	// Attach the panel's existing CDP plumbing to the remote-born glass.
	const browser = await chromium.connectOverCDP(remote.cdpTarget);
	const context = browser.contexts()[0] ?? (await browser.newContext());
	const page = context.pages()[0] ?? (await context.newPage());
	const cdp = await context.newCDPSession(page);
	// ADR-0041's viewport contract, deterministic across the machine
	// boundary: a HEADLESS chassis glass gets its emulation pinned to the
	// panel's measured box at EVERY attach (defaultViewport alone can be
	// missed on a remote context, and the local path pins it via the
	// viewport option) — otherwise the mirror letterboxes (live witness
	// 2026-11-08: YouTube frame centered in black bands). HEADED glasses
	// stay window-driven — the OS window is the instrument.
	if (options.headedOpen !== true) {
		try {
			await cdp.send('Emulation.setDeviceMetricsOverride', {
				width: Math.max(200, Math.min(1920, options.width ?? 730)),
				height: Math.max(120, Math.min(1080, options.height ?? 830)),
				deviceScaleFactor: 1,
				mobile: false
			});
		} catch {
			// emulation pin is best-effort — a refusal falls back to the
			// birth viewport
		}
	}
	const relay = new BrowserRelay(cdp, cfg.screencastQuality, cfg.screencastMaxFps);
	const tabs = new Map<string, TabHandle>();
	let activeTargetId: string | null = null;
	try {
		const info = (await cdp.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string } };
		activeTargetId = info.targetInfo?.targetId ?? null;
	} catch {
		// best-effort — listTabs/activate recover ids later
	}
	const tabIds = new Map<number, string>();
	let nextTabId = 1;
	if (activeTargetId) {
		tabIds.set(1, activeTargetId);
		nextTabId = 2;
		tabs.set(activeTargetId, { targetId: activeTargetId, tabId: 1, cdp, relay, page });
	}
	await relay.start().catch(() => undefined);
	// Same starter-page + first-frame contract as the local branch (the
	// ring must never be born empty).
	const start = options.url ?? 'data:text/html,<title>Glass Browser</title><body style="font-family:system-ui;color:gray;display:grid;place-items:center;height:100vh;margin:0">Glass Browser — waiting for the agent</body>';
	await cdp.send('Page.enable').catch(() => undefined);
	await cdp.send('Page.navigate', { url: start }).catch(() => undefined);
	await new Promise((r) => setTimeout(r, 600));
	if (relay.latestFrame() === null) {
		for (let i = 0; i < 10 && relay.latestFrame() === null; i += 1) {
			await new Promise((r) => setTimeout(r, 100));
		}
	}
	if (relay.latestFrame() === null) {
		const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: cfg.screencastQuality }).catch(() => null);
		if (shot) relay.seed({ seq: 0, jpeg: (shot as { data?: string }).data ?? '', metadata: { seeded: true } });
	}
	// The "port" of a remote-born glass is the companion bridge's port
	// (the cdpTarget's) — close() and status surfaces treat it as the
	// session's address; no local pid/lsof handle exists on this machine.
	const port = Number(new URL(remote.cdpTarget).port) || 0;
	const entry: RegistryEntry = {
		id, context, tabs, activeTargetId,
		tabOrder: activeTargetId ? [activeTargetId] : [],
		tabIds,
		nextTabId,
		viewport: { width: Math.max(200, Math.min(1920, options.width ?? 730)), height: Math.max(120, Math.min(1080, options.height ?? 830)) },
		zoom: cfg.contentZoom,
		// TRUTHFUL birth mode (operator sc#1 2026-11-08): a plain click IS a
		// headless chassis glass — flagging it headed sent every resize down
		// the window-bounds path (no OS window → no-op → the mirror kept its
		// birth viewport while the panel moved on: the bottom band). The
		// truthful flags route resizes into the headless branch, which pins
		// the viewport through Playwright's own setViewportSize — the same
		// one-writer contract as the local floor (BUG 2026-11-01).
		headless: options.headedOpen !== true,
		headedOpen: options.headedOpen === true,
		port,
		pid: remote.pid ?? null,
		profileDir: remote.profileDir, // host-side path; close()'s rm guard skips it (outside the local disposable root)
		// the brain cannot attach across the companion bridge — surfaced
		// honestly (the mirror works; agents drive their own floor's glass)
		brainPort: Number(process.env.GLASS_PORT ?? cfg.brainPort),
		streamSubscribers: 0,
		lastMcpActivity: Date.now(),
		mcpChild: null,
		mcpInProcess: null,
		mcpHealth: 'down',
		mcpError: 'glass born on the chassis machine — the local brain does not attach across the bridge (ADR-0054)',
		closed: false,
		ownerSessionId: options.ownerSessionId ?? null,
		ownBirths: new Set<string>(),
		chassisUrl,
		createdAt: new Date().toISOString()
	};
	state().entries.set(id, entry);
	// Headed: measure-and-compensate the OS window chrome exactly like the
	// local birth (best-effort — a bridge hiccup must not fail the open).
	await applyPanelViewport(entry, { cdp, relay }).catch(() => undefined);
	const info: BrowserSessionInfo = {
		id, port, pid: entry.pid, profileDir: entry.profileDir, createdAt: entry.createdAt,
		headedOpen: true,
		ownerSessionId: entry.ownerSessionId,
		mcp: 'none',
		mcpHealth: entry.mcpHealth,
		mcpError: entry.mcpError
	};
	// ADR-0087 D1/D2 — the chassis branch stamps the same birth translation
	// and receipt (risk register: chassis glass receipt parity).
	const conversationId = await resolveOwnerConversation(entry.ownerSessionId);
	Object.assign(info, await computeGlassReceipt(entry));
	// ADR 2026-11-30 D1: chassis-born glasses announce too — same one fire
	// at the successful-open termination, nothing on the refusal paths.
	announceBirth(entry, conversationId ?? undefined);
	return info;
}
