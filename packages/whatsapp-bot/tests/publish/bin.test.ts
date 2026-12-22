import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');

// Task 4.2-T (ADR-0093 D3): the bin shim runs on plain node and calls main() —
// the one case that catches a shim which forgets the call (it would exit 0 silently).
// The shim inherits the environment, so `status` reads whatever home that environment names.
// 2026-12-23: with an inherited DSI_HOME (a DSH-child shell) these two `status` cases read the OPERATOR's live
// settings.yaml and went red the moment it declared no WhatsApp bot. Isolated home: one temp dir, one declared bot, every time.
function isolatedHome(): string {
	const home = mkdtempSync(join(tmpdir(), 'wa-bin-home-'));
	mkdirSync(join(home, '.dsi'), { recursive: true });
	writeFileSync(join(home, '.dsi', 'settings.yaml'), 'dsitoken: t\nwhatsapp:\n  bots:\n    - name: whatsapp-1\n');
	return home;
}
function run(...args: string[]) {
	const home = isolatedHome();
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, DSI_HOME: join(home, '.dsi') };
	delete env['DSI_CONFIG_PATH'];
	return spawnSync(process.execPath, [join(PKG_DIR, 'bin', 'dsi-whatsapp.mjs'), ...args], { cwd: PKG_DIR, env, encoding: 'utf8', timeout: 30_000 });
}

describe('bin/dsi-whatsapp.mjs — the shim (W4 4.2-T)', () => {
	it('(a) `dsi-whatsapp status` → exit 0 and the slot table header', () => {
		const r = run('status');
		expect(r.stderr.replace(/^\(node:\d+\) ExperimentalWarning.*$/m, '').trim()).toBe('');
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^slot(?: {2}bot)?\s+pairing\s+running/m); // ADR-0105 D6: the WhatsApp table carries a pairing column
	});

	it('(b) bare `dsi-whatsapp` = status → exit 0 from an isolated home that declares one bot', () => {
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