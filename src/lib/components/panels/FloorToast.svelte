<script lang="ts">
	import { FileX, X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { t } from '$lib/services/locale/locale-state.svelte';
	import type { FloorToastState } from '$lib/services/panels/floor-registry/toast.svelte';

	let {
		toast,
		ondismiss
	}: {
		toast: FloorToastState | null;
		ondismiss: () => void;
	} = $props();

	function escapeDismiss() {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') ondismiss();
		};
		window.addEventListener('keydown', onKeyDown);
		return () => {
			window.removeEventListener('keydown', onKeyDown);
		};
	}
</script>

{#if toast !== null}
	<div
		{@attach escapeDismiss}
		class="floor-toast"
		role="status"
		aria-live="polite"
		data-testid="floor-toast"
		data-toast-kind={toast.kind}
	>
		<span class="floor-toast-icon" aria-hidden="true">
			<FileX size={16} />
		</span>
		<div class="floor-toast-body">
			<span class="floor-toast-message" data-testid="floor-toast-message">
				{t(m.fileNotFoundToast)}
			</span>
			<span class="floor-toast-path" data-testid="floor-toast-path" title={toast.path}>
				{toast.path}
			</span>
		</div>
		<button
			type="button"
			class="floor-toast-dismiss"
			data-testid="floor-toast-dismiss"
			aria-label={t(m.dismiss)}
			title={t(m.dismiss)}
			onclick={ondismiss}
		>
			<X size={14} aria-hidden="true" />
		</button>
	</div>
{/if}

<style>
	.floor-toast {
		position: fixed;
		bottom: 20px;
		left: 50%;
		transform: translateX(-50%);
		z-index: 70;
		max-width: min(calc(100vw - 2rem), 480px);
		display: flex;
		align-items: flex-start;
		gap: 0.625rem;
		padding: 0.625rem 0.75rem;
		border-radius: 0.5rem;
		background-color: var(--color-surface-elevated);
		border: 1px solid var(--color-danger-wash-border);
		color: var(--color-text-primary);
		box-shadow: 0 8px 24px color-mix(in srgb, var(--color-text-primary) 12%, transparent);
	}

	.floor-toast-icon {
		flex-shrink: 0;
		display: inline-flex;
		margin-top: 2px;
		color: var(--color-status-fail);
	}

	.floor-toast-body {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
	}

	.floor-toast-message {
		font-size: 0.8125rem;
		font-weight: 500;
		line-height: 1.3;
		color: var(--color-text-primary);
	}

	.floor-toast-path {
		font-size: 0.75rem;
		line-height: 1.3;
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.floor-toast-dismiss {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.5rem;
		height: 1.5rem;
		border: none;
		border-radius: 0.25rem;
		background: transparent;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.floor-toast-dismiss:hover {
		background-color: var(--color-surface-hover);
		color: var(--color-text-primary);
	}

	.floor-toast-dismiss:focus-visible {
		outline: 2px solid var(--color-status-fail);
		outline-offset: 1px;
	}
</style>
