/**
 * dev-floor-procs unit tests — the restart chain's four ps readers, moved whole
 * out of bin/dsi.mjs (ADR-0019, The Thin Batch R4 lane B, wave 1). The launcher
 * executes on import, so before the move these had no direct test at all.
 *
 * Harness: bin/lib/*.mjs is loaded NATIVELY by Node under vitest 4 (probe
 * 2026-12-04 — a vi.mock of 'node:child_process' is honoured by this file and
 * ignored inside the lib), so the ps seam is faked the way the launcher itself
 * meets it: a canned `ps` script first on PATH, and the lib imported by a child
 * node that prints the call's result as JSON. Nothing touches the real table.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const LIB = join(import.meta.dirname, '..', '..', 'bin', 'lib', 'dev-floor-procs.mjs');
const PS_DUMP = [
	'  501 /Applications/Safari.app/Contents/MacOS/Safari',
	' 4242 node /Users/you/deepseek-insight/node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5175',
	' 5150 node /Users/you/other-project/node_modules/vite/bin/vite.js',
	' 9000 node -e 1'
].join('\n');

let sandbox: string;
let argvLog: string;

beforeEach(() => {
	sandbox = mkdtempSync(join(tmpdir(), 'dsi-dev-floor-procs-'));
	argvLog = join(sandbox, 'ps.argv');
	mkdirSync(join(sandbox, 'bin'));
	// The fake ps: prints the canned dump, records its argv, exits on cue.
	writeFileSync(join(sandbox, 'bin', 'ps'), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$PS_ARGV_LOG"\nprintf \'%s\\n\' "$PS_DUMP"\nexit "${PS_EXIT:-0}"\n');
	chmodSync(join(sandbox, 'bin', 'ps'), 0o755);
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

/** Run one call against the lib in a child node whose PATH resolves ps to the fake. */
function call(expr: string, ps: { dump?: string; exit?: number } = {}): unknown {
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(LIB)}).then((m) => process.stdout.write(JSON.stringify(${expr})))`], {
		encoding: 'utf8',
		env: { ...process.env, PATH: `${join(sandbox, 'bin')}${process.env.PATH ? ':' + process.env.PATH : ''}`, PS_ARGV_LOG: argvLog, PS_DUMP: ps.dump ?? '', PS_EXIT: String(ps.exit ?? 0) }
	});
	if (r.status !== 0) throw new Error(r.stderr || `child exited ${r.status}`);
	return JSON.parse(r.stdout);
}
const psArgv = (): string[] | null => (existsSync(argvLog) ? readFileSync(argvLog, 'utf8').split('\n').filter(Boolean) : null);

describe('devFloorPid / isDevFloorAlive — find THIS checkout\'s vite', () => {
	it('returns the FIRST matching pid as a string, from `ps -eo pid=,command=`', () => {
		expect(call('m.devFloorPid()', { dump: PS_DUMP })).toBe('4242');
		expect(psArgv()).toEqual(['-eo', 'pid=,command=']);
	});

	it('is null when ps fails (non-zero status) or prints no vite launch', () => {
		expect(call('m.devFloorPid()', { dump: PS_DUMP, exit: 1 })).toBeNull();
		expect(call('m.devFloorPid()', { dump: '  501 Safari\n 9000 node -e 1\n' })).toBeNull();
	});

	it('isDevFloorAlive is exactly devFloorPid() !== null', () => {
		expect(call('m.isDevFloorAlive()', { dump: PS_DUMP })).toBe(true);
		expect(call('m.isDevFloorAlive()', { exit: 1 })).toBe(false);
	});
});

describe('floorCommand — the launch argv, for floorUiPort\'s --port arm', () => {
	it('joins the `ps -o command -p <pid>` rows after the header', () => {
		expect(call('m.floorCommand("4242")', { dump: 'COMMAND\nnode vite.js dev --port 5175\n' })).toBe('node vite.js dev --port 5175');
		expect(psArgv()).toEqual(['-o', 'command', '-p', '4242']);
		expect(call('m.floorCommand("4242")', { dump: 'COMMAND\na\nb\n\n' })).toBe('a\nb');
	});

	it('is empty for a falsy pid (ps never runs), a failed ps, or a header-only reply', () => {
		expect(call('m.floorCommand(null)')).toBe('');
		expect(call('m.floorCommand(0)')).toBe('');
		expect(psArgv()).toBeNull();
		expect(call('m.floorCommand("4242")', { dump: 'COMMAND\nx', exit: 1 })).toBe('');
		expect(call('m.floorCommand("4242")', { dump: 'COMMAND\n' })).toBe('');
	});
});

describe('readFloorEnv — the launch env, for the faithful bounce', () => {
	it('returns the `ps -E -p <pid>` dump', () => {
		// verbatim ps stdout — the trailing newline real ps prints included
		expect(call('m.readFloorEnv("4242")', { dump: 'DSI_DEV_MODE=in-process\nDSI_PORT=5175' })).toBe('DSI_DEV_MODE=in-process\nDSI_PORT=5175\n');
		expect(psArgv()).toEqual(['-E', '-p', '4242']);
	});

	it('is empty for a falsy pid or a failed read — never a wrong restore', () => {
		expect(call('m.readFloorEnv("")')).toBe('');
		expect(psArgv()).toBeNull();
		expect(call('m.readFloorEnv("4242")', { dump: 'DSI_DEV_MODE=pair', exit: 1 })).toBe('');
	});
});
