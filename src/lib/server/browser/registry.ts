/**
 * Browser session registry — the server-side owner of the glass browser
 * (spec 2026-10-19 The Glass Browser, Wave 1 task 1.2; ADR-0029 D2/D5/D8).
 *
 * DSI launches and OWNS the headed Chromium (D2): fixed --remote-debugging-port
 * for the CDP mirror, an isolated --user-data-dir so the automation profile is
 * never the operator's daily Chrome (D5). close() is the owner-release path:
 * dispose the MCP handle (child process when present), close CDP, kill the
 * browser, free the port, delete the entry — idempotent (D8: panel-close kills
 * the browser; double close is a no-op, not an error).
 *
 * State survives vite restarts through the process-global idiom the dsh-host
 * plugin established (module instances die on restart, process survives).
 *
 * This module is the WIRING POINT: transport routes import the singleton;
 * nothing imports a route or a component.
 *
 * ADR-0095 (2026-12-04): this file is the FACADE. The class below keeps every
 * public name the 18 importers use; each member is one line that hands the
 * call to the module that owns the concern (entry-state, viewport, page-verbs,
 * tabs, brain-lifecycle, birth-chassis, birth-local).
 */

import type { BrowserRelay, InputDispatch } from './relay.js';
import { pidOfPort } from './chassis-shared.js';

import * as ledger from './entry-state.js';
import * as birth from './birth-local.js';
import * as chassisMod from './birth-chassis.js';
import * as tabsMod from './tabs.js';
import * as verbs from './page-verbs.js';
import * as brainMod from './brain-lifecycle.js';
import type { GlassBirthListener, OpenOptions, BrowserSessionInfo, RegistryEntry, TabRef } from './entry-state.js';
import type { GlassReceipt } from './conversation-resolver.js';

// ADR-0095 D3 — the facade re-exports what it exported before (and nothing
// more), from the module that now owns each symbol.
export { mintTabId, claimOwnerBirth, admitGuestBirth, retireTabId, healPreserveOrdinal, resolveTab, orphanChromePids, killOrphanChrome } from './entry-state.js';
export { BrowserRegistryRefusal } from './entry-state.js';
export type { TabRef, TabIdResolution, BrowserSessionInfo, OpenOptions, TabHandle, RegistryEntry } from './entry-state.js';
export { layoutViewport, clampZoom } from './viewport.js';
export { PLAYWRIGHT_MCP_PIN, MCP_BRAIN_PORT, reaperEligible, attachBrainGuards } from './brain-lifecycle.js';
export { GLASS_START_PAGE_PREFIX } from './birth-chassis.js';
export { REHOME_ANNOUNCE_DELAY_MS } from './birth-local.js';

// pidOfPort moved to ./chassis-shared.js (task 1.2) — re-exported here so
// every existing consumer/import path keeps resolving.
export { pidOfPort };

/** The facade (ADR-0095 D3): one line per public member. The 18 importers
 *  (17 routes + stream-hub.server) see the same names; nothing else lives here. */
class BrowserRegistry {

	list(): BrowserSessionInfo[] { return ledger.listEntries(); }
	peek(id: string): RegistryEntry { return ledger.peekEntry(id); }
	mcpBrainUrl(id: string): string { return brainMod.mcpBrainUrl(id); }
	isClosed(id: string): boolean { return ledger.isClosed(id); }
	findLive(id: string | null | undefined): boolean { return ledger.findLive(id); }
	noteStreamOpen(id: string): void { brainMod.noteStreamOpen(id); }
	noteStreamClose(id: string): void { brainMod.noteStreamClose(id); }
	noteMcpTraffic(id: string): void { brainMod.noteMcpTraffic(id); }
	relay(id: string): BrowserRelay { return ledger.relay(id); }
	onDeath(id: string, cb: (reason: string) => void): () => void { return ledger.onDeath(id, cb); }
	onActiveChange(id: string, cb: (targetId: string) => void): () => void { return ledger.onActiveChange(id, cb); }
	onBirth(cb: GlassBirthListener): () => void { return ledger.onBirth(cb); }
	open(options: OpenOptions = {}): Promise<BrowserSessionInfo> { return birth.openGlass(options); }
	glassReceipt(id: string): Promise<GlassReceipt & { rehomed?: boolean }> { return chassisMod.glassReceipt(id); }
	close(id: string, reason = 'closed'): Promise<{ ok: boolean; alreadyClosed: boolean }> { return brainMod.closeById(id, reason); }
	navigate(id: string, url: string, opts?: { waitLoad?: boolean; targetId?: string }): Promise<void> { return verbs.navigate(id, url, opts); }
	setViewport(id: string, width: number, height: number, targetId?: string): Promise<void> { return verbs.setViewport(id, width, height, targetId); }
	setZoom(id: string, zoom: number): Promise<void> { return verbs.setZoom(id, zoom); }
	navInfo(id: string, targetId?: string): Promise<{ currentIndex: number; entryCount: number }> { return verbs.navInfo(id, targetId); }
	navEntries(id: string, targetId?: string): Promise<{ currentIndex: number; entries: { index: number; url: string; title: string }[] }> { return verbs.navEntries(id, targetId); }
	historyTravel(id: string, index: number, targetId?: string): Promise<{ currentIndex: number; entryCount: number }> { return verbs.historyTravel(id, index, targetId); }
	reload(id: string, targetId?: string): Promise<{ url: string; title: string }> { return verbs.reload(id, targetId); }
	pageHistory(id: string, dir: 'back' | 'forward', targetId?: string): Promise<{ url: string; title: string; currentIndex: number; entryCount: number }> { return verbs.pageHistory(id, dir, targetId); }
	pageInfo(id: string, targetId?: string): Promise<{ url: string; title: string; dpr: number; innerWidth: number; innerHeight: number; playerError: string | null; mediaErrorCode: number | null }> { return verbs.pageInfo(id, targetId); }
	elementAt(id: string, x: number, y: number, targetId?: string): Promise<{ href: string | null; src: string | null; text: string | null; selection: string | null }> { return verbs.elementAt(id, x, y, targetId); }
	selectionOf(id: string, targetId?: string): Promise<string | null> { return verbs.selectionOf(id, targetId); }
	selectAll(id: string, targetId?: string): Promise<string | null> { return verbs.selectAll(id, targetId); }
	openTab(id: string, url?: string, opts?: { activate?: boolean }): Promise<{ tabId: number; targetId: string; seq: number; jpeg: string | null; url: string; title: string }> { return tabsMod.openTab(id, url, opts); }
	closeTab(id: string, ref: TabRef): Promise<{ ok: boolean; activeTargetId: string | null }> { return tabsMod.closeTab(id, ref); }
	listTabs(id: string): Promise<{ tabId: number; targetId: string; url: string; title: string; active: boolean }[]> { return tabsMod.listTabs(id); }
	activate(id: string, targetId: string): Promise<{ targetId: string; seq: number; jpeg: string | null; url: string; title: string }> { return tabsMod.activate(id, targetId); }
	dispatch(id: string, input: InputDispatch, targetId?: string): Promise<void> { return verbs.dispatch(id, input, targetId); }

}

export const browserRegistry = new BrowserRegistry();

/** Test-only seam (the born-hub reset precedent): seed/unseed a registry
 *  entry directly — the receipt tests exercise the REAL receipt path over a
 *  stub relay without launching a glass. Never called from product code. */
export function __seedRegistryEntryForTests(entry: unknown): void {
	ledger.state().entries.set((entry as { id: string }).id, entry as never);
}
/** Test-only seam (the born-hub reset precedent): seed/unseed a registry
 *  entry directly — the receipt tests exercise the REAL receipt path over a
 *  stub relay without launching a glass. Never called from product code. */
export function __unseedRegistryEntryForTests(id: string): void {
	ledger.state().entries.delete(id);
}

