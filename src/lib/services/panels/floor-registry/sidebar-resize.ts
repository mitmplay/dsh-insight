/**
 * Sidebar gutter resize — +page Thin Shell (ADR-0019 W3, ADR-0096 lane A
 * wave 3). The sidebar's gutter machine, moved WHOLE out of the floor shell
 * (src/routes/+page.svelte L386–404 at 27dea64d).
 */
import { createGutterResize } from '@deepseek-insight/container-base';
import { clampSidebarWidth } from '$lib/utils/sidebar-prefs';
import { pagePrefs } from '$lib/services/workspace/page-prefs.svelte';

// Sidebar resize runs the BASE machine (SSC#2 extraction): the route
// supplies only its identity — config bounds, the pagePrefs write, the
// badge afterglow. Snapshot/delta/listener lifecycle live in the base.
export function createSidebarResize(): ReturnType<typeof createGutterResize> {
	return createGutterResize({
		onStart: (e) => {
			e.preventDefault();
			// Badge live (Movable Rail ADR amendment 2026-10-30): also cancels
			// any armed afterglow — the chip returns to live instantly.
			pagePrefs.cancelSidebarAfterglow();
			return pagePrefs.sidebarWidth;
		},
		clamp: clampSidebarWidth,
		onResize: (w) => {
			// Raw screen-px delta — unscaled on purpose (ADR-0006 R8 quirk).
			pagePrefs.sidebarWidth = w;
		},
		onSettle: () => {
			// Badge afterglow: freeze into 'fading', 10s linear, then null —
			// the same lifecycle the floor gutters run (drag.svelte.ts).
			pagePrefs.armSidebarAfterglow();
		}
	});
}

