/*
 * PanelsZoom — teardown guards (coverage headroom, 2026-12-16): the rAF
 * callbacks' `!frame || !row` (L109) and `!viewport` (L130) returns.
 *
 * The synchronous guards (L95 `if (row)`, L102 `!frame || !row`) are
 * genuinely unreachable — every bind:this target is assigned while the
 * template builds, BEFORE any $effect runs — and are left alone. The rAF
 * callbacks, however, run LATER: Svelte 5 nulls bind:this targets on
 * unmount, so a frame requested before teardown and delivered after it
 * finds frame/row/viewport undefined and must hand off — no style write
 * on the detached row, no scrollTo, no throw. rAF is stubbed as a
 * deferral queue (the sibling suites run it synchronously, which is why
 * these arms never ran).
 */
import { flushSync, mount, unmount } from 'svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PanelsZoomHarness from '../../../../tests/fixtures/PanelsZoomHarness.svelte';

/** Deferred rAF: callbacks are parked, not run — the test delivers them. */
function deferRaf(): FrameRequestCallback[] {
	const queue: FrameRequestCallback[] = [];
	vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
		queue.push(cb);
		return queue.length;
	});
	return queue;
}

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

describe('PanelsZoom — rAF callbacks delivered after unmount hand off (L109, L130)', () => {
	it('the measure and selection-follow frames find their targets gone and return', async () => {
		const queue = deferRaf();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(PanelsZoomHarness, {
			target,
			props: {
				zoom: 1,
				panels: [{ id: 'p1', width: 100 }],
				selectedPanelId: 'p1',
				children: createRawSnippet(() => ({ render: () => '<div data-panel-id="p1"></div>' }))
			}
		});
		flushSync();
		await Promise.resolve();
		// Both effects asked for a frame: the measure (geometry) and the follow (selection).
		expect(queue.length).toBeGreaterThanOrEqual(2);
		unmount(instance);
		// Deliver every parked frame after teardown: the detached row must not throw.
		expect(() => {
			for (const cb of queue) cb(0);
		}).not.toThrow();
	});
});
