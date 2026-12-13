<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Check, Clock, Copy, QrCode, RefreshCw } from '@lucide/svelte';
	import type { WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
	import * as m from '$lib/paraglide/messages';
	import { t } from '$lib/services/locale/locale-state.svelte';
	import { buildQrSvg } from '$lib/utils/qr-svg';

	interface Props {
		record: WhatsAppPairSnapshot;
		nowMs: number;
	}

	let { record, nowMs }: Props = $props();
	let copied = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	const svg = $derived(record.modules ? buildQrSvg(record.modules, 4) : null);

	const remainingText = $derived.by(() => {
		if (!record.expiresAt) return null;
		const exp = Date.parse(record.expiresAt);
		if (Number.isNaN(exp)) return null;
		const secs = Math.max(0, Math.ceil((exp - nowMs) / 1000));
		const mm = String(Math.floor(secs / 60)).padStart(2, '0');
		const ss = String(secs % 60).padStart(2, '0');
		return `${mm}:${ss}`;
	});

	onDestroy(() => {
		if (copyTimer !== undefined) clearTimeout(copyTimer);
	});

	async function copyRawQr(): Promise<void> {
		if (!record.qr || typeof navigator === 'undefined' || !navigator.clipboard) return;
		try {
			await navigator.clipboard.writeText(record.qr);
			copied = true;
			if (copyTimer !== undefined) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copied = false;
			}, 1800);
		} catch {
			// clipboard unavailable in restricted context
		}
	}
</script>

<section
	data-testid="pair-qr-card"
	class="rounded-2xl border border-surface-border bg-surface-elevated p-6 shadow-sm"
>
	<div class="mb-5 flex flex-wrap items-center justify-between gap-3">
		<div class="flex items-center gap-2">
			<QrCode class="h-5 w-5 text-accent-blue" aria-hidden="true" />
			<h2 class="text-lg font-semibold text-text-primary">{t(m.pair_qrHeading)}</h2>
		</div>
		<div class="flex flex-wrap items-center gap-2 text-xs font-medium">
			<span
				data-testid="pair-qr-version"
				class="inline-flex items-center rounded-full border border-surface-border bg-surface-alt px-2.5 py-1 text-text-primary"
			>
				{t(() => m.pair_qrVersion({ version: String(record.version ?? 1) }))}
			</span>
			{#if remainingText !== null}
				<span
					data-testid="pair-qr-countdown"
					class="inline-flex items-center gap-1 rounded-full border border-accent-amber/30 bg-accent-amber/10 px-2.5 py-1 text-accent-amber-ink"
				>
					<Clock class="h-3.5 w-3.5" aria-hidden="true" />
					{t(() => m.pair_qrCountdown({ time: remainingText }))}
				</span>
			{/if}
		</div>
	</div>

	{#if svg !== null}
		<div class="flex flex-col items-center">
			<div
				data-testid="pair-qr-surface"
				class="inline-flex items-center justify-center rounded-xl border border-surface-border p-4 shadow-sm"
				style="background-color: #ffffff;"
			>
				<svg
					data-testid="pair-qr-svg"
					role="img"
					aria-label={t(() => m.pair_qrSvgAria({ bot: record.bot }))}
					viewBox={`0 0 ${svg.viewBoxSize} ${svg.viewBoxSize}`}
					width="256"
					height="256"
					shape-rendering="crispEdges"
					class="block h-64 w-64 max-w-full"
				>
					<rect width={svg.viewBoxSize} height={svg.viewBoxSize} fill="#ffffff" />
					<path d={svg.path} fill="#000000" />
				</svg>
			</div>
		</div>
	{:else}
		<div
			data-testid="pair-qr-raw"
			class="rounded-xl border border-surface-border bg-surface-alt p-4"
		>
			<div class="mb-2 flex items-center justify-between gap-2">
				<p class="text-sm font-medium text-text-primary">{t(m.pair_qrRawFallbackTitle)}</p>
				<button
					type="button"
					onclick={copyRawQr}
					class="inline-flex items-center gap-1.5 rounded-lg border border-surface-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-surface-hover"
				>
					{#if copied}
						<Check class="h-3.5 w-3.5 text-status-pass" aria-hidden="true" />
						{t(m.pair_copied)}
					{:else}
						<Copy class="h-3.5 w-3.5" aria-hidden="true" />
						{t(m.pair_copy)}
					{/if}
				</button>
			</div>
			<p class="mb-3 text-xs text-text-secondary">{t(m.pair_qrRawFallbackDesc)}</p>
			<pre class="overflow-x-auto rounded-lg border border-surface-border bg-surface p-3 font-mono text-xs break-all whitespace-pre-wrap text-text-primary">{record.qr ?? ""}</pre>
		</div>
	{/if}

	<div class="mt-5 flex items-center justify-center gap-1.5 text-xs text-text-secondary">
		<RefreshCw class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
		<span>{t(m.pair_qrAutoRefresh)}</span>
	</div>

	<ol class="mt-5 space-y-2 rounded-xl border border-surface-border bg-surface-alt p-4 text-sm text-text-primary">
		<li>{t(m.pair_qrStep1)}</li>
		<li>{t(m.pair_qrStep2)}</li>
		<li>{t(m.pair_qrStep3)}</li>
	</ol>
</section>
