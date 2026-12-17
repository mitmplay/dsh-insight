import { mount, unmount, flushSync } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HistoryMenu from '$lib/components/composer/menu/HistoryMenu.svelte';
import { reactiveProps } from '../../../helpers/reactive-props.svelte.js';

/** HistoryMenu unit home (Tasks.md 2.1-T): mounts the presentational
 *  listbox directly — no textarea, no controller — and asserts the DOM
 *  contract (AC-14). */

const ROWS = ['first prompt', 'second prompt', 'third prompt'];

function mountMenu(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const onpick = vi.fn();
	const comp = mount(HistoryMenu, {
		target,
		props: { rows: ROWS, activeIndex: 0, onpick, ...props }
	});
	flushSync();
	const container = () => target.querySelector<HTMLElement>('[data-testid="prompt-history"]');
	const options = () => Array.from(target.querySelectorAll<HTMLElement>('[role="option"]'));
	return { comp, target, onpick, container, options };
}

afterEach(() => {
	document.body.innerHTML = '';
});

describe('HistoryMenu', () => {
	it('renders one [role=option] per row, in the given order, with the row text', () => {
		const h = mountMenu();
		expect(h.options().map((o) => o.textContent?.trim())).toEqual(ROWS);
		expect(h.options().every((o) => o.dataset.testid === 'prompt-history-row')).toBe(true);
		unmount(h.comp);
	});

	it('container has role=listbox, the prompt-history testid and a non-empty aria-label', () => {
		const h = mountMenu();
		const c = h.container();
		expect(c).not.toBeNull();
		expect(c?.getAttribute('role')).toBe('listbox');
		const label = c?.getAttribute('aria-label') ?? '';
		expect(label.length).toBeGreaterThan(0);
		unmount(h.comp);
	});

	it('aria-selected is true ONLY on activeIndex — first, middle, last', () => {
		for (const idx of [0, 1, 2]) {
			const h = mountMenu({ activeIndex: idx });
			const sel = h.options().map((o) => o.getAttribute('aria-selected'));
			expect(sel).toEqual(ROWS.map((_, i) => (i === idx ? 'true' : 'false')));
			const active = h.options().filter((o) => o.classList.contains('active'));
			expect(active).toHaveLength(1);
			expect(active[0].dataset.index).toBe(String(idx));
			unmount(h.comp);
		}
	});

	it('clicking row i → onpick(i)', () => {
		const h = mountMenu({ activeIndex: 2 });
		h.options()[0].click();
		h.options()[2].click();
		expect(h.onpick.mock.calls).toEqual([[0], [2]]);
		unmount(h.comp);
	});

	it('mousedown on the container → defaultPrevented (keeps the textarea focused)', () => {
		const h = mountMenu();
		const onTarget = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		h.options()[1].dispatchEvent(onTarget);
		expect(onTarget.defaultPrevented).toBe(true);
		const onContainer = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		h.container()?.dispatchEvent(onContainer);
		expect(onContainer.defaultPrevented).toBe(true);
		unmount(h.comp);
	});

	it('multi-line rows show their first line; title carries the whole prompt', () => {
		const h = mountMenu({ rows: ['a\nb\nc', 'single'] });
		const opts = h.options();
		expect(opts[0].textContent?.trim()).toBe('a');
		expect(opts[0].getAttribute('title')).toBe('a\nb\nc');
		expect(opts[1].textContent?.trim()).toBe('single');
		unmount(h.comp);
	});

	it('duplicate texts stay distinct rows (non-consecutive repeats are not collapsed here)', () => {
		const h = mountMenu({ rows: ['same', 'other', 'same'] });
		expect(h.options()).toHaveLength(3);
		unmount(h.comp);
	});

	it('no rows → renders nothing', () => {
		const h = mountMenu({ rows: [] });
		expect(h.container()).toBeNull();
		expect(h.options()).toHaveLength(0);
		unmount(h.comp);
	});

	it('the container is not a tab stop (focus stays on the textarea)', () => {
		const h = mountMenu();
		expect(h.container()?.getAttribute('tabindex')).toBe('-1');
		expect(h.options().every((o) => !o.hasAttribute('tabindex'))).toBe(true);
		unmount(h.comp);
	});

	it('keyboard-follow: an active row below the viewport scrolls the container (minimum movement)', () => {
		const props = reactiveProps({ rows: ROWS, activeIndex: 0, onpick: vi.fn() });
		const target = document.createElement('div');
		document.body.appendChild(target);
		const comp = mount(HistoryMenu, { target, props });
		flushSync();
		const container = target.querySelector<HTMLElement>('[data-testid="prompt-history"]')!;
		const rows = Array.from(target.querySelectorAll<HTMLElement>('[role="option"]'));
		// happy-dom has no layout: give the rows and the container a geometry
		// where row 2 sits below the 100px viewport.
		Object.defineProperty(container, 'clientHeight', { configurable: true, value: 100 });
		Object.defineProperty(container, 'scrollTop', { configurable: true, writable: true, value: 0 });
		rows.forEach((row, i) => {
			Object.defineProperty(row, 'offsetTop', { configurable: true, value: i * 60 });
			Object.defineProperty(row, 'offsetHeight', { configurable: true, value: 20 });
		});
		props.activeIndex = 2; // row 2: 120–140, below the 0–100 viewport
		flushSync();
		expect(container.scrollTop).toBe(40); // align the breached bottom edge
		props.activeIndex = 0; // row 0 is fully visible at scrollTop 0 — the shared rule answers null
		container.scrollTop = 0;
		flushSync();
		expect(container.scrollTop).toBe(0);
		unmount(comp);
	});
});
