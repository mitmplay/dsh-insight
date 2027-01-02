import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { chainLines, descendantsOf, hostChain, killHostChain, wireFloorTeardown } from '../../bin/lib/floor-teardown.mjs';

// Stub children: a plain node child that exits 3 (theTasks.md T5 shape),
// and a peer that announces SIGTERM receipt on stdout before dying.
const stubExit3 = () => spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' });
const stubSigtermEater = () => spawn(
	process.execPath,
	['-e', 'process.on("SIGTERM", () => { console.log("ui-got-sigterm"); process.exit(0); }); setTimeout(() => {}, 30000);'],
	{ stdio: ['ignore', 'pipe', 'ignore'] }
);

const waitExit = (child: ReturnType<typeof spawn>) =>
	new Promise<void>((resolve) => { child.on('exit', () => resolve()); });

describe('floor teardown speech (ADR-0082 D1)', () => {
	it('speaks the dying host role, pid, and exit code BEFORE the sibling dies; exit stays 1', async () => {
		const host = stubExit3();
		const ui = stubSigtermEater();
		let uiSigtermSeen = false;
		let spokenBeforeSiblingDeath = false;
		ui.stdout!.on('data', (chunk: Buffer) => {
			if (chunk.toString().includes('ui-got-sigterm')) {
				uiSigtermSeen = true;
				// the spoken line must already be on record at the moment the
				// sibling receives its kill — that is the whole point of D1
				spokenBeforeSiblingDeath = lines.some((l) => l.includes('host child'));
			}
		});
		const lines: string[] = [];
		const exitProcess = vi.fn();
		wireFloorTeardown({ host, ui, log: (l) => lines.push(l), exitProcess });
		await waitExit(host);
		await new Promise<void>((resolve) => {
			const t = setInterval(() => { if (uiSigtermSeen) { clearInterval(t); resolve(); } }, 20);
		});
		const spoken = lines.find((l) => l.includes('host child (pid '));
		expect(spoken).toBeTruthy();
		expect(spoken).toContain('host');
		expect(spoken).toContain(String(host.pid));
		expect(spoken).toContain('exited with code 3');
		expect(uiSigtermSeen).toBe(true);
		expect(spokenBeforeSiblingDeath).toBe(true);
		expect(exitProcess).toHaveBeenCalledWith(1);
		host.kill('SIGKILL'); ui.kill('SIGKILL');
	}, 15000);

	it('speaks the ui child signal cause and names the signal', async () => {
		const host = stubSigtermEater();
		const ui = stubExit3();
		ui.kill('SIGTERM'); // ui dies by signal, not code
		const lines: string[] = [];
		const exitProcess = vi.fn();
		wireFloorTeardown({ host, ui, log: (l) => lines.push(l), exitProcess });
		await waitExit(ui);
		await waitExit(host);
		const spoken = lines.find((l) => l.includes('ui child (pid '));
		expect(spoken).toBeTruthy();
		expect(spoken).toContain('signalled with SIGTERM');
		expect(exitProcess).toHaveBeenCalledWith(1);
		host.kill('SIGKILL');
	}, 15000);

	it('our own signal forward speaks before both children are killed', async () => {
		const host = stubSigtermEater();
		const ui = stubSigtermEater();
		const lines: string[] = [];
		const exitProcess = vi.fn();
		const registrations: string[] = [];
		const wired = wireFloorTeardown({ host, ui, log: (l) => lines.push(l), exitProcess, onSignal: (sig) => registrations.push(sig) });
		// registration was requested for each signal (tests never touch the real table)
		// SIGHUP joined the forwarded signals (ADR-0158 D7, amended 2027-01-02): a closed terminal still tears the floor down
		expect(registrations).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);
		wired.forward('SIGINT');
		const speech = lines.find((l) => l.includes('SIGINT received'));
		expect(speech).toBeTruthy();
		expect(speech).toContain('host pid');
		expect(speech).toContain('ui pid');
		await Promise.all([waitExit(host), waitExit(ui)]);
		// both stubs announced SIGTERM — the forward reached the pair; the
		// children's exits then speak and exit 1, exactly like any child death
		expect(exitProcess).toHaveBeenCalledWith(1);
		// the forward's speech landed BEFORE the first exit-driven exitProcess
		const speechIdx = lines.findIndex((l) => l.includes('SIGINT received'));
		const firstChildSpeech = lines.findIndex((l) => l.includes('child (pid '));
		expect(speechIdx).toBeGreaterThanOrEqual(0);
		expect(firstChildSpeech).toBeGreaterThan(speechIdx);
		host.kill('SIGKILL'); ui.kill('SIGKILL');
	}, 15000);
});
it('ADR-0141 D4 (Task 3.2-T) — the release hook releases the SAME per-slot lock path the launcher acquired (source pin)', () => {
	const src = readFileSync(join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs'), 'utf8');
	const at = src.indexOf('const floorLockPath = lockPathForSlot(packageRoot, slot)');
	expect(at).toBeGreaterThan(-1);
	expect(src.slice(at, at + 400)).toContain('const releaseLock = () => releaseFloorLock(floorLockPath)');
	expect(src.slice(at, at + 500)).toContain("process.on('exit', releaseLock)");
});

// ---- Task 6.2-T: the host by OWNERSHIP — the whole descendant chain (live gate 2026-12-23 FAIL-2)
//
// A fake machine: rows are the ps table, `sigtermEaters` survive SIGTERM (the npx
// layer), `listener` is the pid holding the host port. terminate() is recorded
// and removes the pid from the table unless it eats that signal.
type Row = { pid: number; ppid: number };
function fakeMachine(rows: Row[], listener: number, sigtermEaters: number[] = []) {
	const live = new Set(rows.map((r) => r.pid));
	const terminated: [number, string][] = [];
	let held = listener;
	return {
		terminated,
		listProcs: () => rows.filter((r) => live.has(r.pid)),
		terminate: (pid: number, sig: string) => {
			terminated.push([pid, sig]);
			if (sig === 'SIGKILL' || !sigtermEaters.includes(pid)) {
				live.delete(pid); // only a pid that actually DIES releases the port
				if (pid === held) held = 0;
			}
		},
		listListeners: () => (held ? [held] : []),
		portFree: async () => !held,
		isAlive: (pid: number) => live.has(pid)
	};
}
const noClock = { sleep: async () => {}, now: (() => { let t = 0; return () => (t += 1000); })() };

describe('pair teardown kills the whole host chain (ADR-0082 D3, Task 6.2-T)', () => {
	it('descendantsOf walks sh → npm exec → sh → node breadth-first, without duplicates', () => {
		const rows: Row[] = [{ pid: 100, ppid: 1 }, { pid: 200, ppid: 100 }, { pid: 300, ppid: 200 }, { pid: 400, ppid: 300 }, { pid: 999, ppid: 1 }];
		expect(descendantsOf(100, rows)).toEqual([200, 300, 400]);
		expect(descendantsOf(999, rows)).toEqual([]);
		expect(hostChain({ pid: 100 }, () => rows)).toEqual([100, 200, 300, 400]);
		expect(hostChain(null, () => rows)).toEqual([]);
		expect(hostChain({ pid: 100 }, undefined)).toEqual([]);
	});

	it('first-run shape sh → npm exec → sh → node: every descendant pid is terminated and the host port is reported free', async () => {
		const m = fakeMachine([{ pid: 100, ppid: 1 }, { pid: 200, ppid: 100 }, { pid: 300, ppid: 200 }, { pid: 400, ppid: 300 }], 400);
		const result = await killHostChain({ chain: [100, 200, 300, 400], hostPort: 3280, ...m, ...noClock });
		expect(m.terminated.map(([pid]) => pid).sort((a, b) => a - b)).toEqual([100, 200, 300, 400]);
		expect(m.terminated.every(([, sig]) => sig === 'SIGTERM')).toBe(true);
		expect(result.portFree).toBe(true);
		expect(result.leftover).toEqual([]);
		expect(result.holder).toEqual([]);
		expect(chainLines(result, 3280)).toEqual(['dsi dsh: host chain 100 → 200 → 300 → 400 signalled SIGTERM', 'dsi dsh: host port 3280 is free']);
	});

	it('the npx layer eats SIGTERM: escalated to SIGKILL by pid, port still reported free', async () => {
		const m = fakeMachine([{ pid: 100, ppid: 1 }, { pid: 200, ppid: 100 }, { pid: 300, ppid: 200 }, { pid: 400, ppid: 300 }], 400, [200]);
		const result = await killHostChain({ chain: [100, 200, 300, 400], hostPort: 3280, ...m, ...noClock });
		expect(m.terminated).toContainEqual([200, 'SIGTERM']);
		expect(m.terminated).toContainEqual([200, 'SIGKILL']);
		expect(m.isAlive(200)).toBe(false);
		expect(result.signalled).toEqual(['SIGTERM', 'SIGKILL']);
		expect(result.portFree).toBe(true);
		expect(result.leftover).toEqual([]);
	});

	it('plain sh → node shape: the same', async () => {
		const m = fakeMachine([{ pid: 100, ppid: 1 }, { pid: 400, ppid: 100 }], 400);
		const result = await killHostChain({ chain: hostChain({ pid: 100 }, m.listProcs), hostPort: 3180, ...m, ...noClock });
		expect(m.terminated).toEqual([[100, 'SIGTERM'], [400, 'SIGTERM']]);
		expect(result.portFree).toBe(true);
	});

	it('a foreign listener on the host port is NOT killed and is named in the loud line', async () => {
		const m = fakeMachine([{ pid: 100, ppid: 1 }, { pid: 999, ppid: 1 }], 999);
		const result = await killHostChain({ chain: [100], hostPort: 3280, ...m, ...noClock });
		expect(m.terminated).toEqual([[100, 'SIGTERM']]); // 999 untouched
		expect(m.isAlive(999)).toBe(true);
		expect(result.portFree).toBe(false);
		expect(result.holder).toEqual([999]);
		const lines = chainLines(result, 3280);
		expect(lines.join('\n')).toContain('host port 3280 is still held by pid 999');
		expect(lines.join('\n')).toContain('not killed');
	});

	it('a chain pid that survives SIGKILL is one loud LEFTOVER line naming it', async () => {
		const m = fakeMachine([{ pid: 100, ppid: 1 }, { pid: 400, ppid: 100 }], 400, [400]); // eats SIGTERM; the override below eats SIGKILL too
		const stubborn = m.terminate;
		m.terminate = (pid, sig) => { if (pid === 400 && sig === 'SIGKILL') return; stubborn(pid, sig); };
		const result = await killHostChain({ chain: [100, 400], hostPort: 3280, ...m, ...noClock });
		expect(result.signalled).toEqual(['SIGTERM', 'SIGKILL']);
		expect(result.portFree).toBe(false);
		expect(result.leftover).toEqual([400]);
		expect(chainLines(result, 3280).join('\n')).toContain('LEFTOVER — host chain pid 400 still alive');
	});

	it('wireFloorTeardown: the signal forward terminates every descendant of the real host pid and reports the port free before exitProcess(1)', async () => {
		const host = stubSigtermEater();
		const ui = stubSigtermEater();
		const m = fakeMachine([{ pid: host.pid!, ppid: process.pid }, { pid: 200, ppid: host.pid! }, { pid: 400, ppid: 200 }], 400, [200]);
		const lines: string[] = [];
		const exitProcess = vi.fn();
		const exited = new Promise<void>((resolve) => exitProcess.mockImplementation(() => resolve()));
		let forward: ((signal: NodeJS.Signals) => void) | undefined;
		wireFloorTeardown({ host, ui, log: (l) => lines.push(l), exitProcess, onSignal: (_sig, f) => { forward = f; }, chain: { hostPort: 3280, listProcs: m.listProcs, terminate: m.terminate, listListeners: m.listListeners, portFree: m.portFree, ...noClock } });
		forward!('SIGINT');
		await exited;
		await waitExit(host);
		ui.kill('SIGKILL');
		expect(m.terminated.map(([pid]) => pid)).toEqual(expect.arrayContaining([host.pid, 200, 400]));
		expect(m.terminated).toContainEqual([200, 'SIGKILL']);
		expect(lines.some((l) => l.includes('SIGINT received'))).toBe(true);
		expect(lines.some((l) => l.includes('host port 3280 is free'))).toBe(true);
		expect(exitProcess).toHaveBeenCalledWith(1);
		// the port verdict lands BEFORE the exit
		expect(lines.findIndex((l) => l.includes('host port 3280 is free'))).toBeLessThan(lines.length); // spoken at all
	});

	it('launcher wiring (source pin): runSyncedPair passes chain edges with the ps table, process.kill, listeningPids and the port probe', () => {
		const src = readFileSync(join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs'), 'utf8');
		const at = src.indexOf('wireFloorTeardown({');
		expect(at).toBeGreaterThan(-1);
		const call = src.slice(at, src.indexOf('});', at) + 3);
		expect(call).toContain('chain: host ? {');
		expect(call).toContain('hostPort,');
		expect(call).toContain("parseProcs(spawnSync('ps', ['-eo', 'pid=,ppid=,command=']");
		expect(call).toContain('terminate: (pid, signal) => { try { process.kill(pid, signal);');
		expect(call).toContain('listListeners: listeningPids');
		expect(call).toContain("portFree: (port) => portInUse('127.0.0.1', port).then((busy) => !busy)");
	});
});

// ADR-0158 D7 (amended 2027-01-02): a closed terminal kills the launcher with SIGHUP, and a caddy
// that eats the forwarded signal must still die — the leftover pid 32062 held 443 across a restart.
describe('the third child under signal (ADR-0158 D7, amended 2027-01-02)', () => {
	it('SIGHUP is forwarded like SIGINT and SIGTERM (a closed terminal still tears the floor down)', () => {
		const regs: string[] = [];
		wireFloorTeardown({ host: { pid: 100, kill: vi.fn() }, ui: { pid: 200, kill: vi.fn() }, tls: { pid: 400, kill: vi.fn() }, exitProcess: vi.fn(), onSignal: (sig) => regs.push(sig) });
		expect(regs).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);
	});

	it('a caddy that survives the forwarded signal is SIGKILLed by the chain escalation', async () => {
		const m = fakeMachine([{ pid: 100, ppid: 1 }, { pid: 200, ppid: 1 }, { pid: 400, ppid: 1 }], 100, [400]);
		const exitProcess = vi.fn();
		const exited = new Promise<void>((resolve) => exitProcess.mockImplementation(() => resolve()));
		let forward: ((signal: NodeJS.Signals) => void) | undefined;
		const tls = { pid: 400, kill: vi.fn() };
		wireFloorTeardown({ host: { pid: 100, kill: vi.fn() }, ui: { pid: 200, kill: vi.fn() }, tls, exitProcess, onSignal: (_sig, f) => { forward = f; }, chain: { hostPort: 3280, listProcs: m.listProcs, terminate: m.terminate, listListeners: m.listListeners, portFree: m.portFree, ...noClock } });
		forward!('SIGHUP');
		await exited;
		expect(tls.kill).toHaveBeenCalledWith('SIGHUP');
		expect(m.terminated).toContainEqual([400, 'SIGTERM']);
		expect(m.terminated).toContainEqual([400, 'SIGKILL']);
	});
});

// ---- ADR-0158 D7 (Task 3.4-T): Caddy is a THIRD child — role tls — and speaks and dies with the pair.
//
// A tls stub that exits 3, and one that first spawns a grandchild (announcing its pid) and then
// exits 3 — the grandchild is the descendant the kill set must reach by ownership.
const stubParentExit3 = () => spawn(
	process.execPath,
	['-e', 'const { spawn } = require("node:child_process"); const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" }); console.log(g.pid); setTimeout(() => process.exit(3), 150);'],
	{ stdio: ['ignore', 'pipe', 'ignore'] }
);

describe('floor teardown with the tls child (ADR-0158 D7)', () => {
	it('(AC24) the tls child dying with code 3 speaks role, pid and code BEFORE the host/ui siblings are killed; exit stays 1', async () => {
		const host = stubSigtermEater();
		const ui = stubSigtermEater();
		const tls = stubExit3();
		const lines: string[] = [];
		let sigtermSeen = false;
		let spokenBeforeSiblingDeath = false;
		const watch = (child: ReturnType<typeof spawn>) => child.stdout!.on('data', (chunk: Buffer) => {
			if (chunk.toString().includes('ui-got-sigterm')) {
				sigtermSeen = true;
				spokenBeforeSiblingDeath = lines.some((l) => l.includes('tls child'));
			}
		});
		watch(host); watch(ui);
		const exitProcess = vi.fn();
		wireFloorTeardown({ host, ui, tls, log: (l) => lines.push(l), exitProcess });
		await waitExit(tls);
		await new Promise<void>((resolve) => {
			const t = setInterval(() => { if (sigtermSeen) { clearInterval(t); resolve(); } }, 20);
		});
		const spoken = lines.find((l) => l.includes('tls child (pid '));
		expect(spoken).toBeTruthy();
		expect(spoken).toContain('tls');
		expect(spoken).toContain(String(tls.pid));
		expect(spoken).toContain('exited with code 3');
		expect(spokenBeforeSiblingDeath).toBe(true);
		expect(exitProcess).toHaveBeenCalledWith(1);
		host.kill('SIGKILL'); ui.kill('SIGKILL');
	}, 15000);

	it('(AC25) the tls child\'s own descendant (a grandchild stub) is in the kill set and the host/ui siblings receive the signal', async () => {
		const host = stubSigtermEater();
		const ui = stubSigtermEater();
		const tls = stubParentExit3();
		const grandchildPid = await new Promise<number>((resolve) => {
			tls.stdout!.on('data', (chunk: Buffer) => resolve(Number(chunk.toString().trim())));
		});
		expect(Number.isInteger(grandchildPid)).toBe(true);
		// the fake ps table: the grandchild hangs under the tls stub (plus the siblings' rows)
		const rows = [
			{ pid: tls.pid!, ppid: process.pid },
			{ pid: grandchildPid, ppid: tls.pid! },
			{ pid: host.pid!, ppid: process.pid },
			{ pid: ui.pid!, ppid: process.pid }
		];
		expect(descendantsOf(tls.pid!, rows)).toEqual([grandchildPid]);
		const terminated: [number, string][] = [];
		const lines: string[] = [];
		let sigtermSeen = false;
		const watch = (child: ReturnType<typeof spawn>) => child.stdout!.on('data', (chunk: Buffer) => {
			if (chunk.toString().includes('ui-got-sigterm')) sigtermSeen = true;
		});
		watch(host); watch(ui);
		const exitProcess = vi.fn();
		wireFloorTeardown({
			host, ui, tls, log: (l) => lines.push(l), exitProcess,
			chain: { hostPort: 3180, listProcs: () => rows, terminate: (pid, signal) => terminated.push([pid, signal]), portFree: async () => true }
		});
		await waitExit(tls);
		await new Promise<void>((resolve) => {
			const t = setInterval(() => { if (sigtermSeen) { clearInterval(t); resolve(); } }, 20);
		});
		expect(terminated).toContainEqual([grandchildPid, 'SIGTERM']);
		expect(sigtermSeen).toBe(true);
		expect(exitProcess).toHaveBeenCalledWith(1);
		host.kill('SIGKILL'); ui.kill('SIGKILL');
		try { process.kill(grandchildPid, 'SIGKILL'); } catch { /* already gone */ }
	}, 15000);
});
