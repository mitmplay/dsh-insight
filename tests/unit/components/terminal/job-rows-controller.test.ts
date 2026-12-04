/**
 * JobRowsController — The Job Bridge as a PLAIN MODULE (ADR-0019 / ADR-0096
 * lane B, TerminalDesk Thin Shell Task 1.1-T). The machine left the desk
 * whole (job-rows-controller.svelte.ts); these tests never render a desk:
 * the desk's tree is a plain two-tab host handed in through the same getter
 * seam the shell uses, the services run real against the house stubs (a
 * FakeEventSource double, a fetch stub, attachLog through the hub's
 * subscribeFloorChannel seam — the terminal-desk-job-rows.test.ts shape).
 *   - a frame before the config lands is HELD and adopted on configLoaded()
 *   - a dismissing close while live STICKS across the identical roster, and
 *     pruneDismissed releases the key only when a roster SHOWS it settled
 *   - a release (dismiss = false) records nothing — the job attaches again
 *   - relocateTabJobRows moves the SAME row object, its follow never closed
 *   - orphanTabJobRows empties every tab, keeps the rows attached, bumps the
 *     move counter the shell's mirror effect reads
 *   - destroy() closes every follow, releases the watch, clears the linger
 *     timer, unregisters the bus and leaves no held click behind
 */
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobRowsController, type JobRowHost } from '$lib/components/terminal/job-rows-controller.svelte';
import { clearJobTab, openJobTab, __resetFollowClientForTests } from '$lib/services/jobs/follow-client.svelte';
import { __resetRosterPushForTests } from '$lib/services/jobs/roster-push-client.svelte';
import { jobsRoster } from '$lib/services/jobs/roster-store.svelte';
import { appConfig, resetAppConfigForTests } from '$lib/services/config/app-config.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';
import type { DsiJobView } from '$lib/types';

interface AttachRec {
	channel: string;
	owner: string;
	jobId: string;
	closed: boolean;
}
const attachLog = vi.hoisted(() => [] as AttachRec[]);
vi.mock('$lib/services/floor/stream-hub.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/services/floor/stream-hub.svelte')>();
	return {
		...actual,
		subscribeFloorChannel: (channel: string, payload: unknown, onData: (data: unknown) => void) => {
			const p = payload as Record<string, string> | undefined;
			const rec: AttachRec = { channel, owner: p?.owner ?? '', jobId: p?.jobId ?? '', closed: false };
			attachLog.push(rec);
			const off = actual.subscribeFloorChannel(channel, payload, onData);
			return () => {
				rec.closed = true;
				off();
			};
		}
	};
});

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	onerror: (() => void) | null = null;
	addEventListener(): void {}
	closed = false;
	onmessage: ((e: { data: string }) => void) | null = null;
	constructor(public url: string) {
		FakeEventSource.instances.push(this);
	}
	close(): void {
		this.closed = true;
	}
	emit(data: string): void {
		this.onmessage?.({ data });
	}
}

const OWNER = 'session-a';

const job = (id: string, status: DsiJobView['status'] = 'running', owner?: string): DsiJobView => ({
	id,
	kind: 'bash',
	label: 'coverage ' + id,
	...(owner === undefined ? {} : { owner }),
	status,
	startedAt: 1,
	output: { total: 0, earliest: 0 }
});

const FLOOR_WIRE = '/api/floor/stream';

function pushSource(): FakeEventSource {
	const es = [...FakeEventSource.instances].reverse().find((i) => i.url.startsWith(FLOOR_WIRE));
	if (!es) throw new Error('no floor wire open');
	return es;
}

/** One follow event off the host, as the floor server forwards it. */
function emitFollow(event: Record<string, unknown>): void {
	pushSource().emit(JSON.stringify({ channel: 'jobs-follow', data: event }));
}

const follows = (): AttachRec[] => attachLog.filter((a) => a.channel === 'jobs-follow');
const openFollows = (): AttachRec[] => follows().filter((a) => !a.closed);

function jsonResponse(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

let fetchCalls: string[] = [];
function installFetch(): void {
	fetchCalls = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			fetchCalls.push(url);
			if (url.startsWith('/api/config')) return jsonResponse({ ok: true });
			if (url.includes('/api/dsh/jobs')) return jsonResponse({ ok: true, jobs: [] });
			return jsonResponse({});
		})
	);
}

/** The watch set, observed black-box: refreshWatched fetches ONLY watched sessions. */
function watchedIds(): string[] {
	const before = fetchCalls.length;
	jobsRoster.refreshWatched();
	return fetchCalls
		.slice(before)
		.filter((u) => u.includes('sessionIds='))
		.flatMap((u) => (new URL(u, 'http://x').searchParams.get('sessionIds') ?? '').split(','))
		.filter((id) => id !== '');
}

/** Let async work land (the roster's first refresh, the follow's wire). */
async function settle(turns = 12): Promise<void> {
	for (let i = 0; i < turns; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

/** The desk's tree as a plain host — the shell's Tab satisfies the shape. */
interface Harness {
	ctrl: JobRowsController;
	tabs: JobRowHost[];
	rowsOf: (i: number) => JobRowHost['jobRows'];
}
const harnesses: JobRowsController[] = [];

/** A fresh controller over two empty tabs, config already settled (the desk's
 *  own ladder is not under test here). */
function desk(): Harness {
	const tabs: JobRowHost[] = [{ jobRows: [] }, { jobRows: [] }];
	let selected = 0;
	let restoring = false;
	const ctrl = new JobRowsController({
		tabs: () => tabs,
		selectedTab: () => selected,
		setSelectedTab: (i) => (selected = i),
		restoring: () => restoring
	});
	harnesses.push(ctrl);
	return { ctrl, tabs, rowsOf: (i) => tabs[i].jobRows };
}

beforeEach(() => {
	attachLog.length = 0;
	installFetch();
	vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);
});

afterEach(() => {
	for (const ctrl of harnesses.splice(0)) ctrl.destroy();
	jobsRoster.unwatch(OWNER); // the store is module-level: a leaked watch outlives the test
	__resetFollowClientForTests();
	__resetRosterPushForTests();
	resetFloorStreamHubForTests();
	resetAppConfigForTests();
	FakeEventSource.instances = [];
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('JobRowsController — held frames (D-h)', () => {
	it('a frame before the config settles is HELD, never guessed — configLoaded() adopts it', async () => {
		const h = desk();
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		flushSync();
		expect(h.rowsOf(0)).toHaveLength(0);
		expect(openFollows()).toHaveLength(0);
		h.ctrl.configLoaded();
		await settle();
		expect(h.rowsOf(0).map((r) => r.key)).toEqual([OWNER + '|j1']);
		expect(openFollows().map((f) => f.jobId)).toEqual(['j1']);
		// the owner is remembered: the SNAPSHOT stage reads its roster from now on
		expect(h.ctrl.knownOwners).toEqual([OWNER]);
	});
});

describe('JobRowsController — dismissal (PRD 4.7, trap 1)', () => {
	it('a dismissing close while LIVE sticks across the identical roster; a roster SHOWING it settled releases the key', async () => {
		const h = desk();
		h.ctrl.configLoaded();
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		await settle();
		expect(h.rowsOf(0)).toHaveLength(1);
		h.ctrl.closeJobRow(h.rowsOf(0)[0]); // the row's ✕
		expect(h.rowsOf(0)).toHaveLength(0);
		expect(h.ctrl.dismissed).toEqual([OWNER + '|j1']);
		// the replace-on-every-tick trap: the same live roster re-arrives — nothing
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		await settle();
		expect(h.rowsOf(0)).toHaveLength(0);
		// ABSENCE is never evidence: a roster without the job releases nothing
		h.ctrl.adoptFromFrame(OWNER, []);
		expect(h.ctrl.dismissed).toEqual([OWNER + '|j1']);
		// shown SETTLED ⇒ the dismissal ends, and a later live frame attaches again
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'completed', OWNER)]);
		expect(h.ctrl.dismissed).toEqual([]);
		expect(h.rowsOf(0)).toHaveLength(0); // settled is not adoptable
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		await settle();
		expect(h.rowsOf(0)).toHaveLength(1);
	});

	it('a RELEASE (dismiss = false) records nothing — the job attaches again', async () => {
		const h = desk();
		h.ctrl.configLoaded();
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		await settle();
		h.ctrl.closeJobRow(h.rowsOf(0)[0], false);
		expect(h.ctrl.dismissed).toEqual([]);
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		await settle();
		expect(h.rowsOf(0)).toHaveLength(1);
	});
});

describe('JobRowsController — D-g′, rows follow their hosts', () => {
	it('relocateTabJobRows moves the SAME row object — its follow is never closed', async () => {
		const h = desk();
		h.ctrl.configLoaded();
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		await settle();
		const row = h.rowsOf(0)[0];
		h.ctrl.relocateTabJobRows(h.tabs[0], h.tabs[1]);
		expect(h.rowsOf(0)).toHaveLength(0);
		expect(h.rowsOf(1)[0]).toBe(row);
		expect(openFollows().map((f) => f.jobId)).toEqual(['j1']);
		expect(h.ctrl.dismissed).toEqual([]);
	});

	it('orphanTabJobRows empties every tab, keeps the rows ATTACHED and bumps the move counter', async () => {
		const h = desk();
		h.ctrl.configLoaded();
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER)]);
		await settle();
		const row = h.rowsOf(0)[0];
		const moves = h.ctrl.orphanMoves;
		h.ctrl.orphanTabJobRows();
		expect(h.rowsOf(0)).toHaveLength(0);
		expect(h.ctrl.orphans[0]).toBe(row);
		expect(h.ctrl.orphanMoves).toBe(moves + 1); // the shell's mirror effect re-publishes on this
		expect([...h.ctrl.attachedKeys()]).toEqual([OWNER + '|j1']); // between hosts, still attached
		expect(h.ctrl.findJobRow(OWNER + '|j1')?.tabIndex).toBe(-1);
		expect(openFollows()).toHaveLength(1); // nothing closed
		// the between-hosts row is still closable — a release drops it from the mirror set
		h.ctrl.closeJobRow(row, false);
		expect(h.ctrl.orphans).toHaveLength(0);
		expect(h.ctrl.orphanMoves).toBe(moves + 2);
	});
});

describe('JobRowsController — the roster-click bus (TRAP 3) and teardown', () => {
	it('a click with NO tab is HELD and replayed in order once a tab exists', async () => {
		const h = desk();
		h.ctrl.configLoaded();
		h.tabs.splice(0, h.tabs.length); // the rebuild ladder / the orphan window
		openJobTab(OWNER, 'j1', 'cov');
		openJobTab(OWNER, 'j2', 'cov');
		expect(h.ctrl.heldClicks.map((c) => c.jobId)).toEqual(['j1', 'j2']);
		expect(openFollows()).toHaveLength(0);
		h.tabs.push({ jobRows: [] }, { jobRows: [] });
		h.ctrl.flushHeldClicks();
		await settle();
		expect(h.rowsOf(0).map((r) => r.jobId)).toEqual(['j1', 'j2']);
		expect(h.ctrl.heldClicks).toHaveLength(0);
		// the roster row's clear button closes the ROW through the same bus
		clearJobTab(OWNER, 'j1');
		expect(h.rowsOf(0).map((r) => r.jobId)).toEqual(['j2']);
	});

	it('destroy() closes every follow, releases the watch, clears the linger timer, unregisters the bus', async () => {
		vi.useFakeTimers();
		appConfig().jobs.autoClose = true;
		const h = desk();
		h.ctrl.configLoaded();
		h.ctrl.adoptFromFrame(OWNER, [job('j1', 'running', OWNER), job('j2', 'running', OWNER)]);
		await settle();
		expect(openFollows().map((f) => f.jobId).sort()).toEqual(['j1', 'j2']);
		expect(watchedIds()).toEqual([OWNER]); // one watch per attached row's owner
		// the follow settles j1: under autoClose the row lingers on a 25 s timer
		emitFollow({ type: 'status', jobId: 'j1', job: job('j1', 'completed', OWNER) });
		await settle();
		expect(h.rowsOf(0).find((r) => r.jobId === 'j1')?.settled).toBe(true);
		expect(vi.getTimerCount()).toBeGreaterThan(0);
		const followRecs = follows();
		h.ctrl.destroy();
		expect(openFollows()).toHaveLength(0);
		expect(followRecs.every((f) => f.closed)).toBe(true);
		expect(watchedIds()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
		// the bus is unregistered: a click reaches nobody — no held click survives
		h.tabs.splice(0, h.tabs.length);
		openJobTab(OWNER, 'j3', 'cov');
		expect(h.ctrl.heldClicks).toHaveLength(0);
		expect(() => clearJobTab(OWNER, 'j1')).not.toThrow();
		expect(h.ctrl.knownOwners).toEqual([]);
	});
});
