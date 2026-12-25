/**
 * Close-ladder tests for TerminalSession (region: processTable → dispose, ~L367-486).
 * node-pty and child_process.spawnSync are mocked so the process table is a
 * fixture and every process.kill is observed — nothing here touches a real shell.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TerminalSession } from '$lib/server/terminal/session.js';
import type { TerminalSpec } from '$lib/server/terminal/types.js';

const { spawnSyncMock, spawnMock } = vi.hoisted(() => ({ spawnSyncMock: vi.fn(), spawnMock: vi.fn() }));

vi.mock('node-pty', () => ({ spawn: (...args: unknown[]) => spawnMock(...args) }));
vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:child_process')>();
	// The dom project's interop for externalized node builtins reads named exports
	// off `mod.default` (observed in chassis-shared-pid-of-port-edge.test.ts): spreading
	// `...actual` alone leaks the REAL spawnSync into session.ts and runs a real ps.
	const spawnSync = (...args: unknown[]) => spawnSyncMock(...args);
	const mod = { ...actual, spawnSync } as typeof actual & { default?: Record<string, unknown> };
	mod.default = { ...((actual as unknown as { default?: Record<string, unknown> }).default ?? {}), spawnSync };
	return mod;
});

interface FakePty {
	pid: number;
	onData: (cb: (data: string) => void) => void;
	onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => void;
	write: ReturnType<typeof vi.fn>;
	kill: ReturnType<typeof vi.fn>;
}

const SHELL_PID = 4_000_001;
const dirs: string[] = [];
const sessions: TerminalSession[] = [];
let onDataCb: ((data: string) => void) | null = null;
let onExitCb: ((e: { exitCode: number; signal?: number }) => void) | null = null;

function makeSession(overrides?: Partial<TerminalSpec>): TerminalSession {
	const cwd = mkdtempSync(join(tmpdir(), 'dsi-pty-ladder-'));
	dirs.push(cwd);
	const spec: TerminalSpec = {
		argv: ['/bin/bash', '--norc'],
		cwd,
		env: {},
		rows: 24,
		cols: 80,
		terminalType: 'xterm-256color',
		graceMs: 40,
		idleMs: 200,
		tailBytes: 262_144,
		...overrides
	};
	spawnMock.mockImplementationOnce(() => {
		const pty: FakePty = {
			pid: SHELL_PID,
			onData: (cb) => {
				onDataCb = cb;
			},
			onExit: (cb) => {
				onExitCb = cb;
			},
			write: vi.fn(),
			kill: vi.fn()
		};
		return pty;
	});
	const s = new TerminalSession(spec);
	sessions.push(s);
	return s;
}

function emit(data: string): void {
	onDataCb?.(data);
}

function exit(exitCode = 0, signal?: number): void {
	onExitCb?.({ exitCode, signal });
}

/** ps output: one "pid ppid" line per row. */
function psTable(rows: Array<[pid: number, ppid: number]>): void {
	spawnSyncMock.mockReturnValue({ status: 0, stdout: rows.map(([p, pp]) => `  ${p} ${pp}\n`).join('') });
}

/** process.kill double: pid→boolean liveness; every signal call is recorded. */
function killDouble(alive: (pid: number) => boolean): ReturnType<typeof vi.fn> {
	return vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
		if (signal === 0) {
			if (!alive(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
			return true;
		}
		return true;
	}) as typeof process.kill);
}

const signals = (kill: ReturnType<typeof vi.fn>): string[] => kill.mock.calls.map((c) => String(c[1]));
type Priv = { spillDisposed: boolean; spillHandle: { close: () => Promise<void> } | null; closePromise: unknown };
const priv = (s: TerminalSession): Priv => s as unknown as Priv;

afterEach(() => {
	for (const s of sessions) void s.close().catch(() => undefined);
	sessions.length = 0;
	onDataCb = null;
	onExitCb = null;
	spawnSyncMock.mockReset();
	spawnMock.mockReset();
	vi.restoreAllMocks();
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
	dirs.length = 0;
});

describe('TerminalSession close ladder — processTable / descendants', () => {
	it('ps failing (status !== 0) yields an empty table: no liveness probes, quiescent close', async () => {
		// L370: status!==0 → empty map → descendants [] → alive() never consulted
		const s = makeSession();
		spawnSyncMock.mockReturnValue({ status: 1, stdout: '  500 1\n' });
		exit();
		const kill = killDouble(() => true);
		const result = await s.close();
		expect(spawnSyncMock).toHaveBeenCalledWith('ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8' });
		expect(result).toEqual({ quiescent: true });
		expect(kill).not.toHaveBeenCalledWith(expect.any(Number), 0);
	});

	it('ps with empty stdout yields an empty table (the !out.stdout arm)', async () => {
		// L370: !out.stdout → empty map
		const s = makeSession();
		spawnSyncMock.mockReturnValue({ status: 0, stdout: '' });
		exit();
		const kill = killDouble(() => true);
		await s.close();
		expect(kill).not.toHaveBeenCalledWith(expect.any(Number), 0);
	});

	it('ps rows are parsed and malformed lines skipped (non-matching regex arm)', async () => {
		// L372-373: match → set; non-match → skipped
		const s = makeSession();
		spawnSyncMock.mockReturnValue({ status: 0, stdout: 'header\n  abc def\n\n  500 4222\n  600 4222\n' });
		exit();
		const kill = killDouble(() => false);
		await s.close();
		// neither 500 nor 600 descends from the shell, so nothing is probed
		expect(kill).not.toHaveBeenCalledWith(expect.any(Number), 0);
	});

	it('descendantPids walks nested children depth-first and ignores foreign pids', async () => {
		// L381-397: children index + recursive walk (grandchild 600 under 500; 700 is not ours)
		const s = makeSession();
		psTable([[1, 0], [SHELL_PID, 1], [500, SHELL_PID], [600, 500], [700, 1]]);
		exit();
		const kill = killDouble(() => false);
		await s.close();
		expect(kill.mock.calls.filter((c) => c[1] === 0).map((c) => c[0])).toEqual([500, 600]);
	});

	it('a shell with no descendants closes quiescent without any reap kill', async () => {
		// L454-455: survivors [] → the >0 block is skipped
		const s = makeSession();
		psTable([[1, 0], [SHELL_PID, 1], [999, 1]]);
		exit();
		const kill = killDouble(() => true);
		const result = await s.close();
		expect(result).toEqual({ quiescent: true });
		expect(signals(kill)).not.toContain('SIGKILL');
	});
});

describe('TerminalSession close ladder — alive / killSurvivors / reap', () => {
	it('alive() false for every descendant → no SIGKILL sweep; closed event quiescent', async () => {
		// L399-405 catch arm: kill(pid,0) throws → dead; L455 false arm
		const s = makeSession();
		psTable([[SHELL_PID, 1], [500, SHELL_PID], [501, SHELL_PID]]);
		exit();
		const kill = killDouble(() => false);
		const events: Array<{ type: string; quiescent?: boolean; lingeringPids?: number[] }> = [];
		s.on('event', (e) => events.push(e));
		const result = await s.close();
		expect(result).toEqual({ quiescent: true });
		expect(signals(kill)).not.toContain('SIGKILL');
		expect(events.filter((e) => e.type === 'closed')).toEqual([{ type: 'closed', quiescent: true }]);
	});

	it('alive() true → SIGKILL survivors → one dies, one lingers → non-quiescent with lingeringPids', async () => {
		// L455 true arm, L456-458: reap + re-probe; L464-469 non-quiescent shape
		const s = makeSession();
		psTable([[SHELL_PID, 1], [500, SHELL_PID], [501, SHELL_PID]]);
		exit();
		// 500 dies from its SIGKILL; 501 ignores it and is still alive on the re-probe.
		// alive() keys on whether kill(pid, 0) THROWS, so "dead" must throw ESRCH.
		const killed: number[] = [];
		const kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
			if (signal === 'SIGKILL' && pid === 500) killed.push(pid);
			if (signal === 0 && killed.includes(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
			return true; // 501 is stubborn: alive on every probe
		}) as typeof process.kill);
		const events: Array<{ type: string; quiescent?: boolean; lingeringPids?: number[] }> = [];
		s.on('event', (e) => events.push(e));
		const result = await s.close();
		expect(kill).toHaveBeenCalledWith(500, 'SIGKILL');
		expect(kill).toHaveBeenCalledWith(501, 'SIGKILL');
		expect(result).toEqual({ quiescent: false, lingeringPids: [501] });
		expect(events.filter((e) => e.type === 'closed')).toEqual([{ type: 'closed', quiescent: false, lingeringPids: [501] }]);
	});

	it('killSurvivors swallows a throwing process.kill (already-gone arm)', async () => {
		// L410-414: catch — a pid that vanishes between probe and kill is fine
		const s = makeSession();
		psTable([[SHELL_PID, 1], [500, SHELL_PID]]);
		exit();
		let probed = 0;
		const kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
			if (signal === 0) {
				probed++;
				if (probed > 1) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); // gone on the re-probe
				return true;
			}
			throw new Error('ESRCH');
		}) as typeof process.kill);
		const result = await s.close();
		expect(kill).toHaveBeenCalledWith(500, 'SIGKILL');
		expect(result).toEqual({ quiescent: true });
	});
});

describe('TerminalSession close ladder — runCloseLadder tiers', () => {
	it('already exited: no TERM/KILL tiers, closed announced once', async () => {
		// L433 false arm: exited → signal tiers skipped
		const s = makeSession();
		psTable([[SHELL_PID, 1]]);
		exit(0);
		const kill = killDouble(() => true);
		await s.close();
		expect(signals(kill)).toEqual([]);
	});

	it('running + TERM lands + exits inside grace → no KILL tier', async () => {
		// L434-442: SIGTERM sent; L443 false arm (termOutcome resolved)
		const s = makeSession({ graceMs: 200 });
		psTable([[SHELL_PID, 1]]);
		const kill = killDouble(() => true);
		const closing = s.close();
		await new Promise((r) => setTimeout(r, 5));
		exit(0, 15);
		const result = await closing;
		expect(kill).toHaveBeenCalledWith(-SHELL_PID, 'SIGTERM');
		expect(signals(kill)).not.toContain('SIGKILL');
		expect(result).toEqual({ quiescent: true });
	});

	it('TERM throws (group gone) is swallowed; grace expires → KILL tier fires and is awaited', async () => {
		// L436-438 catch; L443 true arm (termOutcome null); L445-450 KILL group + exit wait
		const s = makeSession({ graceMs: 20 });
		psTable([[SHELL_PID, 1]]);
		const kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
			if (signal === 'SIGTERM') throw new Error('group gone');
			return true;
		}) as typeof process.kill);
		const closing = s.close();
		await new Promise((r) => setTimeout(r, 60));
		expect(signals(kill)).toContain('SIGKILL');
		expect(kill).toHaveBeenCalledWith(-SHELL_PID, 'SIGKILL');
		exit(137, 9);
		expect(await closing).toEqual({ quiescent: true });
	});

	it('KILL tier throwing (group already gone) is swallowed too', async () => {
		// L447-449 catch arm
		const s = makeSession({ graceMs: 20 });
		psTable([[SHELL_PID, 1]]);
		vi.spyOn(process, 'kill').mockImplementation((() => {
			throw new Error('gone');
		}) as typeof process.kill);
		const closing = s.close();
		await new Promise((r) => setTimeout(r, 60));
		exit();
		expect(await closing).toEqual({ quiescent: true });
	});

	it('close() memoises closePromise: a second call returns the SAME promise', async () => {
		// L423 true arm: existing closePromise returned
		const s = makeSession({ graceMs: 20 });
		psTable([[SHELL_PID, 1]]);
		killDouble(() => true);
		const first = s.close();
		expect(s.close()).toBe(first);
		await new Promise((r) => setTimeout(r, 60));
		exit();
		await first;
		expect(spawnSyncMock).toHaveBeenCalledTimes(1); // one ladder, one ps snapshot
	});

	it('closedAnnounced guard: a second ladder (closePromise reset) emits no second closed event', async () => {
		// L460 false arm: closedAnnounced already true → no duplicate announce
		const s = makeSession();
		psTable([[SHELL_PID, 1]]);
		exit();
		killDouble(() => true);
		const events: string[] = [];
		s.on('event', (e: { type: string }) => {
			if (e.type === 'closed') events.push(e.type);
		});
		await s.close();
		priv(s).closePromise = null;
		await s.close();
		expect(events).toEqual(['closed']);
	});

	it('a non-Error thrown inside the ladder is wrapped in an Error', async () => {
		// L472 false arm: String(err) → new Error
		const s = makeSession();
		psTable([[SHELL_PID, 1]]);
		exit();
		killDouble(() => true);
		s.on('event', (e: { type: string }) => {
			if (e.type === 'closed') throw 'ladder broke';
		});
		await expect(s.close()).rejects.toThrow('ladder broke');
	});
});

describe('TerminalSession close ladder — dispose', () => {
	it('no spill handle: dispose still completes and marks spillDisposed', async () => {
		// L480 false arm: spillHandle null
		const s = makeSession();
		psTable([[SHELL_PID, 1]]);
		exit();
		killDouble(() => true);
		await s.close();
		expect(priv(s).spillDisposed).toBe(true);
		expect(priv(s).spillHandle).toBeNull();
	});

	it('open spill handle is closed on dispose and nulled; the pending append flushed first', async () => {
		// L479 await spillChain; L480-482 handle.close + null
		const s = makeSession({ tailBytes: 512 });
		psTable([[SHELL_PID, 1]]);
		exit();
		killDouble(() => true);
		emit('head\n' + 'x'.repeat(4_000) + '\n');
		await new Promise((r) => setTimeout(r, 30)); // let the spill append land
		const spillPath = s.readFrom(0).spillPath;
		expect(spillPath).toBeDefined();
		const flushed = (await stat(spillPath!)).size;
		await s.close();
		expect(flushed).toBeGreaterThan(0);
		expect(priv(s).spillDisposed).toBe(true);
		expect(priv(s).spillHandle).toBeNull();
		expect((await stat(spillPath!)).size).toBe(flushed);
	});

	it('a handle whose close() rejects is still released (catch → undefined arm)', async () => {
		// L481: close().catch(() => undefined)
		const s = makeSession();
		psTable([[SHELL_PID, 1]]);
		exit();
		killDouble(() => true);
		priv(s).spillHandle = { close: () => Promise.reject(new Error('EBADF')) };
		await expect(s.close()).resolves.toEqual({ quiescent: true });
		expect(priv(s).spillHandle).toBeNull();
	});
});
