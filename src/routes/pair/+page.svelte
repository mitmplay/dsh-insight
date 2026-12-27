<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { AlertTriangle, ArrowLeft, Check, Clock, Copy, Loader2, RefreshCw } from '@lucide/svelte';
	import type { WhatsAppPairGetResult, WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
	import * as m from '$lib/paraglide/messages';
	import { t } from '$lib/services/locale/locale-state.svelte';
	import QrCard from '$lib/components/pair/QrCard.svelte';
	import NextStepsCard from '$lib/components/pair/NextStepsCard.svelte';

	const POLL_INTERVAL_MS = 1_500;

	const requestedBot = $derived(page.url.searchParams.get('bot')?.trim() || null);

	let record = $state<WhatsAppPairSnapshot | null>(null);
	let loadError = $state(false);
	let nowMs = $state(Date.now());
	let copiedKey = $state<string | null>(null);
	let retryInFlight = $state(false);
	let retryError = $state<string | null>(null);
	let hadRecord = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	const activeBot = $derived(record?.bot ?? requestedBot ?? 'whatsapp-1');
	const isTerminal = $derived(
		record !== null && (record.state === 'paired' || record.state === 'expired' || record.state === 'error')
	);
	const repairCliCmd = $derived(`dsi-whatsapp pair --bot ${activeBot}`);
	const repairSlashCmd = $derived(`/dsi-whatsapp --pair --bot ${activeBot}`);

	async function fetchSnapshot(bot: string | null): Promise<void> {
		const url = bot ? `/api/dsh/whatsapp/pair?bot=${encodeURIComponent(bot)}` : '/api/dsh/whatsapp/pair';
		try {
			const res = await fetch(url, { cache: 'no-store' });
			if (!res.ok) {
				loadError = true;
				return;
			}
			const data = (await res.json()) as WhatsAppPairGetResult;
			loadError = false;
			if (bot) {
				hadRecord = hadRecord || data.record != null;
				record = data.record ?? null;
			} else {
				const list = data.records ?? [];
				record = list.find((r) => r.state === 'qr') ?? list[0] ?? null;
			}
		} catch {
			loadError = true;
		}
	}

	afterNavigate(() => {
		void fetchSnapshot(requestedBot);
	});

	onMount(() => {
		void fetchSnapshot(requestedBot);
		const pollTimer = setInterval(() => {
			if (!isTerminal || loadError) {
				void fetchSnapshot(requestedBot);
			}
		}, POLL_INTERVAL_MS);
		const clockTimer = setInterval(() => {
			if (record?.state === 'qr') {
				nowMs = Date.now();
			}
		}, 1_000);
		return () => {
			clearInterval(pollTimer);
			clearInterval(clockTimer);
			if (copyTimer !== undefined) clearTimeout(copyTimer);
		};
	});

	/** One-click re-pair: same-origin POST to the retry endpoint, then refresh the snapshot. */
	async function retryPair(): Promise<void> {
		if (retryInFlight) return;
		retryInFlight = true;
		retryError = null;
		try {
			const res = await fetch('/api/dsh/whatsapp/pair/retry', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ bot: activeBot, slot: record?.slot ?? 1 })
			});
			const data = (await res.json()) as { ok: boolean; output?: string };
			if (!res.ok || !data.ok) {
				retryError = data.output ?? `HTTP ${String(res.status)}`;
			} else {
				await fetchSnapshot(requestedBot);
			}
		} catch {
			retryError = 'network error';
		} finally {
			retryInFlight = false;
		}
	}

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

<svelte:head>
	<title>{t(m.pair_pageTitle)}</title>
</svelte:head>

<main
	data-testid="pair-page"
	class="min-h-screen bg-surface px-4 py-8 text-text-primary sm:px-6"
>
	<div class="mx-auto max-w-xl space-y-6">
		<header class="flex flex-wrap items-start justify-between gap-4">
			<div class="space-y-1">
				<div class="flex flex-wrap items-center gap-2">
					<h1 class="text-2xl font-bold tracking-tight text-text-primary">{t(m.pair_pageTitle)}</h1>
					{#if record || requestedBot}
						<span class="rounded-full border border-surface-border bg-surface-elevated px-2.5 py-0.5 font-mono text-xs text-text-secondary">
							{activeBot}
						</span>
					{/if}
					{#if record}
						<span class="rounded-full border border-surface-border bg-surface-alt px-2.5 py-0.5 text-xs text-text-secondary">
							{t(() => m.pair_slotLabel({ slot: String(record!.slot) }))}
						</span>
					{/if}
				</div>
				<p class="text-sm text-text-secondary">{t(m.pair_subtitle)}</p>
			</div>

			<div class="flex items-center gap-2">
				<button
					type="button"
					data-testid="pair-refresh-btn"
					onclick={() => void fetchSnapshot(requestedBot)}
					class="inline-flex items-center gap-1.5 rounded-lg border border-surface-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-hover"
				>
					<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
					{t(m.pair_refresh)}
				</button>
				<a
					href={resolve('/')}
					class="inline-flex items-center gap-1.5 rounded-lg border border-surface-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary"
				>
					<ArrowLeft class="h-3.5 w-3.5" aria-hidden="true" />
					{t(m.pair_backToWorkspace)}
				</a>
			</div>
		</header>

		{#if loadError}
			<div
				role="alert"
				class="rounded-xl border border-danger-wash-border bg-danger-wash px-4 py-3 text-sm text-danger-wash-ink"
			>
				{t(m.pair_loadError)}
			</div>
		{/if}

		{#if record?.state === 'qr'}
			<QrCard {record} {nowMs} />
		{:else if record?.state === 'paired'}
			<NextStepsCard {record} />
		{:else if record?.state === 'expired'}
			<section
				data-testid="pair-expired-card"
				class="space-y-4 rounded-2xl border border-surface-border bg-surface-elevated p-6 shadow-sm"
			>
				<div class="flex items-center justify-between gap-2 text-accent-amber-ink">
					<div class="flex items-center gap-2">
						<Clock class="h-5 w-5" aria-hidden="true" />
						<h2 class="text-lg font-semibold text-text-primary">{t(m.pair_expiredTitle)}</h2>
					</div>
					<button
						type="button"
						data-testid="pair-retry-btn"
						onclick={() => void retryPair()}
						disabled={retryInFlight}
						class="inline-flex items-center gap-1.5 rounded-lg border border-surface-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
					>
						{#if retryInFlight}
							<Loader2 class="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
							{t(m.pair_retryInFlight)}
						{:else}
							<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
							{t(m.pair_retryButton)}
						{/if}
					</button>
				</div>
				<p class="text-sm text-text-secondary">{t(m.pair_expiredDesc)}</p>
				{#if retryError}
					<p data-testid="pair-retry-error" class="rounded-lg border border-danger-wash-border bg-danger-wash px-3 py-2 font-mono text-xs text-danger-wash-ink">{retryError}</p>
				{/if}
				{#if record.reason}
					<p class="rounded-lg border border-surface-border bg-surface-alt px-3 py-2 font-mono text-xs text-text-secondary">{record.reason}</p>
				{/if}
				<div class="space-y-2">
					<p class="text-xs font-medium text-text-secondary">{t(m.pair_repairCommandLabel)}</p>
					<div class="flex flex-wrap gap-2">
						<div class="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
							<code class="font-mono text-xs text-text-primary">{repairCliCmd}</code>
							<button
								type="button"
								onclick={() => copyCmd('repair-cli', repairCliCmd)}
								aria-label={t(m.pair_copy)}
								class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
							>
								{#if copiedKey === 'repair-cli'}
									<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
									{t(m.pair_copied)}
								{:else}
									<Copy class="h-3.5 w-3.5" aria-hidden="true" />
									{t(m.pair_copy)}
								{/if}
							</button>
						</div>
						<div class="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
							<code class="font-mono text-xs text-text-primary">{repairSlashCmd}</code>
							<button
								type="button"
								onclick={() => copyCmd('repair-slash', repairSlashCmd)}
								aria-label={t(m.pair_copy)}
								class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
							>
								{#if copiedKey === 'repair-slash'}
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
			</section>
		{:else if record?.state === 'error'}
			<section
				data-testid="pair-error-card"
				class="space-y-4 rounded-2xl border border-danger-wash-border bg-surface-elevated p-6 shadow-sm"
			>
				<div class="flex items-center justify-between gap-2 text-status-fail">
					<div class="flex items-center gap-2">
						<AlertTriangle class="h-5 w-5" aria-hidden="true" />
						<h2 class="text-lg font-semibold text-text-primary">{t(m.pair_errorTitle)}</h2>
					</div>
					<button
						type="button"
						data-testid="pair-retry-btn-error"
						onclick={() => void retryPair()}
						disabled={retryInFlight}
						class="inline-flex items-center gap-1.5 rounded-lg border border-surface-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
					>
						{#if retryInFlight}
							<Loader2 class="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
							{t(m.pair_retryInFlight)}
						{:else}
							<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
							{t(m.pair_retryButton)}
						{/if}
					</button>
				</div>
				<p class="text-sm text-text-secondary">{t(m.pair_errorDesc)}</p>
				{#if retryError}
					<p data-testid="pair-retry-error" class="rounded-lg border border-danger-wash-border bg-danger-wash px-3 py-2 font-mono text-xs text-danger-wash-ink">{retryError}</p>
				{/if}
				{#if record.reason}
					<p class="rounded-lg border border-danger-wash-border bg-danger-wash px-3 py-2 font-mono text-xs text-danger-wash-ink">{record.reason}</p>
				{/if}
				<div class="space-y-2">
					<p class="text-xs font-medium text-text-secondary">{t(m.pair_repairCommandLabel)}</p>
					<div class="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
						<code class="font-mono text-xs text-text-primary">{repairCliCmd}</code>
						<button
							type="button"
							onclick={() => copyCmd('error-repair', repairCliCmd)}
							aria-label={t(m.pair_copy)}
							class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
						>
							{#if copiedKey === 'error-repair'}
								<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
								{t(m.pair_copied)}
							{:else}
								<Copy class="h-3.5 w-3.5" aria-hidden="true" />
								{t(m.pair_copy)}
							{/if}
						</button>
					</div>
				</div>
			</section>
		{:else if requestedBot !== null && !hadRecord}
			<section
				data-testid="pair-waiting"
				class="flex flex-col items-center space-y-4 rounded-2xl border border-surface-border bg-surface-elevated p-8 text-center shadow-sm"
			>
				<Loader2 class="h-8 w-8 animate-spin text-accent-blue" aria-hidden="true" />
				<div class="space-y-1">
					<h2 class="text-lg font-semibold text-text-primary">{t(m.pair_waitingTitle)}</h2>
					<p class="text-sm text-text-secondary">{t(() => m.pair_waitingDesc({ bot: requestedBot }))}</p>
				</div>
				<p class="text-xs text-text-muted">{t(m.pair_waitingTip)}</p>
			</section>
		{:else}
			<section
				data-testid="pair-idle"
				class="space-y-4 rounded-2xl border border-surface-border bg-surface-elevated p-6 shadow-sm"
			>
				<h2 class="text-lg font-semibold text-text-primary">{t(m.pair_idleTitle)}</h2>
				<p class="text-sm text-text-secondary">{t(m.pair_idleDesc)}</p>
				<div class="space-y-2">
					<p class="text-xs font-medium text-text-secondary">{t(m.pair_idleCommandLabel)}</p>
					<div class="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface px-3 py-1.5">
						<code class="font-mono text-xs text-text-primary">{repairCliCmd}</code>
						<button
							type="button"
							onclick={() => copyCmd('idle-cmd', repairCliCmd)}
							aria-label={t(m.pair_copy)}
							class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
						>
							{#if copiedKey === 'idle-cmd'}
								<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
								{t(m.pair_copied)}
							{:else}
								<Copy class="h-3.5 w-3.5" aria-hidden="true" />
								{t(m.pair_copy)}
							{/if}
						</button>
					</div>
				</div>
			</section>
		{/if}

		{#if !isTerminal}
			<p class="text-center text-xs text-text-muted">{t(m.pair_statusPolling)}</p>
		{/if}
	</div>
</main>
