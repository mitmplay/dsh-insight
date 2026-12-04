/**
 * ADR-0095 D1/D2 — local birth (ADR-0029, ADR-0040, ADR-0041, ADR-0047) and
 * the re-home branch (ADR-0088 D3): the launch ladder, the first-frame
 * contract, the birth watchers. Sits at the top of the matrix — may use every
 * module below. registry.ts forwards open() here.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';

import { chromium, type BrowserContext, type CDPSession } from 'playwright-core';

import { readBrowserConfig, type BrowserConfig } from '$lib/server/insight-config.js';
import { disposableProfilePath, pidOfPort, writeOwnerMarker } from './chassis-shared.js';
import { BrowserRelay } from './relay.js';
import { state, mintTabId, claimOwnerBirth, admitGuestBirth, announceBirth, resolveOwnerConversation, PLAIN_IDENTITY, type OpenOptions, type BrowserSessionInfo, type RegistryEntry, type TabHandle } from './entry-state.js';
import { openViaChassis, computeGlassReceipt, freePort } from './birth-chassis.js';
import { activate } from './tabs.js';
import { applyPanelViewport } from './viewport.js';
import { ensureReaper, evictBrainPort, startInProcessMcp, attachBrainGuards, spawnMcpChild } from './brain-lifecycle.js';

/** ADR-0088 D3 — the re-home announce's mount-race delay: a page mounting
 *  at the same instant as the wire-open needs ~a second to register its
 *  floor attach; the announce waits so the re-homed panel attaches. */
export const REHOME_ANNOUNCE_DELAY_MS = 1500;

export async function openGlass(options: OpenOptions = {}, cfg: BrowserConfig = readBrowserConfig()): Promise<BrowserSessionInfo> {
	// ADR-0054 D1/D2 (Glass Chassis): the SECOND stamp. When the operator
	// exported GLASS_CHASSIS_URL, the headed glass is born on the CHASSIS
	// machine through the host companion, and the panel's existing CDP
	// relay attaches to the returned target. Unset (D5) = byte-for-byte
	// today's local launch — everything below this branch is untouched.
	const chassisUrl = process.env.GLASS_CHASSIS_URL;
	// ADR-0088 D3 — one glass per conversation: wire-open RE-HOMES, never
	// duplicates. The owner matches the LOCAL registry verbatim (the
	// chassis branch consults the local registry only); a live entry
	// (not closed, its port answering) returns the FIRST glass with
	// rehomed:true — no second profile dir is ever minted.
	const owner = options.ownerSessionId ?? null;
	if (owner !== null) {
		const existing = findLiveOwnedGlass(owner);
		if (existing !== null) return await rehomedInfo(existing);
	}
	if (chassisUrl) {
		// ADR-0095 §6: birth-chassis never imports brain-lifecycle — the reaper arm
		// that stood at the top of openViaChassis is armed here, by its caller.
		if (cfg.enabled) ensureReaper(cfg.idleMs);
		return openViaChassis(chassisUrl, options, cfg);
	}
	const id = randomUUID();
	const port = freePort(options.port);
	// The Headed Downgrade (ADR-0047 retirement amendment, 2026-11-05):
	// Shift+Click means a HEADED DISPOSABLE glass — a visible window on a
	// fresh ~/.dsi/browser-profiles profile. The real-profile mount is
	// GONE (the borrowed wipe RCA 2026-11-05): the host Chrome root is
	// never read, never mounted, never deletable from this code.
	const headless = options.headedOpen ? false : (options.headless ?? cfg.headless);
	// task 1.2: dir naming + owner marker are the SHARED birth rules — the
	// chassis companion uses the exact same functions for host-born glasses.
	const profileDir = disposableProfilePath(cfg.profileRoot, id);
	mkdirSync(profileDir, { recursive: true });
	// Owner marker (fix 2026-11-05): lets a sibling process's boot sweep
	// tell this LIVE session from an orphan (foreignLiveOwner). Best-effort
	// — a missing marker just means the dir sweeps like any legacy leftover.
	writeOwnerMarker(profileDir);

	// launchPersistentContext is the ONLY way to hand a profile dir to
	// playwright (launch() refuses --user-data-dir in args).
	// Anti-bot hardening (bug 2026-10-20: YouTube kills playback with
	// "Something went wrong" on automation-flagged browsers): drop
	// --enable-automation, mask navigator.webdriver, and prefer the REAL
	// Google Chrome (channel: 'chrome' — full codecs/Widevine; Chrome for
	// Testing lacks them). Falls back to the bundled chromium if no
	// system Chrome exists.
	// RCA 2026-10-28 (The Scrollbars Playwright Silenced): Playwright's
	// headless branch appends --hide-scrollbars to EVERY headless launch
	// (playwright-core coreBundle.js:42534) — the mirror keeps its scroll
	// behavior but loses every bar visual, and app.css's themed rails
	// cannot paint over a hidden bar. Veto it by name; the launch gate
	// below proves the veto landed.
	const ignoreDefaultArgs = ['--enable-automation', '--mute-audio', '--hide-scrollbars'];
	// ADR-0046 D3: a cloned real identity launches without the spoofed
	// userAgent/timezoneId/locale; plain launches keep today's spoofs.
	// The Headed Downgrade: a headed DISPOSABLE glass keeps the anti-bot
	// posture exactly like any glass — spoofs stay (the profile is fake
	// anyway; there is no real identity to protect).
	const identity: { userAgent?: string; timezoneId?: string; locale?: string } = PLAIN_IDENTITY;
	const launch = (useChrome: boolean) => chromium.launchPersistentContext(profileDir, {
...(useChrome ? { channel: 'chrome' as const } : {}),
headless,
ignoreDefaultArgs,
args: [
	'--no-first-run',
	'--remote-debugging-port=' + port,
	// occlusion kills compositing — a covered window stops painting,
	// and the screencast (and the glass) freezes: keep it compositing.
	// OFF-screen parking: the panel is the browser's face, the OS window
	// is the chassis
	'--disable-dev-shm-usage',
	'--disable-renderer-backgrounding',
	'--disable-background-timer-throttling',
	'--disable-backgrounding-occluded-windows',
	'--disable-blink-features=AutomationControlled',
	'--disable-features=IsolateOrigins,site-per-process',
	// the glass has no physical keys: page media must autoplay WITH
	// sound (operator report 2026-10-20 — silent headless YouTube)
	'--autoplay-policy=no-user-gesture-required',
	// ADR-0046: open the CLONED profile key, not Default - the copied
	// Secure-Preferences MACs are keyed to this profile name.
	// '--window-position=-32000,-32000', //# if on will failed the yt video
	'--window-size=' + (Math.max(200, Math.min(1920, options.width ?? 730)) + 6) + ',' + (Math.max(120, Math.min(1080, options.height ?? 830)) + 70)
],
// ADR-0041 root-cause fix (2026-10-25, the black bands): a FIXED context
// viewport is a per-session emulation override Playwright owns and
// re-asserts — it pinned the page at 730x830 FOREVER, so the round-10
// window resize moved the chassis while the page never followed, and
// every panel whose box differed letterboxed (top/bottom black bands).
// HEADED: the WINDOW is the instrument — viewport:null lets the page
// track Browser.setWindowBounds natively. HEADLESS keeps emulation
// (headless has no real window to resize).
viewport: headless
	? { width: Math.max(200, Math.min(1920, options.width ?? 730)), height: Math.max(120, Math.min(1080, options.height ?? 830)) }
	: null,
...(identity.userAgent ? { userAgent: identity.userAgent } : {}),
...(identity.timezoneId ? { timezoneId: identity.timezoneId } : {}),
...(identity.locale ? { locale: identity.locale } : {})
});
let context: BrowserContext;
try {
context = await launch(true); // real Chrome: full codecs/Widevine
} catch (chromeErr) {
// The Glass Bootstrap honest error (ADR 2026-11-05, D5): a raw Playwright
// "Executable doesn't exist" names no cure — rethrow with the revision
// family and BOTH cures, keeping the originals for the stack reader.
try {
	context = await launch(false); // no system Chrome — bundled chromium
} catch (chromiumErr) {
	throw new Error(
		'Glass browser: no browser binary. System Google Chrome failed (' +
			String((chromeErr as Error)?.message ?? chromeErr).slice(0, 120) +
			') and the bundled chromium is missing (' +
			String((chromiumErr as Error)?.message ?? chromiumErr).slice(0, 120) +
			'). Cures: install Google Chrome, or run `npx playwright@<playwright-core version from package.json> install chromium` ' +
			'(the revision must match this playwright-core pin).'
	);
}
}
const browser = context.browser();
	// persistent contexts do not expose .process(); the pid comes from the
	// port we own (lsof) — the same handle close() verifies with.
	const pid = pidOfPort(port);
	const cdp = await context.newCDPSession(context.pages()[0] ?? (await context.newPage()));
	const relay = new BrowserRelay(cdp, cfg.screencastQuality, cfg.screencastMaxFps);
	// ADR-0040: the birth page is the first tab handle; the pointer starts on it.
	const tabs = new Map<string, TabHandle>();
	let activeTargetId: string | null = null;
	try {
		const info = (await cdp.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string } };
		activeTargetId = info.targetInfo?.targetId ?? null;
	} catch {
		// best-effort — listTabs/activate recover ids via Target.getTargets later
	}
	// Glass-tab-ids (fix round 1): mint the birth ordinal BEFORE the handle
	// literal — the handle carries tabId from birth (never transiently
	// tabId-less, tsc-clean) and the maps flow straight into the entry.
	const tabIds = new Map<number, string>();
	let nextTabId = 1;
	if (activeTargetId) {
		tabIds.set(1, activeTargetId);
		nextTabId = 2;
		tabs.set(activeTargetId, { targetId: activeTargetId, tabId: 1, cdp, relay, page: context.pages()[0]! });
	}
	await relay.start();
	// A fresh profile window often shows NO first paint until interaction —
	// and screencast emits only on paint. Guarantee the first frame (and
	// give the glass a starter page) by navigating to a tiny new-tab page.
	const start = options.url ?? 'data:text/html,<title>Glass Browser</title><body style="font-family:system-ui;color:gray;display:grid;place-items:center;height:100vh;margin:0">Glass Browser — waiting for the agent</body>';
	await cdp.send('Page.enable').catch(() => undefined);
	await cdp.send('Page.navigate', { url: start }).catch(() => undefined);
	await new Promise((r) => setTimeout(r, 600)); // first paint → first frame
	// First frame is a CONTRACT, not a side effect (RCA 2026-10-23 — The
	// First Frame That Never Knocked): with pipe + --remote-debugging-port
	// both alive, Chrome sometimes starves the screencast's initial frame,
	// and screencast stays silent until the page changes → the ring is born
	// empty forever and the glass freezes on "waiting for frames…". Give a
	// healthy screencast a bounded grace, then synthesize the first frame
	// with a plain captureScreenshot and seed the ring. The port flag STAYS
	// — close()'s pid-via-lsof verification depends on it.
	if (relay.latestFrame() === null) {
		for (let i = 0; i < 10 && relay.latestFrame() === null; i += 1) {
			await new Promise((r) => setTimeout(r, 100));
		}
	}
	if (relay.latestFrame() === null) {
		const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: cfg.screencastQuality }).catch(() => null);
		if (shot) relay.seed({ seq: 0, jpeg: shot.data, metadata: { seeded: true } });
	}
	// Scrollbar-visibility gate (RCA 2026-10-28 — The Scrollbars Playwright
	// Silenced): ignoreDefaultArgs vetoes --hide-scrollbars, but that veto
	// matches by exact flag string — a Playwright rename or bundling would
	// re-hide every bar in the mirror with no error anywhere. Prove the
	// veto landed: a bare overflow:auto probe div must carry a real
	// scrollbar footprint in a HEADLESS launch (headed launches never get
	// the flag). Evaluate failures are skipped — this gate judges paint,
	// not page health; only a DEFINITIVE zero footprint throws.
	if (options.headless ?? cfg.headless) {
		const birth = context.pages()[0];
		if (birth && typeof (birth as unknown as { evaluate?: unknown }).evaluate === 'function') {
			const foot = await birth.evaluate(
				() => {
					const d = document.createElement('div');
					d.style.cssText = 'position:fixed;left:-100px;top:0;width:50px;height:50px;overflow:auto';
					d.innerHTML = '<div style="width:200px;height:200px"></div>';
					document.body.appendChild(d);
					const f = d.offsetHeight - d.clientHeight;
					d.remove();
					return f;
				}
			).catch(() => null);
			if (foot === 0) {
				throw new Error(
					'glass scrollbar gate: bar footprint is 0 in a headless launch — --hide-scrollbars leaked past ignoreDefaultArgs (RCA 2026-10-28)'
				);
			}
		}
	}

	// Env override beats the yaml default (GLASS_PORT, ex DSI_MCP_PORT; tests live in the
	// isolated 19515 range) — the operator's explicit env is still the
	// sharpest instrument (ADR-0030 D3).
	const brainPort = Number(process.env.GLASS_PORT ?? cfg.brainPort);
	if (cfg.enabled) ensureReaper(cfg.idleMs);
	const entry: RegistryEntry = {
		id, context, tabs, activeTargetId,
		// the birth page is tab 0 (D5 amendment 2026-10-27: creation order)
		tabOrder: activeTargetId ? [activeTargetId] : [],
		// Glass-tab-ids: the birth page's ordinal was minted pre-literal
		tabIds,
		nextTabId,
		// ADR-0041: the remembered viewport STARTS at the birth size — a
		// 1920x1080 default made activate() resize the window to desktop
		// scale before the panel's first viewport POST arrived.
		// 2026-10-28 revert (operator screenshot): the acae5c47 1280x800
		// downscale default LETTERBOXED portrait panels — the viewport
		// follows the panel box (syncViewport); the birth default is back
		// at the 730x830 clamps.
		viewport: { width: Math.max(200, Math.min(1920, options.width ?? 730)), height: Math.max(120, Math.min(1080, options.height ?? 830)) },
		// zoom slider: the session starts at the config knob (superseded by setZoom)
		zoom: cfg.contentZoom,
		headless,
		// ADR-0047 D4: pinned at mint — the reaper and D8 ladder read it.
		headedOpen: options.headedOpen === true,
		port, pid, profileDir,
		brainPort,
		streamSubscribers: 0,
		lastMcpActivity: Date.now(),
		mcpChild: null,
		mcpInProcess: null,
		mcpHealth: 'up',
		mcpError: null,
		closed: false,
		ownerSessionId: options.ownerSessionId ?? null,
		// ADR-0040 Amendment 4 (D-A5): the owner-hand claim set — targetIds
		// born through THIS entry's own context (the 'page' listener below).
		ownBirths: new Set<string>(),
		createdAt: new Date().toISOString()
	};
	state().entries.set(id, entry);
	// D5 amendment 2026-10-27 — a CREATED tab is followed. The brain creates
	// pages through raw Playwright (browser_tabs new), bypassing openTab's
	// activate — the operator asked for the strip to land the new tab LAST
	// AND focus it: a newborn tab is the agent's new working surface. A
	// brain tab SWITCH is still NOT followed (the original D5 rejection
	// stands — the operator's view never moves under them mid-task).
	// typeof-guard: real Playwright contexts always carry .on; the branch
	// tests' minimal fake contexts do not, and the listener is not their subject.
	if (typeof (context as unknown as { on?: unknown }).on === 'function') {
	context.on('page', (page) => {
		void (async () => {
			for (let i = 0; i < 10; i += 1) {
				await new Promise((r) => setTimeout(r, 300));
				try {
					const scdp = await context.newCDPSession(page);
					const info = (await scdp.send('Target.getTargetInfo').catch(() => null)) as { targetInfo?: { targetId?: string } } | null;
					await scdp.detach().catch(() => undefined);
					const tid = info?.targetInfo?.targetId;
					if (!tid) continue;
					if (!entry.tabOrder.includes(tid)) entry.tabOrder.push(tid);
					mintTabId(entry, tid);
					// Amendment 4 (D-A5): the owner hand claims its birth — the
					// browser-level watcher must not re-classify it as a guest.
					claimOwnerBirth(entry, tid);
					// ADR-0040 D2/D3: the follow follows only UNENGAGED tabs. If the
					// operator (or a verb) already attached this tab via handleOf and
					// moved the pointer elsewhere, the pointer must NOT be yanked back
					// when this late retry loop lands. A raw brain-created tab is never
					// pre-attached, so the original D5 amendment intent is unchanged.
					if (entry.activeTargetId !== tid && !entry.closed && !entry.tabs.has(tid)) await activate(id, tid);
					return;
				} catch {
					// target not ready yet — retry inside the loop
				}
			}
		})();
	});
	}
	// ADR-0040 Amendment 4 (D-A4/D-A5) — browser-scoped birth discovery:
	// Target.targetCreated on THIS entry's browser sees pages born through
	// ANY CDP connection (glass-url driver, future tools). A birth the
	// owner hand claims within the grace window is owner-born (the
	// 'page' listener above minted + activated it); an unclaimed birth is
	// a GUEST: mint + tabOrder append, pointer NEVER moves (appear
	// without stealing focus — operator ruling 2026-10-31). typeof-guards
	// keep the tests' fake contexts (no .browser()) on the old path.
	try {
		const browser = (context as { browser?: () => unknown }).browser?.() as
			| { newBrowserCDPSession?: () => Promise<CDPSession> }
			| undefined;
		if (browser && typeof browser.newBrowserCDPSession === 'function') {
			const bcdp = await browser.newBrowserCDPSession();
			entry.browserCdp = bcdp;
			await bcdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => undefined);
			bcdp.on(
				'Target.targetCreated',
				(evt: { targetInfo?: { targetId?: string; type?: string } }) => {
					const tid = evt?.targetInfo?.targetId;
					if (!tid || evt.targetInfo?.type !== 'page') return;
					if (entry.tabOrder.includes(tid) || entry.tabs.has(tid)) return;
					void (async () => {
						// grace match: give the owner hand its bounded window to
						// claim the birth (the 300ms x 10 retry idiom).
						for (let g = 0; g < 10; g += 1) {
							await new Promise((r) => setTimeout(r, 300));
							if (entry.closed) return;
							if (entry.ownBirths?.has(tid)) return; // owner path won
							if (entry.tabOrder.includes(tid) || entry.tabs.has(tid)) return;
						}
						admitGuestBirth(entry, tid);
					})();
				}
			);
		}
	} catch {
		// discovery is best-effort — listTabs' poll adoption remains the net
	}
	// BUG 2026-10-26c (the born-banded glass): the launch line guesses the
	// chrome offset (+6/+70) and the REAL chrome costs more - the birth
	// frame came back shorter than the panel and the bands were there
	// from frame one. Measure and compensate exactly like the resize
	// path (headed only; headless has no window to size).
	if (!entry.headless) {
		await applyPanelViewport(entry, { cdp, relay }).catch(() => undefined);
		// the ring holds the PRE-resize birth frame and the starter page
		// never repaints - reseed with a capture at the corrected size so
		// the FIRST frame the panel ever paints is already native scale
		const birthShot = (await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: cfg.screencastQuality }).catch(() => null)) as { data?: string } | null;
		if (birthShot?.data) relay.reseed({ seq: 0, jpeg: birthShot.data, metadata: { seeded: true, birth: true } });
	}

	if (options.spawnMcp ?? true) {
		if (process.env.DSI_MCP_IN_PROCESS === '1') {
			// BUGFIX 2026-10-25 (operator report: brain tabs land in a glass the
			// operator is not watching): the stable brain port (9515) is the DSH
			// preset's FIXED URL — a second glass used to scan to 9516 and the
			// agent kept driving the OLD glass. The brain is a FLOOR SINGLETON
			// (ADR-0030): a new glass RE-HOMES it — the previous holder's brain
			// is released (honestly surfaced as down) and 9515 binds HERE.
			evictBrainPort(brainPort, id);
			// D7 dev shape: the brain runs IN this process (createConnection
			// + sibling SSE listener, the README programmatic pattern)
			try {
				entry.mcpInProcess = await startInProcessMcp(entry.port, brainPort, () => {
					entry.lastMcpActivity = Date.now();
				});
				attachBrainGuards(entry);
			} catch (e) {
				entry.mcpHealth = 'down'; // graceful: the mirror still works
				entry.mcpError = (e as Error).message;
			}
		} else {
			spawnMcpChild(entry, cfg.mcpPin);
		}
	}
	const info: BrowserSessionInfo = {
		id, port, pid, profileDir, createdAt: entry.createdAt,
		headedOpen: entry.headedOpen === true,
		ownerSessionId: entry.ownerSessionId,
		mcp: entry.mcpChild ? 'child' : entry.mcpInProcess ? 'in-process' : 'none',
		mcpHealth: entry.mcpHealth,
		mcpError: entry.mcpError
	};
	// ADR-0087 D1/D2: translate the harness id at birth and stamp the
	// receipt — a resolver failure degrades to visibility:"unverified";
	// the open itself never fails.
	const conversationId = await resolveOwnerConversation(entry.ownerSessionId);
	Object.assign(info, await computeGlassReceipt(entry));
	// ADR 2026-11-30 D1: the glass announces itself at the successful-open
	// termination — failed/refused paths above never reach this line.
	announceBirth(entry, conversationId ?? undefined);
	return info;
}

/** ADR-0088 D3: the owner's LIVE registry entry — not closed, its port
 *  still answering. Exact match on ownerSessionId only (no fuzzy); a
 *  chassis-born glass trusts the closed flag (its port is the remote
 *  bridge's — no local lsof handle exists). */
export function findLiveOwnedGlass(ownerSessionId: string): RegistryEntry | null {
	for (const entry of state().entries.values()) {
		if (entry.closed) continue;
		if (entry.ownerSessionId !== ownerSessionId) continue; // exact-match only
		if (entry.chassisUrl !== undefined) return entry;
		if (pidOfPort(entry.port) !== null) return entry;
	}
	return null;
}

/** ADR-0088 D3: the re-home receipt — the FIRST glass's id, rehomed:true,
 *  a re-stamped D4 receipt, and a re-announced glass-born (a page that
 *  lost the panel re-attaches). The launch is skipped entirely. */
export async function rehomedInfo(entry: RegistryEntry): Promise<BrowserSessionInfo> {
	const info: BrowserSessionInfo = {
		id: entry.id,
		port: entry.port,
		pid: entry.pid,
		profileDir: entry.profileDir,
		createdAt: entry.createdAt,
		headedOpen: entry.headedOpen === true,
		ownerSessionId: entry.ownerSessionId,
		mcp: entry.mcpChild ? 'child' : entry.mcpInProcess ? 'in-process' : 'none',
		mcpHealth: entry.mcpHealth,
		mcpError: entry.mcpError,
		rehomed: true
	};
	Object.assign(info, await computeGlassReceipt(entry, true));
	// ADR-0088 D3: a page that lost the panel re-attaches — but a page
	// mounting in the SAME moment has not registered its wire attach yet
	// (a re-home announce is instant, unlike a 1.5 s launch): delay this
	// one announce past the mount-subscribe window so the re-homed panel
	// actually attaches. The response already carries rehomed:true.
	const conversationId = await resolveOwnerConversation(entry.ownerSessionId);
	const announceConversation = conversationId;
	setTimeout(() => {
		announceBirth(entry, announceConversation ?? undefined);
	}, REHOME_ANNOUNCE_DELAY_MS);
	return info;
}
