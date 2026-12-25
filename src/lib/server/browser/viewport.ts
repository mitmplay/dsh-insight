/**
 * ADR-0095 D1/D2 — sizing and the macOS repair ladder (ADR-0041, ADR-0048).
 * Free functions over the shared entry; imports the ledger only.
 *
 * handleOf (the lazy tab attach, ADR-0040 D3) lives here, not in tabs.ts: it
 * seeds the viewport at attach, and every verb that resolves a target must
 * reach it ACROSS a module boundary — the verbs-target test's 7-call seam is
 * a module mock, which an intra-module call would bypass.
 */
import type { Page } from 'playwright-core';

import { readBrowserConfig, type BrowserConfig } from '$lib/server/insight-config.js';
import { BrowserRelay } from './relay.js';
import { BrowserRegistryRefusal, mintTabId, type RegistryEntry, type TabHandle } from './entry-state.js';

/** Layout-scale zoom (ADR-0041 amendment, 2026-10-31): the zoom knob is
 *  LAYOUT SCALE — the emulated viewport is the panel box divided by the
 *  zoom, and the mirror's contain-fit does the visual shrinking. The page
 *  keeps ONE coordinate space (no CSS zoom), so every consumer's own
 *  geometry math — YouTube's seek preview included — stays truthful.
 *  Rejected: documentElement CSS zoom (the 2026-10-28..31 implementation) —
 *  Chromium hit-testing stayed correct but the PAGE's own width perception
 *  split in two, and YouTube's player computed seek previews at exactly
 *  the zoom factor off (54:58 vs 1:08:44 at 0.8). */
export function layoutViewport(width: number, height: number, zoom: number): { width: number; height: number } {
	const z = zoom > 0 ? zoom : 1;
	return {
		width: Math.max(200, Math.min(8192, Math.round(width / z))),
		height: Math.max(120, Math.min(8192, Math.round(height / z)))
	};
}

/** Live zoom slider (2026-10-28): the slider's wire bounds — null when the
 *  value is not a finite number in 0.5..1.25 (the route answers 400). */
export function clampZoom(z: unknown): number | null {
	if (typeof z !== 'number' || !Number.isFinite(z)) return null;
	if (z < 0.5 || z > 1.25) return null;
	return z;
}

/** Resolve a verb's target handle: explicit targetId, else the active tab
 *  (ADR-0040 D3 — one verb seam, optional pointer). An ENUMERATED but
 *  not-yet-attached target attaches lazily here — attach is not stream
 *  (D1): verbs may reach any tab the strip can list. */
export async function handleOf(e: RegistryEntry, targetId?: string): Promise<TabHandle> {
	const key = targetId ?? e.activeTargetId ?? undefined;
	if (!key) throw new BrowserRegistryRefusal('NO_TARGET', 'no active tab');
	const have = e.tabs.get(key);
	if (have) return have;
	// name every unmapped page's target: newCDPSession then
	// Target.getTargetInfo (no args = the session's own target).
	// RETRY window: a tab opened via raw CDP (the brain's PUT /json/new)
	// can lag Playwright's pages() by a beat — the headed proof caught a
	// first-tick NO_TARGET race (bugfix 2026-10-24).
	for (let attempt = 0; attempt < 5 && !e.tabs.has(key); attempt += 1) {
		if (attempt > 0) await new Promise((r) => setTimeout(r, 400));
		for (const page of e.context.pages()) {
			const scdp = await e.context.newCDPSession(page);
			let tid: string | null = null;
			try {
				const info = (await scdp.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string } };
				tid = info.targetInfo?.targetId ?? null;
			} catch {
				// unreachable target — drop the probe session, keep walking
			}
			if (!tid || e.tabs.has(tid)) {
				await scdp.detach().catch(() => undefined);
				continue;
			}
			const cfg: BrowserConfig = readBrowserConfig();
			const handle = { targetId: tid, cdp: scdp, relay: new BrowserRelay(scdp, cfg.screencastQuality, cfg.screencastMaxFps), page };
			void applyPanelViewport(e, handle).catch(() => undefined);
			// BUGFIX round 8: brain-created tabs must render at the PANEL's
			// viewport from birth — without this they sat at the 1920x1080
			// launch default and the mirror showed them small and cut off
			await scdp.send('Page.enable').catch(() => undefined);
			await applyPanelViewport(e, { cdp: scdp, relay: handle.relay, page }).catch(() => undefined);
			const ord = mintTabId(e, tid);
			e.tabs.set(tid, { ...handle, tabId: ord });
			(e.tabOrder ??= []).push(tid); // self-heals hand-built test entries
			if (tid === key) break;
		}
	}
	const h = e.tabs.get(key);
	if (!h) throw new BrowserRegistryRefusal('NO_TARGET', 'no such tab: ' + key);
	return h;
}

/** Apply the remembered panel viewport by RESIZING THE WINDOW (round 10:
 *  emulation-on-headed renders the page centered in the big off-screen
 *  window — the small/cut-off mirror). Also clears any stale override. */
/** Resize the glass's WINDOW to the panel size and clear emulation.
 *  ROUND 10 (the REAL small/cut-off root cause, headed-proven):
 *  Emulation.setDeviceMetricsOverride on HEADED chrome renders the
 *  emulated viewport CENTERED INSIDE the physical off-screen window
 *  (black around it) and the screencast captures the whole window —
 *  the mirror shows a tiny page. Resizing the WINDOW itself makes the
 *  page fill it natively; the panel is the window's face (ADR-0029 D1).
 *  Re-asserted on every attach/switch/setViewport (round 11: something
 *  re-expands the window — the mirror shrinks again — so this is now
 *  idempotent and called from all three paths). */
export async function applyPanelViewport(e: RegistryEntry, handle: { cdp: import('playwright-core').CDPSession; relay?: BrowserRelay; page?: Page }): Promise<void> {
	await handle.cdp.send('Page.enable').catch(() => undefined);
	// ADR-0041 headless arm: headless Chrome has no real window AND
	// Playwright owns the launch viewport emulation - a raw CDP override
	// from a sibling session gets re-asserted over (innerWidth stayed
	// pinned at the birth size in the live proof). The viewport MUST go
	// through the Playwright API on the handle, whose state stays
	// authoritative - no fight, no re-assert.
	if (e.headless && handle.page) {
		// Layout-scale zoom (ADR-0041 amendment): emulate box/zoom — the
		// mirror's contain-fit does the visual shrinking; the page keeps ONE
		// coordinate space (no CSS zoom to split its geometry math).
		const lv = layoutViewport(e.viewport.width, e.viewport.height, e.zoom ?? readBrowserConfig().contentZoom);
		// BUG 2026-11-01 (full-suite only): the 2.5s race below ABANDONED a
		// slow setViewportSize — but the call keeps flying and its own
		// internal Emulation.setDeviceMetricsOverride then lands OVER the
		// pinned override the resize repair sets next. Under CPU load
		// innerWidth settled at 625 = 500/0.8 (the layout viewport) instead
		// of the requested 500. Hold the promise and drain the straggler
		// (bounded ceiling) before this method returns.
		const resized = handle.page.setViewportSize({ width: lv.width, height: lv.height }).catch(() => undefined);
		await Promise.race([resized, new Promise((res) => setTimeout(res, 2500))]);
		await Promise.race([resized, new Promise((res) => setTimeout(res, 5000))]);
		// BUG 2026-10-26 (operator sc#7, THE headless root cause): the
		// compositor surface lags the emulation resize — inner said 869
		// while every frame stayed 782, so the mirror letterboxed forever.
		// The raw sibling-session override this arm used to also send is
		// GONE as of 2026-11-01: it rode a SECOND CDP connection, and
		// cross-connection ordering is not guaranteed — under full-suite
		// load it landed AFTER the repair's pin and rolled the page back
		// (innerWidth settled at 625 = 500/0.8).
		// BUG 2026-11-02 (live glass, RCA Bug 3): setViewportSize alone is
		// NOT enough — measured live, the surface stayed 87px short of the
		// metrics (inner 552x698, frames 552x611) across every resize, the
		// headed ladder cannot run here (headless window bounds are PINNED
		// to the emulated viewport — setWindowBounds past it is refused),
		// and the bounce does not heal it. The cure, re-proven live:
		// re-assert Emulation.setDeviceMetricsOverride after the drained
		// resize — the surface repaints at the requested size on the next
		// capture. Sent on a PAGE-SCOPED session (one connection, ordered
		// with Playwright's own writes), never the sibling connection —
		// the 2026-11-01 ordering trap does not apply.
		try {
			const cdp = await handle.page.context().newCDPSession(handle.page);
			const dprEval = await Promise.race([
				handle.page.evaluate('devicePixelRatio').catch(() => 1),
				new Promise((res) => setTimeout(() => res(1), 500))
			]);
			await cdp.send('Emulation.setDeviceMetricsOverride', {
				width: lv.width,
				height: lv.height,
				deviceScaleFactor: typeof dprEval === 'number' && dprEval > 0 ? dprEval : 1,
				mobile: false
			}).catch(() => undefined);
		} catch {
			// best-effort: a unit-mock page has no context(), a dead page has
			// no surface — setViewportSize already ran, the verb still holds
		}
		return;
	}
	const race = async (p: Promise<unknown>, fb: unknown): Promise<unknown> => await Promise.race([p.catch(() => fb), new Promise((res) => setTimeout(() => res(fb), 2500))]);
	const anyCdp = handle.cdp as { send: (method: string, params?: unknown) => Promise<unknown> };
	const dims = (await race(anyCdp.send('Runtime.evaluate', { expression: 'JSON.stringify({ oh: window.outerHeight - window.innerHeight, ow: window.outerWidth - window.innerWidth })', returnByValue: true }), null)) as { result?: { value?: string } } | null;
	// start from the LEARNED offset (the repair's feedback loop may have
	// measured the real one) and refine with a live evaluate when it answers
	let chromeH = e.chrome?.h ?? 0;
	let chromeW = e.chrome?.w ?? 0;
	try { const d = JSON.parse((dims && dims.result && dims.result.value) || '{}'); const oh = Number(d.oh) || 0; const ow = Number(d.ow) || 0; if (oh > 0 || ow > 0) { chromeH = oh; chromeW = ow; } } catch { /* keep learned */ }
	const anyCdp2 = handle.cdp as { send: (method: string, params?: unknown) => Promise<unknown> };
	const win = await windowIdOf(anyCdp2, race);
	if (win && win.windowId) {
		const lv = layoutViewport(e.viewport.width, e.viewport.height, e.zoom ?? readBrowserConfig().contentZoom);
		await race(anyCdp2.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { width: Math.max(200, lv.width + chromeW), height: Math.max(120, lv.height + chromeH), windowState: 'normal' } }), null);
		if (chromeW > 0 || chromeH > 0) e.chrome = { w: chromeW, h: chromeH }; // remember the real offset
		const check = (await race(anyCdp2.send('Browser.getWindowForTarget', { targetId: e.activeTargetId }), null)) as { bounds?: { width?: number; height?: number } } | null;
		console.log('[window] resized ->', JSON.stringify(check && check.bounds ? check.bounds : check), 'want', lv.width + chromeW, 'x', lv.height + chromeH);
	} else {
		console.log('[window] no windowId — resize skipped (raced out)');
	}
	await race(anyCdp2.send('Emulation.clearDeviceMetricsOverride'), null);
}

/** ADR-0041 D3 + the surface-lag repair (BUG 2026-10-26): a resize must
 *  REPAINT at the REQUESTED size, not just emit SOME fresh frame. Two
 *  failure shapes live here:
 *  1. the SILENT page — the screencast speaks only on change, so a
 *     static page never repaints (the 2026-10-25 black bands);
 *  2. the STALE SURFACE — a headed off-screen window takes the new
 *     RENDERER size but macOS never reallocates the compositor surface:
 *     every frame (even captureScreenshot) keeps arriving at the OLD
 *     height, and the panel letterboxes it (the operator's top/bottom
 *     bands at every height grow). Measured: 53 frames over 6s all at
 *     the old 832 while innerHeight was 919; captureScreenshot agreed
 *     with the stale surface. A window-state BOUNCE (minimize ->
 *     normal — invisible at -32000,-32000) forces the window server to
 *     reallocate; frames then arrive at the requested size.
 *  Ladder: grace for a frame whose JPEG dims MATCH the request ->
 *  bounce (headed only) -> second grace -> deterministic
 *  captureScreenshot reseed (reseed: a stale REAL frame may sit atop
 *  the ring, and seed() refuses to cover one). Capped throughout —
 *  nothing here may hang the verb (the 2.5s rule). */
export async function repairSurfaceAfterResize(e: RegistryEntry, handle: { cdp: import('playwright-core').CDPSession; relay: BrowserRelay; page?: Page }, prevSeq: number): Promise<void> {
	const want0 = { w: e.viewport.width, h: e.viewport.height };
	// BUG 2026-11-02b (live glass, RCA Bug 3 round 2): the frames that
	// arrive are the EMULATED viewport's size (layoutViewport = box/zoom,
	// ADR-0041 amendment 2) — comparing them against the raw BOX made
	// matched() impossible under contentZoom != 1: the ladder exhausted
	// on every resize, its chrome learning never stuck (observed: bounds
	// frozen at lv+15 while the real chrome is 87), and the mirror
	// letterboxed forever. The ladder speaks the emulation's units: want
	// IS the layout viewport now (bounds math, match gate, learning).
	const lvw = layoutViewport(want0.w, want0.h, e.zoom ?? readBrowserConfig().contentZoom);
	const want = { w: lvw.width, h: lvw.height };
	// JPEG SOF scan - every frame's true pixel dims, with or without
	// screencast metadata. The first cut treated unknown dims as FRESH;
	// the birth reseed (no deviceWidth in its metadata) then matched its
	// own stale surface and the repair skipped itself (operator sc#3:
	// surface 733x782 under inner 733x869).
	const dimsOf = (f: ReturnType<BrowserRelay['latestFrame']>): { w: number; h: number } | null => {
		if (!f) return null;
		const md = f.metadata as { deviceWidth?: unknown; deviceHeight?: unknown } | undefined;
		const mw = Number(md?.deviceWidth);
		const mh = Number(md?.deviceHeight);
		if (Number.isFinite(mw) && Number.isFinite(mh) && mw > 0 && mh > 0) return { w: mw, h: mh };
		const b = Buffer.from(f.jpeg, 'base64');
		let i = 2;
		while (i < b.length - 9) {
			if (b[i] !== 0xff) { i += 1; continue; }
			const marker = b[i + 1];
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
				return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
			}
			i += Math.max(2, b.readUInt16BE(i + 2));
		}
		return null;
	};
	// BUG 2026-12-25 (unit pin on a Retina display): Page.captureScreenshot
	// answers in DEVICE pixels (2x there) while `want` and the window bounds
	// are CSS px. Compared raw, a CONVERGED surface read as a miss (capture
	// 1250x1750 against want 625x875 at bounds 625x1018) and the ABSOLUTE
	// correction below zeroed the learned chrome (1018 - 1750 < 0) and
	// SHRANK the window to the bare want — the surface then sat exactly one
	// chrome short (732 for 875). Stream frames are not affected: their
	// metadata deviceWidth/Height are already DIP (CSS px); only a raw JPEG
	// capture needs the page's own devicePixelRatio divided out. Lazy and
	// Lazy, bounded, and sync-throw safe: a page without evaluate (or one
	// that throws before promising) falls back to dpr=1 instead of aborting
	// the repair (regression observed 2026-12-25 in the unit doubles).
	const askDpr = (): Promise<number> => {
		const p: { evaluate?: (expr: string) => Promise<unknown> } | undefined = handle.page as unknown as
			| { evaluate?: (expr: string) => Promise<unknown> }
			| undefined;
		if (typeof p?.evaluate !== 'function') return Promise.resolve(1);
		try {
			return Promise.resolve(p.evaluate!('devicePixelRatio')).then(
				(v: unknown) => (typeof v === 'number' && v > 0 ? v : 1),
				() => 1
			);
		} catch {
			return Promise.resolve(1);
		}
	};
	const dprP: Promise<number> = Promise.race([askDpr(), new Promise<number>((res) => setTimeout(() => res(1), 500))]);
		new Promise<number>((res) => setTimeout(() => res(1), 500))
	/** A raw capture's dims in CSS px (device px / devicePixelRatio). */
	const captureDims = async (jpeg: string): Promise<{ w: number; h: number } | null> => {
		const d = dimsOf({ jpeg, metadata: {} } as ReturnType<BrowserRelay['latestFrame']>);
		if (!d) return null;
		const s = await dprP;
		return s === 1 ? d : { w: Math.round(d.w / s), h: Math.round(d.h / s) };
	};
	// The match gate carries the SAME +-2px tolerance as the panel's
	// viewport gate (BUGFIX 2026-10-26b, operator sc#1: a 1px width
	// drift fired the bounce, and the minimize/restore came back SHORT —
	// the cure became the cutoff). A resize is only 'stale' when the
	// surface misses the request by a VISIBLE margin.
	const matched = (): boolean => {
		const f = handle.relay.latestFrame();
		if (!f || f.seq === prevSeq) return false; // no fresh frame yet
		const d = dimsOf(f);
		return d !== null && Math.abs(d.w - want.w) < 3 && Math.abs(d.h - want.h) < 3; // unknown dims = NOT matched (never skip the repair)
	};
	for (let i = 0; i < 10 && !matched(); i += 1) {
		await new Promise((r) => setTimeout(r, 100));
	}
	if (matched()) return;
	if (e.headless) {
		// HEADLESS backstop: no window to bounce or flash — the forcing
		// move is the explicit override (see applyPanelViewport). Left in
		// place; Playwright's own setViewportSize asserts the same size.
		const raceH = async <T>(p: Promise<T>, fb: T): Promise<T> => {
			const timeout = new Promise<T>((res) => setTimeout(() => res(fb), 2500));
			return await Promise.race([p.catch(() => fb), timeout]);
		};
		// Pin through PLAYWRIGHT only (BUG 2026-11-01): the raw sibling-
		// session Emulation override this used to send races the Playwright
		// connection's own writes — cross-connection CDP order is not
		// guaranteed, and under full-suite load the stale zoom-scaled size
		// (box/zoom = 625x500 for a 500x400 box at contentZoom 0.8)
		// executed last, settling innerWidth at 625 forever. One writer
		// (Playwright) makes the final state deterministic: 500x400.
		if (handle.page) await raceH(handle.page.setViewportSize({ width: want.w, height: want.h }).catch(() => undefined).then(() => null as null), null);
		await new Promise((r) => setTimeout(r, 400));
		const shotH = (await raceH(handle.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: readBrowserConfig().screencastQuality }).catch(() => null), null)) as { data?: string } | null;
		if (shotH?.data) handle.relay.reseed({ seq: 0, jpeg: shotH.data, metadata: { seeded: true, resize: true } });
		return;
	}
	if (!e.headless) {
		const race = async <T>(p: Promise<T>, fb: T): Promise<T> => {
			const timeout = new Promise<T>((res) => setTimeout(() => res(fb), 2500));
			return await Promise.race([p.catch(() => fb), timeout]);
		};
		const anyCdp = handle.cdp as { send: (method: string, params?: unknown) => Promise<unknown> };
		const win = await windowIdOf(anyCdp, race, e.activeTargetId ?? undefined);
		if (win?.windowId) {
			// STEP 1 — the chrome-offset FEEDBACK loop (operator sc#4, the
			// decisive find): bounds can already be CORRECT (733x869) while
			// the surface shows 733x782 — the one-shot chrome measurement
			// answered 0 and the window's PAGE area is 87px short. The
			// renderer's innerHeight lies; the SURFACE frame is the truth.
			// captureScreenshot forces a fresh surface read even on a static
			// page, so the loop verifies against CAPTURES, not stream frames:
			// adjust the learned offset by the miss and re-set, up to 3 times.
			let cw = e.chrome?.w ?? 0;
			let ch = e.chrome?.h ?? 0;
			console.log('[surface] ladder start want', want.w + 'x' + want.h, 'learned chrome', cw + '/' + ch);
			for (let i = 0; i < 3; i += 1) {
				await race(anyCdp.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { width: Math.max(200, want.w + cw), height: Math.max(120, want.h + ch), windowState: 'normal' } }), null);
				await new Promise((r) => setTimeout(r, 350));
				const shot = (await race(anyCdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }), null)) as { data?: string } | null;
				// FALLBACK: a failed/timed-out capture on this connection must
				// not corrupt the chrome learning (observed: ch frozen at 15
				// while the real chrome is 87) — the relay's latest STREAM
				// frame is the same surface truth.
				let d = shot?.data ? await captureDims(shot.data) : null;
				if (!d) d = dimsOf(handle.relay.latestFrame());
				if (d && Math.abs(d.w - want.w) < 3 && Math.abs(d.h - want.h) < 3) {
					console.log('[surface] iter', i, 'converged: capture', d.w + 'x' + d.h, 'chrome', cw + '/' + ch);
					e.chrome = { w: cw, h: ch }; // learned — later resizes start warm
					// a STATIC page never repaints: the ring still holds the
					// pre-resize frame — reseed with the verified capture so the
					// mirror actually shows the corrected surface
					if (shot?.data) handle.relay.reseed({ seq: 0, jpeg: shot.data, metadata: { seeded: true, resize: true } });
					return;
				}
				console.log('[surface] iter', i, 'miss: capture', d ? d.w + 'x' + d.h : 'null', 'at bounds', (want.w + cw) + 'x' + (want.h + ch));
				if (!d) continue; // a failed capture must not end the loop
				// ABSOLUTE correction (not accumulated deltas): the REAL chrome
				// offset is exactly currentBounds − capturedSurface. Derive it
				// and set want + realChrome in one shot — immune to compounding
				// errors when a capture lags a beat behind the resize.
				const cur = (await race(anyCdp.send('Browser.getWindowForTarget', { targetId: e.activeTargetId }), null)) as { bounds?: { width?: number; height?: number } } | null;
				if (cur?.bounds?.width && cur?.bounds?.height) {
					cw = Math.max(0, cur.bounds.width - d.w);
					ch = Math.max(0, cur.bounds.height - d.h);
				} else {
					cw += Math.max(0, want.w - d.w);
					ch += Math.max(0, want.h - d.h);
				}
			}
			e.chrome = { w: cw, h: ch };
			// ADR-0041 Amendment 5 (2026-11-07): a HEADED session keeps STEP 1
			// and the final reseed, and SKIPS the bounce + flash/park below —
			// the ladder may RESIZE a headed window, never move or hide it
			// (the operator's Shift-click asked to see it where Chrome opened it).
			if (e.headedOpen === true) {
				console.log('[surface] headed session — bounce+flash skipped (ADR-0041 Amendment 5)');
			} else {
			// STEP 2 — the surface BOUNCE: with the bounds correct and the
			// surface still stale, force the window server to reallocate.
			await race(anyCdp.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { windowState: 'minimized' } }), null);
			await race(anyCdp.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { windowState: 'normal' } }), null);
			// re-assert the exact bounds AFTER restore — the restore itself
			// may have landed short
			await race(anyCdp.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { width: Math.max(200, want.w + cw), height: Math.max(120, want.h + ch), windowState: 'normal' } }), null);
			await new Promise((r) => setTimeout(r, 300));
			for (let i = 0; i < 10 && !matched(); i += 1) {
				await new Promise((r) => setTimeout(r, 100));
			}
			if (matched()) return;
			// STEP 3 — the on-screen FLASH (operator sc#5): a window resized
			// while parked at -32000 can leave even the PAINT stale — renderer
			// and layout correct, compositor showing an old-era frame, and
			// minimize/restore does not heal it (measured live: bounds and
			// layout 859x905, the mirror painting a 500px-era page). macOS
			// resizes reliably only what it can see: flash the window
			// on-screen ~400ms, then re-park. LAST RESORT — it briefly shows
			// a Chrome window, accepted only after steps 1-2 failed.
			const parked = { width: Math.max(200, want.w + cw), height: Math.max(120, want.h + ch), windowState: 'normal' };
			await race(anyCdp.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { ...parked, left: 10, top: 10 } }), null);
			await new Promise((r) => setTimeout(r, 400));
			await race(anyCdp.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { ...parked, left: -32000, top: -32000 } }), null);
			await new Promise((r) => setTimeout(r, 300));
			for (let i = 0; i < 10 && !matched(); i += 1) {
				await new Promise((r) => setTimeout(r, 100));
			}
			if (matched()) return;
			console.log('[surface] ladder exhausted: bounce+flash ran, stream frames still', (() => { const d = dimsOf(handle.relay.latestFrame()); return d ? d.w + 'x' + d.h : 'unknown'; })());
			} // the headed/headless chassis fork (ADR-0041 Amendment 5)
		}
	}
	const cfg: BrowserConfig = readBrowserConfig();
	const shot = (await handle.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: cfg.screencastQuality }).catch(() => null)) as { data?: string } | null;
	const fd = shot?.data ? await captureDims(shot.data) : null;
	console.log('[surface] final reseed capture:', fd ? fd.w + 'x' + fd.h : 'null', 'want', want.w + 'x' + want.h);
	if (shot?.data) handle.relay.reseed({ seq: 0, jpeg: shot.data, metadata: { seeded: true, resize: true } });
}

/** The window id, retried — Target.getWindowForTarget on a Playwright
 *  page session races out on a COLD headed launch (measured in the
 *  surface-lag test: both resizes skipped, the birth window kept its
 *  size). Three bounded tries; the caller's race caps still apply. */
export async function windowIdOf(
	anyCdp: { send: (method: string, params?: unknown) => Promise<unknown> },
	race: (p: Promise<unknown>, fb: unknown) => Promise<unknown>,
	targetId?: string
): Promise<{ windowId?: number } | null> {
	for (let i = 0; i < 3; i += 1) {
		// Two protocol spellings: a Playwright page session does NOT carry
		// Target.getWindowForTarget (measured — the method is missing), the
		// flat browser-session attach does; Browser.getWindowForTarget is
		// the inverse. Try both before giving up.
		const t = (await race(anyCdp.send('Target.getWindowForTarget'), null)) as { windowId?: number } | null;
		if (t && t.windowId) return t;
		const b = (await race(anyCdp.send('Browser.getWindowForTarget', targetId ? { targetId } : {}), null)) as { windowId?: number } | null;
		if (b && b.windowId) return b;
		await new Promise((r) => setTimeout(r, 500));
	}
	return null;
}
