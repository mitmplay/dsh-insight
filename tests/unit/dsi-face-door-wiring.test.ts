/**
 * dsi-face-door-wiring integration tests — ADR-0129 The Desk Door (1.3-T).
 *
 * bin/dsi.mjs executes at import, so it is exercised through ONE spawned
 * `node bin/dsi.mjs dsh --blueprints` against a throwaway HOME:
 *  - DSH_PATCH_PATH → a temp patch file (never the operator's real one)
 *  - DSH_WEB_CMD → a stub that prints its argv and exits 0 — the launcher rule
 *    plugin-chain.mjs honours, so `dsh plugin add` is a recorder, not a network call
 *  - DSI_TEMPLATE_PATH → the real shipped template (the lane has it)
 *
 * Karpathy ★ probes (read from source, 2026-12-17): applyDshPathSugar /
 * applyDshVersionSugar read env + the filesystem only; with DSH_WEB_CMD set
 * both short-circuit. No network is reachable under HTTP_PROXY=127.0.0.1:9.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isJsExpr, parsePatchDocument } from '../../bin/lib/cordis-dialect.mjs';

const repo = join(import.meta.dirname, '..', '..');
const cli = join(repo, 'bin', 'dsi.mjs');

function sandbox(bad = false) {
	const home = mkdtempSync(join(tmpdir(), 'dsi-face-door-home-'));
	const stub = join(home, 'dsh-stub.mjs');
	// the recorder: print argv, exit 0 — never touches a registry
	writeFileSync(stub, 'console.log(JSON.stringify({ argv: process.argv.slice(2) }));\n');
	const profile = join(home, 'profile');
	mkdirSync(profile, { recursive: true });
	const patch = join(profile, 'cordis.patch.yml');
	if (bad) writeFileSync(patch, '- foo\n');
	const env = {
		PATH: process.env.PATH ?? '',
		HOME: home,
		DSH_PATCH_PATH: patch,
		DSH_PROFILE: 'web',
		DSH_WEB_CMD: `node ${stub}`,
		DSI_TEMPLATE_PATH: join(repo, 'template', 'dsi-preset'),
		HTTP_PROXY: 'http://127.0.0.1:9',
		HTTPS_PROXY: 'http://127.0.0.1:9',
		dsi_profile: undefined,
	};
	return { home, patch, env, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

function run(env: Record<string, string | undefined>, args: string[] = ['dsh', '--blueprints']) {
	return spawnSync(process.execPath, [cli, ...args], { env: env as Record<string, string>, encoding: 'utf-8', timeout: 20_000 });
}

describe('bin/dsi.mjs --blueprints writes the desk row (ADR-0129 D3)', () => {
	it('first run: exit 0, the row lands with a tagged url, the stub (not npx) is the launcher', () => {
		const s = sandbox();
		try {
			const r = run(s.env);
			expect(r.stderr).not.toContain('face-door: cannot parse');
			expect(r.status).toBe(0);
			expect(r.stdout).toContain('dsi face-door: added mcp-server-dsi to ' + s.patch);
			const doc = parsePatchDocument(readFileSync(s.patch, 'utf-8'));
			expect(doc.errors).toEqual([]);
			const rows = /** @type {any[]} */ (doc.toJS());
			const dsiRows = rows.flatMap((row: { insert?: unknown }) => (Array.isArray(row.insert) ? row.insert : [row])).filter((row: { id?: string }) => row.id === 'mcp-server-dsi');
			expect(dsiRows).toHaveLength(1);
			expect(isJsExpr(dsiRows[0].config.url)).toBe(true);
			// the launcher rule: DSH_WEB_CMD is honoured — the stub recorded the plugin add
			expect(r.stdout).toMatch(/\{"argv":\["plugin","--profile","web","add"/);
		} finally {
			s.cleanup();
		}
	});

	it('second run with the same env: exit 0, bytes unchanged (idempotent)', () => {
		const s = sandbox();
		try {
			expect(run(s.env).status).toBe(0);
			const before = readFileSync(s.patch, 'utf-8');
			const r = run(s.env);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain('already has mcp-server-dsi — nothing to do');
			expect(readFileSync(s.patch, 'utf-8')).toBe(before);
		} finally {
			s.cleanup();
		}
	});

	it('a non-array patch file: exit 65 and stderr names the file (AC-6)', () => {
		const s = sandbox(true);
		try {
			const r = run(s.env);
			expect(r.status).toBe(65);
			expect(r.stderr).toContain('dsi face-door:');
			expect(r.stderr).toContain(s.patch);
		} finally {
			s.cleanup();
		}
	});

	it('--blueprints still rejects --tg: exit 64, surface unchanged (AC-9)', () => {
		const s = sandbox();
		try {
			const r = run(s.env, ['dsh', '--blueprints', '--tg']);
			expect(r.status).toBe(64);
			expect(r.stderr).toContain('unknown flag "--tg"');
		} finally {
			s.cleanup();
		}
	});
});
