/**
 * Explorer live invalidation (Index Pulse W3): a generation ring drops the
 * git caches and re-fetches through the UNCHANGED git-status route; the
 * levels cache survives; a wire error closes the wire with no retry
 * storm; enabled:false unsubscribes too; unmount closes the wire (no
 * leak). Follows the explorer-changes-view.test.ts mounting pattern.
 *
 * ADR-0152 D1: the panel opens NO EventSource — it subscribes to the
 * floor hub ($lib/services/floor/stream-hub.svelte), which owns ONE wire
 * per context carrying every sub. These tests drive the hub WIRE
 * (tests/unit/helpers/floor-hub-event-source.ts): frames are delivered
 * by channel, wires are selected by channel — never by index — and the
 * hub's own reconnect ladder (1 s doubling to 8 s) owns re-opens.
 */
import { flushSync } from 'svelte';
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import WorkspaceExplorerPanel from '$lib/components/workspace-explorer/WorkspaceExplorerPanel.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';
import { HubEventSource } from '../../helpers/floor-hub-event-source';

/** The explorer's two hub subs (The Silent Root D3): the git pulse lists
 *  the repo ABS paths; the file pulse carries only the root. */
const GIT_SUB = { channel: 'git-pulse', payload: { sessionId: 's1', root: '/ws', repos: ['/ws', '/ws/app'] } };
const FILE_SUB = { channel: 'file-pulse', payload: { root: '/ws' } };

/** Every wire that ever carried the git pulse — the count a "no reopen
 *  loop" assertion pins. */
const gitWires = (): HubEventSource[] => HubEventSource.with('git-pulse');

/** The live wire carrying the GIT pulse — by channel, never by index. */
function gitSource(): HubEventSource {
	return HubEventSource.forChannel('git-pulse');
}

/** Settle under fake timers: flush the hub's 0 ms wire refresh and the
 *  effects it triggers. */
async function settleFx(rounds = 2): Promise<void> {
	for (let i = 0; i < rounds; i++) {
		await vi.advanceTimersByTimeAsync(0);
		await flushSync();
	}
}

const treeMock = vi.fn<typeof fetch>();
const apiMocks = new Map<string, unknown>();

function listing(entries: Array<{ name: string; type: 'file' | 'directory' | 'other' }>) {
	return { ok: true, listing: { path: '', entries, truncated: false } };
}

const OPEN_ROOT = { ok: true, enabled: true, rootIsRepo: true, repos: { app: true, docs: false } };
const STATUS_READY = { ok: true, enabled: true, truncated: false, files: [{ code: 'M ', path: 'a.ts' }] };

function mountPanel(root = '/ws') {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(WorkspaceExplorerPanel, {
		target,
		props: { sessionId: 's1', root, expanded: [], onToggle: vi.fn(), onOpenFile: vi.fn(), onCollapseAll: vi.fn(), onTabChange: vi.fn() }
	});
	return {
		target,
		cleanup: () => {
			unmount(instance);
			target.remove();
		}
	};
}

beforeEach(() => {
	treeMock.mockReset();
	apiMocks.clear();
	treeMock.mockResolvedValue(
		new Response(JSON.stringify(listing([{ name: 'app', type: 'directory' }])), { status: 200 })
	);
	apiMocks.set('/api/workspace/git-map', OPEN_ROOT);
	apiMocks.set('/api/workspace/git-status', STATUS_READY);
	vi.stubGlobal(
		'fetch',
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			for (const [marker, body] of apiMocks) {
				if (url.includes(marker)) return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
			}
			return treeMock(input as never);
		})
	);
	vi.stubGlobal('EventSource', HubEventSource as unknown as typeof EventSource);
});

afterEach(() => {
	vi.useRealTimers();
	resetFloorStreamHubForTests();
	HubEventSource.reset();
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

async function stageOpenPanel() {
	const view = mountPanel();
	// ADR-0152 D1: the git pulse subscribes once the async git-map probe
	// answers, and the hub re-opens the wire ONE deferred tick later — so
	// the open desk needs a second macrotask round to carry the git sub.
	for (let i = 0; i < 3; i++) {
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
	}
	await flushSync();
	return view;
}

function statusCalls(): number {
	return vi.mocked(globalThis.fetch).mock.calls.filter((c) => String(c[0]).includes('/api/workspace/git-status')).length;
}

describe('explorer live invalidation — Index Pulse W3', () => {
	it('opens ONE floor wire on an open-gate desk with repos, carrying the git-pulse sub with the repo abs paths', async () => {
		const view = await stageOpenPanel();
		// ADR-0152 D1: the git pulse AND the file pulse ride ONE hub wire
		// (the old "TWO panel-lifetime streams" became two subs on one wire).
		expect(HubEventSource.live()).toHaveLength(1);
		const url = gitSource().url;
		expect(url.startsWith('/api/floor/stream?subs=')).toBe(true);
		expect(gitSource().subs()).toContainEqual(GIT_SUB);
		expect(gitSource().subs()).toContainEqual(FILE_SUB);
		view.cleanup();
	});

	it('a generation ring re-fetches status through the UNCHANGED route and keeps the levels cache', async () => {
		const view = await stageOpenPanel();
		const source = gitSource();
		// stage a DIFFERENT status answer, ring, and assert the fetch happened again
		apiMocks.set('/api/workspace/git-status', {
			ok: true, enabled: true, truncated: false, files: [{ code: 'A ', path: 'b.ts' }]
		});
		const before = statusCalls();
		source.emit('generation', '0'); // connect baseline (no refetch)
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
		expect(statusCalls()).toBe(before);
		source.emit('generation', '1'); // a REAL ring
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
		await flushSync();
		expect(statusCalls()).toBeGreaterThan(before);
		// the tree levels cache survived (only git caches invalidated)
		expect(view.target.querySelectorAll('[data-testid="workspace-explorer"]').length).toBe(1);
		view.cleanup();
	});

	it('a PERMANENT stream error (readyState CLOSED) closes the wire; the hub ladder reconnects ONCE — no retry storm', async () => {
		const view = await stageOpenPanel();
		vi.useFakeTimers();
		const source = gitSource();
		const wiresBefore = gitWires().length;
		source.fireError(2); // CLOSED — the browser gave up
		await flushSync();
		// ADR-0152 D1: the HUB owns the wire — it closes it on any error;
		// the panel's sub stays registered (the panel never hears the error).
		expect(source.closed).toBe(true);
		expect(HubEventSource.live()).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(500);
		expect(gitWires().length).toBe(wiresBefore); // never a tight loop: the ladder waits >= 1 s
		await vi.advanceTimersByTimeAsync(9_500);
		expect(gitWires().length).toBe(wiresBefore + 1); // exactly ONE ladder reconnect
		expect(HubEventSource.live()).toHaveLength(1);
		expect(gitSource().subs()).toContainEqual(GIT_SUB); // ...carrying the surviving sub
		view.cleanup();
		expect(HubEventSource.live()).toHaveLength(0);
	});

	it('a TRANSIENT error (CONNECTING) keeps the pulse bookkeeping; a generation bumped during the outage invalidates once on reconnect (stale-rows regression, headed-verified 2026-09-13)', async () => {
		const view = await stageOpenPanel();
		vi.useFakeTimers();
		const source = gitSource();
		source.emit('generation', '3'); // baseline
		await flushSync();
		const before = statusCalls();

		// Dev-server SSR reload drops the TCP side: the browser fires error
		// with readyState CONNECTING and auto-reconnects. ADR-0152 D1: the
		// hub closes the wire and its ladder reconnects — the PANEL must
		// neither tear its sub down nor re-subscribe (that was the stale-rows bug).
		const wiresAtError = gitWires().length;
		source.fireError(0);
		await flushSync();
		expect(source.closed).toBe(true); // the hub's wire...
		expect(gitWires().length).toBe(wiresAtError); // ...is not re-opened synchronously
		await vi.advanceTimersByTimeAsync(1000); // the ladder's first rung
		const rejoined = gitSource();
		expect(rejoined).not.toBe(source);
		expect(rejoined.closed).toBe(false);
		expect(rejoined.subs()).toContainEqual(GIT_SUB); // the SAME sub survived the outage
		expect(HubEventSource.live()).toHaveLength(1);
		expect(gitWires().length).toBe(wiresAtError + 1); // one reconnect, no storm

		// Reconnect delivers the current generation. It bumped during the
		// outage (commits happened while nobody listened): differs from the
		// last-seen value, so it invalidates exactly once and rows go fresh.
		rejoined.emit('generation', '7');
		await settleFx();
		expect(statusCalls()).toBeGreaterThan(before);
		// a repeat of the SAME generation stays inert (no storm after recovery)
		const after = statusCalls();
		rejoined.emit('generation', '7');
		await settleFx();
		expect(statusCalls()).toBe(after);
		view.cleanup();
	});

	it('enabled:false closes the stream', async () => {
		const view = await stageOpenPanel();
		const source = gitSource();
		source.emit('enabled', 'false');
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
		await flushSync();
		// ADR-0152 D1: the panel UNSUBSCRIBES — its git sub leaves the wire;
		// the hub re-opens ONE wire for the surviving file pulse and the
		// old wire is closed.
		expect(source.closed).toBe(true);
		expect(HubEventSource.live()).toHaveLength(1);
		expect(HubEventSource.forChannel('file-pulse').subs()).toEqual([FILE_SUB]);
		expect(gitWires()).toHaveLength(1); // git pulse: no reopen
		view.cleanup();
	});

	it('the connect-baseline generation event does NOT invalidate, and a real ring never reopens the stream (reconnect-storm regression, headed-verified 2026-09-13)', async () => {
		const view = await stageOpenPanel();
		// ADR-0152 D1: ONE wire carries both pulses (file pulse + git pulse, The Silent Root D3)
		expect(HubEventSource.live()).toHaveLength(1);
		expect(gitWires()).toHaveLength(1);
		const source = gitSource();
		const mapCalls = (): number =>
			vi.mocked(globalThis.fetch).mock.calls.filter((c) => String(c[0]).includes('/api/workspace/git-map')).length;
		const statusBefore = statusCalls();
		const mapBefore = mapCalls();

		// The server's FIRST generation event is the connect baseline: rows
		// were fetched fresh — invalidating here caused the blink storm.
		source.emit('generation', '0');
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
		expect(statusCalls()).toBe(statusBefore); // no refetch
		// a duplicate value is equally inert
		source.emit('generation', '0');
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
		expect(statusCalls()).toBe(statusBefore);
		// one REAL ring: refetch happens, but the wire is NOT torn down
		// and NOT reopened — the wire count stays at 1 even though the probe
		// effects empty and refill changesRepos mid-ring.
		source.emit('generation', '1');
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
		await flushSync();
		await new Promise((r) => setTimeout(r, 0));
		expect(statusCalls()).toBeGreaterThan(statusBefore);
		expect(mapCalls()).toBeGreaterThanOrEqual(mapBefore);
		expect(gitWires()).toHaveLength(1);
		expect(HubEventSource.live()).toHaveLength(1);
		expect(source.closed).toBe(false);
		view.cleanup();
	});

	it('the heartbeat re-asks for fresh status every 30s while visible (deep-path safety net)', async () => {
		vi.useFakeTimers();
		try {
			const view = mountPanel();
			await flushSync();
			await vi.advanceTimersByTimeAsync(0);
			const afterLoad = statusCalls();
			await vi.advanceTimersByTimeAsync(29_999);
			expect(statusCalls()).toBe(afterLoad); // nothing before the cadence
			await vi.advanceTimersByTimeAsync(1);
			await flushSync();
			await vi.advanceTimersByTimeAsync(100);
			expect(statusCalls()).toBeGreaterThan(afterLoad); // heartbeat fired
			view.cleanup();
			const stopped = statusCalls();
			await vi.advanceTimersByTimeAsync(120_000);
			expect(statusCalls()).toBe(stopped); // destroy stops the heartbeat
		} finally {
			vi.useRealTimers();
		}
	});

	it('unmount closes the EventSource — no watcher leak', async () => {
		const view = await stageOpenPanel();
		const source = gitSource();
		view.cleanup();
		// the panel was the wire's only owner: the last unsubscribe closes THE wire
		expect(source.closed).toBe(true);
		expect(HubEventSource.live()).toHaveLength(0);
	});

	it('a gated git-pulse answer is refused ONCE — sticky, no reopen loop (Always Tabs D2, task 2.2-T)', async () => {
		const view = await stageOpenPanel();
		vi.useFakeTimers();
		const source = gitSource();
		// ADR-0152 D1: the gated answer now arrives as the wire's FIRST frame
		// { enabled: false, root } (stream-hub.server.ts) — no longer a JSON
		// body that surfaced as a FATAL EventSource error.
		source.emit('enabled', 'false');
		await settleFx();
		expect(source.closed).toBe(true);
		// the panel unsubscribed: the hub re-opens ONE wire for the surviving
		// file pulse and it carries NO git sub
		expect(HubEventSource.live()).toHaveLength(1);
		expect(HubEventSource.forChannel('file-pulse').subs()).toEqual([FILE_SUB]);
		await vi.advanceTimersByTimeAsync(90_000);
		await settleFx();
		expect(gitWires()).toHaveLength(1); // ONE doomed git attempt, never a loop
		view.cleanup();
	});

	it('no heartbeat without a live stream — a refused pulse leaves zero standing cost (Always Tabs D2, task 2.2-T)', async () => {
		vi.useFakeTimers();
		try {
			const view = mountPanel();
			await flushSync();
			await settleFx();
			const afterLoad = statusCalls();
			expect(afterLoad).toBeGreaterThan(0);
			// the gated answer ({ enabled:false } as the first frame) → the panel unsubscribes: no live stream
			gitSource().emit('enabled', 'false');
			await settleFx();
			const frozen = statusCalls();
			expect(frozen).toBe(afterLoad);
			await vi.advanceTimersByTimeAsync(90_000); // three heartbeat cadences
			await settleFx();
			expect(statusCalls()).toBe(frozen); // no interval ever fires without a stream
			expect(gitWires()).toHaveLength(1);
			view.cleanup();
		} finally {
			vi.useRealTimers();
		}
	});
});
