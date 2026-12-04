/**
 * ADR-0095 D1/D2 — page verbs: navigate, history, reload, page reads, input
 * (ADR-0031, ADR-0039, ADR-0061) and the viewport VERBS setViewport/setZoom
 * (the route-facing arms that remember the size/zoom and hand the work to
 * viewport.ts). Free functions; the entry is resolved from the ledger by id.
 */
import { readBrowserConfig, type BrowserConfig } from '$lib/server/insight-config.js';
import { BrowserRelay, type InputDispatch } from './relay.js';
import { state, peekEntry, BrowserRegistryRefusal, type TabHandle } from './entry-state.js';
import { handleOf, applyPanelViewport, repairSurfaceAfterResize, clampZoom } from './viewport.js';


/** Wait for the page's next load event, capped — the navigate idiom
 *  (a send races the context teardown otherwise) shared by reload and
 *  history travel (ADR-0031 D3/D4). */
export async function waitLoad(h: TabHandle, capMs = 3000): Promise<void> {
	await new Promise<void>((res) => {
		const on = (p: { loadEventFired?: unknown }) => {
			h.cdp.off('Page.loadEventFired', on as never);
			res();
		};
		h.cdp.on('Page.loadEventFired', on as never);
		setTimeout(res, capMs);
	});
}

/** Navigate the session's active page — public because causing page
 *  damage is the only reliable way to make screencast emit a frame.
 *  BUGFIX (ADR-0039 follow-up, 2026-10-25): at a paced cadence finer than
 *  everyNthFrame=2 (e.g. the operator's live screencastMaxFps: 10 →
 *  everyNthFrame 3), a HEADLESS single-damage navigate composites only
 *  1–2 frames and Chrome emits NOTHING — the glass froze on the old face
 *  after every header navigate. A bounded no-frame grace re-fires the
 *  deterministic captureScreenshot seed (the activate()/resize idiom):
 *  pacing still governs LIVE video; a discrete navigation always lands. */
export async function navigate(id: string, url: string, opts?: { waitLoad?: boolean; targetId?: string }): Promise<void> {
	const e = peekEntry(id);
	const h = await handleOf(e, opts?.targetId);
	await h.cdp.send('Page.enable').catch(() => undefined);
	const prevSeq = h.relay.latestFrame()?.seq ?? -1;
	if (opts?.waitLoad) {
		const loaded = waitLoad(h);
		await h.cdp.send('Page.navigate', { url });
		await loaded;
	} else {
		await h.cdp.send('Page.navigate', { url });
	}
	void seedAfterNavigate(h, prevSeq).catch(() => undefined);
}

/** The navigate path's seed arm (ADR-0039 follow-up): same bounded grace,
 *  but the synthesized replacement must land OVER the opener's synthesized
 *  frame — seed() refuses that, reseed() is the honest verb (the mirror
 *  froze on the old face after every paced navigate otherwise). */
export async function seedAfterNavigate(handle: { cdp: import('playwright-core').CDPSession; relay: BrowserRelay }, prevSeq: number): Promise<void> {
	for (let i = 0; i < 10 && (handle.relay.latestFrame()?.seq ?? -1) === prevSeq; i += 1) {
		await new Promise((r) => setTimeout(r, 100));
	}
	if ((handle.relay.latestFrame()?.seq ?? -1) !== prevSeq) return; // a real frame beat the seed
	const cfg: BrowserConfig = readBrowserConfig();
	const shot = (await handle.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: cfg.screencastQuality }).catch(() => null)) as { data?: string } | null;
	if (shot?.data) handle.relay.reseed({ seq: 0, jpeg: shot.data, metadata: { seeded: true, navigate: true } });
}

/** The history position (ADR-0031): every proxy-verb answer carries it
 *  so the header's back/forward buttons stay honest at the ends. */
export async function navInfo(id: string, targetId?: string): Promise<{ currentIndex: number; entryCount: number }> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	await h.cdp.send('Page.enable').catch(() => undefined);
	const hist = (await h.cdp.send('Page.getNavigationHistory', {})) as unknown as {
		currentIndex: number;
		entries: unknown[];
	};
	return { currentIndex: hist.currentIndex, entryCount: hist.entries.length };
}

/** The FULL navigation history of one tab (long-press dropdown,
 *  operator-approved 2026-10-28): the attached CDP session's
 *  Page.getNavigationHistory, entries as { index, url, title } — index
 *  is the LIST position the UI filters by, id is the CDP entryId the
 *  travel verb needs. Read-only; the same handleOf refusals as navInfo. */
export async function navEntries(id: string, targetId?: string): Promise<{ currentIndex: number; entries: { index: number; url: string; title: string }[] }> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	await h.cdp.send('Page.enable').catch(() => undefined);
	const hist = (await h.cdp.send('Page.getNavigationHistory', {})) as unknown as {
		currentIndex: number;
		entries: { id: number; url: string; title: string }[];
	};
	return {
		currentIndex: hist.currentIndex,
		entries: hist.entries.map((en, index) => ({ index, url: en.url, title: en.title }))
	};
}

/** TRUE history travel (long-press dropdown, operator-approved
 *  2026-10-28): Page.navigateToHistoryEntry to the entry AT the list
 *  position — never a fresh navigate, which would append a new entry
 *  and desync the dropdown from Chrome's own back/forward list. A
 *  position outside the list is an explicit refusal. */
export async function historyTravel(id: string, index: number, targetId?: string): Promise<{ currentIndex: number; entryCount: number }> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	await h.cdp.send('Page.enable').catch(() => undefined);
	const hist = (await h.cdp.send('Page.getNavigationHistory', {})) as unknown as {
		currentIndex: number;
		entries: { id: number }[];
	};
	if (!Number.isInteger(index) || index < 0 || index >= hist.entries.length) {
		throw new BrowserRegistryRefusal('NO_TARGET', 'HISTORY_INDEX — no entry at index ' + index + ' of ' + hist.entries.length);
	}
	const loaded = waitLoad(h);
	await h.cdp.send('Page.navigateToHistoryEntry', { entryId: hist.entries[index].id });
	await loaded;
	return { currentIndex: index, entryCount: hist.entries.length };
}

/** Reload the session's active page (ADR-0031 D4): Page.reload keeps
 *  the history entry, unlike re-navigating the current URL. */
export async function reload(id: string, targetId?: string): Promise<{ url: string; title: string }> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	await h.cdp.send('Page.enable').catch(() => undefined);
	const loaded = waitLoad(h);
	await h.cdp.send('Page.reload', {});
	await loaded;
	return pageInfo(id, targetId);
}

/** Travel the browser's OWN back/forward list (ADR-0031 D3):
 *  Page.getNavigationHistory picks the entry, Page.navigateToHistoryEntry
 *  is the browser's travel verb — never Runtime.evaluate('history.back()'),
 *  which races the teardown and lies about the browser-level list.
 *  Bounds refusals keep the header buttons honest at the list ends. */
export async function pageHistory(id: string, dir: 'back' | 'forward', targetId?: string): Promise<{ url: string; title: string; currentIndex: number; entryCount: number }> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	await h.cdp.send('Page.enable').catch(() => undefined);
	const hist = (await h.cdp.send('Page.getNavigationHistory', {})) as unknown as {
		currentIndex: number;
		entries: { id: number }[];
	};
	const target = dir === 'back' ? hist.currentIndex - 1 : hist.currentIndex + 1;
	if (target < 0 || target >= hist.entries.length) {
		throw new BrowserRegistryRefusal('CLOSED', 'HISTORY_END — cannot go ' + dir + ' from index ' + hist.currentIndex + ' of ' + hist.entries.length);
	}
	const loaded = waitLoad(h);
	await h.cdp.send('Page.navigateToHistoryEntry', { entryId: hist.entries[target].id });
	await loaded;
	return { ...(await pageInfo(id, targetId)), currentIndex: target, entryCount: hist.entries.length };
}

/** Race an evaluate against a cap — a hung evaluate must never wedge a
 *  route (the navigate-hang finding, spec W2 2.3 debugging). */
export async function evaluateCapped(cdp: import('playwright-core').CDPSession, expr: string, capMs = 3000): Promise<string | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const cap = new Promise<null>((res) => {
		timer = setTimeout(() => res(null), capMs);
	});
	try {
		const res = (await Promise.race([cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }), cap])) as { result?: { value?: string } } | null;
		return res ? String(res.result?.value ?? '') : null;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** The active page's url + title + inner viewport — the status strip's
 *  location read, the e2e's DOM-truth channel (the glass proves clicks
 *  by effects the page itself reports), and the viewport-follow witness
 *  (innerWidth/innerHeight prove the emulation landed, amend 2). */
export async function pageInfo(id: string, targetId?: string): Promise<{ url: string; title: string; dpr: number; innerWidth: number; innerHeight: number; playerError: string | null; mediaErrorCode: number | null }> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	// playerError/mediaErrorCode (amendment 5): the page's OWN failure
	// text (e.g. YouTube's .ytp-error-content) + the MediaError code, so
	// a site refusal is diagnosable instead of a mystery
	const raw = await evaluateCapped(h.cdp, 'JSON.stringify({ url: location.href, title: document.title, dpr: window.devicePixelRatio, innerWidth: window.innerWidth, innerHeight: window.innerHeight, playerError: (document.querySelector(".ytp-error-content-wrap-reason, .ytp-error-content, [role=alert]")?.textContent || "").trim() || null, mediaErrorCode: (document.querySelector("video")?.error?.code) ?? null })', 3000);
	if (raw === null) return { url: '(busy)', title: '(busy)', dpr: 1, innerWidth: 0, innerHeight: 0, playerError: null, mediaErrorCode: null };
	return JSON.parse(raw) as { url: string; title: string; dpr: number; innerWidth: number; innerHeight: number; playerError: string | null; mediaErrorCode: number | null };
}

/** The page element under viewport coords — the glass context menu's
 *  data pass (BUGFIX 2026-10-25: Chrome's NATIVE right-click menu is
 *  browser UI and never renders in the screencast, so DSI supplies its
 *  own menu; this tells it what the right-click landed on). */
export async function elementAt(id: string, x: number, y: number, targetId?: string): Promise<{ href: string | null; src: string | null; text: string | null; selection: string | null }> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	// ADR-0061 D4: the data pass also carries the page's SELECTION (the
	// operator selects, then right-clicks anywhere — top-level selection,
	// NOT the point's element), capped at 4096 like every wire text.
	const expr = 'JSON.stringify((() => { const sel = String(window.getSelection() ?? "").slice(0, 4096) || null; const el = document.elementFromPoint(' + Number(x) + ',' + Number(y) + '); if (!el) return { href: null, src: null, text: null, selection: sel }; const a = el.closest("a"); const img = el.closest("img"); return { href: a ? a.href : null, src: img ? (img.currentSrc || img.src) : null, text: (a && a.textContent || "").trim().slice(0, 80) || null, selection: sel }; })())';
	const raw = await evaluateCapped(h.cdp, expr, 2000);
	if (raw === null) return { href: null, src: null, text: null, selection: null };
	try {
		return JSON.parse(raw) as { href: string | null; src: string | null; text: string | null; selection: string | null };
	} catch {
		return { href: null, src: null, text: null, selection: null };
	}
}

/** ADR-0061 D8 (amendment 2026-11-12): the POINT-LESS selection read —
 *  ⌘C's wire half. No x/y point: the operator's chord targets the page's
 *  own selection, not a point. Capped, null-honest via the JSON arm. */
export async function selectionOf(id: string, targetId?: string): Promise<string | null> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	const raw = await evaluateCapped(h.cdp, 'JSON.stringify(String(window.getSelection() ?? "").slice(0, 4096) || null)', 2000);
	if (raw === null || raw === '' || raw === 'null') return null;
	try {
		return JSON.parse(raw) as string | null;
	} catch {
		return null;
	}
}

/** ADR-0061 D7 (amendment 2026-11-12): ⌘A's wire half — select-all INSIDE
 *  the glass through the Selection API (proven by CDP probe; a raw key
 *  chord is the unreliable headless class). Reports what got selected. */
export async function selectAll(id: string, targetId?: string): Promise<string | null> {
	const e = peekEntry(id);
	const h = await handleOf(e, targetId);
	const expr = 'JSON.stringify((() => { const s = window.getSelection(); if (!s) return null; s.removeAllRanges(); const r = document.createRange(); r.selectNodeContents(document.body); s.addRange(r); return String(s).slice(0, 4096) || null; })())';
	const raw = await evaluateCapped(h.cdp, expr, 2000);
	if (raw === null || raw === '' || raw === 'null') return null;
	try {
		return JSON.parse(raw) as string | null;
	} catch {
		return null;
	}
}

export async function dispatch(id: string, input: InputDispatch, targetId?: string): Promise<void> {
	// A closed id is a TOMBSTONED id — the panel gets 409 CLOSED (its
	// signal to stop), never a 404 masquerading as a typo (D8).
	if (!state().entries.has(id) && state().closed.has(id)) {
		throw new BrowserRegistryRefusal('CLOSED', 'session was closed');
	}
	const e = peekEntry(id);
	if (e.closed) throw new BrowserRegistryRefusal('CLOSED', 'session is closing');
	// async (not promise-returning) so NO_TARGET lands as a REJECTION,
	// not a synchronous throw across the route boundary
	await (await handleOf(e, targetId)).relay.dispatch(input);
}

/** Match the page viewport to the panel's glass box (ADR-0031
 *  amendment 2): the screencast frame then equals the panel size, so
 *  the mirror shows content at native scale instead of zooming a
 *  fixed default viewport. CDP-side clamps keep hostile sizes out. */
export async function setViewport(id: string, width: number, height: number, targetId?: string): Promise<void> {
	console.log('[viewport] set', id.slice(0, 8), width + 'x' + height, 'target', targetId ?? 'active');
	const w = Math.max(200, Math.min(8192, Math.round(width)));
	const h = Math.max(120, Math.min(8192, Math.round(height)));
	const e = peekEntry(id);
	// remembered so activate() re-applies the panel size on switch (D4)
	e.viewport = { width: w, height: h };
	const handle = await handleOf(e, targetId);
	await handle.cdp.send('Page.enable').catch(() => undefined);
	// the seq BEFORE the resize: freshness below is measured as "the ring
	// moved past this", not "a frame exists" — an old-aspect frame must
	// not count as a repaint (ADR-0041 D3)
	const prevSeq = handle.relay.latestFrame()?.seq ?? -1;
	await applyPanelViewport(e, handle);
	await repairSurfaceAfterResize(e, handle, prevSeq).catch(() => undefined);
}

/** Layout-scale zoom (ADR-0041 amendment, 2026-10-31): store the session
 *  scale and re-apply the panel viewport — the emulation is box/zoom, so
 *  the slider's LIVE effect rides the resize. Bad input (clampZoom null)
 *  KEEPS the current zoom and returns silently: unreachable from the wire
 *  (the route's clampZoom already answered 400) — documented keep. */
export async function setZoom(id: string, zoom: number): Promise<void> {
	const e = peekEntry(id);
	if (e.closed) throw new BrowserRegistryRefusal('CLOSED', 'session is closing');
	const clamped = clampZoom(zoom);
	if (clamped === null) return; // bad input — keep the current zoom
	e.zoom = clamped;
	const handle = await handleOf(e);
	await applyPanelViewport(e, handle);
}
