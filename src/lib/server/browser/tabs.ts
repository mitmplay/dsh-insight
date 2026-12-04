/**
 * ADR-0095 D1/D2 — the tab book (ADR-0040): handles, ordinals in motion, the
 * active face. Free functions over the shared entry; the entry is resolved
 * from the ledger by id. Never imports a birth or lifecycle module.
 */
import type { CDPSession } from 'playwright-core';

import { readBrowserConfig, type BrowserConfig } from '$lib/server/insight-config.js';
import { BrowserRelay } from './relay.js';
import { peekEntry, mintTabId, healPreserveOrdinal, retireTabId, resolveTab, BrowserRegistryRefusal, type RegistryEntry, type TabRef } from './entry-state.js';
import { handleOf, applyPanelViewport } from './viewport.js';
import { pageInfo, navigate } from './page-verbs.js';


/** BUG 2026-10-27 (brain churn leaves stale handles): the registry's
 *  cached CDP sessions can DIE while the pages live on (brain re-home,
 *  MCP client reconnect) — listTabs then answers empty, every verb
 *  NO_TARGETs, and the mirror starves on one frozen frame. Heal: re-probe
 *  every live page with a FRESH CDP session, replace dead handles, and
 *  remap the pointer when its target is gone. Called from listTabs when
 *  enumeration comes back empty — the panel's 2s poll then heals the
 *  whole session without operator action. */
export async function healHandles(e: RegistryEntry): Promise<void> {
	for (const page of e.context.pages()) {
		let scdp: CDPSession | null = null;
		let tid: string | null = null;
		try {
			scdp = await e.context.newCDPSession(page);
			const info = (await scdp.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string } };
			tid = info.targetInfo?.targetId ?? null;
		} catch {
			continue; // page unreachable — leave it to the next poll
		}
		if (!tid || !scdp) {
			await scdp?.detach().catch(() => undefined);
			continue;
		}
		const old = e.tabs.get(tid);
		if (old) {
			const dead = await old.cdp.send('Target.getTargetInfo').then(() => false).catch(() => true);
			if (!dead) {
				await scdp.detach().catch(() => undefined);
				continue; // cached handle healthy — nothing to heal
			}
			old.relay.stop();
			await old.cdp.detach().catch(() => undefined);
			const cfg: BrowserConfig = readBrowserConfig();
			// Glass-tab-ids: the fresh handle keeps the tab's ordinal — the
			// value is rewritten to the new targetId, the key never moves.
			const ord = healPreserveOrdinal(e, tid, tid);
			e.tabs.set(tid, { targetId: tid, tabId: ord, cdp: scdp, relay: new BrowserRelay(scdp, cfg.screencastQuality, cfg.screencastMaxFps), page });
			if (!e.tabOrder.includes(tid)) e.tabOrder.push(tid);
		} else {
			// unknown live page — drop the probe; handleOf attaches lazily
			await scdp.detach().catch(() => undefined);
		}
	}
	if (e.activeTargetId && !e.tabs.has(e.activeTargetId)) {
		e.activeTargetId = [...e.tabs.keys()][0] ?? null;
	}
}

/** Enumerate the context's page targets (ADR-0040 D5 feed) — type:page
 *  only; iframes/omnibox/service workers are chrome noise (wire capture
 *  2026-10-24). Mirror-lifecycle (ADR "The Mirror Must Face a Living
 *  Tab", D1/D2): enumeration ADOPTS unknown live pages (mint + lazy
 *  seam — survivors' ordinals never move) and RE-POINTS the active
 *  pointer when its target is gone, re-seeding the mirror through
 *  activate's idiom — the panel never faces a corpse (the 2026-10-28
 *  frozen-frame bug). */
export async function listTabs(id: string): Promise<{ tabId: number; targetId: string; url: string; title: string; active: boolean }[]> {
	const e = peekEntry(id);
	const pickSrc = (): CDPSession | null =>
		(e.activeTargetId ? e.tabs.get(e.activeTargetId) : null)?.cdp ?? [...e.tabs.values()][0]?.cdp ?? null;
	const readTargets = async (h: CDPSession): Promise<{ targetId: string; type: string; url: string; title: string }[] | null> => {
		const res = (await h.send('Target.getTargets').catch(() => null)) as { targetInfos?: { targetId: string; type: string; url: string; title: string }[] } | null;
		return res?.targetInfos ?? null; // null = the handle itself is dead
	};
	let src = pickSrc();
	let infos = (src ? await readTargets(src) : null) ?? [];
	if (infos === null || (infos.length === 0 && e.context.pages().length > 0)) {
		// stale-handle state (brain churn, target death) — heal known
		// handles once, then re-read; adoption below covers survivors the
		// map never knew (the 2026-10-28 gap: heal dropped unknowns).
		await healHandles(e);
		src = pickSrc();
		infos = (src ? await readTargets(src) : null) ?? [];
	}
	let pages = infos.filter((t) => t.type === 'page');
	if (pages.length === 0 && e.context.pages().length > 0) {
		// D1's source of truth when enumeration cannot see: probe the
		// context's LIVE pages directly — a dead-faced session must still
		// learn who survives (the 2026-10-28 frozen-frame gap).
		const probed: { targetId: string; type: string; url: string; title: string }[] = [];
		for (const page of e.context.pages()) {
			try {
				const scdp = await e.context.newCDPSession(page);
				const info = (await scdp.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string; url?: string; title?: string } };
				await scdp.detach().catch(() => undefined);
				if (info.targetInfo?.targetId) {
					probed.push({ targetId: info.targetInfo.targetId, type: 'page', url: info.targetInfo.url ?? page.url(), title: info.targetInfo.title ?? '' });
				}
			} catch {
				continue; // unreachable this poll — the next poll retries
			}
		}
		pages = probed;
	}
	// D1: ADOPT unknown live pages — a page the glass holds that the map
	// never minted (fixture tabs, post-churn births) joins the strip with
	// the next ordinal; survivors' ordinals never move.
	const known = new Set(e.tabs.keys());
	const unknown = pages.filter((t) => !known.has(t.targetId));
	if (unknown.length > 0) {
		const cfg: BrowserConfig = readBrowserConfig();
		for (const page of e.context.pages()) {
			let tid: string | null = null;
			let scdp: CDPSession | null = null;
			try {
				scdp = await e.context.newCDPSession(page);
				const info = (await scdp.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string } };
				tid = info.targetInfo?.targetId ?? null;
			} catch {
				continue; // unreachable this poll — the next poll retries
			}
			if (!tid || !unknown.some((u) => u.targetId === tid)) {
				await scdp.detach().catch(() => undefined);
				continue;
			}
			const ord = mintTabId(e, tid);
			if (!e.tabOrder.includes(tid)) e.tabOrder.push(tid);
			e.tabs.set(tid, { targetId: tid, tabId: ord, cdp: scdp, relay: new BrowserRelay(scdp, cfg.screencastQuality, cfg.screencastMaxFps), page });
		}
	}
	const out = pages
		// Glass-tab-ids: every listed row is addressable by its session-stable
		// ordinal — mint is idempotent, so first-sight here is the same lazy
		// seam handleOf uses (no CDP attach happens in this read-only path).
		.map((t) => ({ tabId: mintTabId(e, t.targetId), targetId: t.targetId, url: t.url, title: t.title, active: t.targetId === e.activeTargetId }))
		// D5 amendment 2026-10-27: CDP does NOT expose Chrome's window tab
		// order — sort by the registry's OWN creation record (tabOrder) so a
		// created tab lands LAST like a real browser's. (The old comment
		// promised a title sort that was never written; getTargets order is
		// enumeration-arbitrary — the bug behind 'order is not correct'.)
		.sort((a, b) => {
			const order = e.tabOrder ?? [];
			const ia = order.indexOf(a.targetId);
			const ib = order.indexOf(b.targetId);
			return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib);
		});
	// D2: the pointer must face a target getTargets still lists. A dead
	// face re-points to the birth-ordered first survivor, re-seeded through
	// activate's own idiom (viewport, zoom, boundary frame) — the operator
	// sees a tab switch, never a corpse. Zero survivors: pointer null, the
	// empty strip is the honest answer.
	if (e.activeTargetId && !out.some((r) => r.targetId === e.activeTargetId)) {
		const survivor = out[0]?.targetId ?? null;
		if (survivor) {
			await activate(id, survivor).catch(() => undefined);
			for (const r of out) r.active = r.targetId === e.activeTargetId;
		} else {
			e.activeTargetId = null;
		}
	}
	return out;
}

/** Attach (lazily), seed the first frame, re-apply the viewport, and move
 *  the active pointer (ADR-0040 D1/D2/D4). The OLD active relay pauses —
 *  only the active tab streams. Returns the boundary payload. */
export async function activate(id: string, targetId: string): Promise<{ targetId: string; seq: number; jpeg: string | null; url: string; title: string }> {
	const e = peekEntry(id);
	if (e.closed) throw new BrowserRegistryRefusal('CLOSED', 'session is closing');
	const h = await handleOf(e, targetId);
	// pause the outgoing face BEFORE moving the pointer (D1 wire economics)
	const old = e.activeTargetId ? e.tabs.get(e.activeTargetId) : null;
	if (old && old.targetId !== targetId) await old.relay.pause().catch(() => undefined);
	await h.cdp.send('Page.enable').catch(() => undefined);
	await applyPanelViewport(e, h);
	// ADR-0040 D4: start lazily-attached relays, resume paused ones —
	// a switch must STREAM, not paint one seeded frame and freeze
	// raise the tab to Chrome's FOREGROUND — Chrome composites only the
	// active tab, so a background tab's screencast is silent (the freeze).
	// The window itself stays parked off-screen; the panel is its face.
	await h.cdp.send('Page.bringToFront').catch(() => undefined);
			await h.relay.ensureStreaming().catch(() => undefined);
	// per-switch first-frame contract (D4): the open() idiom re-fired —
	// bounded grace, then a deterministic captureScreenshot seed
	if (h.relay.latestFrame() === null) {
		for (let i = 0; i < 10 && h.relay.latestFrame() === null; i += 1) {
			await new Promise((r) => setTimeout(r, 100));
		}
	}
	if (h.relay.latestFrame() === null) {
		const cfg: BrowserConfig = readBrowserConfig();
		const shot = (await h.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: cfg.screencastQuality }).catch(() => null)) as { data?: string } | null;
		if (shot?.data) h.relay.seed({ seq: 0, jpeg: shot.data, metadata: { seeded: true } });
	}
	e.activeTargetId = targetId;
	for (const l of e.activeListeners ?? []) {
		try {
			l(targetId);
		} catch {
			// a dead listener must not break the switch
		}
	}
	let url = '';
	let title = '';
	try {
		const pi = await pageInfo(id, targetId);
		url = pi.url;
		title = pi.title;
	} catch {
		// a hostile page blocking evaluate must not fail the switch
	}
	return { targetId, seq: h.relay.latestFrame()?.seq ?? 0, jpeg: h.relay.latestFrame()?.jpeg ?? null, url, title };
}

/** Open a NEW tab in the glass and make it the active face. With a
 *  `url`: the context-menu open-link/image path — create BLANK then
 *  navigate through the verb seam (createTarget with a URL races its own
 *  navigation and lands on chrome-error, observed 2026-10-25). WITHOUT a
 *  url (ADR-0042 D2, the + chip): createTarget ONLY — the birth state
 *  again, no navigation. Either way activate() applies the first-frame
 *  contract (ADR-0040 D4 / ADR-0042 D4: grace, then a captureScreenshot
 *  seed) and returns the boundary payload the caller paints. */
export async function openTab(id: string, url?: string, opts?: { activate?: boolean }): Promise<{ tabId: number; targetId: string; seq: number; jpeg: string | null; url: string; title: string }> {
	const e = peekEntry(id);
	if (e.closed) throw new BrowserRegistryRefusal('CLOSED', 'session is closing');
	const src = (e.activeTargetId ? e.tabs.get(e.activeTargetId) : null)?.cdp ?? [...e.tabs.values()][0]?.cdp;
	if (!src) throw new BrowserRegistryRefusal('CLOSED', 'no tab handle to create from');
	const res = (await src.send('Target.createTarget', { url: 'about:blank' })) as { targetId?: string } | null;
	const targetId = res?.targetId;
	if (!targetId) throw new BrowserRegistryRefusal('NO_TARGET', 'Target.createTarget returned no id');
	if (url) await navigate(id, url, { waitLoad: true, targetId });
	// Glass-tab-ids: the ordinal is minted by activate's attach (idempotent
	// re-mint here is free) — the wire contract says the opener learns tabId.
	const tabId = mintTabId(e, targetId);
	if (opts?.activate ?? true) {
		const b = await activate(id, targetId);
		return { ...b, targetId, tabId };
	}
	// no-activate caller: report whatever the fresh face has so far
	const h = e.tabs.get(targetId);
	return { tabId, targetId, seq: h?.relay.latestFrame()?.seq ?? 0, jpeg: h?.relay.latestFrame()?.jpeg ?? null, url: url ?? 'about:blank', title: '' };
}

/** Close ONE tab (the strip X): Target.closeTarget, stop its relay,
 *  drop the handle — and if it was the active face, the pointer moves
 *  to the first surviving tab (re-activated, first-frame contract
 *  re-fired). Closing the LAST tab is refused: the kill ladder owns
 *  session death (the trash is the operator-facing kill). */
export async function closeTab(id: string, ref: TabRef): Promise<{ ok: boolean; activeTargetId: string | null }> {
	const e = peekEntry(id);
	if (e.closed) throw new BrowserRegistryRefusal('CLOSED', 'session is closing');
	// Glass-tab-ids: the ref may be a session ordinal. An ordinal MUST
	// resolve — retired/unknown is an EXPLICIT NO_TARGET, never a silent
	// nearest-match (global constraint). A non-numeric string stays the
	// raw-targetId path (hand-built test entries and legacy callers).
	let targetId = ref as string;
	if (typeof ref === 'number' || /^\d+$/.test(ref as string)) {
		const r = resolveTab(e, ref);
		if (!r.ok) throw new BrowserRegistryRefusal('NO_TARGET', r.error);
		targetId = r.targetId;
	}
	if (e.tabs.size <= 1) throw new BrowserRegistryRefusal('NO_TARGET', 'cannot close the last tab — use the trash to close the glass');
	const victim = e.tabs.get(targetId);
	if (!victim) throw new BrowserRegistryRefusal('NO_TARGET', 'no such tab: ' + targetId);
	victim.relay.stop();
	e.tabs.delete(targetId);
	// Glass-tab-ids: retire the ordinal (never reused) and drop the
	// creation-order record so the strip sorts the survivors cleanly.
	retireTabId(e, targetId);
	const ordIdx = (e.tabOrder ?? []).indexOf(targetId);
	if (ordIdx !== -1) e.tabOrder.splice(ordIdx, 1);
	await victim.cdp.send('Target.closeTarget', { targetId }).catch(() => undefined);
	await victim.cdp.detach().catch(() => undefined);
	if (e.activeTargetId === targetId) {
		const next = [...e.tabs.keys()][0] ?? null;
		e.activeTargetId = next;
		if (next) await activate(id, next).catch(() => undefined);
		else e.activeTargetId = null;
	}
	return { ok: true, activeTargetId: e.activeTargetId };
}
