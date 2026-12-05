import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');

// Task 1.3-T (ADR-0093 D3): the bin shim runs on plain node and calls main() —
// the one case that catches a shim which forgets the call (it would exit 0 silently).
function run(...args: string[]) {
	return spawnSync(process.execPath, [join(PKG_DIR, 'bin', 'dsi-telegram.mjs'), ...args], { cwd: PKG_DIR, encoding: 'utf8', timeout: 30_000 });
}

describe('bin/dsi-telegram.mjs — the shim (W1 1.3-T)', () => {
	it('(a) `dsi-telegram status` → exit 0 and the slot table header', () => {
		const r = run('status');
		expect(r.stderr.replace(/^\(node:\d+\) ExperimentalWarning.*$/m, '').trim()).toBe('');
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^slot(?:\s+bot)?\s+running/m);
	});

	it('(b) bare `dsi-telegram` = status → exit 0, no settings needed', () => {
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^slot(?:\s+bot)?\s+running/m);
	});

	it('(c) an unknown verb dies loud naming the verb, exit 1', () => {
		const r = run('frobnicate');
		expect(r.status).toBe(1);
		expect(r.stdout + r.stderr).toMatch(/frobnicate/);
		expect(r.stdout).not.toMatch(/^slot(?:\s+bot)?\s+running/m); // no report for a rejected verb
	});
});

