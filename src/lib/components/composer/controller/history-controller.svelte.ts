import type { DsiEntry } from '$lib/types';

/** What the shell injects (ADR-0099 D5 — the controller owns no DOM, no
 *  router, no menu): lazy reads of the rows and the draft, one write,
 *  and the composer's caret-to-end refocus. */
export interface HistoryDeps {
	/** The recall rows — oldest first, already collapsed (recallRows). */
	getRows(): readonly string[];
	/** The composer's draft. */
	getValue(): string;
	/** Writes the composer's draft (a pick; the same `value` rune the
	 *  textarea writes, so the debounced draft save sees it). */
	setValue(v: string): void;
	/** The composer's refocus: caret to the draft's end + focus. */
	focusInsert(): void;
}

/**
 * recallRows — the operator's prompts from THIS conversation's ledger,
 * oldest → newest (ADR-0099 D4, operator decisions U1/U5, planner's
 * call P4).
 *
 * A row is a `user-message` entry whose `meta` is undefined (injected
 * context — runtime-context, instructions, skill-catalog, compaction,
 * plugin, recall — is NOT an operator input; session-stats.ts:98 already
 * excludes meta entries) and whose text is not blank (an image-only
 * prompt has no text to recall; an image-carrying prompt WITH text
 * recalls as its text only). Slash commands the operator typed stay.
 *
 * Consecutive repeats collapse: a prompt equal to the previous KEPT
 * prompt is dropped — over KEPT rows, so a meta or blank entry between
 * two identical prompts does not break the collapse, and the transient
 * optimistic bubble + durable twin (same text, adjacent until
 * dedupeOptimistic replaces it) never shows twice. Non-consecutive
 * repeats stay.
 */
export function recallRows(entries: readonly DsiEntry[]): string[] {
	const rows: string[] = [];
	for (const entry of entries) {
		if (entry.kind !== 'user-message' || entry.meta !== undefined) continue;
		if (entry.text.trim() === '') continue;
		if (rows.length > 0 && rows[rows.length - 1] === entry.text) continue;
		rows.push(entry.text);
	}
	return rows;
}

/**
 * HistoryController — the recall list's surface machine (ADR-0099 D3/D5).
 *
 * The composer's fifth floating surface: a key-triggered listbox over
 * the session's own prompts. Open ONLY by ArrowUp on an EMPTY draft with
 * rows present; the highlight opens on the NEWEST row (the bottom one,
 * U2); arrows CLAMP at both ends — no wrap, ↓ on the newest stays put
 * (P1); Tab/Enter COPIES the highlighted row into the draft and never
 * sends (U3) — the operator's own Enter is press 2.
 *
 * Per-mount by construction (ADR-0020 D1): the shell keeps the ladder —
 * this controller answers handles()/openList()/cycle()/pick()/close()
 * and noteInput(), which the shell forwards on every input event and
 * every rows change (close on a non-empty draft, clamp on shrink, close
 * on empty rows). Constructor-injection shape mirrors SlashController.
 */
export class HistoryController {
	#deps: HistoryDeps;

	/** The list is showing. */
	open = $state(false);
	/** Highlighted row — opens on the last (newest) row, clamps, no wrap. */
	index = $state(0);

	constructor(deps: HistoryDeps) {
		this.#deps = deps;
	}

	get rows(): readonly string[] {
		return this.#deps.getRows();
	}

	/** The keydown rung's gate — IME/modifier gates stay in the router. */
	handles(): boolean {
		return this.open;
	}

	/** Open on ArrowUp — ONLY with rows present and an empty draft (U6/U7);
	 *  the highlight lands on the newest row. */
	openList(): void {
		const n = this.#deps.getRows().length;
		if (n === 0) return;
		if (this.#deps.getValue().trim() !== '') return;
		this.open = true;
		this.index = n - 1;
	}

	/** Move the highlight by `delta`, clamped at 0 and n-1 (no wrap). */
	cycle(delta: number): void {
		if (!this.open) return;
		const n = this.rows.length;
		if (n === 0) return;
		this.index = Math.min(n - 1, Math.max(0, this.index + delta));
	}

	/** Pick a given row (the menu's click, P2): highlight it, then pick. */
	pick(i: number): string | null {
		if (!this.open) return null;
		if (!Number.isInteger(i) || i < 0 || i >= this.rows.length) return null;
		this.index = i;
		return this.pickHighlighted();
	}

	/** Pick the highlighted row (Tab/Enter press 1): the row becomes the
	 *  draft, the caret goes to its end, the list closes — nothing sends.
	 *  Returns the picked text, or null when nothing was picked. */
	pickHighlighted(): string | null {
		if (!this.open) return null;
		const row = this.rows[this.index];
		if (row === undefined) return null;
		this.#deps.setValue(row);
		this.#deps.focusInsert();
		this.close();
		return row;
	}

	close(): void {
		this.open = false;
	}

	/** The shell forwards every input event and every rows change: a
	 *  non-empty draft closes, fewer rows clamp the highlight, no rows
	 *  close. Inert while closed. */
	noteInput(): void {
		if (!this.open) return;
		if (this.#deps.getValue().trim() !== '') {
			this.close();
			return;
		}
		const n = this.rows.length;
		if (n === 0) {
			this.close();
			return;
		}
		this.index = Math.min(this.index, n - 1);
	}
}
