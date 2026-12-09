import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');

// Task 4.2-T (ADR-0093 D3): the bin shim runs on plain node and calls main() —
// the one case that catches a shim which forgets the call (it would exit 0 silently).
function run(...args: string[]) {
	return spawnSync(process.execPath, [join(PKG_DIR, 'bin', 'dsi-whatsapp.mjs'), ...args], { cwd: PKG_DIR, encoding: 'utf8', timeout: 30_000 });
}

describe('bin/dsi-whatsapp.mjs — the shim (W4 4.2-T)', () => {
	it('(a) `dsi-whatsapp status` → exit 0 and the slot table header', () => {
		const r = run('status');
		expect(r.stderr.replace(/^\(node:\d+\) ExperimentalWarning.*$/m, '').trim()).toBe('');
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^slot(?: {2}bot)?\s+pairing\s+running/m); // ADR-0105 D6: the WhatsApp table carries a pairing column
	});

	it('(b) bare `dsi-whatsapp` = status → exit 0, no settings needed', () => {
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^slot(?: {2}bot)?\s+pairing\s+running/m);
	});

	it('(c) an unknown verb dies loud naming the verb, exit 1', () => {
		const r = run('frobnicate');
		expect(r.status).toBe(1);
		expect(r.stdout + r.stderr).toMatch(/frobnicate/);
		expect(r.stdout).not.toMatch(/^slot {2}pairing/m); // no report for a rejected verb
	});
});