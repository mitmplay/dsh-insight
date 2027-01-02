<script lang="ts">
	import { t } from '$lib/services/locale/locale-state.svelte';
	import * as m from '$lib/paraglide/messages';
	import { onMount } from 'svelte';
	import { LoaderCircle, Mic, Square } from '@lucide/svelte';
	import { createDictationService, type DictationFailure } from '$lib/services/chat/dictation-service.svelte';

	/**
	 * MicButton (ADR-0158 D3) — the composer's microphone, the sibling of AttachmentManager.
	 * Owns ONE dictation service. The transcript leaves through `ontext` for the composer
	 * to insert at the cursor; nothing here ever reaches the submit path (BC-7).
	 */
	let {
		disabled = false,
		ontext,
		onnotice
	}: {
		disabled?: boolean;
		/** Receives the transcript — the composer inserts it; nothing is sent. */
		ontext: (text: string) => void;
		/** Receives the one line the Mic has to say (translated), or null — the composer floats it above the textarea (amended 2027-01-02: inline text squeezed the box). */
		onnotice?: (text: string | null) => void;
	} = $props();

	let failure = $state<DictationFailure | null>(null);

	const svc = createDictationService({
		onText: (text) => {
			failure = null;
			ontext(text);
		},
		onFailure: (reason) => {
			failure = reason;
		}
	});

	/** ADR-0158 D4: getUserMedia needs a secure context — the Mic is dead on plain http and says why. */
	let insecure = $state(false);

	onMount(() => {
		// read here, not in a $derived: the composer is server-rendered, where window does not exist
		insecure = !window.isSecureContext;
		void svc.refreshStatus();
	});

	const label = $derived(
		svc.state === 'recording' ? m.micRecording : svc.state === 'transcribing' ? m.micTranscribing : m.micIdle
	);

	function failureKey(reason: DictationFailure): () => string {
		switch (reason) {
			case 'too-long':
				return m.micFailedTooLong;
			case 'empty':
				return m.micFailedEmpty;
		case 'silent':
			return m.micFailedSilent;
			case 'budget':
				return m.micFailedBudget;
			case 'engine-missing':
				return m.micFailedEngine;
			case 'model-missing':
				return m.micFailedModel;
			case 'insecure-origin':
				return m.micInsecureOrigin;
			case 'permission-refused':
				return m.micPermissionRefused;
			default:
				return m.micFailedGeneric;
		}
	}

	/** The popover's one line: why the Mic cannot hear right now, or null when there is nothing to say. */
	const line = $derived.by((): (() => string) | null => {
		if (insecure) return m.micInsecureOrigin;
		if (failure !== null) return failureKey(failure);
		if (svc.status?.on === false) return () => m.micVoiceOff({ detail: svc.status?.detail ?? '' });
		return null;
	});

	/** Boolean on purpose: the effect below re-runs only when the popover OPENS, not on every recompute of `line`. */
	const popoverOpen = $derived(line !== null);

	$effect(() => {
		// the line leaves upward; the composer owns where it floats (the textarea row never reflows)
		onnotice?.(line === null ? null : t(line));
	});

	$effect(() => {
		// the popover opened — the status it shows may be stale (the operator may have run dsi dsh --voice)
		if (popoverOpen) void svc.refreshStatus();
	});

	const timer = $derived(
		`${String(Math.floor(svc.seconds / 60)).padStart(2, '0')}:${String(svc.seconds % 60).padStart(2, '0')}`
	);

	function onClick(): void {
		if (disabled || insecure) return;
		if (svc.state === 'recording') {
			svc.stop();
		} else if (svc.state === 'idle') {
			failure = null;
			void svc.start();
		}
	}
</script>

<div class="relative flex items-center gap-1">
	<button
		type="button"
		onclick={onClick}
		disabled={disabled || insecure}
		title={t(label)}
		aria-label={t(label)}
		aria-pressed={svc.state === 'recording'}
		data-testid="mic-button"
		class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-alt hover:text-text-secondary disabled:cursor-not-allowed disabled:opacity-30"
		class:text-status-fail={svc.state === 'recording'}
	>
		{#if svc.state === 'recording'}
			<Square size={16} />
		{:else if svc.state === 'transcribing'}
			<LoaderCircle size={16} class="animate-spin" />
		{:else}
			<Mic size={16} />
		{/if}
	</button>
	{#if svc.state === 'recording' || svc.state === 'transcribing'}
		<span data-testid="mic-timer" class="text-xs tabular-nums text-text-secondary">{timer}</span>
	{/if}
</div>
