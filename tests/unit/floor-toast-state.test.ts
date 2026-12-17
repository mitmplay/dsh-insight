/**
 * Floor toast state lifecycle tests (ADR-0120 Wave 2 Task 2.1-T):
 * showFloorToast, auto-dismiss after FLOOR_TOAST_MS (4000ms), rapid replacement
 * timer reset + monotonic id, dismissFloorToast, disposeFloorToast, resetFloorState.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	FLOOR_TOAST_MS,
	dismissFloorToast,
	disposeFloorToast,
	floor,
	resetFloorState,
	showFloorToast,
	st
} from '$lib/services/panels/floor-registry.svelte';

describe('floor-registry toast lifecycle (ADR-0120)', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetFloorState();
	});

	afterEach(() => {
		resetFloorState();
		vi.useRealTimers();
	});

	it('starts null and sets kind, path, and monotonic id on showFloorToast', () => {
		expect(floor.toast).toBeNull();
		showFloorToast('deepseek-insight/.worktrees/the-split-floor/README.md');
		expect(floor.toast).toMatchObject({
			kind: 'file-not-found',
			path: 'deepseek-insight/.worktrees/the-split-floor/README.md'
		});
		const firstId = floor.toast!.id;
		expect(typeof firstId).toBe('number');
		expect(firstId).toBeGreaterThan(0);
	});

	it('auto-dismisses after FLOOR_TOAST_MS (4000ms)', () => {
		expect(FLOOR_TOAST_MS).toBe(4000);
		showFloorToast('missing.md');
		vi.advanceTimersByTime(FLOOR_TOAST_MS - 1);
		expect(floor.toast?.path).toBe('missing.md');
		vi.advanceTimersByTime(1);
		expect(floor.toast).toBeNull();
	});

	it('replaces an active toast, increments id, and resets the 4000ms timer', () => {
		showFloorToast('first.md');
		const id1 = floor.toast!.id;
		vi.advanceTimersByTime(2500);
		showFloorToast('second.md');
		const id2 = floor.toast!.id;
		expect(id2).toBeGreaterThan(id1);
		expect(floor.toast?.path).toBe('second.md');
		// Past first timer expiry (2500 + 2000 = 4500 > 4000), second toast still stays alive
		vi.advanceTimersByTime(2000);
		expect(floor.toast?.id).toBe(id2);
		expect(floor.toast?.path).toBe('second.md');
		// Full fresh 4000ms after second click expires it
		vi.advanceTimersByTime(2000);
		expect(floor.toast).toBeNull();
	});

	it('dismissFloorToast clears toast immediately and cancels pending timer', () => {
		showFloorToast('a.md');
		dismissFloorToast();
		expect(floor.toast).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('disposeFloorToast clears toast and cancels pending timer', () => {
		showFloorToast('b.md');
		disposeFloorToast();
		expect(floor.toast).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('resetFloorState clears toast and cancels pending timer', () => {
		showFloorToast('c.md');
		resetFloorState();
		expect(floor.toast).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('a timer that fires after the state home was cleared directly (st.toast nulled) is a no-op', () => {
		showFloorToast('d.md');
		expect(vi.getTimerCount()).toBe(1);
		// another writer on the state home (no dismiss call) — the pending timer is orphaned
		st.toast = null;
		expect(() => vi.advanceTimersByTime(FLOOR_TOAST_MS)).not.toThrow();
		expect(floor.toast).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});
});
