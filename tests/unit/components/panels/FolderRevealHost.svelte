<!--
	FolderRevealHost — test harness for ADR-0155 D3: the HOST owns
	pendingOpenFolder + expanded (the floor's ownership contract), so a test
	can re-publish an intent (a NEW object carrying the SAME nonce) the way a
	floor re-render does — the panel must not toggle twice for one nonce.
-->
<script lang="ts">
	import WorkspaceExplorerPanel from '$lib/components/workspace-explorer/WorkspaceExplorerPanel.svelte';

	let { onToggle, onFolderConsumed }: {
		onToggle: (path: string) => void;
		onFolderConsumed?: (nonce: number) => void;
	} = $props();
	let expanded = $state<string[]>([]);
	let pendingOpenFolder = $state<{ path: string; nonce: number } | null>({ path: 'a/b/c', nonce: 1 });

	export function republish(): void {
		pendingOpenFolder = { path: 'a/b/c', nonce: 1 };
	}
</script>

<WorkspaceExplorerPanel
	sessionId="s1"
	root="/repo"
	{expanded}
	{pendingOpenFolder}
	{onFolderConsumed}
	onToggle={(dir: string) => {
		onToggle(dir);
		expanded = expanded.includes(dir) ? expanded.filter((d) => d !== dir) : [...expanded, dir];
	}}
	onOpenFile={() => {}}
	onOpenTab={() => {}}
	onCollapseAll={() => {}}
/>
