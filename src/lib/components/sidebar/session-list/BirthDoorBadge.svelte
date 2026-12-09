<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { t } from '$lib/services/locale/locale-state.svelte';

	/**
	 * BirthDoorBadge — The Birth Mark (ADR-0104 D2): the `bot` pill on a session
	 * that was born through a bot door. PURE READER of ONE fact: the row's
	 * `birthDoor`, joined from DSI's birth registry by SessionDirectory.
	 * Never the preset (a hand-started `bot-ops`/`bot-coder` session shows
	 * none — the anti-goal), never the title text (D6). Renders nothing when
	 * the door is null/undefined. The root stops propagation like RowJobBadge,
	 * so a badge click never fires the row's open/replace verbs.
	 */
	let { door }: { door: 'telegram' | 'whatsapp' | null | undefined } = $props();
</script>

{#if door}
	<!-- Pure decoration: the click handler only STOPS propagation (it never
	     acts), so the keyboard pair RowJobBadge also skips has no act to mirror. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<span
		class="birth-badge"
		data-testid="birth-door-badge"
		data-door={door}
		title={door === 'telegram' ? t(m.birthBadgeTelegram) : t(m.birthBadgeWhatsApp)}
		onclick={(e) => e.stopPropagation()}
		>{t(m.birthBadge)}</span
	>
{/if}

<style>
	/* The scheduledBadge chip's family (WorkspaceRowItem .sch-badge): one
	   muted accent pill — the same tokens, so the row reads as one family. */
	.birth-badge {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		padding: 0 0.28rem;
		border: 1px solid
			color-mix(in srgb, var(--color-accent-cyan, #06b6d4) 45%, var(--color-navy-focus));
		border-radius: 9999px;
		background: color-mix(in srgb, var(--color-accent-cyan, #06b6d4) 12%, transparent);
		color: color-mix(in srgb, var(--color-accent-cyan, #06b6d4) 60%, var(--color-navy-focus));
		font-size: 0.5625rem;
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: 0.02em;
	}
</style>
