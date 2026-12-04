/**
 * Floor persistence — +page Thin Shell (ADR-0019 W3, ADR-0096 lane A wave 3).
 * The boot ladder's persistence rungs, moved WHOLE out of the floor shell
 * (src/routes/+page.svelte L334–375 at 27dea64d): the one blob-save effect
 * (drag-gated, desk-mirror aware) and the seed-strip afterNavigate. Both are
 * INSTALLERS the route invokes synchronously at component init, exactly where
 * the `$effect` / `afterNavigate` calls stood — so they keep component scope,
 * their position in the boot order and the component's teardown.
 */
import { untrack } from 'svelte';
import { afterNavigate, replaceState } from '$app/navigation';
import { page } from '$app/state';
import { pagePrefs } from '$lib/services/workspace/page-prefs.svelte';
import * as floorApi from '$lib/services/panels/floor-registry.svelte';
import { savePanelPrefs } from '$lib/utils/panel-prefs';
import type { DsiPanelEntry } from '$lib/types';
import type { DeskMirrors } from './desk-mirrors.svelte';

export interface FloorPersistenceDeps {
	/** The active workspace profile — keys the localStorage desk. */
	profile: string | null;
	/** LIVE getters (proven gate 4) — never captured arrays or ids. */
	panels: () => readonly DsiPanelEntry[];
	selectedPanelId: () => string | null;
	mirrors: DeskMirrors;
}

export function installFloorPersistence(deps: FloorPersistenceDeps): void {
	$effect(() => {
		// The Drag Frame ADR 2026-10-27: a gutter drag rewrites `panels` on
		// every coalesced frame — persisting here would JSON.stringify the
		// whole blob + localStorage.setItem per frame (synchronous, the drag
		// stall). Reading `floor.drag` gates the save AND re-arms it at
		// mouseup: drag → null re-runs this effect with the settled widths.
		if (floorApi.floor.drag !== null) return;
		// the version counter is the tracked dependency; the record is read
		// untracked (plain object — no proxy, no stale-assignment warning)
		void deps.mirrors.version;
		const snapshot = untrack(() => deps.mirrors.snapshot());
		savePanelPrefs(
			{
				panels: deps.panels().map((p) =>
					// The desk mirror rides the terminal entry (D3) so a mirror
					// change re-runs this effect and persists.
					p.kind === 'terminal' && snapshot[p.id] ? { ...p, desk: snapshot[p.id] } : p
				),
				selectedPanelId: deps.selectedPanelId(),
				panelWidth: pagePrefs.panelWidth,
				zoom: pagePrefs.zoom,
				treePct: pagePrefs.treePct,
				explorerHidden: pagePrefs.explorerHidden,
				// LEGACY carry-through (ADR-0083 D3): no UI writes this anymore —
				// the field persists unchanged so migration blobs keep their old
				// global for the one-shot desk seed (legacyTerminalFont).
				termFontSize: pagePrefs.termFontSize
			},
			deps.profile
		);
	});
}

export function installSeedStrip(seededInitially: boolean): void {
	afterNavigate(() => {
		// One microtask: replaceState throws before the router starts
		// during hydration (client.js sets started AFTER the callbacks).
		// Only sessionKey is stripped — ?profile= survives on purpose.
		if (!seededInitially) return;
		void Promise.resolve().then(() => {
			const clean = new URL(page.url);
			clean.searchParams.delete('sessionKey');
			replaceState(clean.pathname + clean.search + clean.hash, {});
		});
	});
}

