/**
 * SettingsSkillsPanel — remaining verb arms (coverage headroom, 2026-12-16):
 * the uninstall refusal table (results[].error, no results, non-JSON body,
 * network throw), a CANCELLED reload, cancelReload (clean + network down),
 * the pagehide emission suppression, the progress poll's coercion arms,
 * the refreshToken re-fetch, and the direct-mount prop seeds the Host
 * cannot reach (initialCollapsed, a done blob without doneAt). Style follows
 * settings-skills-panel-branches.test.ts (routed stub fetch).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SettingsSkillsPanel from '$lib/components/settings-skills/SettingsSkillsPanel.svelte';
import SettingsSkillsPanelHost from './SettingsSkillsPanelHost.svelte';
import SettingsSkillsRefreshHost from './SettingsSkillsRefreshHost.svelte';

const SNAP = {
	ok: true,
	reused: true,
	uninstallable: ['signed-one'], // the uninstall verb renders only for the API's uninstallable set
	snapshot: {
		generatedAt: '2026-09-20T00:00:00Z',
		sources: [
			{
				id: 'pstack',
				author: 'Lauren Tan',
				repo: 'r',
				skills: [
					{ n: '1.1', id: 'signed-one', path: 'p', tier: null, installed: true, signed: true, installedFrom: 'pstack' },
					{ n: '1.2', id: 'absent-one', path: 'p', tier: null, installed: false, signed: false, installedFrom: null }
				]
			}
		]
	}
};

function jsonRes(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

function click(target: HTMLElement, testid: string): void {
	const el = target.querySelector<HTMLButtonElement>('[data-testid="' + testid + '"]');
	if (!el) throw new Error('missing element ' + testid);
	el.click();
	flushSync();
}

function noteText(target: HTMLElement, testid: string): string | null {
	return target.querySelector('[data-testid="' + testid + '"]')?.textContent?.trim() ?? null;
}

const reloadState = (target: HTMLElement): string | null =>
	target.querySelector('[data-testid="shelf-reload"]')?.getAttribute('data-reload-state') ?? null;

/** Mount the bare Host under a routed stub fetch (unmatched → 404). */
function mountRouted(routes: Record<string, () => Response | Promise<Response>>): {
	target: HTMLElement;
	fetchMock: ReturnType<typeof vi.fn>;
} {
	const fetchMock = vi.fn((input: string | URL | Request) => {
		const url = String(input);
		for (const [key, res] of Object.entries(routes)) {
			if (url.includes(key)) return Promise.resolve(res());
		}
		return Promise.resolve(jsonRes({ ok: false, error: 'unrouted: ' + url }, 404));
	});
	vi.stubGlobal('fetch', fetchMock);
	const target = document.createElement('div');
	document.body.appendChild(target);
	mount(SettingsSkillsPanelHost, { target });
	flushSync();
	return { target, fetchMock };
}

async function loaded(target: HTMLElement): Promise<void> {
	await vi.waitFor(() => {
		expect(target.querySelector('[data-testid="shelf-group-pstack"]')).not.toBeNull();
	});
}

describe('SettingsSkillsPanel — uninstall refusal table (non-409)', () => {
	it('surfaces the first failing result error; no results → the fallback copy; non-JSON body → the fallback copy', async () => {
		const results = mountRouted({
			'skills/snapshot': () => jsonRes(SNAP),
			'skills/uninstall': () => jsonRes({ ok: false, results: [{ ok: true }, { ok: false, error: 'engine said no' }] })
		});
		await loaded(results.target);
		click(results.target, 'shelf-tab-uninstall');
		click(results.target, 'shelf-expand-all'); // the all-collapsed default hides the rows
		click(results.target, 'shelf-uninstall-signed-one');
		await vi.waitFor(() => {
			expect(noteText(results.target, 'shelf-note')).toBe('engine said no');
		});

		const bare = mountRouted({
			'skills/snapshot': () => jsonRes(SNAP),
			'skills/uninstall': () => jsonRes({ ok: false })
		});
		await loaded(bare.target);
		click(bare.target, 'shelf-tab-uninstall');
		click(bare.target, 'shelf-expand-all'); // the all-collapsed default hides the rows
		click(bare.target, 'shelf-uninstall-signed-one');
		await vi.waitFor(() => {
			expect(noteText(bare.target, 'shelf-note')).not.toBeNull();
		});

		const nonJson = mountRouted({
			'skills/snapshot': () => jsonRes(SNAP),
			'skills/uninstall': () => new Response('<html>502</html>', { status: 502 })
		});
		await loaded(nonJson.target);
		click(nonJson.target, 'shelf-tab-uninstall');
		click(nonJson.target, 'shelf-expand-all'); // the all-collapsed default hides the rows
		click(nonJson.target, 'shelf-uninstall-signed-one');
		await vi.waitFor(() => {
			expect(noteText(nonJson.target, 'shelf-note')).not.toBeNull();
		});
		// every refusal still refreshed the shelf
		for (const { fetchMock } of [results, bare, nonJson]) {
			expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('skills/snapshot'))).toHaveLength(2);
		}
	});

	it('a network throw on uninstall lands as the error note and leaves busy', async () => {
		const { target } = mountRouted({
			'skills/snapshot': () => jsonRes(SNAP),
			'skills/uninstall': () => Promise.reject(new Error('uninstall offline'))
		});
		await loaded(target);
		click(target, 'shelf-tab-uninstall');
		click(target, 'shelf-expand-all'); // the all-collapsed default hides the rows
		click(target, 'shelf-uninstall-signed-one');
		await vi.waitFor(() => {
			expect(noteText(target, 'shelf-note')).toBe('uninstall offline');
		});
		// busy released: the verb is enabled again
		expect(target.querySelector<HTMLButtonElement>('[data-testid="shelf-uninstall-signed-one"]')!.disabled).toBe(false);
	});
});

describe('SettingsSkillsPanel — reload: cancelled + cancelReload', () => {
	it('a CANCELLED run walks to idle with no error note', async () => {
		const { target } = mountRouted({
			'skills/snapshot': () => jsonRes(SNAP),
			'skills/reload': () => jsonRes({ ok: false, cancelled: true })
		});
		await loaded(target);
		click(target, 'shelf-reload');
		await vi.waitFor(() => {
			expect(reloadState(target)).toBe('idle');
		});
		expect(target.querySelector('[data-testid="shelf-note"]')).toBeNull();
	});

	it('cancel posts to /api/skills/reload/cancel, walks to idle without a note; a cancel that cannot reach the server still walks', async () => {
		for (const cancel of [() => jsonRes({ ok: true }), () => Promise.reject(new Error('cancel offline'))]) {
			let release!: (r: Response) => void;
			const held = new Promise<Response>((r) => (release = r));
			const { target, fetchMock } = mountRouted({
				'skills/snapshot': () => jsonRes(SNAP),
				'skills/reload/cancel': cancel,
				'skills/reload': () => held
			});
			await loaded(target);
			click(target, 'shelf-reload');
			expect(reloadState(target)).toBe('loading');
			click(target, 'shelf-reload-cancel');
			await vi.waitFor(() => {
				expect(reloadState(target)).toBe('idle');
			});
			expect(target.querySelector('[data-testid="shelf-note"]')).toBeNull();
			expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('skills/reload/cancel'))).toHaveLength(1);
			release(jsonRes({ ok: false, cancelled: true }));
			await new Promise((r) => setTimeout(r, 50));
			document.body.innerHTML = '';
		}
	});
});

describe('SettingsSkillsPanel — pagehide emission suppression', () => {
	it('after pagehide a failing reload does not emit to the floor (the dying fetch cannot clobber the blob)', async () => {
		let release!: (r: Response) => void;
		const held = new Promise<Response>((r) => (release = r));
		vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) =>
			String(input).includes('skills/reload') ? held : Promise.resolve(jsonRes(SNAP))
		));
		const emissions: Array<unknown> = [];
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(SettingsSkillsPanel, {
			target,
			props: { onreloadchange: (r: unknown) => emissions.push(r) }
		});
		flushSync();
		await loaded(target);
		click(target, 'shelf-reload');
		expect(emissions).toHaveLength(1); // loading
		window.dispatchEvent(new PageTransitionEvent('pagehide'));
		flushSync();
		release(jsonRes({ ok: false, error: 'net::ERR_ABORTED' }));
		await vi.waitFor(() => {
			expect(reloadState(target)).toBe('idle');
		});
		// idle reached in the DOM, but the floor heard NOTHING after pagehide
		expect(emissions).toHaveLength(1);
		unmount(instance);
	});
});

describe('SettingsSkillsPanel — progress poll coercion', () => {
	it('running with total 0 is not progress; NaN counters read as 0; a non-array sources list is []; a real one feeds the chip', { timeout: 8000 }, async () => {
		let polls = 0;
		vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
			const url = String(input);
			if (url.includes('skills/progress')) {
				polls += 1;
				if (polls === 1) {
					// running but total 0: the counter must stay absent
					return Promise.resolve(jsonRes({ running: true, total: 0, done: 3 }));
				}
				if (polls === 2) {
					return Promise.resolve(
						jsonRes({ running: true, total: 7, done: 'x', skillDone: null, skillTotal: 'y', sources: 'nope' })
					);
				}
				if (polls === 3) {
					// a real sources list rides to the section head as the 'working' chip
					return Promise.resolve(
						jsonRes({ running: true, total: 7, done: 3, sources: [{ name: 'pstack', state: 'working' }] })
					);
				}
				return Promise.reject(new Error('progress offline'));
			}
			if (url.includes('skills/reload')) return new Promise<Response>(() => {}); // hold the spinner
			return Promise.resolve(jsonRes(SNAP));
		}));
		const target = document.createElement('div');
		document.body.appendChild(target);
		mount(SettingsSkillsPanelHost, { target });
		flushSync();
		await loaded(target);
		click(target, 'shelf-reload');
		expect(reloadState(target)).toBe('loading');
		// poll 1 (~1s): running/total 0 → no counter
		await new Promise((r) => setTimeout(r, 1300));
		expect(polls).toBeGreaterThanOrEqual(1);
		expect(target.querySelector('[data-testid="shelf-reload-progress"]')).toBeNull();
		// poll 2 (~2s): NaN coerced to 0, skillTotal 0 hides the second pair, sources []
		await vi.waitFor(() => {
			expect(target.querySelector('[data-testid="shelf-reload-progress"]')?.textContent).toBe('0/7');
		});
		expect(target.querySelector('[data-testid^="shelf-source-working-"]')).toBeNull();
		// poll 3 (~3s): the sources list lands as the group's working chip, counter updates
		await vi.waitFor(
			() => {
				expect(target.querySelector('[data-testid="shelf-source-working-pstack"]')).not.toBeNull();
			},
			{ timeout: 3000 }
		);
		expect(target.querySelector('[data-testid="shelf-reload-progress"]')?.textContent).toBe('3/7');
		// poll 4 (~4s): the rejection is swallowed — the last running read holds
		await new Promise((r) => setTimeout(r, 2200));
		expect(polls).toBeGreaterThanOrEqual(4);
		expect(target.querySelector('[data-testid="shelf-reload-progress"]')?.textContent).toBe('3/7');
	});
});

describe('SettingsSkillsPanel — two residual arms', () => {
	it('a network throw on install lands as the error note and releases busy', async () => {
		const { target } = mountRouted({
			'skills/snapshot': () => jsonRes(SNAP),
			'skills/install': () => Promise.reject(new Error('install offline'))
		});
		await loaded(target);
		click(target, 'shelf-expand-all');
		target.querySelector<HTMLInputElement>('[data-testid="shelf-row-absent-one"] input[type="checkbox"]')!.click();
		flushSync();
		click(target, 'shelf-install');
		await vi.waitFor(() => {
			expect(noteText(target, 'shelf-note')).toBe('install offline');
		});
		expect(target.querySelector<HTMLButtonElement>('[data-testid="shelf-install"]')!.disabled).toBe(false);
	});

	it('an ok snapshot body without a snapshot renders no groups, no error, no loading line (the chrome stays)', async () => {
		const { target } = mountRouted({ 'skills/snapshot': () => jsonRes({ ok: true }) });
		await new Promise((r) => setTimeout(r, 50));
		expect(target.querySelector('[data-testid="shelf-loading"]')).toBeNull();
		expect(target.querySelector('[data-testid="shelf-error"]')).toBeNull();
		expect(target.querySelector('[data-testid="shelf-source-pstack"]')).toBeNull();
		expect(target.querySelector('[data-testid="shelf-empty"]')).toBeNull();
		expect(target.querySelector('[data-testid="shelf-header"]')).not.toBeNull();
	});
});

describe('SettingsSkillsPanel — direct-mount prop seeds', () => {
	it('a refreshToken CHANGE re-fetches the snapshot; the mount value does not double-fetch', async () => {
		const fetchMock = vi.fn(() => Promise.resolve(jsonRes(SNAP)));
		vi.stubGlobal('fetch', fetchMock);
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(SettingsSkillsRefreshHost, { target, props: { refreshToken: 3 } });
		flushSync();
		await loaded(target);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		instance.set({ refreshToken: 4 });
		flushSync();
		await vi.waitFor(() => {
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});
		unmount(instance);
	});

	it('initialCollapsed seeds the hidden set (no all-collapsed default overwrite)', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonRes(SNAP))));
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(SettingsSkillsPanel, { target, props: { initialCollapsed: [] } });
		flushSync();
		await loaded(target);
		// restored EMPTY set = expanded: the row is visible without expand-all
		expect(target.querySelector('[data-testid="shelf-row-absent-one"]')).not.toBeNull();
		unmount(instance);
	});

	it('a done blob without doneAt is expired — stays idle, emits nothing', () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonRes(SNAP))));
		const emissions: Array<unknown> = [];
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(SettingsSkillsPanel, {
			target,
			props: { initialReload: { phase: 'done', startedAt: Date.now() - 1000 } as never, onreloadchange: (r: unknown) => emissions.push(r) }
		});
		flushSync();
		expect(reloadState(target)).toBe('idle');
		expect(emissions).toEqual([]);
		unmount(instance);
	});
});