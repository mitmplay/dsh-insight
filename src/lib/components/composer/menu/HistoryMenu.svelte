<script lang="ts">
	import { t } from '$lib/services/locale/locale-state.svelte';
	import * as m from '$lib/paraglide/messages';
	import { slashMenuScrollIntoView } from './slash-menu-shared';

	/**
	 * HistoryMenu — the composer's FIFTH floating surface (ADR-0099 D7): the
	 * prompt-recall listbox. One row per prompt THIS conversation already
	 * sent, oldest → newest, the newest at the bottom.
	 *
	 * Presentational (the MacroBar / SlashMenu rule): rows + the highlighted
	 * index ride props in, a pick index rides out. No fetch, no store
	 * import, no key listener — the HOST (Composer) owns `open`/`index`
	 * through HistoryController, the draft, and the keyboard lifecycle; the
	 * router's fifth rung cycles and picks. This component renders.
	 *
	 * Rows are keyed by index, not text: non-consecutive repeats are
	 * distinct rows with the same text (recallRows collapses only
	 * ADJACENT repeats). The preview is the prompt's FIRST line, clipped
	 * by CSS; `title` carries the whole prompt.
	 *
	 * Focus rule (AC-14): `mousedown` is default-prevented on the whole
	 * container — a click on a row, and a drag on the container's own
	 * scrollbar, never blur the textarea (blur closes the list before the
	 * click could land). `tabindex="-1"` keeps the container out of the
	 * tab order — focus lives on the textarea, the rows are not focus
	 * stops (the keyboard reaches them through the router's rung).
	 *
	 * Keyboard-follow (SlashMenu parity): whenever activeIndex changes the
	 * highlighted row is scrolled into view by the shared pure rule
	 * (slashMenuScrollIntoView, minimum movement, container-only) — only
	 * the menu's own scrollTop moves, never an ancestor scroller.
	 *
	 * Floating geometry (SuggestStrip / SlashMenu parity): absolute above
	 * the textarea wrapper (bottom: 100%), z-5, elevated surface — the
	 * menu never joins layout, so the textarea's box never moves when it
	 * appears.
	 */
	interface Props {
		/** The recall rows — oldest first, already collapsed (recallRows). */
		rows: readonly string[];
		/** The highlighted row — the host owns the index and clamps it. */
		activeIndex: number;
		/** Pick a row — the host COPIES it into the draft (never sends). */
		onpick: (index: number) => void;
	}

	let { rows, activeIndex, onpick }: Props = $props();

	let menuEl: HTMLDivElement | null = $state(null);

	/** The single-line preview: the prompt's first line, trimmed. */
	const firstLine = (row: string): string => (row.split('\n')[0] ?? '').trim();

	$effect(() => {
		void activeIndex;
		const container = menuEl;
		const el = container?.querySelector<HTMLElement>('.history-row.active') ?? null;
		if (container === null || el === null) return;
		const next = slashMenuScrollIntoView(
			el.offsetTop,
			el.offsetTop + el.offsetHeight,
			container.scrollTop,
			container.clientHeight
		);
		if (next !== null) container.scrollTop = next;
	});
</script>

{#if rows.length > 0}
	<div
		class="history-menu"
		role="listbox"
		tabindex="-1"
		aria-label={t(m.historyMenu)}
		data-testid="prompt-history"
		bind:this={menuEl}
		onmousedown={(event) => event.preventDefault()}
	>
		{#each rows as row, i (i)}
			<button
				type="button"
				class="history-row"
				class:active={i === activeIndex}
				role="option"
				aria-selected={i === activeIndex}
				data-testid="prompt-history-row"
				data-index={i}
				title={row}
				onclick={() => onpick(i)}
			>
				<span class="history-text">{firstLine(row)}</span>
			</button>
		{/each}
	</div>
{/if}

<style>
	.history-menu {
		/* Floating (strip / slash-menu parity): absolute above the textarea
		   wrapper — never joins layout. Grows up from the textarea, capped
		   at about 12rem; overflow-y is the guard for long sessions. */
		position: absolute;
		bottom: 100%;
		left: 0;
		right: 0;
		z-index: 5;
		display: flex;
		flex-direction: column;
		background: var(--color-surface-elevated, #ffffff);
		border: 1px solid var(--color-surface-border, #dee2e6);
		border-radius: 0.5rem 0.5rem 0 0;
		box-shadow: 0 -6px 16px rgba(0, 0, 0, 0.12);
		font-size: 0.75rem;
		max-height: 12rem;
		overflow-y: auto;
	}
	.history-row {
		display: block;
		width: 100%;
		border: none;
		background: transparent;
		padding: 0.25rem 0.5rem;
		font-size: 0.75rem;
		color: var(--color-text-primary, #212529);
		cursor: pointer;
		text-align: left;
	}
	.history-row:hover,
	.history-row.active {
		background: color-mix(in srgb, var(--color-accent-blue, #3b82f6) 10%, transparent);
	}
	.history-text {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
