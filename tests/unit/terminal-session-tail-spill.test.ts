/**
 * TerminalSession — output ring, tail trim, spill and exit-wait region
 * (session.ts L63-213) over a MOCKED node-pty. The real-PTY suite proves the
 * substrate; this one pins the deterministic arms: trimTail's cut search
 * (cut === -1 / cut <= 0 / newline boundary), the lazy spill open, the
 * disposed and failed spill writes, readFrom's lossy/clean split, onExit's
 * waiter fan-out (both orderings of waitForExit) and the sleep helper.
 * Only `open` from node:fs/promises is wrapped (importOriginal passthrough)
 * so a failing spill open can be scripted; everything else hits the real
 * tmpdir like production.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TerminalSession } from '$lib/server/terminal/session.js';
import type { TerminalOutcome, TerminalSpec } from '$lib/server/terminal/types.js';

interface FakePty {
	pid: number;
	onData: (cb: (data: string) => void) => void;
	onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => void;
	write: ReturnType<typeof vi.fn>;
	kill: ReturnType<typeof vi.fn>;
}

/** Private surface this suite reaches by cast (never edited, only driven). */
interface Internals {
	spillChain: Promise<void>;
	trimTail(): void;
	waitForExit(): Promise<TerminalOutcome>;
	sleep(ms: number): Promise<void>;
}
const internals = (s: TerminalSession): Internals => s as unknown as Internals;

const spawnMock = vi.fn();
vi.mock('node-pty', () => ({ spawn: (...args: unknown[]) => spawnMock(...args) }));

const openMock = vi.fn();
vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	// The dom project's interop for externalized node builtins reads named exports
	// off `mod.default` (same quirk as terminal-session-close-ladder.test.ts):
	// spreading `...actual` alone leaks the REAL open into session.ts and the
	// spill double is never consulted (observed 2026-12-25: 0 mock calls).
	const open = (...args: unknown[]) => openMock(...args);
	const mod = { ...actual, open } as typeof actual & { default?: Record<string, unknown> };
	mod.default = { ...((actual as unknown as { default?: Record<string, unknown> }).default ?? {}), open };
	return mod;
});

const ptys: FakePty[] = [];
const dirs: string[] = [];
const sessions: TerminalSession[] = [];
let onDataCb: ((data: string) => void) | null = null;
let onExitCb: ((e: { exitCode: number; signal?: number }) => void) | null = null;

const neverPrompt = () => false;

function makeSession(
	overrides?: Partial<TerminalSpec>,
	options?: { promptDetect?: (tail: string) => boolean; idPrefix?: string }
): TerminalSession {
	const cwd = mkdtempSync(join(tmpdir(), 'dsi-pty-tail-'));
	dirs.push(cwd);
	const spec: TerminalSpec = {
		argv: ['/bin/bash', '--norc'],
		cwd,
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
			pid: 5_000_000 + ptys.length + 1,
			onData: (cb) => {
				onDataCb = cb;
			},
			onExit: (cb) => {
				onExitCb = cb;
			},
			write: vi.fn(),
			kill: vi.fn()
		};
		ptys.push(pty);
		return pty;
	});
	const s = new TerminalSession(spec, options);
	sessions.push(s);
	return s;
}

function emit(data: string): void {
	onDataCb?.(data);
}

function exit(exitCode = 0, signal?: number): void {
	onExitCb?.({ exitCode, signal });
}

/** Spill path session.ts L160 derives from the session id. */
const spillPathOf = (s: TerminalSession): string => join(tmpdir(), `dsi-terminal-${s.id}.spill`);

/** Await the serialized spill chain so assertions see settled writes. */
const spillSettled = (s: TerminalSession): Promise<void> => internals(s).spillChain;

beforeEach(async () => {
	const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
	openMock.mockReset();
	openMock.mockImplementation((path, flags) => actual.open(path, flags as 'a'));
});

afterEach(async () => {
	vi.useRealTimers();
	for (const s of sessions) {
		if (!s.isExited()) exit(0);
		await s.close().catch(() => undefined);
		rmSync(spillPathOf(s), { force: true });
	}
	sessions.length = 0;
	ptys.length = 0;
	onDataCb = null;
	onExitCb = null;
	vi.restoreAllMocks();
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
	dirs.length = 0;
});

describe('TerminalSession constructor defaults (mocked PTY)', () => {
	it('default id prefix, default prompt detector, spawn options and fresh state (L63-118)', async () => {
		const s = makeSession();
		expect(s.id).toMatch(/^t-\d+$/);
		expect(s.pid).toBe(ptys[0].pid);
		expect(s.processGroupId).toBe(s.pid);
		expect(s.isExited()).toBe(false);
		expect(s.exitOutcome()).toBeNull();
		expect(s.getTail()).toBe('');
		expect(s.streamBytes()).toBe(0);
		expect(s.readiness()).toEqual({ settled: false, settledSince: null, reason: null });
		expect(spawnMock).toHaveBeenCalledWith(
			'/bin/bash',
			['--norc'],
			expect.objectContaining({
				name: 'xterm-256color',
				cols: 80,
				rows: 24,
				env: expect.objectContaining({ TERM: 'xterm-256color' })
			})
		);
		// L106 default detector: a bare "$ " at the tail start is prompt evidence.
		const sending = s.send('x\n', 5_000);
		await new Promise((r) => setTimeout(r, 10));
		emit('$ ');
		await expect(sending).resolves.toBe('stdin_read');
	});

	it('a custom idPrefix is honoured (L105 `??` right arm)', () => {
		const s = makeSession(undefined, { idPrefix: 'desk' });
		expect(s.id).toMatch(/^desk-\d+$/);
		exit();
	});
});

describe('TerminalSession onOutput / trimTail (mocked PTY)', () => {
	it('output under the cap is appended whole, no trim, event carries bytes + nextOffset (L122-131, L128 false)', () => {
		const s = makeSession({ tailBytes: 64 });
		const events: { type: string; bytes?: string; nextOffset?: number }[] = [];
		s.on('event', (e) => events.push(e));
		emit('short\n');
		emit('more\n');
		expect(s.getTail()).toBe('short\nmore\n');
		expect(s.streamBytes()).toBe(11);
		expect(s.readFrom(0)).toEqual({ text: 'short\nmore\n', nextOffset: 11, lossy: false });
		expect(events.map((e) => [e.type, e.bytes, e.nextOffset])).toEqual([
			['output', 'short\n', 6],
			['output', 'more\n', 11]
		]);
		expect(existsSync(spillPathOf(s))).toBe(false); // no spill before the first trim
	});

	it('tailBytes 0 spills on the first byte and the whole head is the cut (L128 with tailBytes 0)', async () => {
		const s = makeSession({ tailBytes: 0 });
		emit('abc');
		await spillSettled(s);
		expect(s.streamBytes()).toBe(3);
		const read = s.readFrom(0);
		expect(read.lossy).toBe(true);
		expect(read.spillPath).toBe(spillPathOf(s));
		expect(readFileSync(spillPathOf(s), 'utf8')).toBe('abc');
	});

	it('no newline in an over-cap tail: cut === -1 becomes tail.length, whole tail spills (L140-143)', async () => {
		const s = makeSession({ tailBytes: 64 });
		emit('x'.repeat(300));
		await spillSettled(s);
		expect(s.getTail()).toBe('');
		expect(s.streamBytes()).toBe(300);
		const read = s.readFrom(0);
		expect(read).toEqual({ text: '', nextOffset: 300, lossy: true, spillPath: spillPathOf(s) });
		expect(readFileSync(spillPathOf(s), 'utf8')).toBe('x'.repeat(300));
		// New output starts a fresh tail at the advanced offset.
		emit('next\n');
		expect(s.getTail()).toBe('next\n');
		expect(s.readFrom(300)).toEqual({ text: 'next\n', nextOffset: 305, lossy: false });
	});

	it('first newline already past the drop target: one loop iteration cuts on the boundary (L138-144)', async () => {
		const s = makeSession({ tailBytes: 64 });
		emit('x'.repeat(200) + '\n' + 'tail');
		await spillSettled(s);
		// 206 bytes > 64 + 64 cap; drop >= 142 bytes → the only newline (index 200) wins.
		expect(s.getTail()).toBe('\ntail');
		expect(s.readFrom(0).text).toBe('\ntail');
		expect(s.readFrom(200)).toEqual({ text: '\ntail', nextOffset: 205, lossy: false });
		expect(readFileSync(spillPathOf(s), 'utf8')).toBe('x'.repeat(200));
	});

	it('many short lines: the loop advances newline by newline to ~half the cap (L138-149)', async () => {
		const s = makeSession({ tailBytes: 64 });
		emit('a\n'.repeat(100)); // 200 bytes; drop target 136 → cut lands on the newline at index 137
		await spillSettled(s);
		// cut is the newline INDEX; slice(0, cut) drops 68 whole lines + the stray 'a',
		// so the retained tail opens with that newline.
		expect(s.getTail()).toBe('\n' + 'a\n'.repeat(31));
		expect(s.streamBytes()).toBe(200);
		expect(s.readFrom(0).lossy).toBe(true);
		expect(s.readFrom(136)).toEqual({ text: '\n' + 'a\n'.repeat(31), nextOffset: 200, lossy: true, spillPath: spillPathOf(s) });
		// fromByte === tailStart → clean whole tail (L180 false, skip 0)
		expect(s.readFrom(137)).toEqual({ text: '\n' + 'a\n'.repeat(31), nextOffset: 200, lossy: false });
		// fromByte inside the tail → skip chars (L188)
		expect(s.readFrom(140)).toEqual({ text: 'a\n'.repeat(30), nextOffset: 200, lossy: false });
		expect(s.readFrom(500)).toEqual({ text: '', nextOffset: 200, lossy: false });
		expect(readFileSync(spillPathOf(s), 'utf8')).toBe('a\n'.repeat(68) + 'a');
	});

	it('trimTail on an empty tail returns at cut <= 0 without spilling (L145)', async () => {
		const s = makeSession({ tailBytes: 64 });
		// Reachable only by direct call: onOutput trims an over-cap tail, which is
		// never empty — this pins the guard itself.
		internals(s).trimTail();
		await spillSettled(s);
		expect(s.getTail()).toBe('');
		expect(s.streamBytes()).toBe(0);
		expect(s.readFrom(0).lossy).toBe(false);
		expect(openMock).not.toHaveBeenCalled();
	});
});

describe('TerminalSession spill (mocked PTY, real tmpdir)', () => {
	it('lazy open: file appears on first trim, a stale file is removed, the handle is reused (L159-166)', async () => {
		const s = makeSession({ tailBytes: 64 });
		const path = spillPathOf(s);
		writeFileSync(path, 'STALE');
		expect(existsSync(path)).toBe(true);
		emit('a'.repeat(300));
		expect(s.readFrom(0).spillPath).toBeUndefined(); // not yet written (chain pending)
		await spillSettled(s);
		expect(existsSync(path)).toBe(true);
		expect(readFileSync(path, 'utf8')).toBe('a'.repeat(300)); // L162 rm wiped STALE
		expect(s.readFrom(0).spillPath).toBe(path); // spillDropped → spillPath surfaced
		expect(openMock).toHaveBeenCalledTimes(1);
		expect(openMock.mock.calls[0]?.[1]).toBe('a');
		emit('b'.repeat(300));
		await spillSettled(s);
		expect(readFileSync(path, 'utf8')).toBe('a'.repeat(300) + 'b'.repeat(300)); // appended
		expect(openMock).toHaveBeenCalledTimes(1); // L164 `??=` keeps the open handle
	});

	it('spillWrite after dispose() returns before touching the file (L157)', async () => {
		const s = makeSession({ tailBytes: 64 });
		emit('a'.repeat(300));
		await spillSettled(s);
		const path = spillPathOf(s);
		exit();
		await s.close();
		// A late PTY chunk still trims and tries to spill; the disposed flag wins.
		emit('b'.repeat(300));
		await spillSettled(s);
		expect(s.getTail()).toBe('');
		expect(s.streamBytes()).toBe(600);
		expect(readFileSync(path, 'utf8')).toBe('a'.repeat(300));
		expect(openMock).toHaveBeenCalledTimes(1);
	});

	it('a failing open resets the spill: lossy read without spillPath, then the next trim recovers (L167-172)', async () => {
		const s = makeSession({ tailBytes: 64 });
		const path = spillPathOf(s);
		openMock.mockRejectedValueOnce(new Error('EACCES'));
		emit('a'.repeat(300));
		await spillSettled(s);
		expect(existsSync(path)).toBe(false);
		// spillDropped false → lossy without a spillPath (L185 false arm)
		expect(s.readFrom(0)).toEqual({ text: '', nextOffset: 300, lossy: true, spillPath: undefined });
		emit('b'.repeat(300));
		await spillSettled(s);
		expect(openMock).toHaveBeenCalledTimes(2); // spillFile was reset → fresh attempt
		expect(readFileSync(path, 'utf8')).toBe('b'.repeat(300));
		expect(s.readFrom(0).spillPath).toBe(path);
	});
});

describe('TerminalSession onExit / waitForExit / sleep (mocked PTY)', () => {
	it('waiter registered BEFORE exit is resolved by onExit; exit event + outcome recorded (L194-208)', async () => {
		const s = makeSession();
		const events: { type: string; outcome?: TerminalOutcome }[] = [];
		s.on('event', (e) => events.push(e));
		let first: TerminalOutcome | undefined;
		let second: TerminalOutcome | undefined;
		const waits = Promise.all([
			internals(s).waitForExit().then((o) => {
				first = o;
			}),
			internals(s).waitForExit().then((o) => {
				second = o;
			})
		]);
		await new Promise((r) => setTimeout(r, 5));
		expect(first).toBeUndefined(); // still parked
		expect(s.exitOutcome()).toBeNull();
		exit(3, 15);
		await waits;
		expect(first).toEqual({ exitCode: 3, signal: 15 });
		expect(second).toEqual({ exitCode: 3, signal: 15 });
		expect(s.isExited()).toBe(true);
		expect(s.exitOutcome()).toEqual({ exitCode: 3, signal: 15 });
		expect(events).toEqual([{ type: 'exit', outcome: { exitCode: 3, signal: 15 } }]);
	});

	it('waitForExit AFTER exit resolves immediately with the recorded outcome (L207)', async () => {
		const s = makeSession();
		exit(7); // signal undefined → null (L198 ternary)
		await expect(internals(s).waitForExit()).resolves.toEqual({ exitCode: 7, signal: null });
		await expect(internals(s).waitForExit()).resolves.toEqual({ exitCode: 7, signal: null });
	});

	it('close ladder parks a waiter, an exit within grace resolves it and skips the KILL tier (L439-443 via L208)', async () => {
		const s = makeSession({ graceMs: 60_000 });
		const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true);
		let settled = false;
		const closing = s.close().then((r) => {
			settled = true;
			return r;
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(settled).toBe(false); // parked on waitForExit, not on the grace sleep
		exit(0, 2);
		await expect(closing).resolves.toEqual({ quiescent: true });
		expect(killSpy).toHaveBeenCalledTimes(1);
		expect(killSpy).toHaveBeenCalledWith(-s.processGroupId, 'SIGTERM');
	});

	it('sleep resolves only when its timer fires (L211-213)', async () => {
		const s = makeSession();
		vi.useFakeTimers();
		let done = false;
		const sleeping = internals(s).sleep(20).then(() => {
			done = true;
		});
		await vi.advanceTimersByTimeAsync(19);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await sleeping;
		expect(done).toBe(true);
	});

	it('the send poll loop sleeps between polls and settles timeout at its deadline (L281-282)', async () => {
		const s = makeSession({ idleMs: 10_000 }, { promptDetect: neverPrompt });
		vi.useFakeTimers();
		const sending = s.send('x\n', 120);
		await vi.advanceTimersByTimeAsync(100);
		let settled = false;
		void sending.then(() => {
			settled = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(settled).toBe(false); // four 25 ms naps so far, deadline not reached
		await vi.advanceTimersByTimeAsync(200);
		await expect(sending).resolves.toBe('timeout');
	});
});
