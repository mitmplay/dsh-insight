<script lang="ts">
	/**
	 * FloorStarvedBanner — the floor that SAYS it is starving (ADR-0152 D3).
	 *
	 * Rendered by the route page above the panel columns while ANY live
	 * conversation store is `starved` (a poll hit conversation.pollStarveMs
	 * without an answer — a slow server, or Chrome's six-per-site connection
	 * pool filled by other streams). The copy names both causes and both
	 * remedies and carries the number of DSI tabs open (tab-beacon), because
	 * closing the other tabs is the fix that is in the operator's hands.
	 *
	 * Reads only: the live-store registry and the tab beacon. Writes
	 * nothing — a healthy floor renders nothing at all.
	 */
	import { anyLiveConversationStarved } from '$lib/services/conversation/store.svelte';
	import { floorTabBeacon } from '$lib/services/floor/tab-beacon.svelte';
	import { t } from '$lib/services/locale/locale-state.svelte';
	import * as m from '$lib/paraglide/messages';

	// the page singleton — created once, says hello for this tab
	const beacon = floorTabBeacon();
	const starved = $derived(anyLiveConversationStarved());
	const tabs = $derived(beacon.count);
</script>

{#if starved}
	<div class="floor-starved" role="status" data-testid="floor-starved-banner" data-tab-count={tabs}>
		{t(() => m.floorStarvedBanner({ n: tabs }))}
	</div>
{/if}

<style>
	.floor-starved {
		flex: 0 0 auto;
		padding: 6px 14px;
		font-size: 12px;
		line-height: 1.4;
		color: var(--ds-warning-fg, #7a4b00);
		background: var(--ds-warning-bg, #fff3d1);
		border-bottom: 1px solid var(--ds-warning-border, #f0d08a);
		white-space: normal;
	}
</style>
