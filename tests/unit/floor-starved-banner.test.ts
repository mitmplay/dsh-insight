/**
 * FloorStarvedBanner (ADR-0152 D3, task 2.3-T): a starved live store renders
 * the banner with the beacon's tab count in the text; a healthy floor
 * renders nothing; the UI copy lives in the catalogs (pnpm verify-ui-i18n
 * exits 0 — run here as part of the suite).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FloorStarvedBanner from '$lib/components/panels/FloorStarvedBanner.svelte';
import { createConversationStore } from '$lib/services/conversation/store.svelte';
import { resetTabBeaconForTests } from '$lib/services/floor/tab-beacon.svelte';

// vitest runs from the repo root (import.meta.url is not a file: URL under happy-dom)
const REPO = process.cwd();

function mountBanner() {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const comp = mount(FloorStarvedBanner, { target });
	flushSync();
	return {
		target,
		text: () => target.textContent ?? '',
		cleanup: () => {
			unmount(comp);
			flushSync();
			target.remove();
		}
	};
}

beforeEach(() => {
	vi.stubGlobal('BroadcastChannel', undefined); // a one-tab floor in every test
	resetTabBeaconForTests();
});
afterEach(() => {
	resetTabBeaconForTests();
	vi.unstubAllGlobals();
});

describe('FloorStarvedBanner (ADR-0152 D3, 2.3-T)', () => {
	it('a starved live store renders the banner with the tab count in the text', () => {
		const store = createConversationStore('s-starved-banner');
		const view = mountBanner();
		expect(view.target.querySelector('[data-testid="floor-starved-banner"]')).toBeNull(); // healthy: nothing
		store.setStarved();
		flushSync();
		const el = view.target.querySelector<HTMLElement>('[data-testid="floor-starved-banner"]');
		expect(el).not.toBeNull();
		expect(el!.getAttribute('role')).toBe('status');
		expect(el!.getAttribute('data-tab-count')).toBe('1');
		expect(view.text()).toContain('1 DSI tab');
		expect(view.text()).toContain('slow server');
		expect(view.text()).toContain('close the others');
		store.clearStarved();
		flushSync();
		expect(view.target.querySelector('[data-testid="floor-starved-banner"]')).toBeNull(); // answered: gone
		view.cleanup();
	});

	it('a healthy floor renders nothing at all', () => {
		const store = createConversationStore('s-healthy-banner');
		const view = mountBanner();
		expect(view.target.children).toHaveLength(0);
		expect(view.text()).toBe('');
		store.clearStarved();
		view.cleanup();
	});

	it('the copy lives in every catalog and pnpm verify-ui-i18n exits 0', () => {
		for (const loc of ['en', 'zh', 'id', 'es']) {
			const catalog = JSON.parse(readFileSync(new URL('../../messages/' + loc + '.json', import.meta.url), 'utf8')) as Record<string, string>;
			expect(catalog.floorStarvedBanner, loc).toContain('{n}');
		}
		const run = spawnSync('pnpm', ['run', 'verify-ui-i18n'], { cwd: REPO, encoding: 'utf8' });
		expect(run.stderr + run.stdout).not.toContain('FloorStarvedBanner');
		expect(run.status).toBe(0);
	});
});
