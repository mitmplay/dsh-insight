/**
 * WorkspaceFilePanel — the chunk-gate race on the TEXT editor lane
 * (coverage pass 2026-12-18): the lazy Monaco import is HELD by a gated
 * mock factory, the component unmounts while it is in flight, and the
 * mount effect's cleanup has bumped initSeq — the stale closure must
 * abort on its token (no editor, no throw).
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

describe('WorkspaceFilePanel — the chunk gate race (text editor lane)', () => {
	it('unmounting while the editor import is in flight aborts the mount (the stale initSeq token)', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(WorkspaceFilePanel, {
			target,
			props: { sessionId: 's1', path: 'a.ts', root: '/ws/a', onclose: () => {} }
		});
		flushSync();
		await settle();
		expect(mounts).toHaveLength(0); // the chunk is held
		unmount(instance); // the mount effect's cleanup bumps initSeq
		target.remove();
		chunk.release();
		await settle();
		expect(mounts).toHaveLength(0);
	});
});
