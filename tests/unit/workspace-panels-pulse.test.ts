/**
 * ADR-0152 D1 — Wave 1 task 1.2-T: the Index Pulse panels SUBSCRIBE to the
 * floor hub and never connect on their own.
 *
 * Contract pinned for WorkspaceFilePanel and WorkspaceExplorerPanel:
 *  - no `new EventSource(...)` is reachable (the global is a throwing spy);
 *  - the subscription key is (git-pulse | file-pulse, the spec'd payload);
 *  - a generation ring AFTER the baseline triggers the same refreshes the
 *    old per-panel listeners did (file: changed/head/file; explorer:
 *    git-cache invalidation; file-pulse: the root level);
 *  - `{ enabled:false }` triggers no refresh and flips the gate flag
 *    (the panel unsubscribes — manual Refresh);
 *  - unmount unsubscribes the same key.
 * The hub module is replaced by a recorder (the real demux is pinned by
 * floor-stream-client.test.ts).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceFilePanel from '$lib/components/workspace-file/WorkspaceFilePanel.svelte';
import WorkspaceExplorerPanel from '$lib/components/workspace-explorer/WorkspaceExplorerPanel.svelte';

interface Rec {
	key: string;
	channel: string;
	payload: unknown;
	listener: (data: unknown) => void;
	unsubscribed: number;
}

const hub = vi.hoisted(() => ({
	recs: new Map<string, Rec>(),
	log: [] as string[]
}));

vi.mock('$lib/services/floor/stream-hub.svelte', () => ({
	subscribeFloorChannel: (channel: string, payload: unknown, listener: (data: unknown) => void) => {
		const key = channel + '\u0000' + JSON.stringify(payload ?? null);
		const rec: Rec = { key, channel, payload, listener, unsubscribed: 0 };
		if (hub.recs.has(key)) throw new Error('fake hub: duplicate key ' + key);
		hub.recs.set(key, rec);
		hub.log.push('subscribe ' + key);
		return () => {
			rec.unsubscribed += 1;
			hub.log.push('unsubscribe ' + key);
		};
	}
}));

/** A constructor that throws — any panel reaching for a private stream fails the test. */
class ThrowingEventSource {
	constructor(url: string) {
		throw new Error('a panel constructed an EventSource: ' + url);
	}
}

const ROOT = '/ws';
const counts = new Map<string, number>();
const bump = (route: string): void => {
	counts.set(route, (counts.get(route) ?? 0) + 1);
};
const n = (route: string): number => counts.get(route) ?? 0;

function json(body: unknown): Response {
	return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

/** Route-aware fetch mock — every answer is ok:true so both gates open. */
function installFetch(): void {
	vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
		const route = url.pathname;
		if (route === '/api/dsh/workspace-file') { bump('file'); return json({ ok: true, file: { text: 'abc', eof: true } }); }
		if (route === '/api/workspace/write-gate') { bump('write-gate'); return json({ ok: true, enabled: true }); }
		if (route === '/api/workspace/git-map') { bump('git-map'); return json({ ok: true, enabled: true, rootIsRepo: true, repos: { app: true } }); }
		if (route === '/api/workspace/git-status') { bump('git-status'); return json({ ok: true, enabled: true, files: [] }); }
		if (route === '/api/workspace/git-file-head') { bump('git-file-head'); return json({ ok: true, head: 'abc' }); }
		if (route === '/api/dsh/workspace-tree') { bump('tree'); return json({ ok: true, listing: { entries: [], truncated: false } }); }
		bump('other:' + route);
		return json({ ok: false });
	}));
}

function mountPanel(component: unknown, props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const comp = mount(component as any, { target, props });
	flushSync();
	return {
		cleanup: () => {
			unmount(comp);
			flushSync();
			target.remove();
		}
	};
}

/** Resolve once every route counter has been unchanged for 150 ms (the mount's own fetches settled). */
async function settle(): Promise<void> {
	let last = JSON.stringify([...counts]);
	for (;;) {
		await new Promise((res) => setTimeout(res, 150));
		const now = JSON.stringify([...counts]);
		if (now === last) return;
		last = now;
	}
}

function rec(channel: string): Rec {
	const found = [...hub.recs.values()].find((r) => r.channel === channel);
	if (!found) throw new Error('no ' + channel + ' subscription; log=' + hub.log.join(' | '));
	return found;
}

beforeEach(() => {
	hub.recs.clear();
	hub.log.length = 0;
	counts.clear();
	vi.stubGlobal('EventSource', ThrowingEventSource);
	installFetch();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('WorkspaceFilePanel — Index Pulse over the hub (ADR-0152 D1, 1.2-T)', () => {
	it('subscribes git-pulse { sessionId, root, repos:[enclosing] }; a ring refreshes changed/head/file; enabled:false unsubscribes', async () => {
		const { cleanup } = mountPanel(WorkspaceFilePanel, { sessionId: 's1', path: 'README.md', root: ROOT, onclose: () => undefined });
		await vi.waitFor(() => expect(hub.recs.size).toBe(1));
		const r = rec('git-pulse');
		expect(r.key).toBe('git-pulse\u0000' + JSON.stringify({ sessionId: 's1', root: ROOT, repos: [ROOT] }));
		expect(r.payload).toEqual({ sessionId: 's1', root: ROOT, repos: [ROOT] });

		// baseline: recorded, no refresh
		const at = { changed: n('git-status'), head: n('git-file-head'), file: n('file') };
		r.listener({ generation: 0, root: ROOT });
		await new Promise((res) => setTimeout(res, 30));
		expect({ changed: n('git-status'), head: n('git-file-head'), file: n('file') }).toEqual(at);

		// ring: the three refreshes, once each
		r.listener({ generation: 1, root: ROOT });
		await vi.waitFor(() => expect(n('git-status')).toBe(at.changed + 1));
		expect(n('file')).toBe(at.file + 1);
		// refreshHead runs only once the diff view fetched HEAD (headFetched,
		// pre-existing) — the edit view owes no HEAD fetch on a ring
		expect(n('git-file-head')).toBe(at.head);
		// a duplicate generation is inert
		r.listener({ generation: 1, root: ROOT });
		await new Promise((res) => setTimeout(res, 30));
		expect(n('git-status')).toBe(at.changed + 1);

		// the gate closed: no refresh, the panel unsubscribes (manual Refresh)
		const closed = { changed: n('git-status'), file: n('file') };
		r.listener({ enabled: false, root: ROOT });
		flushSync();
		expect(r.unsubscribed).toBe(1);
		await new Promise((res) => setTimeout(res, 30));
		expect({ changed: n('git-status'), file: n('file') }).toEqual(closed);

		cleanup();
		expect(r.unsubscribed).toBeGreaterThanOrEqual(1); // teardown unsubscribes the SAME key
		expect(hub.log.filter((l) => l.startsWith('unsubscribe ' + r.key)).length).toBeGreaterThanOrEqual(1);
	});
});

describe('WorkspaceExplorerPanel — git-pulse and file-pulse over the hub (ADR-0152 D1, 1.2-T)', () => {
	function mountExplorer() {
		return mountPanel(WorkspaceExplorerPanel, {
			sessionId: 's1',
			root: ROOT,
			expanded: [],
			onToggle: () => undefined,
			onOpenFile: () => undefined,
			onCollapseAll: () => undefined
		});
	}

	it('subscribes file-pulse { root } at mount and git-pulse { sessionId, root, repos } once repos are known', async () => {
		const { cleanup } = mountExplorer();
		const fp = rec('file-pulse');
		expect(fp.key).toBe('file-pulse\u0000' + JSON.stringify({ root: ROOT }));
		await vi.waitFor(() => expect(hub.recs.size).toBe(2));
		const gp = rec('git-pulse');
		expect(gp.payload).toEqual({ sessionId: 's1', root: ROOT, repos: [ROOT, ROOT + '/app'] });
		cleanup();
	});

	it('a git ring invalidates the git caches; a file ring refetches ONLY the root level; enabled:false unsubscribes', async () => {
		const { cleanup } = mountExplorer();
		await vi.waitFor(() => expect(hub.recs.size).toBe(2));
		const gp = rec('git-pulse');
		const fp = rec('file-pulse');
		gp.listener({ generation: 0, root: ROOT }); // baselines
		fp.listener({ generation: 0, root: ROOT });
		await settle(); // the mount's own fetches (tree, git-map, git-status) landed
		const at = { status: n('git-status'), tree: n('tree') };
		expect(at.tree).toBe(1);

		// git ring → invalidateGit clears the git caches → git-status re-asks
		// (the same invalidateGit() the old per-panel listener called; the
		// levels cache is pinned by explorer-live-refresh through the DOM)
		gp.listener({ generation: 1, root: ROOT });
		await vi.waitFor(() => expect(n('git-status')).toBeGreaterThan(at.status));
		await settle();
		const afterGit = { status: n('git-status'), tree: n('tree') };

		// file ring → ONE root-level refetch, no git probe
		fp.listener({ generation: 1, root: ROOT });
		await vi.waitFor(() => expect(n('tree')).toBe(afterGit.tree + 1));
		await settle();
		expect(n('git-status')).toBe(afterGit.status);

		// the git gate closed: unsubscribe, no refresh
		const quiet = { status: n('git-status'), tree: n('tree') };
		gp.listener({ enabled: false, root: ROOT });
		flushSync();
		expect(gp.unsubscribed).toBe(1);
		// a bad root refused: the file pulse goes sticky and unsubscribes
		fp.listener({ enabled: false, root: ROOT });
		flushSync();
		expect(fp.unsubscribed).toBe(1);
		await settle();
		expect({ status: n('git-status'), tree: n('tree') }).toEqual(quiet);

		cleanup();
	});
});
