/**
 * GoalChip unit tests — the goal bar's always-visible collapsed layer
 * (ADR "The Goal Bar", D2): phase glyph × phase, objective truncation,
 * caret/aria-expanded on the label toggle, and the per-phase action
 * buttons (Pause on active / Resume on paused / none on blocked), each
 * firing its page-owned callback. Direct-mount (presentational child —
 * no page state owned here).
 */

import { flushSync } from 'svelte';
import { mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import GoalChip from '$lib/components/bar/goal-bar/GoalChip.svelte';
import type { GoalResultGoal } from '$lib/utils/goals';

const goal = (over: Partial<GoalResultGoal> = {}): GoalResultGoal => ({
	id: 'g-1',
	revision: 1,
	objective: 'Ship the coverage lane',
	phase: 'active',
	roundsStarted: 2,
	maxGoalRounds: 10,
	...over
});

function render(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const cb = {
		ontoggle: vi.fn(),
		onpause: vi.fn(),
		onresume: vi.fn(),
		onedit: vi.fn(),
		onclear: vi.fn()
	};
	const comp = mount(GoalChip, { target, props: { goal: goal(), ...cb, ...props } as never });
	flushSync();
	return { target, cb, unmount: () => unmount(comp) };
}

describe('GoalChip — phase language', () => {
	it('active: ▶ glyph, data-phase, pause button; label toggles and fires pause', () => {
		const { target, cb, unmount } = render();
		const chip = target.querySelector('[data-testid="goal-chip"]') as HTMLElement;
		expect(chip.getAttribute('data-phase')).toBe('active');
		expect(chip.querySelector('.goal-chip-glyph')?.textContent).toBe('▶');
		expect(chip.textContent).toContain('goal active · Ship the coverage lane');
		expect(target.querySelector('[data-testid="goal-resume"]')).toBeNull(); // no resume on an active goal
		(target.querySelector('[data-testid="goal-pause"]') as HTMLElement).click();
		expect(cb.onpause).toHaveBeenCalledTimes(1);
		(target.querySelector('.goal-chip-label') as HTMLElement).click();
		expect(cb.ontoggle).toHaveBeenCalledTimes(1);
		expect(target.querySelector('.goal-chip-caret')?.textContent).toBe('▸'); // collapsed
		expect(target.querySelector('.goal-chip-label')?.getAttribute('aria-expanded')).toBe('false');
		unmount();
	});

	it('paused: ⏸ glyph, resume button fires; no pause button', () => {
		const { target, cb, unmount } = render({ goal: goal({ phase: 'paused' }) });
		expect(target.querySelector('.goal-chip-glyph')?.textContent).toBe('⏸');
		expect(target.querySelector('[data-testid="goal-pause"]')).toBeNull();
		(target.querySelector('[data-testid="goal-resume"]') as HTMLElement).click();
		expect(cb.onresume).toHaveBeenCalledTimes(1);
		expect(cb.onpause).not.toHaveBeenCalled();
		unmount();
	});

	it('blocked: ⚠ glyph, neither pause nor resume; blockedTitle reaches both titles', () => {
		const { target, unmount } = render({ goal: goal({ phase: 'blocked' }), blockedTitle: 'E-SLEEP — host asleep' });
		expect(target.querySelector('.goal-chip-glyph')?.textContent).toBe('⚠');
		expect(target.querySelector('[data-testid="goal-pause"]')).toBeNull();
		expect(target.querySelector('[data-testid="goal-resume"]')).toBeNull();
		expect(target.querySelector('[data-testid="goal-chip"]')?.getAttribute('title')).toBe('E-SLEEP — host asleep');
		expect(target.querySelector('.goal-chip-label')?.getAttribute('title')).toBe('E-SLEEP — host asleep');
		unmount();
	});
});

describe('GoalChip — objective, caret, actions', () => {
	it('a long objective truncates at 79 chars + ellipsis; a short one is verbatim; label title falls back to the objective', () => {
		const long = 'x'.repeat(100);
		const { target, unmount } = render({ goal: goal({ objective: long }) });
		expect(target.querySelector('.goal-chip-text')?.textContent).toContain(long.slice(0, 79) + '…');
		expect(target.querySelector('.goal-chip-label')?.getAttribute('title')).toBe(long); // no blockedTitle → objective
		unmount();
		const short = render({ goal: goal({ objective: 'short' }) });
		expect(short.target.querySelector('.goal-chip-text')?.textContent).toContain('goal active · short');
		short.unmount();
	});

	it('expanded flips the caret and aria-expanded', () => {
		const { target, unmount } = render({ expanded: true });
		expect(target.querySelector('.goal-chip-caret')?.textContent).toBe('▾');
		expect(target.querySelector('.goal-chip-label')?.getAttribute('aria-expanded')).toBe('true');
		unmount();
	});

	it('edit and clear fire their callbacks; without callbacks the buttons never render', () => {
		const { target, cb, unmount } = render();
		(target.querySelector('[data-testid="goal-edit"]') as HTMLElement).click();
		expect(cb.onedit).toHaveBeenCalledTimes(1);
		(target.querySelector('[data-testid="goal-clear"]') as HTMLElement).click();
		expect(cb.onclear).toHaveBeenCalledTimes(1);
		unmount();

		const bare = render({ ontoggle: undefined, onpause: undefined, onedit: undefined, onclear: undefined });
		expect(bare.target.querySelector('[data-testid="goal-pause"]')).toBeNull(); // active but no onpause
		expect(bare.target.querySelector('[data-testid="goal-edit"]')).toBeNull();
		expect(bare.target.querySelector('[data-testid="goal-clear"]')).toBeNull();
		(bare.target.querySelector('.goal-chip-label') as HTMLElement).click(); // ontoggle?.() — no throw
		expect(bare.cb.ontoggle).not.toHaveBeenCalled();
		bare.unmount();
	});
});
