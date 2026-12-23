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
import { readFileSync as readSource } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isJsExpr, parsePatchDocument } from '../../bin/lib/cordis-dialect.mjs';

const repo = join(import.meta.dirname, '..', '..');
const cli = join(repo, 'bin', 'dsi.mjs');

/** the floor homes under a sandbox HOME: `.dsi` always (the bare boot's), one `.dsi-k` per extra slot (ADR-0136 D1) */
function sandbox(bad = false, extraSlots: number[] = []) {
	const home = mkdtempSync(join(tmpdir(), 'dsi-face-door-home-'));
	mkdirSync(join(home, '.dsi'), { recursive: true });
	for (const k of extraSlots) mkdirSync(join(home, `.dsi-${k}`), { recursive: true });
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

describe('stampedFloorEnv carries DSI_HOME beside DSI_UI (ADR-0136 D4, Task 2.4-T)', () => {
	it('the stamp names DSI_HOME — typed value first, the one resolver as fallback; the import is the shared layer', () => {
		const src = readSource(cli, 'utf-8');
		expect(src).toMatch(/import \{ dsiHome, harnessHome \} from '@deepseek-insight\/chat-bridge\/home\.js'/); // ADR-0141 D1: the harness home resolver rides beside
		const at = src.indexOf('function stampedFloorEnv(');
		const body = src.slice(at, src.indexOf('\n}\n', at));
		expect(body).toContain("DSI_UI: 'http://127.0.0.1:' + uiPort");
		expect(body).toContain('DSI_HOME: process.env.DSI_HOME ?? dsiHome()');
	});
});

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

	it('ADR-0137 D1: a HOME holding .dsi and .dsi-2 emits rows for floors 1 AND 2 — floor 2 as mcp-server-dsi-2 / dsi-2 / the static 5274 url', () => {
		const s = sandbox(false, [2]);
		try {
			const r = run(s.env);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain('dsi face-door: added mcp-server-dsi, mcp-server-dsi-2 to ' + s.patch);
			const entries = /** @type {any[]} */ (parsePatchDocument(readFileSync(s.patch, 'utf-8')).toJS()).flatMap((row: { insert?: unknown }) => (Array.isArray(row.insert) ? row.insert : [row]));
			const byId = Object.fromEntries(entries.filter((row: { id?: string }) => typeof row.id === 'string').map((row: { id: string }) => [row.id, row]));
			expect(Object.keys(byId).filter((id) => id.startsWith('mcp-server-dsi'))).toEqual(['mcp-server-dsi', 'mcp-server-dsi-2']);
			expect(byId['mcp-server-dsi-2'].config.serverName).toBe('dsi-2');
			expect(byId['mcp-server-dsi-2'].config.url).toBe('http://127.0.0.1:5274/api/mcp'); // --blueprints knows no --dev → the build port
			expect(isJsExpr(byId['mcp-server-dsi'].config.url)).toBe(true); // floor 1's row is untouched
		} finally {
			s.cleanup();
		}
	});

	it('ADR-0137 D1/D4: with only .dsi in HOME exactly ONE door row is written (today\'s behaviour); a second run adds nothing', () => {
		const s = sandbox();
		try {
			expect(run(s.env).status).toBe(0);
			const ids = (file: string) => /** @type {any[]} */ (parsePatchDocument(readFileSync(file, 'utf-8')).toJS()).flatMap((row: { insert?: unknown }) => (Array.isArray(row.insert) ? row.insert : [row])).filter((row: { id?: string }) => typeof row.id === 'string' && row.id.startsWith('mcp-server-dsi')).map((row: { id: string }) => row.id);
			expect(ids(s.patch)).toEqual(['mcp-server-dsi']);
			// a home for floor 2 appears later → the next run appends only floor 2's row and leaves floor 1's bytes alone
			const before = readFileSync(s.patch, 'utf-8');
			mkdirSync(join(s.home, '.dsi-2'));
			const r = run(s.env);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain('dsi face-door: added mcp-server-dsi-2 to ' + s.patch);
			expect(readFileSync(s.patch, 'utf-8').startsWith(before)).toBe(true);
			expect(ids(s.patch)).toEqual(['mcp-server-dsi', 'mcp-server-dsi-2']);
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