/**
 * WorkspaceExplorerPanel folder reveal (ADR-0155 The Folder Link, 3.1-T):
 *   - a folder intent expands every ancestor AND the folder itself through
 *     the owner's onToggle, never opens a tab, and is consumed once per nonce;
 *   - the tree's highlighted row (data-active-file) is revealedFolder when
 *     one is persisted, else the active file tab;
 *   - a settings-home explorer ignores the intent but still reports the consume.
 * fetch is stubbed with a typed listing tree; mounting follows
 * components/panels/workspace-explorer-panel.test.ts.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkspaceExplorerPanel from '$lib/components/workspace-explorer/WorkspaceExplorerPanel.svelte';
import FolderRevealHost from './components/panels/FolderRevealHost.svelte';

const TREE: Record<string, Array<{ name: string; type: string }>> = {
	'': [{ name: 'a', type: 'directory' }],
	a: [{ name: 'b', type: 'directory' }],
	'a/b': [{ name: 'c', type: 'directory' }],
	'a/b/c': [{ name: 'd.ts', type: 'file' }]
};

function stubTree(): void {
	vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.includes('git-map') || url.includes('git-status')) {
			return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: false }), { status: 200 }));
		}
		if (url.includes('/workspace-file')) {
			return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'not-found' }), { status: 404 }));
		}
		const rawPath = decodeURIComponent(new URL(url, 'http://x').searchParams.get('path') ?? '');
		const dir = rawPath.replace(/^\/repo\/?/, '');
		return Promise.resolve(
			new Response(JSON.stringify({ ok: true, listing: { path: dir, entries: TREE[dir] ?? [], truncated: false } }), {
				status: 200
			})
		);
	});
}

function mountPanel(props: Record<string, unknown>) {
	const onToggle = vi.fn();
	const onOpenFile = vi.fn();
	const onOpenTab = vi.fn();
	const onFolderConsumed = vi.fn();
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(WorkspaceExplorerPanel, {
		target,
		props: { sessionId: 's1', root: '/repo', expanded: [], onToggle, onOpenFile, onOpenTab, onFolderConsumed, onCollapseAll: () => {}, ...props }
	});
	flushSync();
	return {
		target,
		onToggle,
		onOpenFile,
		onOpenTab,
		onFolderConsumed,
		cleanup: () => {
			unmount(instance);
			target.remove();
		}
	};
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.unstubAllGlobals());

describe('WorkspaceExplorerPanel — folder intent (ADR-0155 D3)', () => {
	it('expands every ancestor AND the folder, in order; never opens a tab; consumes once', () => {
		stubTree();
		const view = mountPanel({ pendingOpenFolder: { path: 'a/b/c', nonce: 1 } });
		expect(view.onToggle.mock.calls.map((c) => c[0])).toEqual(['a', 'a/b', 'a/b/c']);
		expect(view.onOpenTab).not.toHaveBeenCalled();
		expect(view.onOpenFile).not.toHaveBeenCalled();
		expect(view.onFolderConsumed).toHaveBeenCalledTimes(1);
		expect(view.onFolderConsumed).toHaveBeenCalledWith(1);
		view.cleanup();
	});

	it('a re-published intent with the SAME nonce toggles nothing more and is not consumed twice', () => {
		stubTree();
		const onToggle = vi.fn();
		const onFolderConsumed = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const host = mount(FolderRevealHost, { target, props: { onToggle, onFolderConsumed } }) as unknown as { republish(): void };
		flushSync();
		expect(onToggle.mock.calls.map((c) => c[0])).toEqual(['a', 'a/b', 'a/b/c']);
		host.republish();
		flushSync();
		expect(onToggle).toHaveBeenCalledTimes(3);
		expect(onFolderConsumed).toHaveBeenCalledTimes(1);
		unmount(host as never);
		target.remove();
	});

	it('a settings-home explorer ignores the intent (no toggles) but still reports the consume', () => {
		stubTree();
		const view = mountPanel({ home: 'dsi', sessionId: null, pendingOpenFolder: { path: 'a/b/c', nonce: 1 } });
		expect(view.onToggle).not.toHaveBeenCalled();
		expect(view.onFolderConsumed).toHaveBeenCalledWith(1);
		view.cleanup();
	});
});

describe('WorkspaceExplorerPanel — the highlighted row follows revealedFolder (ADR-0155 D4)', () => {
	it('revealedFolder set ⇒ the tree highlights the folder row', async () => {
		stubTree();
		const view = mountPanel({ revealedFolder: 'a/b/c', pendingOpenFolder: null });
		await tick();
		flushSync();
		expect(view.target.querySelector('[data-active-file]')?.getAttribute('data-active-file')).toBe('a/b/c');
		view.cleanup();
	});

	it('revealedFolder null, activeFile x.md ⇒ the active file stays the highlighted row', async () => {
		stubTree();
		const view = mountPanel({ revealedFolder: null, activeFile: 'x.md', openTabs: ['x.md'], pendingOpenFolder: null });
		await tick();
		flushSync();
		expect(view.target.querySelector('[data-active-file]')?.getAttribute('data-active-file')).toBe('x.md');
		view.cleanup();
	});
});
