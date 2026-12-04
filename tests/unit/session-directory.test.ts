/**
 * SessionDirectory — the session directory machine as a plain module
 * (ADR-0096 lane A W2): subagent address hints, fork-title heal, the
 * normalized list, and the page/follow address form. Constructed directly
 * with the branches-a stub shape.
 */
import { describe, expect, it, vi } from 'vitest';
import { SessionDirectory } from '$lib/server/connection/session-directory';
import type { DshConnection } from '$lib/server/dsh-connection';

interface Opts {
	listItems?: unknown[] | (() => unknown[]);
	projections?: unknown;
	failHeal?: boolean;
}

function makeDirectory(opts: Opts = {}) {
	const logs: unknown[][] = [];
	const waitForProjections = vi.fn(async (_sessionId: string) => {
		if (opts.failHeal) throw new Error('boom');
		return opts.projections ?? null;
	});
	const rpc = vi.fn(async (): Promise<unknown> => ({
		items: typeof opts.listItems === 'function' ? opts.listItems() : (opts.listItems ?? [])
	}));
	// No conn.downlinks.generation / conn.sessions: the machine never reads them.
	const conn = { rpc, log: (...a: unknown[]) => logs.push(a), downlinks: { waitForProjections } } as unknown as DshConnection;
	const directory = new SessionDirectory(conn);
	return { directory, logs, rpc, waitForProjections };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('SessionDirectory — subagent hints and addressing', () => {
	it('a plain session addresses in the session form; no hint is folded', async () => {
		const { directory } = makeDirectory({ listItems: [{ sessionId: 's1' }] });
		await directory.rawListSessions();
		expect(directory.subagentHints.size).toBe(0);
		expect(directory.addressFor('s1')).toEqual({ kind: 'session', sessionId: 's1' });
	});

	it('folds a hint only for a subagent row with a readable parent and a lifecycle mode', async () => {
		const { directory } = makeDirectory({
			listItems: [
				{ sessionId: 'ok', origin: 'subagent', parentSessionId: 'p1', projections: { values: { subagent: { mode: 'continuable' } } } },
				{ sessionId: 'bad-mode', origin: 'subagent', parentSessionId: 'p1', projections: { values: { subagent: { mode: 'weird' } } } },
				{ sessionId: 'no-parent', origin: 'subagent', projections: { values: { subagent: { mode: 'one-shot' } } } },
				{ sessionId: 'not-sub', origin: 'root', parentSessionId: 'p1', projections: { values: { subagent: { mode: 'one-shot' } } } }
			]
		});
		await directory.rawListSessions();
		expect([...directory.subagentHints.keys()]).toEqual(['ok']);
		expect(directory.addressFor('ok')).toEqual({
			kind: 'subagent', parentSessionId: 'p1', childSessionId: 'ok', mode: 'continuable'
		});
		expect(directory.addressFor('bad-mode')).toEqual({ kind: 'session', sessionId: 'bad-mode' });
	});
});

describe('SessionDirectory — the list and fork titles', () => {
	it('an untitled fork child falls back to its parent title and starts one heal', async () => {
		const { directory, waitForProjections } = makeDirectory({
			listItems: [
				{ sessionId: 'p', projections: { values: { title: 'Parent' } } },
				{ sessionId: 'c', parentSessionId: 'p' }
			]
		});
		const { items } = await directory.listSessions();
		expect(items.find((s) => s.sessionId === 'c')?.title).toBe('Parent');
		expect(waitForProjections).toHaveBeenCalledTimes(1);
		expect(waitForProjections).toHaveBeenCalledWith('c');
	});

	it('the healed title replaces the parent fallback once the follow snapshot lands', async () => {
		const { directory } = makeDirectory({
			listItems: [
				{ sessionId: 'p', projections: { values: { title: 'Parent' } } },
				{ sessionId: 'c', parentSessionId: 'p' }
			],
			projections: { values: { title: 'Child really ran' } }
		});
		await directory.listSessions();
		await flush();
		const { items } = await directory.listSessions();
		expect(items.find((s) => s.sessionId === 'c')?.title).toBe('Child really ran');
	});

	it('a failed heal is fail-soft and logged, and the in-flight latch clears', async () => {
		const { directory, logs } = makeDirectory({
			listItems: [{ sessionId: 'p', projections: { values: { title: 'Parent' } } }, { sessionId: 'c', parentSessionId: 'p' }],
			failHeal: true
		});
		expect(logs).toEqual([]); // nothing logged before the heal runs
		await directory.listSessions();
		await flush();
		expect(logs.some((l) => l[0] === 'dsh-connection: fork-title follow-baseline read failed for c')).toBe(true);
		const { items } = await directory.listSessions();
		expect(items.find((s) => s.sessionId === 'c')?.title).toBe('Parent');
	});
});

describe('SessionDirectory — the workspace owner walk', () => {
	it('walks the parent chain to the root and resolves a root to itself', async () => {
		const { directory } = makeDirectory({
			listItems: [
				{ sessionId: 'root', title: 'R' },
				{ sessionId: 'mid', title: 'M', parentSessionId: 'root' },
				{ sessionId: 'leaf', title: 'L', parentSessionId: 'mid' }
			]
		});
		expect(await directory.workspaceOwnerSessionId('leaf')).toBe('root');
		expect(await directory.workspaceOwnerSessionId('root')).toBe('root');
	});

	it('a cycle does not hang — the walk stops and returns a member of the cycle', async () => {
		const { directory } = makeDirectory({
			listItems: [
				{ sessionId: 'a', title: 'A', parentSessionId: 'b' },
				{ sessionId: 'b', title: 'B', parentSessionId: 'a' }
			]
		});
		expect(['a', 'b']).toContain(await directory.workspaceOwnerSessionId('a'));
	});
});
