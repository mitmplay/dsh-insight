// @vitest-environment node
/**
 * git-watch fs-layer branches (lane2 coverage pass): the arms the real-
 * filesystem suites cannot reach deterministically — the index watcher's
 * 'error' handler (release, and the stale-entry no-op after a re-acquire),
 * a root-watcher event with a null filename, a root fs.watch that throws,
 * double release on a live lease, the dead-lease default onGateClosed, the
 * still-evolving re-arm + failed re-check inside the ring, a null sync seed
 * (git status fails at acquire), bump after the registry was wiped mid-ring,
 * closeAllForTests with a timer armed, settleRingsForTests on an unknown
 * entry. node:fs is partially mocked so the watchers are EventEmitters.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The fake fs.watch handle: a plain EventEmitter plus the fs.FSWatcher close(). */
type FakeWatcher = EventEmitter & { close: () => void };

const fake = vi.hoisted(() => {
	return {
		/** fs.watch targets handed out, in creation order. */
		watchers: [] as Array<{ target: string; emitter: FakeWatcher }>,
		/** targets for which fs.watch throws. */
		throwFor: new Set<string>(),
		statusQueue: [] as Array<string[] | null | 'throw'>,
		gitStatus: vi.fn(),
		parsePorcelainStatus: vi.fn(() => ({ files: ['seed-row'] }))
	};
});

vi.mock('node:fs', async (importOriginal) => {
	const real = await importOriginal<typeof import('node:fs')>();
	return {
		...real,
		watch: (target: string, listener: (kind: string, name: string | null) => void) => {
			if (fake.throwFor.has(target)) throw new Error('ENOENT ' + target);
			const emitter = new EventEmitter() as FakeWatcher;
			emitter.close = vi.fn();
			emitter.on('fire', (kind: string, name: string | null) => listener(kind, name));
			fake.watchers.push({ target, emitter });
			return emitter;
		}
	};
});

vi.mock('$lib/server/git-probe', () => ({
	gitStatus: fake.gitStatus,
	parsePorcelainStatus: fake.parsePorcelainStatus
}));

import {
	acquireWatch,
	closeAllForTests,
	getGeneration,
	onGeneration,
	ringForTests,
	rootWatchActiveForTests,
	settleRingsForTests,
	watcherRefCount
} from '$lib/server/git-watch';

type Emitter = (typeof fake.watchers)[number]['emitter'];

function tmpDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-gitwatch-fs-' + prefix + '-'));
	mkdirSync(join(dir, '.git')); // fs.watch target exists (watch itself is faked)
	return dir;
}

/** Script the ring's gitStatus answers in order; the last answer repeats. */
function scriptStatus(...answers: Array<string[] | 'throw'>): void {
	fake.statusQueue = answers.map((a) => (a === 'throw' ? 'throw' : a));
	fake.gitStatus.mockImplementation(async () => {
		const next = fake.statusQueue.shift() ?? fake.statusQueue[fake.statusQueue.length - 1] ?? null;
		const answer = next === null || next === undefined ? answers[answers.length - 1] : next;
		if (answer === 'throw') throw new Error('git unavailable');
		return { files: answer, branch: 'main' };
	});
}

const flush = async (key: string, repo: string) => {
	await settleRingsForTests(key, repo);
	await settleRingsForTests(key, repo);
};

afterEach(async () => {
	fake.watchers.length = 0;
	fake.throwFor.clear();
	fake.gitStatus.mockReset();
	await closeAllForTests();
});

describe('git-watch — fs-layer branches (fake fs.watch)', () => {
	it('an index-watcher error releases the lease; a stale error after re-acquire is a no-op', async () => {
		const repo = tmpDir('err');
		const lease = acquireWatch({ workspaceKey: 'fs-err', repo, gateCheck: async () => true });
		const index = fake.watchers[0].emitter as Emitter;
		expect(watcherRefCount('fs-err', repo)).toBe(1);
		index.emit('error', new Error('watcher died'));
		// both 'error' registrations run: the second sees the entry gone
		await flush('fs-err', repo);
		await new Promise((r) => setTimeout(r, 20));
		expect(watcherRefCount('fs-err', repo)).toBeNull();
		expect(index.close).toHaveBeenCalled();
		await lease.release(); // released flag: second release is a no-op

		// re-acquire creates a NEW entry; an error on the OLD watcher must not touch it
		const stale = index;
		const lease2 = acquireWatch({ workspaceKey: 'fs-err', repo, gateCheck: async () => true });
		expect(watcherRefCount('fs-err', repo)).toBe(1);
		stale.emit('fire');
		await new Promise((r) => setTimeout(r, 20));
		expect(watcherRefCount('fs-err', repo)).toBe(1);
		await lease2.release();
	});

	it('double release on a live lease is idempotent', async () => {
		const repo = tmpDir('double');
		const lease = acquireWatch({ workspaceKey: 'fs-double', repo, gateCheck: async () => true });
		await lease.release();
		await lease.release();
		expect(watcherRefCount('fs-double', repo)).toBeNull();
	});

	it('a root-watcher event with a NULL filename pends and rings (name === null arm)', async () => {
		const repo = tmpDir('nullname');
		const lease = acquireWatch({ workspaceKey: 'fs-null', repo, gateCheck: async () => true });
		expect(rootWatchActiveForTests('fs-null', repo)).toBe(true);
		const root = fake.watchers[1];
		expect(root.target).toBe(repo);
		scriptStatus(['new-untracked']);
		root.emitter.emit('fire', 'rename', null);
		await flush('fs-null', repo);
		expect(getGeneration('fs-null')).toBe(1);
		await lease.release();
	});

	it('a throwing root fs.watch leaves rootWatcher null — the index watch stays the signal', async () => {
		const repo = tmpDir('nothrow');
		fake.throwFor.add(repo);
		const lease = acquireWatch({ workspaceKey: 'fs-noroot', repo, gateCheck: async () => true });
		expect(rootWatchActiveForTests('fs-noroot', repo)).toBe(false);
		expect(watcherRefCount('fs-noroot', repo)).toBe(1);
		scriptStatus(['changed']);
		fake.watchers[0].emitter.emit('fire');
		await flush('fs-noroot', repo);
		expect(getGeneration('fs-noroot')).toBe(1);
		await lease.release();
	});

	it('a dead lease without onGateClosed rings quietly on a closed gate (default no-op notifier)', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'dsi-gitwatch-fs-dead-'));
		fake.throwFor.add(join(dir, '.git')); // no .git dir: fs.watch refuses -> dead lease
		try {
			const lease = acquireWatch({ workspaceKey: 'fs-dead', repo: dir, gateCheck: async () => false });
			scriptStatus(['changed']);
			ringForTests('fs-dead', dir);
			await flush('fs-dead', dir);
			expect(getGeneration('fs-dead')).toBe(0);
			await lease.release();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('a still-evolving status re-arms the debounce and bumps ONCE on the stable snapshot', async () => {
		const repo = tmpDir('evolve');
		const bumps: number[] = [];
		const stop = onGeneration('fs-evolve', (g) => bumps.push(g));
		const lease = acquireWatch({ workspaceKey: 'fs-evolve', repo, gateCheck: async () => true });
		// window 1: '??.A' -> settles beat sees 'A ' (moved) -> re-arm -> stable 'A '
		scriptStatus(['untracked'], ['staged'], ['staged']);
		ringForTests('fs-evolve', repo);
		await flush('fs-evolve', repo);
		expect(getGeneration('fs-evolve')).toBe(1);
		expect(bumps).toEqual([1]);
		stop();
		await lease.release();
	});

	it('a FAILED stability re-check is no verdict: silent, lastStatus untouched', async () => {
		const repo = tmpDir('recheck');
		const lease = acquireWatch({ workspaceKey: 'fs-recheck', repo, gateCheck: async () => true });
		scriptStatus(['changed'], 'throw');
		ringForTests('fs-recheck', repo);
		await flush('fs-recheck', repo);
		expect(getGeneration('fs-recheck')).toBe(0);
		// the next ring with the same status still has to verify (no stale lastStatus)
		fake.gitStatus.mockResolvedValue({ files: ['changed'], branch: 'main' });
		ringForTests('fs-recheck', repo);
		await flush('fs-recheck', repo);
		expect(getGeneration('fs-recheck')).toBe(1);
		await lease.release();
	});

	it('a null sync seed (git status fails at acquire) lets the first ring bump on ANY verdict', async () => {
		const repo = tmpDir('noseed'); // a plain .git dir: real `git status` fails -> null seed
		const lease = acquireWatch({ workspaceKey: 'fs-noseed', repo, gateCheck: async () => true });
		scriptStatus([]);
		fake.watchers[1].emitter.emit('fire');
		await flush('fs-noseed', repo);
		expect(getGeneration('fs-noseed')).toBe(1);
		await lease.release();
	});

	it('bump after the registry was wiped mid-ring is a quiet no-op (ws missing)', async () => {
		const repo = tmpDir('wiped');
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		fake.gitStatus.mockImplementation(async () => ({ files: ['changed'], branch: 'main' }));
		const lease = acquireWatch({
			workspaceKey: 'fs-wiped',
			repo,
			gateCheck: async () => {
				await gate;
				return true;
			}
		});
		ringForTests('fs-wiped', repo);
		// wait until the ring is parked inside gateCheck
		await vi.waitFor(() => expect(fake.gitStatus).toHaveBeenCalled());
		await closeAllForTests(); // registry wiped while the ring is in flight
		release();
		await new Promise((r) => setTimeout(r, 50));
		expect(getGeneration('fs-wiped')).toBe(0);
		await lease.release();
	});

	it('closeAllForTests with an armed timer clears it; settle on an unknown entry returns at once', async () => {
		const repo = tmpDir('timer');
		const lease = acquireWatch({ workspaceKey: 'fs-timer', repo, gateCheck: async () => true });
		ringForTests('fs-timer', repo);
		await closeAllForTests();
		await new Promise((r) => setTimeout(r, 50));
		expect(fake.gitStatus).not.toHaveBeenCalled(); // timer cleared, ring never ran
		await settleRingsForTests('fs-unknown', '/nonexistent');
		expect(getGeneration('fs-unknown')).toBe(0);
		await lease.release();
	});
});
