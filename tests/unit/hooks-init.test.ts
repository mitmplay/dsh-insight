// vitest: node project (serverOnlyTestFiles) — server-only hook module.
/**
 * hooks.server.ts `init` (ServerInit) tests (ADR-0116 D3, Task 2.2-T):
 * on server startup, init() seeds a missing DSI home and migrates legacy
 * `telegram.token` -> top-level `dsitoken` or mints a 48-hex `dsitoken`,
 * always scoped to DSI_CONFIG_PATH (never touching real ~/.dsi).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { init } from '../../src/hooks.server';

let root: string;
let homeDir: string;
let settingsPath: string;
let savedConfigPath: string | undefined;
let savedTemplatePath: string | undefined;

beforeEach(() => {
	savedConfigPath = process.env.DSI_CONFIG_PATH;
	savedTemplatePath = process.env.DSI_TEMPLATE_PATH;
	root = mkdtempSync(join(tmpdir(), 'dsi-hooks-init-'));
	homeDir = join(root, 'home');
	settingsPath = join(homeDir, 'settings.yaml');
	process.env.DSI_CONFIG_PATH = settingsPath;
	delete process.env.DSI_TEMPLATE_PATH;
});

afterEach(() => {
	if (savedConfigPath === undefined) delete process.env.DSI_CONFIG_PATH;
	else process.env.DSI_CONFIG_PATH = savedConfigPath;
	if (savedTemplatePath === undefined) delete process.env.DSI_TEMPLATE_PATH;
	else process.env.DSI_TEMPLATE_PATH = savedTemplatePath;
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe('hooks.server.ts init (ADR-0116 D3)', () => {
	it('migrates legacy telegram.token -> dsitoken with backup and never logs the secret', async () => {
		mkdirSync(homeDir, { recursive: true });
		const legacy = 'legacy-server-init-secret-9876543210';
		const before = `dsh:\n  authToken: x\ntelegram:\n  token: ${legacy}\n  bots: []\n`;
		writeFileSync(settingsPath, before, 'utf-8');
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		await init();

		const doc = parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
		const keys = Object.keys(doc);
		expect(keys.indexOf('dsitoken')).toBe(keys.indexOf('telegram') - 1);
		expect(doc['dsitoken']).toBe(legacy);
		expect((doc['telegram'] as Record<string, unknown>)['token']).toBeUndefined();
		const backups = readdirSync(homeDir).filter((f) => f.startsWith('settings.yaml.bak-'));
		expect(backups).toHaveLength(1);
		expect(readFileSync(join(homeDir, backups[0]!), 'utf-8')).toBe(before);
		expect(logSpy).toHaveBeenCalledTimes(1);
		const line = String(logSpy.mock.calls[0]![0]);
		expect(line).toContain('dsi server: migrated telegram.token -> dsitoken');
		expect(line).not.toContain(legacy);
	});

	it('mints a 48-hex dsitoken on blank dsitoken and logs without leaking secret', async () => {
		mkdirSync(homeDir, { recursive: true });
		writeFileSync(settingsPath, 'dsitoken: ""\ntelegram:\n  bots: []\n', 'utf-8');
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		await init();

		const doc = parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
		expect(doc['dsitoken']).toMatch(/^[0-9a-f]{48}$/);
		const line = String(logSpy.mock.calls[0]![0]);
		expect(line).toContain('dsi server: generated dsitoken');
		expect(line).not.toContain(String(doc['dsitoken']));
	});

	it('greenfield missing home clones shipped template and mints a 48-hex dsitoken before telegram:', async () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		await init();
		expect(existsSync(settingsPath)).toBe(true);
		const doc = parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
		const keys = Object.keys(doc);
		expect(keys.indexOf('dsitoken')).toBe(keys.indexOf('telegram') - 1);
		expect(doc['dsitoken']).toMatch(/^[0-9a-f]{48}$/);
		expect(logSpy).not.toHaveBeenCalled();
	});

	it('is an idempotent no-op when dsitoken is already set', async () => {
		mkdirSync(homeDir, { recursive: true });
		const raw = 'dsitoken: already-set-token\ntelegram:\n  bots: []\n';
		writeFileSync(settingsPath, raw, 'utf-8');
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		await init();

		expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
		expect(readdirSync(homeDir).filter((f) => f.startsWith('settings.yaml.bak-'))).toEqual([]);
		expect(logSpy).not.toHaveBeenCalled();
	});
});
