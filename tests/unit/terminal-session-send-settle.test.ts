/**
 * send()/passive-settle branch tests for TerminalSession over a MOCKED
 * node-pty under fake timers — the polling loops (send L274-283,
 * startPassiveSettle L334-346) are driven by the clock, never real waits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TerminalSendRefusal, TerminalSession } from '$lib/server/terminal/session.js';
import type { TerminalSpec } from '$lib/server/terminal/types.js';

interface FakePty {
	pid: number;
	onData: (cb: (data: string) => void) => void;
	onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => void;
	write: ReturnType<typeof vi.fn>;
	resize: ReturnType<typeof vi.fn>;
}

const spawnMock = vi.fn();
vi.mock('node-pty', () => ({ spawn: (...args: unknown[]) => spawnMock(...args) }));

const ptys: FakePty[] = [];
let onDataCb: ((data: string) => void) | null = null;
let onExitCb: ((e: { exitCode: number; signal?: number }) => void) | null = null;

function makeSession(overrides?: Partial<TerminalSpec>, promptDetect?: (tail: string) => boolean): TerminalSession {
	const spec: TerminalSpec = {
		argv: ['/bin/bash', '--norc'],
		cwd: '/',
		env: {},
		rows: 24,
		cols: 80,
		terminalType: 'xterm-256color',
		graceMs: 50,
		idleMs: 200,
		tailBytes: 262_144,
		...overrides
	};
	spawnMock.mockImplementationOnce(() => {
		const pty: FakePty = {
			pid: 4_100_000 + ptys.length + 1,
			onData: (cb) => {
				onDataCb = cb;
			},
			onExit: (cb) => {
				onExitCb = cb;
			},
			write: vi.fn(),
			resize: vi.fn()
		};
		ptys.push(pty);
		return pty;
	});
	return new TerminalSession(spec, promptDetect ? { promptDetect } : undefined);
}

function emit(data: string): void {
	onDataCb?.(data);
}

function exit(exitCode = 0, signal?: number): void {
	onExitCb?.({ exitCode, signal });
}

const neverPrompt = () => false;

/** The send/passive loops sleep on a fake timer: tick the clock so the
 * parked promise can run to completion before it is awaited. */
async function tick(ms: number): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
}

/** Collect the settle facts a session announces. */
function settledReasons(s: TerminalSession): string[] {
	const out: string[] = [];
	s.on('event', (e: { type: string; reason?: string }) => {
		if (e.type === 'settled') out.push(e.reason as string);
	});
	return out;
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	ptys.length = 0;
	onDataCb = null;
	onExitCb = null;
});

describe('TerminalSession.send (D4) under fake timers', () => {
	it('refuses a second send with SEND_ACTIVE while the first is in flight (L259)', async () => {
		const s = makeSession({ idleMs: 10_000 }, neverPrompt);
		const first = s.send('x\n', 1_000);
		await expect(s.send('y\n', 1_000)).rejects.toThrow(TerminalSendRefusal);
		await expect(s.send('y\n', 1_000)).rejects.toMatchObject({ code: 'SEND_ACTIVE' });
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await first).toBe('timeout');
		expect(ptys[0].write).toHaveBeenCalledTimes(1); // the refused send never reached the pty
	});

	it("an exited session answers 'session_exit' without writing (L260)", async () => {
		const s = makeSession({}, neverPrompt);
		exit(0);
		await expect(s.send('x\n', 1_000)).resolves.toBe('session_exit');
		expect(ptys[0].write).not.toHaveBeenCalled();
	});

	it("settles 'stdin_read' when promptDetect confirms the new tail (L277) and announces it (L284-286)", async () => {
		const promptDetect = vi.fn((tail: string) => tail.endsWith('$ '));
		const s = makeSession({}, promptDetect);
		const reasons = settledReasons(s);
		const sending = s.send('ls\n', 5_000);
		expect(ptys[0].write).toHaveBeenCalledWith('ls\n');
		await vi.advanceTimersByTimeAsync(25);
		emit('file\n$ '); // the first poll iteration ran without a reason (L280-282)
		await tick(25);
		await expect(sending).resolves.toBe('stdin_read');
		expect(reasons).toEqual(['stdin_read']);
		expect(s.readiness().reason).toBeNull(); // readiness is time-based; a live, unsettled session reports null
	});

	it("settles 'timeout' at the deadline when nothing arrives (L279)", async () => {
		const s = makeSession({ idleMs: 50 }, neverPrompt);
		const reasons = settledReasons(s);
		const sending = s.send('x\n', 120);
		await vi.advanceTimersByTimeAsync(100);
		expect(reasons).toEqual([]); // one tick before the deadline: still polling
		await vi.advanceTimersByTimeAsync(25);
		await expect(sending).resolves.toBe('timeout');
		expect(reasons).toEqual(['timeout']);
	});

	it("settles 'session_exit' when the process dies mid-send (L276)", async () => {
		const s = makeSession({}, neverPrompt);
		const sending = s.send('exit\n', 5_000);
		await vi.advanceTimersByTimeAsync(25);
		exit(1, undefined);
		await tick(25); // the parked poll wakes and sees exited
		await expect(sending).resolves.toBe('session_exit');
		expect(s.exitOutcome()).toEqual({ exitCode: 1, signal: null });
	});

	it("settles 'inferred_idle' after output and idleMs of silence (L278)", async () => {
		const s = makeSession({ idleMs: 100 }, neverPrompt);
		const sending = s.send('x\n', 5_000);
		await vi.advanceTimersByTimeAsync(25);
		emit('working\n'); // the 'event' listener (L268-272) marks activity
		await vi.advanceTimersByTimeAsync(100);
		await expect(sending).resolves.toBe('inferred_idle');
		await vi.advanceTimersByTimeAsync(10);
		expect(s.readiness()).toMatchObject({ settled: true, reason: 'inferred_idle' });
	});

	it('a finished send releases the lock and its listener (L288-293): a new send is accepted', async () => {
		const s = makeSession({}, neverPrompt);
		const listenersBefore = s.listenerCount('event');
		const first = s.send('x\n', 50);
		await tick(50);
		await expect(first).resolves.toBe('timeout');
		expect(s.listenerCount('event')).toBe(listenersBefore); // send's onOutput was removed
		const second = s.send('y\n', 50);
		await tick(50);
		await expect(second).resolves.toBe('timeout');
		expect(ptys[0].write).toHaveBeenCalledTimes(2);
	});
});

describe('write / resize guards and startPassiveSettle', () => {
	it('write on an exited session returns early (L302) — no pty write, no passive watcher', async () => {
		const s = makeSession();
		exit();
		const reasons = settledReasons(s);
		s.write('x');
		expect(ptys[0].write).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		expect(reasons).toEqual([]);
	});

	it('resize on an exited session returns early (L313)', () => {
		const s = makeSession();
		exit();
		s.resize(100, 30);
		expect(ptys[0].resize).not.toHaveBeenCalled();
	});

	it('resize clamps and forwards fitted dims to a live session (L314-316)', () => {
		const s = makeSession();
		s.resize(9999.7, -5.2);
		expect(ptys[0].resize).toHaveBeenCalledWith(500, 2);
		s.resize(10.9, 40.2);
		expect(ptys[0].resize).toHaveBeenLastCalledWith(10, 40);
	});

	it('startPassiveSettle skips while a send is in flight (L321, sendInFlight arm)', async () => {
		const s = makeSession({ idleMs: 10_000 }, neverPrompt);
		const reasons = settledReasons(s);
		const sending = s.send('x\n', 5_000);
		s.write('y'); // write lands, but no passive watcher may start
		expect(ptys[0].write).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(500);
		expect(reasons).toEqual([]); // nothing settled: neither send nor a passive observer
		exit();
		await tick(25);
		expect(await sending).toBe('session_exit');
		expect(reasons).toEqual(['session_exit']); // exactly one announce — no second from a passive watcher
		await vi.advanceTimersByTimeAsync(100);
		expect(reasons).toEqual(['session_exit']);
	});

	it('startPassiveSettle shares one watcher across concurrent writes (L321, passiveSettling arm)', async () => {
		const s = makeSession({ idleMs: 100 }, neverPrompt);
		const reasons = settledReasons(s);
		s.write('a');
		s.write('b');
		s.write('c');
		const listenersWithWatcher = s.listenerCount('event');
		await vi.advanceTimersByTimeAsync(50);
		expect(s.listenerCount('event')).toBe(listenersWithWatcher); // no extra watcher per write
		emit('ack\n');
		await vi.advanceTimersByTimeAsync(100);
		expect(reasons).toEqual(['inferred_idle']);
		expect(s.listenerCount('event')).toBe(listenersWithWatcher - 1); // watcher torn down (L348)
	});

	it('a passive iteration with no reason yet just sleeps — no announce (L340 falsy arm)', async () => {
		const s = makeSession({ idleMs: 10_000 }, neverPrompt);
		const reasons = settledReasons(s);
		s.write('a');
		emit('partial output\n');
		await tick(500); // ten poll iterations, reason stays null: no announce
		expect(reasons).toEqual([]);
		exit();
		await tick(50);
		expect(reasons).toEqual(['session_exit']);
	});

	it("a silent passive settle times out at 30 s (L339) and releases the watcher for the next write", async () => {
		const s = makeSession({}, neverPrompt);
		const reasons = settledReasons(s);
		s.write('a');
		await tick(30_000);
		expect(reasons).toEqual(['timeout']);
		expect(s.readiness()).toMatchObject({ settled: false, reason: null }); // no output ever ⇒ never settled
		// the watcher is gone: a fresh write starts a new one
		s.write('b');
		exit();
		await tick(50);
		expect(reasons).toEqual(['timeout', 'session_exit']);
	});

	it("a passive settle reports 'session_exit' when the process dies (L336)", async () => {
		const s = makeSession({}, neverPrompt);
		const reasons = settledReasons(s);
		s.write('a');
		await vi.advanceTimersByTimeAsync(50);
		exit(2, 9);
		await vi.advanceTimersByTimeAsync(50);
		expect(reasons).toEqual(['session_exit']);
		expect(s.readiness()).toMatchObject({ settled: false, reason: null }); // exited ⇒ never settled
	});

	it("a passive settle reports 'stdin_read' on prompt evidence (L337)", async () => {
		const s = makeSession({}, (tail) => /\$ $/.test(tail));
		const reasons = settledReasons(s);
		emit('old\n'); // pre-baseline bytes must not count
		s.write('ls\n');
		await vi.advanceTimersByTimeAsync(25);
		emit('file\n$ ');
		await vi.advanceTimersByTimeAsync(50);
		expect(reasons).toEqual(['stdin_read']);
		await vi.advanceTimersByTimeAsync(200);
		expect(s.readiness()).toMatchObject({ settled: true, reason: 'stdin_read' });
	});

	it('signalForeground on a live session returns the pgid; throws once exited (L359)', () => {
		const s = makeSession();
		const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true);
		expect(s.signalForeground('SIGTERM')).toBe(s.processGroupId);
		expect(killSpy).toHaveBeenCalledWith(-s.processGroupId, 'SIGTERM');
		killSpy.mockRestore();
		exit();
		expect(() => s.signalForeground('SIGTERM')).toThrow('session exited');
	});
});
