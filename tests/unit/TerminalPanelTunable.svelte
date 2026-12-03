<script lang="ts">
	/** Test-only host: RUNE-owned props so a test can retune zoom / font
	 *  AFTER mount and watch the panel's $effect refire (the real desk
	 *  forwards these reactively; `mount()` props are static). */
	import TerminalPanel from '$lib/components/terminal/TerminalPanel.svelte';
	let { onFontChange }: { onFontChange?: (px: number) => void } = $props();
	let zoom = $state(1);
	let font = $state(14);
	export function setZoom(z: number): void {
		zoom = z;
	}
	export function setFont(px: number): void {
		font = px;
	}
</script>

<TerminalPanel {zoom} termFontSize={font} {onFontChange} />
