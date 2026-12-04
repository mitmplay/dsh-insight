/**
 * Registry mount — +page Thin Shell (ADR-0019 W3, ADR-0096 lane A wave 3).
 * The boot ladder's mount rungs, moved WHOLE out of the floor shell
 * (src/routes/+page.svelte L673–734 at 27dea64d, minus the two born-ear
 * subscriptions the route keeps — tests read those by path): the eight
 * panel-registry registrations, the workspace-context publish and the
 * teardown. Called from the route's onMount, in the same order as before.
 */
import {
	registerAddPanel,
	registerMovePanel,
	registerReplacePanel,
	registerReplacePanelBySession,
	registerReplaceSelected,
	registerSelectPanel,
	registerStartPanelResize,
	registerSummonGlass,
	type SummonGlassHandler
} from '$lib/services/panels/panel-registry';
import { setWorkspaceState } from '$lib/services/conversation/workspace-context.svelte';
import { resetSync } from '$lib/services/chat/prompt-sync.svelte';
import { floorReads } from '$lib/services/panels/floor-reads.svelte';
import * as floorApi from '$lib/services/panels/floor-registry.svelte';

export function mountFloorRegistry(deps: { summonGlass: SummonGlassHandler }): () => void {
	// Each register* takes its own handler type; a zipped
	// registrations/handlers forEach cannot correlate the arrays' element
	// types (TS union parameter), so registrations are made explicitly and
	// the tuple below serves only the null-clearing destroy loop.
	const registrations = [
		registerAddPanel,
		registerReplaceSelected,
		registerReplacePanel,
		registerReplacePanelBySession,
		registerSelectPanel,
		registerStartPanelResize,
		registerMovePanel,
		registerSummonGlass
	] as const;
	registerAddPanel(floorApi.doAdd);
	registerReplaceSelected(floorApi.doReplaceSelected);
	registerReplacePanel(floorApi.doReplacePanel);
	registerReplacePanelBySession(floorApi.doReplacePanelBySession);
	registerSelectPanel(floorApi.selectPanel);
	registerStartPanelResize(floorApi.doStartPanelResize);
	registerMovePanel(floorApi.doMovePanel);
	registerSummonGlass(deps.summonGlass);
	return () => {
		// Registry lifecycle (commitment 8): invoke-after-destroy → false.
		registrations.forEach((register) => register(null));
		floorApi.disposeFloorGestures();
		setWorkspaceState(null);
		resetSync(); // prompt-sync checks are session-scoped
	};
}

export function publishWorkspaceContext(profile: string | null): void {
	setWorkspaceState({
		get rows() {
			return floorReads.panelRows;
		},
		get ghosts() {
			// ADR-0037 D4: folded glasses join the ghost rows — the SAME
			// interleaved grammar under the opener (the sub-agent pattern).
			return [...floorReads.ghostRows, ...floorReads.foldedGlassRows];
		},
		get selectedPanelId() {
			return floorApi.floor.selectedPanelId;
		},
		profile,
		select: floorApi.selectPanel,
		remove: floorApi.removePanel
	});
}
