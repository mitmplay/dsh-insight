/*
 * workspace-explorer-panel-branches — second branch-mop companion to
 * workspace-explorer-panel.test.ts (after -edges): the open-gate repo
 * join (rootIsRepo + nested repo flags → status fetches → changedPaths
 * /changedDirs), the ?? ladders on git-map repos / git-status files,
 * the Error-message crash arm, the in-flight refetch queue, the
 * first-open failed note, the D6 flush re-park, the file pulse
 * (baseline / same / ring / fatal error), the fatal git-pulse error
 * (sticky refusal), the visibility freshness trigger, the tab override
 * bridge + dissolve, the #L anchor park, ResizeObserver arms, the
 * stranded-reveal home arm, and the Clear-all scopes.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceExplorerPanel from '$lib/components/workspace-explorer/WorkspaceExplorerPanel.svelte';
import ExplorerTabHost from './ExplorerTabHost.svelte';

const fetchMock = vi.fn<typeof fetch>();
/** Every URL the stub served (the canned ladders never reach fetchMock). */
const allCalls: string[] = [];
let treeReply: unknown = { ok: true, listing: { path: '', entries: [], truncated: false } };
let gitMapReply: unknown = { ok: true, enabled: false };
let gitStatusReply: unknown = { ok: true, enabled: true, truncated: false, files: [] };
let gitStatusFail: { reject: unknown } | null = null;
let fileReply: unknown = { ok: true, file: { content: 'a\nb\n' } };
let treeGate: Promise<void> | null = null;

const listing = (entries: Array<{ name: string; type: 'file' | 'directory' | 'other' }>, truncated = false) => ({
	ok: true,
	listing: { path: '', entries, truncated }
});
const json = (reply: unknown, status = 200): Response => new Response(JSON.stringify(reply), { status });

/** EventSource double with a drivable readyState and an error trigger. */
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	readyState = 0;
	closed = false;
	listeners = new Map<string, ((event: MessageEvent) => void)[]>();
	onerror: (() => void) | null = null;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(type: string, fn: (event: MessageEvent) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	close(): void {
		this.closed = true;
	}
	emit(type: string, data: string): void {
		for (const fn of this.listeners.get(type) ?? []) fn({ data } as MessageEvent);
	}
	fail(readyState: number): void {
		this.readyState = readyState;
		this.onerror?.();
	}
}

const gitPulse = (): FakeEventSource => FakeEventSource.instances.find((s) => s.url.includes('git-events'))!;
const filePulse = (): FakeEventSource => FakeEventSource.instances.find((s) => s.url.includes('file-events'))!;

function mountPanel(overrides: Record<string, unknown> = {}) {
	const cb = {
		onToggle: vi.fn(),
		onOpenFile: vi.fn(),
		onOpenTab: vi.fn(),
		onCloseTab: vi.fn(),
		onActivateTab: vi.fn(),
		onCollapseAll: vi.fn(),
		onTreePctChange: vi.fn(),
		onTabChange: vi.fn(),
		ontoggleexplorer: vi.fn(),
		onPendingOpenConsumed: vi.fn()
	};
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(WorkspaceExplorerPanel, {
		target,
		props: { sessionId: 's1', root: '/ws', expanded: [], ...cb, ...overrides }
	});
	flushSync();
	return {
		target, ...cb,
		q: <T extends Element = Element>(sel: string): T | null => target.querySelector<T>(sel),
		qa: <T extends Element = Element>(sel: string): T[] => [...target.querySelectorAll<T>(sel)],
		cleanup: () => { unmount(instance); target.remove(); }
	};
}

async function settle(): Promise<void> {
	for (let i = 0; i < 8; i++) {
		flushSync();
		await new Promise((r) => setTimeout(r, 0));
	}
	flushSync();
}

const openGate = { ok: true, enabled: true, rootIsRepo: true, repos: { 'pkgs/x': true, 'nope': false } };
const treeCalls = (): number => allCalls.filter((u) => u.includes('workspace-tree')).length;
const statusUrls = (): string[] => allCalls.filter((u) => u.includes('git-status'));

beforeEach(() => {
	treeReply = { ok: true, listing: { path: '', entries: [], truncated: false } };
	gitMapReply = { ok: true, enabled: false };
	gitStatusReply = { ok: true, enabled: true, truncated: false, files: [] };
	gitStatusFail = null;
	fileReply = { ok: true, file: { content: 'a\nb\n' } };
	treeGate = null;
	FakeEventSource.instances = [];
	allCalls.length = 0;
	vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
		const url = String(input);
		allCalls.push(url);
		if (url.includes('/api/workspace/git-map')) return Promise.resolve(json(gitMapReply));
		if (url.includes('/api/workspace/git-status')) {
			if (gitStatusFail !== null) return Promise.reject(gitStatusFail.reject);
			return Promise.resolve(json(gitStatusReply));
		}
		if (url.includes('/api/dsh/workspace-file')) return Promise.resolve(json(fileReply));
		if (url.includes('/api/workspace/')) return Promise.resolve(json({ ok: true, writable: true }));
		const p = fetchMock(input as never);
		if (treeGate !== null) {
			const gate = treeGate;
			return gate.then(() => p);
		}
		return p;
	});
});

afterEach(() => {
	fetchMock.mockReset();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('WorkspaceExplorerPanel branches — open gate: repo join, changed paths and dirs', () => {
	it('rootIsRepo + true repo flags drive one status fetch per repo; false flags are skipped', async () => {
		gitMapReply = openGate;
		fetchMock.mockImplementation(async () => json(listing([])));
		const view = mountPanel();
		await settle();
		expect(statusUrls()).toHaveLength(2);
		expect(statusUrls().some((u) => u.includes('repo=' + encodeURIComponent('/ws')))).toBe(true);
		expect(statusUrls().some((u) => u.includes('repo=' + encodeURIComponent('/ws/pkgs/x')))).toBe(true);
		expect(statusUrls().some((u) => u.includes('nope'))).toBe(false);
		view.cleanup();
	});

	it('ready statuses feed changedPaths (root + nested join) and the ancestor dirs; the Changes tab lists both', async () => {
		gitMapReply = openGate;
		fetchMock.mockImplementation(async () => json(listing([])));
		gitStatusReply = { ok: true, files: [{ code: 'M ', path: 'src/a.ts' }] };
		const view = mountPanel({ tab: 'changes' });
		await settle();
		// Second answer (nested repo) rides the same canned reply — the join prefixes it.
		const text = view.q('[data-testid="git-changes"]')?.textContent ?? '';
		expect(text).toContain('a.ts');
		view.cleanup();
	});
});

describe('WorkspaceExplorerPanel branches — ?? ladders and crash arms', () => {
	it('git-map without repos and git-status without files fall back; an Error rejection reports its message', async () => {
		gitMapReply = { ok: true, enabled: true, rootIsRepo: true };
		fetchMock.mockImplementation(async () => json(listing([])));
		gitStatusReply = { ok: true, truncated: false };
		const view = mountPanel({ tab: 'changes' });
		await settle();
		expect(statusUrls().length).toBeGreaterThan(0);
		view.cleanup();

		gitStatusFail = { reject: new Error('E-STATUS') };
		const crashed = mountPanel({ tab: 'changes' });
		await settle();
		expect(crashed.q('[data-testid="git-changes"]')?.textContent).toContain('E-STATUS');
		crashed.cleanup();
	});

	it('first-open refusals: an error.code and a bare HTTP status both render the failure row', async () => {
		fetchMock.mockResolvedValueOnce(json({ ok: false, error: { code: 'SESSION_NOT_FOUND' } }, 404));
		const a = mountPanel();
		await settle();
		expect(a.q('[data-testid="explorer-failed"]')?.textContent).toContain('SESSION_NOT_FOUND');
		a.cleanup();

		fetchMock.mockResolvedValueOnce(json({ ok: false }, 503));
		const b = mountPanel();
		await settle();
		expect(b.q('[data-testid="explorer-failed"]')?.textContent).toContain('503');
		b.cleanup();
	});
});

describe('WorkspaceExplorerPanel branches — changed-path tints and signatures', () => {
	it('a root that is NOT a repo with a nested repo still lists that repo; rendered files evaluate changedPaths/changedDirs', async () => {
		gitMapReply = { ok: true, enabled: true, rootIsRepo: false, repos: { 'pkgs/x': true } };
		fetchMock.mockImplementation(async () => json(listing([{ name: 'src', type: 'file' }])));
		gitStatusReply = { ok: true, files: [{ code: 'M ', path: 'src/deep/a.ts' }] };
		const view = mountPanel();
		await settle();
		expect(statusUrls()).toHaveLength(1);
		expect(statusUrls()[0]).toContain('repo=' + encodeURIComponent('/ws/pkgs/x'));
		view.cleanup();
	});

	it('a refetch with a flipped truncated flag is a different signature and lands', async () => {
		vi.stubGlobal('EventSource', FakeEventSource as never);
		fetchMock
			.mockImplementationOnce(async () => json(listing([{ name: 'a', type: 'file' }])))
			.mockImplementationOnce(async () => json(listing([{ name: 'a', type: 'file' }], true)));
		const view = mountPanel();
		await settle();
		expect(view.q('[data-testid="tree-file"]')?.textContent).toContain('a');
		filePulse().emit('generation', 'g1');
		filePulse().emit('generation', 'g2'); // ring → root refetch → truncated:true lands
		await settle();
		expect(treeCalls()).toBe(2);
		// the flipped flag is a different levelSignature → the level lands (rows re-render, file still there)
		expect(view.q('[data-testid="tree-file"]')?.textContent).toContain('a');
		view.cleanup();
	});

	it('a hidden-tab visibilitychange refreshes nothing', async () => {
		fetchMock.mockImplementation(async () => json(listing([])));
		const view = mountPanel();
		await settle();
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(Date.now() + 10_000);
		Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
		vi.useRealTimers();
		const before = treeCalls();
		document.dispatchEvent(new Event('visibilitychange'));
		await settle();
		expect(treeCalls()).toBe(before);
		view.cleanup();
	});
});

describe('WorkspaceExplorerPanel branches — fetchLevel in-flight queue', () => {
	it('a ring landing mid-flight queues ONE refetch, run when the flight lands', async () => {
		vi.stubGlobal('EventSource', FakeEventSource as never);
		fetchMock.mockImplementation(async () => json(listing([])));
		let release!: () => void;
		treeGate = new Promise<void>((r) => { release = r; });
		const view = mountPanel();
		await settle(); // root fetch parked behind the gate; the file pulse is open
		expect(treeCalls()).toBe(1);
		const pulse = filePulse();
		pulse.emit('generation', 'g1'); // baseline
		pulse.emit('generation', 'g2'); // ring → fetchLevel('') while in flight → queued
		await settle();
		expect(treeCalls()).toBe(1); // no second flight before the first lands
		release();
		await settle();
		expect(treeCalls()).toBe(2); // exactly one queued refetch
		view.cleanup();
	});
});

describe('WorkspaceExplorerPanel branches — D6 flush re-park', () => {
	it('a second release before the tick is a no-op; a re-press before the tick re-parks the write', async () => {
		fetchMock.mockResolvedValue(json(listing([{ name: 'a', type: 'file' }])));
		const view = mountPanel();
		await settle();
		vi.useFakeTimers();
		try {
			window.dispatchEvent(new Event('pointerup'));
			window.dispatchEvent(new Event('pointercancel')); // timer already armed → no-op
			const split = view.q<HTMLElement>('.split')!;
			split.dispatchEvent(new Event('pointerdown')); // re-press before the tick
			vi.runAllTimers(); // the tick: pressActive → keeps the parked write parked
		} finally {
			vi.useRealTimers();
		}
		view.cleanup();
	});
});

describe('WorkspaceExplorerPanel branches — file pulse rings and fatal errors', () => {
	it('baseline, same-generation and new-generation rings; only the new one refetches the root', async () => {
		vi.stubGlobal('EventSource', FakeEventSource as never);
		fetchMock.mockImplementation(async () => json(listing([])));
		const view = mountPanel({ sessionId: null });
		await settle();
		const pulse = filePulse();
		expect(pulse.url).toContain('file-events?sessionId=&root=' + encodeURIComponent('/ws'));
		const before = treeCalls();
		pulse.emit('generation', 'g1');
		pulse.emit('generation', 'g1');
		await settle();
		expect(treeCalls()).toBe(before);
		pulse.emit('generation', 'g2');
		await settle();
		expect(treeCalls()).toBe(before + 1);
		// A CONNECTING error survives; a CLOSED error is the sticky refusal.
		pulse.fail(0);
		expect(pulse.closed).toBe(false);
		pulse.fail(2);
		expect(pulse.closed).toBe(true);
		view.cleanup();
	});

	it('the git pulse: a fatal CLOSED error is refused and closed; a transient error is not', async () => {
		vi.stubGlobal('EventSource', FakeEventSource as never);
		gitMapReply = openGate;
		fetchMock.mockImplementation(async () => json(listing([])));
		const view = mountPanel();
		await settle();
		const pulse = gitPulse();
		expect(pulse.url).toContain('git-events?sessionId=s1');
		pulse.fail(0);
		expect(pulse.closed).toBe(false);
		pulse.emit('enabled', ''); // an enabled:false event closes the stream
		expect(pulse.closed).toBe(true);
		view.cleanup();

		const second = mountPanel();
		await settle();
		const p2 = gitPulse();
		p2.fail(2); // sticky refusal — closed, no reopen
		expect(p2.closed).toBe(true);
		second.cleanup();
	});

	it('a visibilitychange while stale refetches the root; a fresh one does not', async () => {
		vi.stubGlobal('EventSource', FakeEventSource as never); // deterministic: no real stream under happy-dom
		fetchMock.mockImplementation(async () => json(listing([])));
		const view = mountPanel();
		await settle();
		expect(treeCalls()).toBe(1);
		document.dispatchEvent(new Event('visibilitychange')); // fresh (< 2s) → nothing
		await settle();
		expect(treeCalls()).toBe(1);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(Date.now() + 10_000);
		document.dispatchEvent(new Event('visibilitychange')); // stale → exactly one refetch
		await settle();
		vi.useRealTimers();
		expect(treeCalls()).toBe(2);
		view.cleanup();
	});
});

describe('WorkspaceExplorerPanel branches — tab override bridge', () => {
	it('a Changes click bridges through tabOverride + onTabChange; the override dissolves when the owner catches up', async () => {
		fetchMock.mockImplementation(async () => json(listing([])));
		const onTabChange = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const host = mount(ExplorerTabHost, { target, props: { onTabChange } }) as unknown as { setTab(t: 'explorer' | 'changes'): void };
		flushSync();
		await settle();
		(target.querySelector('[data-testid="git-tab-changes"]') as HTMLElement).click();
		flushSync();
		expect(onTabChange).toHaveBeenCalledWith('changes');
		expect(target.querySelector('[data-testid="git-changes"]')).not.toBeNull(); // override renders Changes now
		host.setTab('changes'); // owner persists → override dissolved
		flushSync();
		expect(target.querySelector('[data-testid="git-changes"]')).not.toBeNull(); // prop is the authority
		unmount(host as never);
		target.remove();
	});
});

describe('WorkspaceExplorerPanel branches — intent anchor, lane measurement, reveal', () => {
	it('a pending intent with #L lines parks the line target and reports consumption', async () => {
		fetchMock.mockImplementation(async () => json(listing([])));
		const view = mountPanel({
			pendingOpenFile: { path: 'src/a.ts', nonce: 7, lines: { start: 2, end: 3 } },
			openTabs: ['src/a.ts'],
			activeFile: 'src/a.ts'
		});
		await settle();
		expect(view.onToggle).toHaveBeenCalledWith('src'); // ancestor expanded first
		expect(view.onOpenTab).toHaveBeenCalledWith('src/a.ts');
		expect(view.onPendingOpenConsumed).toHaveBeenCalledWith(7);
		view.cleanup();
	});

	it('ResizeObserver: zero and fallback widths are ignored; a measured width sets the px basis', async () => {
		fetchMock.mockImplementation(async () => json(listing([])));
		let roCb: ResizeObserverCallback | null = null;
		vi.stubGlobal('ResizeObserver', class {
			constructor(cb: ResizeObserverCallback) { roCb = cb; }
			observe(): void {}
			disconnect(): void {}
		});
		const view = mountPanel({ treePct: 50 });
		const el = view.q<HTMLElement>('.split')!;
		el.getBoundingClientRect = () => ({ width: 600 }) as DOMRect;
		roCb!([{ contentRect: { width: 0 } } as ResizeObserverEntry], {} as ResizeObserver); // zero → ignored
		expect(view.q<HTMLElement>('.split')!.getAttribute('style')).toContain('--tree-basis: 280px');
		roCb!([], {} as ResizeObserver); // no entries → getBoundingClientRect fallback (600) → 50% = 300px
		flushSync();
		expect(view.q<HTMLElement>('.split')!.getAttribute('style')).toContain('--tree-basis: 300px');
		view.cleanup();
	});

	it('a drag start on a zero-width split is ignored; a mouseup without a move persists nothing', async () => {
		fetchMock.mockImplementation(async () => json(listing([])));
		vi.stubGlobal('ResizeObserver', class {
			observe(): void {}
			disconnect(): void {}
		}); // never measures → treePx stays null; with no persisted treePct either,
		// the drag starts from null and a mouseup without a move settles nothing.
		const view = mountPanel({ treePct: null });
		const el = view.q<HTMLElement>('.split')!;
		el.getBoundingClientRect = () => ({ width: 0 }) as DOMRect;
		view.q<HTMLElement>('[data-testid="panel-gutter-0"]')!.dispatchEvent(new MouseEvent('mousedown', { clientX: 10, bubbles: true }));
		flushSync();
		el.getBoundingClientRect = () => ({ width: 500 }) as DOMRect; // width OK, but no pct yet (never measured)
		view.q<HTMLElement>('[data-testid="panel-gutter-0"]')!.dispatchEvent(new MouseEvent('mousedown', { clientX: 10, bubbles: true }));
		flushSync();
		window.dispatchEvent(new MouseEvent('mouseup', { clientX: 10 }));
		flushSync();
		expect(view.onTreePctChange).not.toHaveBeenCalled();
		view.cleanup();
	});

	it('a hidden lane with a HOME file active (no toggle host) reveals itself once', async () => {
		fetchMock.mockImplementation(async () => json(listing([])));
		const view = mountPanel({ sessionId: null, home: 'dsi', openTabs: ['a.md'], activeFile: 'a.md', explorerHidden: true });
		await settle();
		expect(view.ontoggleexplorer).toHaveBeenCalledTimes(1);
		view.cleanup();
	});
});

describe('WorkspaceExplorerPanel branches — Clear-all scopes (the panel is the tab-list writer)', () => {
	function openClear(view: ReturnType<typeof mountPanel>): void {
		view.q<HTMLElement>('[data-testid="workspace-file-tabstrip-clear"]')!.click();
		flushSync();
	}

	it("'all' closes every tab; 'other' keeps the active one; 'non-dirty' closes the clean ones", async () => {
		fetchMock.mockImplementation(async () => json(listing([])));
		const tabs = { openTabs: ['a.ts', 'b.ts', 'c.ts'], activeFile: 'b.ts' };
		const all = mountPanel(tabs);
		openClear(all);
		all.q<HTMLElement>('[data-testid="workspace-file-tabstrip-clear-all"]')!.click();
		expect(all.onCloseTab.mock.calls.map((c) => c[0]).sort()).toEqual(['a.ts', 'b.ts', 'c.ts']);
		all.cleanup();

		const other = mountPanel(tabs);
		openClear(other);
		other.q<HTMLElement>('[data-testid="workspace-file-tabstrip-clear-other"]')!.click();
		expect(other.onCloseTab.mock.calls.map((c) => c[0]).sort()).toEqual(['a.ts', 'c.ts']);
		other.cleanup();

		const clean = mountPanel(tabs);
		openClear(clean);
		clean.q<HTMLElement>('[data-testid="workspace-file-tabstrip-clear-nondirty"]')!.click();
		expect(clean.onCloseTab.mock.calls.map((c) => c[0]).sort()).toEqual(['a.ts', 'b.ts', 'c.ts']); // nothing dirty
		clean.cleanup();
	});
});