import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquireFloorLock, decideDevAdmission, findLiveDevHolder, hostBootTime, lockPathForSlot, parseBootTime, probeHolder, releaseFloorLock } from '../../bin/lib/floor-lock.mjs';

let dirs: string[] = [];
const newLockPath = () => {
	const dir = mkdtempSync(join(tmpdir(), 'floor-lock-'));
	dirs.push(dir);
	return join(dir, '.dsi-floor.lock');
};
afterEach(() => { dirs.forEach((d) => rmSync(d, { recursive: true, force: true })); dirs = []; });

describe('floor-lock (ADR-0082 D2)', () => {
	it('acquires on a free checkout and writes pid + boottime + startedAt', () => {
		const p = newLockPath();
		const receipt = acquireFloorLock(p, { pid: 4242, boottime: 1700000000, isAlive: () => true });
		expect(receipt).toMatchObject({ ok: true });
		const record = JSON.parse(readFileSync(p, 'utf8'));
		expect(record.pid).toBe(4242);
		expect(record.boottime).toBe(1700000000);
		expect(typeof record.startedAt).toBe('string');
	});

	it('refuses a second acquire on a live holder and names the holder pid', () => {
		const p = newLockPath();
		writeFileSync(p, JSON.stringify({ pid: 9001, boottime: 1700000000, startedAt: '2026-11-20T00:00:00Z' }));
		const lines: string[] = [];
		const receipt = acquireFloorLock(p, {
			pid: 4242, boottime: 1700000000, isAlive: () => true, allowShared: false,
			log: (l) => lines.push(l)
		});
		expect(receipt.ok).toBe(false);
		if (!receipt.ok) expect(receipt.holder).toBe(9001);
		// the spoken refusal carries the pid the operator must find
		expect(lines.join('\n')).toContain('9001');
		// the lock is untouched — the holder keeps it
		expect(JSON.parse(readFileSync(p, 'utf8')).pid).toBe(9001);
	});

	it('DSI_ALLOW_SHARED_CHECKOUT=1 warns and proceeds on a live holder', () => {
		const p = newLockPath();
		writeFileSync(p, JSON.stringify({ pid: 9001, boottime: 1700000000, startedAt: '2026-11-20T00:00:00Z' }));
		const lines: string[] = [];
		const receipt = acquireFloorLock(p, {
			pid: 4242, boottime: 1700000000, isAlive: () => true, allowShared: true,
			log: (l) => lines.push(l)
		});
		expect(receipt).toMatchObject({ ok: true, shared: true, holder: 9001 });
		expect(lines.join('\n')).toContain('WARNING');
	});

	it('breaks a stale lock (dead pid) with a receipt naming the prior holder', () => {
		const p = newLockPath();
		writeFileSync(p, JSON.stringify({ pid: 6655, boottime: 1700000000, startedAt: '2026-11-19T00:00:00Z' }));
		const lines: string[] = [];
		const receipt = acquireFloorLock(p, {
			pid: 4242, boottime: 1700000000, isAlive: () => false,
			log: (l) => lines.push(l)
		});
		expect(receipt).toMatchObject({ ok: true });
		expect((receipt as { stale?: { pid?: number } }).stale?.pid).toBe(6655);
		expect(JSON.parse(readFileSync(p, 'utf8')).pid).toBe(4242);
		expect(lines.join('\n')).toContain('6655');
	});

	it('breaks a lock whose boottime differs (reboot / pid reuse)', () => {
		const p = newLockPath();
		writeFileSync(p, JSON.stringify({ pid: 4242, boottime: 1111111111, startedAt: '2026-01-01T00:00:00Z' }));
		const receipt = acquireFloorLock(p, { pid: 4242, boottime: 1700000000, isAlive: () => true });
		// same pid as us → 'ours' takes precedence; use a foreign pid to test boottime staleness
		writeFileSync(p, JSON.stringify({ pid: 5151, boottime: 1111111111, startedAt: '2026-01-01T00:00:00Z' }));
		const stale = acquireFloorLock(p, { pid: 4242, boottime: 1700000000, isAlive: () => true });
		expect(stale.ok).toBe(true);
		expect(JSON.parse(readFileSync(p, 'utf8')).pid).toBe(4242);
	});

	it('release removes only OUR lock — a newer holder keeps theirs', () => {
		const p = newLockPath();
		writeFileSync(p, JSON.stringify({ pid: 4242, boottime: 1700000000, startedAt: 'x' }));
		expect(releaseFloorLock(p, { pid: 4242 })).toBe(true);
		expect(existsSync(p)).toBe(false);

		writeFileSync(p, JSON.stringify({ pid: 9001, boottime: 1700000000, startedAt: 'x' }));
		expect(releaseFloorLock(p, { pid: 4242 })).toBe(false);
		expect(existsSync(p)).toBe(true);
	});

	it('probeHolder verdicts: ours / alive / stale / malformed', () => {
		const alive = () => true;
		expect(probeHolder({ pid: 4242 }, { pid: 4242, boottime: 1, isAlive: alive })).toBe('ours');
		expect(probeHolder({ pid: 9, boottime: 1 }, { pid: 4242, boottime: 1, isAlive: alive })).toBe('alive');
		expect(probeHolder({ pid: 9, boottime: 1 }, { pid: 4242, boottime: 1, isAlive: () => false })).toBe('stale');
		expect(probeHolder({ pid: 9, boottime: 2 }, { pid: 4242, boottime: 1, isAlive: alive })).toBe('stale');
		expect(probeHolder({ nope: true }, { pid: 4242, boottime: 1, isAlive: alive })).toBe('malformed');
		expect(probeHolder(null, { pid: 4242, boottime: 1, isAlive: alive })).toBe('malformed');
	});
});

describe('boot time stamp (ADR-0082 D2, amendment 2026-11-25)', () => {
	it('reads the boot time as macOS prints it — `{ sec = N, usec = M } …` — and the compact form', () => {
		// verbatim `sysctl -n kern.boottime` output, read 2026-11-25 on this Mac
		expect(parseBootTime('{ sec = 1795529396, usec = 558632 } Tue Nov 24 22:09:56 2026\n')).toBe(1795529396);
		expect(parseBootTime('sec=1700000000')).toBe(1700000000);
		// `usec` alone is never mistaken for `sec`
		expect(parseBootTime('{ usec = 558632 }')).toBeNull();
		expect(parseBootTime('garbage')).toBeNull();
		expect(parseBootTime(undefined)).toBeNull();
	});

	it('the real probe returns the boot time on this Mac (the old pattern returned null here)', () => {
		if (process.platform !== 'darwin') return;
		const boot = hostBootTime();
		expect(Number.isInteger(boot) && (boot as number) > 1_600_000_000).toBe(true);
	});

	it('a lock written on this Mac therefore carries a boot time, so a pre-reboot lock breaks as stale', () => {
		if (process.platform !== 'darwin') return;
		const p = newLockPath();
		acquireFloorLock(p, { pid: 9001, isAlive: () => true }); // the real probe supplies boottime
		const record = JSON.parse(readFileSync(p, 'utf8'));
		expect(record.boottime).toBeGreaterThan(1_600_000_000);
		// after a reboot the boot time differs: the holder reads stale even with a live pid
		expect(probeHolder(record, { pid: 4242, boottime: record.boottime + 1, isAlive: () => true })).toBe('stale');
	});
});

describe('per-slot locks with mode + the dev admission (ADR-0141 D4, Task 3.1-T)', () => {
	const exists = existsSync;
	const read = readFileSync;
	const write = writeFileSync;
	const readdir = readdirSync;
	it('lockPathForSlot: null and 1 → the bare .dsi-floor.lock (byte-for-byte today); slot 2 → .dsi-floor-2.lock', () => {
		expect(lockPathForSlot('/ck', null)).toBe('/ck/.dsi-floor.lock');
		expect(lockPathForSlot('/ck', 1)).toBe('/ck/.dsi-floor.lock');
		expect(lockPathForSlot('/ck', 2)).toBe('/ck/.dsi-floor-2.lock');
		expect(lockPathForSlot('/ck', 9)).toBe('/ck/.dsi-floor-9.lock');
	});

	it('acquire writes mode — dev by default, build when passed; the record keeps pid/boottime/startedAt', () => {
		const root = mkdtempSync(join(tmpdir(), 'floor-lock-mode-'));
		try {
			const dev = join(root, 'a.lock');
			expect(acquireFloorLock(dev, { boottime: 7, exists: existsSync, read: readFileSync, write: writeFileSync }).ok).toBe(true);
			expect(JSON.parse(read(dev, 'utf8'))).toMatchObject({ pid: process.pid, boottime: 7, mode: 'dev' });
			const build = join(root, 'b.lock');
			expect(acquireFloorLock(build, { boottime: 7, mode: 'build', exists, read, write }).ok).toBe(true);
			expect(JSON.parse(read(build, 'utf8'))).toMatchObject({ pid: process.pid, boottime: 7, mode: 'build' });
		} finally { rmSync(root, { recursive: true, force: true }); }
	});

	/** A root holding lock files written by OTHER pids; liveness is a list. */
	function rootWith(files: Record<string, unknown>) {
		const root = mkdtempSync(join(tmpdir(), 'floor-lock-holder-'));
		for (const [name, record] of Object.entries(files)) writeFileSync(join(root, name), JSON.stringify(record));
		return root;
	}
	const edges = (alive: number[] = []) => ({ boottime: 7, isAlive: (p: number) => alive.includes(p), readdir: readdirSync, read });
	const devRec = { pid: 4242, boottime: 7, startedAt: '2026-12-23T13:00:00Z', mode: 'dev' };

	it('(a) a live mode:dev holder in .dsi-floor.lock → returned with slot 1; in .dsi-floor-2.lock → slot 2', () => {
		const one = rootWith({ '.dsi-floor.lock': devRec });
		try {
			expect(findLiveDevHolder(one, edges([4242]))).toEqual({ slot: 1, pid: 4242, startedAt: '2026-12-23T13:00:00Z', mode: 'dev' });
		} finally { rmSync(one, { recursive: true, force: true }); }
		const two = rootWith({ '.dsi-floor-2.lock': { ...devRec, pid: 5 } });
		try {
			expect(findLiveDevHolder(two, edges([5]))?.slot).toBe(2);
		} finally { rmSync(two, { recursive: true, force: true }); }
	});

	it('(b) a live mode:build holder → null; (c) a dead-pid dev holder → null; malformed → null; unrelated names ignored', () => {
		const root = rootWith({
			'.dsi-floor.lock': { ...devRec, mode: 'build' },
			'.dsi-floor-3.lock': { ...devRec, pid: 9 },
			'.dsi-floor-4.lock': 'not json',
			'.dsi-floor-5.lock.bak': devRec,
			'.dsi-floor-12.lock': devRec
		});
		try {
			expect(findLiveDevHolder(root, { boottime: 7, isAlive: (p) => p !== 9, readdir: readdirSync, read })).toBeNull();
		} finally { rmSync(root, { recursive: true, force: true }); }
	});

	it('(d) a legacy record without mode is treated as dev (conservative)', () => {
		const root = rootWith({ '.dsi-floor.lock': { pid: 4242, boottime: 7, startedAt: 'x' } });
		try {
			expect(findLiveDevHolder(root, edges([4242]))).toEqual({ slot: 1, pid: 4242, startedAt: 'x', mode: 'dev' });
		} finally { rmSync(root, { recursive: true, force: true }); }
	});

	it('(e) our own pid is skipped; a missing root → null', () => {
		const root = rootWith({ '.dsi-floor.lock': { ...devRec, pid: process.pid } });
		try {
			expect(findLiveDevHolder(root, { boottime: 7, isAlive: () => true, readdir: readdirSync, read })).toBeNull();
			expect(findLiveDevHolder(join(root, 'nope'), edges([1]))).toBeNull();
		} finally { rmSync(root, { recursive: true, force: true }); }
	});

	it('decideDevAdmission = the ADR-0141 D4 table (5 rows) with the exact refusal line', () => {
		const h2 = { slot: 2, pid: 76908, startedAt: '2026-12-23T12:00:00Z', mode: 'dev' };
		const h1 = { slot: 1, pid: 2215, startedAt: '2026-12-23T13:37:56Z', mode: 'dev' };
		expect(decideDevAdmission({ requested: 'dev', holder: null })).toEqual({ ok: true }); // none → allow
		expect(decideDevAdmission({ requested: 'build', holder: h2 })).toEqual({ ok: true }); // floor 2 dev, we build → allow
		expect(decideDevAdmission({ requested: 'build', holder: h1 })).toEqual({ ok: true }); // floor 1 dev, we build → allow
		expect(decideDevAdmission({ requested: 'dev', holder: h2 })).toEqual({ ok: false, line: 'dsi: --dev refused — floor 2 (pid 76908, started 2026-12-23T12:00:00Z) already runs Vite dev in this checkout; one dev floor per checkout (ADR-0141 D4)' });
		const refused = decideDevAdmission({ requested: 'dev', holder: h1 });
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.line).toContain('floor 1 (pid 2215, started 2026-12-23T13:37:56Z)');
	});
});