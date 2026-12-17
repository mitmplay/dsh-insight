<!--
	ExplorerTabHost — the OWNER-persisted `tab` prop made drivable: the
	panel's local tabOverride bridges a click until the owner's state
	round-trips, then dissolves (the companion suite cannot mutate mount
	props in place, so the host owns the prop the way the floor does).
-->
<script lang="ts">
	import WorkspaceExplorerPanel from '$lib/components/workspace-explorer/WorkspaceExplorerPanel.svelte';

	let { onTabChange }: { onTabChange?: (tab: 'explorer' | 'changes') => void } = $props();
	let tab = $state<'explorer' | 'changes'>('explorer');

	export function setTab(next: 'explorer' | 'changes'): void {
		tab = next;
	}
</script>

<WorkspaceExplorerPanel
	sessionId="s1"
	root="/repo"
	expanded={[]}
	onToggle={() => {}}
	onOpenFile={() => {}}
	onCollapseAll={() => {}}
	{tab}
	{onTabChange}
/>
