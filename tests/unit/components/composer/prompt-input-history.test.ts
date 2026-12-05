/**
 * Composer × Prompt Recall (Tasks.md 3.1-T, ADR-0099): the fifth surface
 * end to end on a mounted composer — open on ArrowUp over an EMPTY box
 * (AC-1), inert with no rows (AC-2) or text present (AC-3), the clamped
 * cycle (AC-4), Tab/Enter COPIES and never sends with the caret at the
 * end (AC-5, single- and multi-line — BC-3/BC-4), press 2 sends (AC-6),
 * Esc (AC-7), closes on typed input (AC-8), blur (AC-9), a rows change
 * (AC-10), a PROGRAMMATIC draft write — the Prompt Sync mirror (AC-16),
 * IME pass-through (AC-12), the sending lock (AC-13).
 *
 * Harness copied from prompt-input-slash-menu.test.ts (component-direct
 * mount, fetch stubbed at the global seam); rows/lock changes ride the
 * ComposerRecallHarness bridge (SlashMenuHarness's pattern).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ComposerRecallHarness from '../../../fixtures/ComposerRecallHarness.svelte';
import {
	pushSharedText,
	resetPromptSyncForTests,
	setSyncChecked
} from '$lib/services/chat/prompt-sync.svelte';

vi.stubGlobal(
	'fetch',
	vi.fn(async () => new Promise<Response>(() => {}))
);

const SID = 'session-recall';
const ROWS = ['a', 'b', 'c'];

function mountComposer(opts: { rows?: readonly string[]; sending?: boolean } = {}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const onsubmit = vi.fn(async () => true);
	const comp = mount(ComposerRecallHarness, {
		target,
		props: {
			onsubmit,
			oncancel: () => {},
			recallHistory: opts.rows ?? ROWS,
			sending: opts.sending ?? false,
			sessionId: SID
		}
	});
	flushSync();
	const textarea = () => target.querySelector('[data-testid="prompt-textarea"]') as HTMLTextAreaElement;
	const options = () => Array.from(target.querySelectorAll('[role="option"]'));
	const h = {
		target,
		onsubmit,
		textarea,
		menu: () => target.querySelector('[data-testid="prompt-history"]'),
		options,
		selected: () =>
			options()
				.map((o, i) => (o.getAttribute('aria-selected') === 'true' ? i : -1))
				.filter((i) => i >= 0),
		selectedText: () => options()[h.selected()[0]]?.getAttribute('title') ?? null,
		value: () => textarea().value,
		set: (next: { recallHistory?: readonly string[]; sending?: boolean }) =>
			(comp as unknown as { set: (n: typeof next) => void }).set(next),
		cleanup: () => {
			unmount(comp);
			target.remove();
		}
	};
	return h;
}
type H = ReturnType<typeof mountComposer>;

/** Type into the textarea (value + input event, native-like). */
function type(h: H, text: string): void {
	const ta = h.textarea();
	ta.value = text;
	ta.selectionStart = ta.selectionEnd = text.length;
	ta.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

/** Dispatch a keydown on the textarea (cancelable, bubbling). */
function key(h: H, keyName: string, init: KeyboardEventInit = {}): KeyboardEvent {
	const ev = new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init });
	h.textarea().dispatchEvent(ev);
	flushSync();
	return ev;
}

/** Drain effects/microtasks (focusInsert's queued caret lands here). */
async function settle(): Promise<void> {
	for (let i = 0; i < 4; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

/** Open the list from an empty box and settle. */
async function open(h: H): Promise<void> {
	key(h, 'ArrowUp');
	await settle();
}

beforeEach(() => {
	localStorage.clear();
	resetPromptSyncForTests();
});

afterEach(() => {
	document.body.innerHTML = '';
});

describe('Prompt recall — open (AC-1, AC-2, AC-3, AC-12, AC-13)', () => {
	it('ArrowUp on an empty box opens the list with the NEWEST (last) row lit; submit not called', async () => {
		const h = mountComposer();
		const ev = key(h, 'ArrowUp');
		expect(ev.defaultPrevented).toBe(true);
		await settle();
		expect(h.menu()).not.toBeNull();
		expect(h.options()).toHaveLength(3);
		expect(h.options().map((o) => o.textContent?.trim())).toEqual(['a', 'b', 'c']);
		expect(h.selected()).toEqual([2]);
		expect(h.menu()?.getAttribute('aria-label')?.length).toBeGreaterThan(0);
		expect(h.onsubmit).not.toHaveBeenCalled();
		h.cleanup();
	});

	it('no prompts in the session → ArrowUp does nothing, not prevented (AC-2)', async () => {
		const h = mountComposer({ rows: [] });
		const ev = key(h, 'ArrowUp');
		expect(ev.defaultPrevented).toBe(false);
		await settle();
		expect(h.menu()).toBeNull();
		h.cleanup();
	});

	it('any text in the box → ArrowUp inert, not prevented (AC-3)', async () => {
		const h = mountComposer();
		type(h, 'x');
		const ev = key(h, 'ArrowUp');
		expect(ev.defaultPrevented).toBe(false);
		await settle();
		expect(h.menu()).toBeNull();
		expect(h.value()).toBe('x');
		h.cleanup();
	});

	it('a whitespace-only box counts as empty', async () => {
		const h = mountComposer();
		type(h, '   ');
		const ev = key(h, 'ArrowUp');
		expect(ev.defaultPrevented).toBe(true);
		await settle();
		expect(h.menu()).not.toBeNull();
		h.cleanup();
	});

	it('IME composing → ArrowUp untouched (AC-12)', async () => {
		const h = mountComposer();
		h.textarea().dispatchEvent(new Event('compositionstart', { bubbles: true }));
		flushSync();
		const ev = key(h, 'ArrowUp');
		expect(ev.defaultPrevented).toBe(false);
		await settle();
		expect(h.menu()).toBeNull();
		h.textarea().dispatchEvent(new Event('compositionend', { bubbles: true }));
		h.cleanup();
	});

	it('meta / ctrl / alt + ArrowUp → untouched (AC-12)', async () => {
		for (const mod of ['metaKey', 'ctrlKey', 'altKey']) {
			const h = mountComposer();
			const ev = key(h, 'ArrowUp', { [mod]: true });
			expect(ev.defaultPrevented).toBe(false);
			await settle();
			expect(h.menu()).toBeNull();
			h.cleanup();
		}
	});

	it('sending: the textarea is disabled and ArrowUp opens nothing (AC-13)', async () => {
		const h = mountComposer({ sending: true });
		expect(h.textarea().disabled).toBe(true);
		const ev = key(h, 'ArrowUp');
		expect(ev.defaultPrevented).toBe(false);
		await settle();
		expect(h.menu()).toBeNull();
		h.cleanup();
	});
});

describe('Prompt recall — cycle (AC-4, AC-7)', () => {
	it('ArrowUp moves up, clamps at the first row (no wrap); ArrowDown moves back', async () => {
		const h = mountComposer();
		await open(h);
		expect(h.selected()).toEqual([2]);
		key(h, 'ArrowUp');
		expect(h.selected()).toEqual([1]);
		key(h, 'ArrowUp');
		expect(h.selected()).toEqual([0]);
		await settle();
		key(h, 'ArrowUp'); // at the top — stays
		key(h, 'ArrowUp');
		key(h, 'ArrowUp');
		expect(h.selected()).toEqual([0]);
		expect(h.menu()).not.toBeNull();
		const down = key(h, 'ArrowDown');
		expect(down.defaultPrevented).toBe(true);
		expect(h.selected()).toEqual([1]);
		expect(h.value()).toBe(''); // cycling never writes the draft
		expect(h.onsubmit).not.toHaveBeenCalled();
		h.cleanup();
	});

	it('↓ on the newest row stays put — no wrap, no close (P1)', async () => {
		const h = mountComposer();
		await open(h);
		const down = key(h, 'ArrowDown');
		expect(down.defaultPrevented).toBe(true);
		expect(h.selected()).toEqual([2]);
		expect(h.menu()).not.toBeNull();
		expect(h.value()).toBe('');
		h.cleanup();
	});

	it('Escape closes; value unchanged; nothing sent (AC-7)', async () => {
		const h = mountComposer();
		await open(h);
		key(h, 'ArrowUp');
		const esc = key(h, 'Escape');
		expect(esc.defaultPrevented).toBe(true);
		await settle();
		expect(h.menu()).toBeNull();
		expect(h.value()).toBe('');
		expect(h.onsubmit).not.toHaveBeenCalled();
		// and it re-opens on the next ArrowUp
		await open(h);
		expect(h.selected()).toEqual([2]);
		h.cleanup();
	});
});

describe('Prompt recall — pick (AC-5, AC-6; BC-3, BC-4)', () => {
	it('Tab copies the lit row, caret at the end, list closed, textarea focused, NOTHING sent', async () => {
		const h = mountComposer();
		await open(h);
		key(h, 'ArrowUp'); // 'b'
		const tab = key(h, 'Tab');
		expect(tab.defaultPrevented).toBe(true);
		await settle();
		expect(h.value()).toBe('b');
		expect(h.menu()).toBeNull();
		expect(h.onsubmit).not.toHaveBeenCalled();
		const ta = h.textarea();
		expect(ta.selectionStart).toBe(1);
		expect(ta.selectionEnd).toBe(1);
		expect(ta.selectionStart).toBe(h.value().length);
		expect(document.activeElement).toBe(ta);
		h.cleanup();
	});

	it('Enter is the same accept as Tab — copies, never sends (press 1)', async () => {
		const h = mountComposer();
		await open(h);
		const enter = key(h, 'Enter');
		expect(enter.defaultPrevented).toBe(true);
		await settle();
		expect(h.value()).toBe('c'); // the newest row was lit
		expect(h.menu()).toBeNull();
		expect(h.onsubmit).not.toHaveBeenCalled();
		const ta = h.textarea();
		expect(ta.selectionStart).toBe(1);
		expect(ta.selectionEnd).toBe(1);
		h.cleanup();
	});

	it('press 2: Enter after a pick submits ONCE with the picked text (AC-6)', async () => {
		const h = mountComposer();
		await open(h);
		key(h, 'ArrowUp'); // 'b'
		key(h, 'Tab');
		await settle();
		expect(h.onsubmit).not.toHaveBeenCalled();
		key(h, 'Enter');
		await settle();
		expect(h.onsubmit).toHaveBeenCalledTimes(1);
		expect(h.onsubmit).toHaveBeenCalledWith('b', []);
		expect(h.menu()).toBeNull();
		h.cleanup();
	});

	it('a multi-line row: the caret lands at value.length — the end of the LAST line (BC-4)', async () => {
		const h = mountComposer({ rows: ['first', 'a\nb'] });
		await open(h); // newest = 'a\nb'
		key(h, 'Tab');
		await settle();
		expect(h.value()).toBe('a\nb');
		const ta = h.textarea();
		expect(ta.selectionStart).toBe(3);
		expect(ta.selectionEnd).toBe(3);
		expect(ta.selectionStart).toBe(ta.value.length);
		expect(h.onsubmit).not.toHaveBeenCalled();
		h.cleanup();
	});

	it('picking a slash-command row lands the text only — nothing executes', async () => {
		const h = mountComposer({ rows: ['/compact'] });
		await open(h);
		key(h, 'Tab');
		await settle();
		expect(h.value()).toBe('/compact');
		expect(h.onsubmit).not.toHaveBeenCalled();
		h.cleanup();
	});

	it('clicking a row picks it (P2) — the mousedown never blurs the textarea', async () => {
		const h = mountComposer();
		h.textarea().focus();
		await open(h);
		const row = h.options()[0] as HTMLButtonElement;
		const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		row.dispatchEvent(md);
		expect(md.defaultPrevented).toBe(true);
		expect(h.menu()).not.toBeNull(); // still open — no blur closed it
		row.click();
		await settle();
		expect(h.value()).toBe('a');
		expect(h.menu()).toBeNull();
		expect(h.onsubmit).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(h.textarea());
		h.cleanup();
	});
});

describe('Prompt recall — close rules (AC-8, AC-9, AC-10, AC-16)', () => {
	it('typing a character while open: the value has it, the list is closed (AC-8)', async () => {
		const h = mountComposer();
		await open(h);
		type(h, 'q');
		await settle();
		expect(h.value()).toBe('q');
		expect(h.menu()).toBeNull();
		h.cleanup();
	});

	it('blur closes (AC-9)', async () => {
		const h = mountComposer();
		h.textarea().focus();
		await open(h);
		expect(h.menu()).not.toBeNull();
		h.textarea().blur();
		h.textarea().dispatchEvent(new FocusEvent('blur'));
		await settle();
		expect(h.menu()).toBeNull();
		h.cleanup();
	});

	it('rows shrink while open → the highlight clamps onto a valid row (AC-10)', async () => {
		const h = mountComposer();
		await open(h);
		expect(h.selected()).toEqual([2]);
		h.set({ recallHistory: ['a'] });
		await settle();
		expect(h.menu()).not.toBeNull();
		expect(h.options()).toHaveLength(1);
		expect(h.selected()).toEqual([0]);
		h.cleanup();
	});

	it('rows grow while open → the highlight stays on its row (no close needed)', async () => {
		const h = mountComposer();
		await open(h);
		key(h, 'ArrowUp'); // 'b' (index 1)
		h.set({ recallHistory: ['a', 'b', 'c', 'd'] });
		await settle();
		expect(h.menu()).not.toBeNull();
		expect(h.selected()).toEqual([1]);
		expect(h.selectedText()).toBe('b');
		h.cleanup();
	});

	it('rows become empty while open → closed (AC-10)', async () => {
		const h = mountComposer();
		await open(h);
		h.set({ recallHistory: [] });
		await settle();
		expect(h.menu()).toBeNull();
		// and ArrowUp is inert now
		const ev = key(h, 'ArrowUp');
		expect(ev.defaultPrevented).toBe(false);
		expect(h.menu()).toBeNull();
		h.cleanup();
	});

	it('a PROGRAMMATIC draft write (the Prompt Sync mirror) closes the list with no key event (AC-16)', async () => {
		const h = mountComposer();
		setSyncChecked(SID, true);
		flushSync();
		await open(h);
		expect(h.menu()).not.toBeNull();
		pushSharedText('broadcast prompt');
		flushSync();
		await settle();
		expect(h.value()).toBe('broadcast prompt');
		expect(h.menu()).toBeNull();
		expect(h.onsubmit).not.toHaveBeenCalled();
		h.cleanup();
	});
});
