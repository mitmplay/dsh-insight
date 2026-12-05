<script lang="ts">
	/**
	 * ComposerRecallHarness — test fixture (prompt-input-history.test.ts):
	 * wraps Composer with $state-backed recall rows / lock and an exported
	 * `set()` — Svelte 5 mount() instances take prop values at mount only,
	 * so tests drive a rows change (shrink → clamp, empty → close) and the
	 * sending lock through this bridge (SlashMenuHarness's pattern).
	 */
	import Composer from '../../src/lib/components/composer/Composer.svelte';
	import type { SerializedImage } from '../../src/lib/services/chat/attachment-service.svelte';

	let {
		onsubmit,
		oncancel,
		recallHistory = [],
		sending = false,
		sessionId = 'session-recall'
	}: {
		onsubmit: (text: string, images: SerializedImage[]) => boolean | Promise<boolean>;
		oncancel: () => void | Promise<void>;
		recallHistory?: readonly string[];
		sending?: boolean;
		sessionId?: string;
	} = $props();

	// Intentional initial capture: mount-time values seed the bridge state;
	// later changes arrive ONLY through set() (the test's driver).
	// svelte-ignore state_referenced_locally
	let rows = $state(recallHistory);
	// svelte-ignore state_referenced_locally
	let locked = $state(sending);

	export function set(next: { recallHistory?: readonly string[]; sending?: boolean }): void {
		if (next.recallHistory !== undefined) rows = next.recallHistory;
		if (next.sending !== undefined) locked = next.sending;
	}
</script>

<Composer {onsubmit} {oncancel} {sessionId} isStreaming={false} sending={locked} recallHistory={rows} />
