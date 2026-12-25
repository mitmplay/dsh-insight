<script lang="ts">
	/**
	 * Dead-session card (ADR-0027f honest 404; ADR-0145 D6 per-kind
	 * rendering) + the Born-Late Panel retry (ADR-0059 D2): the
	 * panel-error surface extracted from the workspace route's panelBody
	 * ladder (Born-Late Panel T3, 2026-11-11), now rendering BY KIND from
	 * the classified failure the cold seam delivers. `session-unknown`
	 * keeps the reaped copy with Retry and Close; `migration-required`
	 * closes only (a retry cannot migrate); `wire-lost` names the
	 * transport with Retry; refusals show the host's answer with Retry.
	 * The retry is honest: retryDead clears the entry and re-runs the
	 * cold load; a still-dead result simply re-records this card.
	 */
	import * as m from '$lib/paraglide/messages';
	import type { ColdFailure } from '$lib/services/conversation/cold-failure';

	let {
		failure,
		onretry,
		onclose
	}: {
		failure: ColdFailure;
		onretry: () => void;
		onclose: () => void;
	} = $props();

	// D6: only the migration card closes without retrying — a retry
	// cannot migrate the session; every other kind offers the honest re-run.
	const canRetry = $derived(failure.kind !== 'migration-required');
	const title = $derived(
		failure.kind === 'session-unknown'
			? m.sessionNotFound()
			: failure.kind === 'migration-required'
				? m.deadMigrationTitle()
				: failure.kind === 'wire-lost'
					? m.deadWireLostTitle()
					: m.deadRefusedTitle()
	);
	const note = $derived(
		failure.kind === 'session-unknown'
			? m.reapedNote()
			: failure.kind === 'migration-required'
				? m.deadMigrationNote()
				: failure.kind === 'wire-lost'
					? m.deadWireLostNote()
					: failure.kind === 'host-refused'
						? m.deadRefusedNote({ detail: `${failure.code} — ${failure.message}` })
						: m.deadRefusedNote({ detail: failure.message })
	);
</script>

<div class="panel-error" data-testid="panel-error" role="alert">
	<p class="dead-title">{title}</p>
	<p>{note}</p>
	<!-- Born-Late Panel (ADR-0059 D2): an honest retry on every dead card
	     a retry could actually clear (D6: migration closes only). -->
	{#if canRetry}
		<button type="button" data-testid="panel-error-retry" onclick={onretry}>
			{m.tryAgain()}
		</button>
	{/if}
	<button type="button" data-testid="panel-error-close" onclick={onclose}>
		{m.close()}
	</button>
</div>

<style>
	.panel-error {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.75rem;
		height: 100%;
		padding: 1rem;
		text-align: center;
		color: var(--si-run);
		background: var(--color-danger-wash);
		font-size: 0.8125rem;
	}

	.dead-title {
		font-weight: 600;
	}

	.panel-error button {
		border: 1px solid var(--color-danger-wash-border);
		border-radius: 0.375rem;
		background: var(--color-surface-elevated);
		color: var(--si-run);
		padding: 0.25rem 0.75rem;
		font-size: 0.75rem;
		cursor: pointer;
	}
</style>
