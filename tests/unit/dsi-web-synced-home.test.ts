import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * dsh-web-synced-home — ADR-0139 D3: the token wrapper resolves its settings
 * file through DSI_HOME (the floor's home), in dsiConfigPath()'s order:
 * DSI_CONFIG_PATH > DSI_HOME > ~/.dsi. Before 2026-12-23 it always wrote
 * $HOME/.dsi and a DSI_SLOT=k floor would have overwritten floor 1's token.
 * Shape copied from dsi-cli.test.ts:151-172 (the ENOENT test).
 */
const repo = join(import.meta.dirname, '..', '..');
const script = join(repo, 'scripts', 'dsh-web-synced.sh');

function runUpdateToken(env: Record<string, string>) {
	// Only update_token is exercised: source the script's function definitions,
	// then call it with a known token. `set -eu` and the header are harmless here.
	const sh = `set -eu; DSI_ROOT="$1"; CONFIG_PATH="$2"; update_token() { :; }; . /dev/stdin <<<"$(sed -n '/^update_token()/,/^}/p' "$1/scripts/dsh-web-synced.sh")"; DSI_TOKEN=TOK-1 update_token TOK-1`;
	return spawnSync('/bin/sh', ['-c', 'sed -n \'/^CONFIG_PATH=/p\' "$0" | head -1 > /tmp/cp.$$; . /tmp/cp.$$; echo "$CONFIG_PATH"', script], { env, encoding: 'utf-8' });
}

describe('dsh-web-synced.sh — CONFIG_PATH follows the home (ADR-0139 D3)', () => {
	it('resolves the CONFIG_PATH line exactly as the script does', () => {
		const line = readFileSync(script, 'utf8').split('\n').find((l) => l.startsWith('CONFIG_PATH='));
		expect(line).toBe('CONFIG_PATH=${DSI_CONFIG_PATH:-${DSI_HOME:-$HOME/.dsi}/settings.yaml}');
	});

	it('DSI_HOME set → the path is under the floor home, and the REAL update_token writes there', () => {
		const tmp = mkdtempSync(join(tmpdir(), 'synced-home-'));
		const home2 = join(tmp, '.dsi-2');
		const env = { HOME: tmp, DSI_HOME: home2, PATH: process.env.PATH };
		// 1. the resolved path
		const r = spawnSync('/bin/sh', ['-c', `eval "$(grep '^CONFIG_PATH=' "$0")"; printf '%s' "$CONFIG_PATH"`, script], { env, encoding: 'utf-8' });
		expect(r.stdout).toBe(join(home2, 'settings.yaml'));
		// 2. the script's own update_token: source every DEFINITION (the script's lines before the
		//    '# DSH_WEB_CMD overrides' main loop) and call it — the real function, not a double.
		const w = spawnSync('/bin/sh', ['-c', `DSI_ROOT="$1"; export DSI_ROOT; eval "$(sed '/^# DSH_WEB_CMD overrides/,$d' "$0")"; update_token TOK-1`, script, repo], { env, encoding: 'utf-8' });
		expect(w.status, w.stderr).toBe(0);
		expect(existsSync(join(home2, 'settings.yaml'))).toBe(true);
		expect(readFileSync(join(home2, 'settings.yaml'), 'utf8')).toContain('TOK-1');
		expect(existsSync(join(tmp, '.dsi', 'settings.yaml'))).toBe(false);
	});

	it('DSI_CONFIG_PATH wins over DSI_HOME (a typed file beats a derived home)', () => {
		const tmp = mkdtempSync(join(tmpdir(), 'synced-home-'));
		const r = spawnSync('/bin/sh', ['-c', `eval "$(grep '^CONFIG_PATH=' "$0")"; printf '%s' "$CONFIG_PATH"`, script], { env: { HOME: tmp, DSI_HOME: join(tmp, '.dsi-2'), DSI_CONFIG_PATH: join(tmp, 'other.yaml'), PATH: process.env.PATH }, encoding: 'utf-8' });
		expect(r.stdout).toBe(join(tmp, 'other.yaml'));
	});

	it('neither set → ~/.dsi/settings.yaml, the bare boot, byte for byte as before', () => {
		const tmp = mkdtempSync(join(tmpdir(), 'synced-home-'));
		const r = spawnSync('/bin/sh', ['-c', `eval "$(grep '^CONFIG_PATH=' "$0")"; printf '%s' "$CONFIG_PATH"`, script], { env: { HOME: tmp, PATH: process.env.PATH }, encoding: 'utf-8' });
		expect(r.stdout).toBe(join(tmp, '.dsi', 'settings.yaml'));
	});
});
