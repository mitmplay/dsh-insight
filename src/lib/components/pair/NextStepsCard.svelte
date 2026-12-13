<script lang="ts">
	import { onDestroy } from 'svelte';
	import { resolve } from '$app/paths';
	import { ArrowRight, Check, CheckCircle2, Copy, ShieldCheck, Terminal } from '@lucide/svelte';
	import type { WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
	import * as m from '$lib/paraglide/messages';
	import { t } from '$lib/services/locale/locale-state.svelte';

	interface Props {
		record: WhatsAppPairSnapshot;
	}

	let { record }: Props = $props();
	let copiedKey = $state<string | null>(null);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	const statusSlashCmd = '/dsi-whatsapp';
	const statusCliCmd = 'dsi-whatsapp';
	const idCmd = '/id';
	const allowJidsKey = 'whatsapp.bots[].allowJids';
	const restartSlashCmd = '/dsi-whatsapp --off && /dsi-whatsapp --on';

	const allowCount = $derived(record.allowCount ?? 0);
	const mode = $derived(record.privateMessage ?? 'mention');
	const wake = $derived(record.wakeupBot ?? '@');
	const wakeExample = $derived(`${wake}bot hello`);

	onDestroy(() => {
		if (copyTimer !== undefined) clearTimeout(copyTimer);
	});

	async function copyCmd(key: string, value: string): Promise<void> {
		if (typeof navigator === 'undefined' || !navigator.clipboard) return;
		try {
			await navigator.clipboard.writeText(value);
			copiedKey = key;
			if (copyTimer !== undefined) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copiedKey = null;
			}, 1800);
		} catch {
			// clipboard unavailable in restricted context
		}
	}
</script>

<section
	data-testid="pair-paired-card"
	class="space-y-5 rounded-2xl border border-surface-border bg-surface-elevated p-6 shadow-sm"
>
	<div class="rounded-xl border border-status-pass/30 bg-status-pass/10 p-4">
		<div class="flex flex-wrap items-center gap-2">
			<CheckCircle2 class="h-5 w-5 text-status-pass" aria-hidden="true" />
			<span
				data-testid="pair-paired-badge"
				class="rounded-full bg-status-pass/20 px-2.5 py-0.5 text-xs font-semibold text-success-ink"
			>
				{t(m.pair_pairedBadge)}
			</span>
			<h2 class="text-lg font-semibold text-text-primary">{t(m.pair_pairedTitle)}</h2>
		</div>
		<p class="mt-2 text-sm text-text-primary">
			{#if record.number}
				{t(() => m.pair_pairedWithNumber({ bot: record.bot, number: record.number! }))}
			{:else}
				{t(() => m.pair_pairedNoNumber({ bot: record.bot }))}
			{/if}
		</p>
	</div>

	<div class="space-y-4">
		<h3 class="text-sm font-semibold tracking-wide text-text-secondary uppercase">
			{t(m.pair_nextStepsHeading)}
		</h3>

		<div class="rounded-xl border border-surface-border bg-surface-alt p-4">
			<div class="flex items-center gap-2 font-medium text-text-primary">
				<Terminal class="h-4 w-4 text-accent-blue" aria-hidden="true" />
				<span>{t(m.pair_step1Title)}</span>
			</div>
			<p class="mt-1 text-sm text-text-secondary">{t(m.pair_step1Desc)}</p>
			<div class="mt-3 flex flex-wrap gap-2">
				<div class="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
					<code class="font-mono text-xs text-text-primary">{statusSlashCmd}</code>
					<button
						type="button"
						onclick={() => copyCmd('status-slash', statusSlashCmd)}
						aria-label={t(m.pair_copy)}
						class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
					>
						{#if copiedKey === 'status-slash'}
							<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
							{t(m.pair_copied)}
						{:else}
							<Copy class="h-3.5 w-3.5" aria-hidden="true" />
							{t(m.pair_copy)}
						{/if}
					</button>
				</div>
				<div class="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
					<code class="font-mono text-xs text-text-primary">{statusCliCmd}</code>
					<button
						type="button"
						onclick={() => copyCmd('status-cli', statusCliCmd)}
						aria-label={t(m.pair_copy)}
						class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
					>
						{#if copiedKey === 'status-cli'}
							<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
							{t(m.pair_copied)}
						{:else}
							<Copy class="h-3.5 w-3.5" aria-hidden="true" />
							{t(m.pair_copy)}
						{/if}
					</button>
				</div>
			</div>
		</div>

		<div class="rounded-xl border border-surface-border bg-surface-alt p-4">
			<div class="flex items-center gap-2 font-medium text-text-primary">
				<ShieldCheck class="h-4 w-4 text-status-pass" aria-hidden="true" />
				<span>
					{allowCount === 0 ? t(m.pair_step2TitleEmpty) : t(m.pair_step2TitleConfigured)}
				</span>
			</div>
			{#if allowCount === 0}
				<p class="mt-1 text-sm text-text-secondary">{t(m.pair_step2DescEmpty)}</p>
				<div class="mt-3 flex flex-wrap items-center gap-2">
					<div class="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
						<code class="font-mono text-xs text-text-primary">{idCmd}</code>
						<button
							type="button"
							onclick={() => copyCmd('id', idCmd)}
							aria-label={t(m.pair_copy)}
							class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
						>
							{#if copiedKey === 'id'}
								<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
								{t(m.pair_copied)}
							{:else}
								<Copy class="h-3.5 w-3.5" aria-hidden="true" />
								{t(m.pair_copy)}
							{/if}
						</button>
					</div>
					<code class="rounded-lg border border-surface-border bg-surface px-3 py-1.5 font-mono text-xs text-text-secondary">{allowJidsKey}</code>
				</div>
				<p class="mt-3 text-xs text-text-secondary">{t(m.pair_step2RestartHint)}</p>
				<div class="mt-1.5 inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
					<code class="font-mono text-xs text-text-primary">{restartSlashCmd}</code>
					<button
						type="button"
						onclick={() => copyCmd('restart', restartSlashCmd)}
						aria-label={t(m.pair_copy)}
						class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
					>
						{#if copiedKey === 'restart'}
							<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
							{t(m.pair_copied)}
						{:else}
							<Copy class="h-3.5 w-3.5" aria-hidden="true" />
							{t(m.pair_copy)}
						{/if}
					</button>
				</div>
			{:else}
				<p class="mt-1 text-sm text-text-secondary">
					{t(() => m.pair_step2DescConfigured({ count: String(allowCount) }))}
				</p>
			{/if}
		</div>

		<div class="rounded-xl border border-surface-border bg-surface-alt p-4">
			<div class="font-medium text-text-primary">{t(m.pair_step3Title)}</div>
			{#if mode === 'mention'}
				<p class="mt-1 text-sm text-text-secondary">{t(() => m.pair_step3Mention({ wake }))}</p>
				<div class="mt-2 inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
					<code class="font-mono text-xs text-text-primary">{wakeExample}</code>
					<button
						type="button"
						onclick={() => copyCmd('wake', wakeExample)}
						aria-label={t(m.pair_copy)}
						class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
					>
						{#if copiedKey === 'wake'}
							<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
							{t(m.pair_copied)}
						{:else}
							<Copy class="h-3.5 w-3.5" aria-hidden="true" />
							{t(m.pair_copy)}
						{/if}
					</button>
				</div>
			{:else if mode === 'allow'}
				<p class="mt-1 text-sm text-text-secondary">{t(m.pair_step3Allow)}</p>
			{:else}
				<p class="mt-1 text-sm text-text-secondary">{t(m.pair_step3Disabled)}</p>
			{/if}
		</div>
	</div>

	<div class="pt-1">
		<a
			href={resolve('/')}
			class="inline-flex items-center gap-2 rounded-xl bg-accent-blue px-4 py-2.5 text-sm font-medium text-accent-blue-ink transition hover:opacity-90"
		>
			{t(m.pair_backToWorkspace)}
			<ArrowRight class="h-4 w-4" aria-hidden="true" />
		</a>
	</div>
</section>
