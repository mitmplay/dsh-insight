/**
 * WorkspaceFilePanel — the chunk-gate race on the DIFF lane
 * (coverage pass 2026-12-18): the lazy Monaco import is HELD by a gated
 * mock factory, the operator leaves the diff view while it is in flight
 * (Edit-Diff-Edit), and the diff effect's cleanup has bumped the
 * dedicated diffSeq — the stale closure must abort on its token.
 * The diff opens on a markdown PREVIEW tab so the text editor's mount
 * effect stands down: exactly ONE import is in flight.
 *
 * ONE gated test per file: vitest never settles a SECOND import() issued
 * while a mock factory is still pending, and never re-runs the factory
 * (resetModules included) once it has resolved (probed 2026-12-18).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceFilePanel from '$lib/components/workspace-file/WorkspaceFilePanel.svelte';
import { reactiveProps } from '../../helpers/reactive-props.svelte.js';

/** The chunk gate: the mocked module factory resolves only on release(). */
const chunk = vi.hoisted(() => {
	let release!: () => void;
	const promise = new Promise<void>((r) => (release = r));
	return { promise, release: () => release() };
});

const mounts: string[] = [];

vi.mock('$lib/components/common/settings-monaco', async () => {
	await chunk.promise;
	return {
		createTextEditor: (_host: HTMLElement, initial: string) => {
			mounts.push('text:' + initial);
			let value = initial;
			return { getValue: () => value, setValue: (t: string) => (value = t), dispose: () => {} };
		},
		createDiffEditor: (_host: HTMLElement, original: string) => {
			mounts.push('diff:' + original);
			return { dispose: () => {} };
		}
	};
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
	vi.stubGlobal('EventSource', class {});
	vi.stubGlobal(
		'fetch',
		vi.fn(((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/workspace/write-gate')) return json({ ok: true, enabled: true });
			if (url.includes('/api/workspace/git-map')) return json({ ok: true, rootIsRepo: false, repos: {} });
			if (url.includes('/api/workspace/git-file-head')) return json({ ok: true, enabled: true, head: 'HEAD A' });
			if (url.includes('/api/dsh/workspace-file')) return json({ ok: true, file: { text: 'text of a.ts', eof: true } });
			return json({ ok: true });
		}) as unknown as typeof fetch)
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const settle = async () => {
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
};

describe('WorkspaceFilePanel — the chunk gate race (diff lane)', () => {
	it('leaving the diff view while the diff import is in flight aborts the stale diff mount', async () => {
		const props = reactiveProps({
			sessionId: 's1',
			path: 'doc.md',
			root: '/ws/a',
			view: 'diff' as 'edit' | 'diff', // typed as the panel's prop union: the test flips it to 'edit' below
			onclose: () => {}
		});
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(WorkspaceFilePanel, { target, props });
		flushSync();
		await settle();
		expect(target.querySelector('[data-testid="file-diff-view"]')).not.toBeNull();
		expect(mounts).toHaveLength(0); // HEAD is in hand, the chunk is held

		props.view = 'edit'; // Edit-Diff-Edit: the diff effect's token retires
		await settle();
		chunk.release();
		await settle();
		expect(mounts).toHaveLength(0); // no stale diff, and the preview tab mounts no editor
		unmount(instance);
		target.remove();
	});
});
