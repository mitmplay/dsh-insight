/**
 * dsi-config unit tests — the ONE writer of ~/.dsi/settings.yaml, moved whole
 * out of bin/dsi.mjs (ADR-0019, The Thin Batch R4 lane B, wave 4). Before the
 * move `dsi dsh --token` had no direct test. Direct import: a tmp
 * DSI_CONFIG_PATH / DSI_TEMPLATE_PATH stand in for the home, and process.exit
 * / console are the GLOBAL objects, which vi.spyOn reaches in the natively
 * loaded lib (karpathy Layer 2.5). The real HOME is never written.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dsiConfigPath, dsiTemplatePath, ensureDsiConfig, ensureDsiToken, isRecord, readTlsBlock, setDshAuthToken, setTlsBlock } from '../../bin/lib/dsi-config.mjs';

const saved: Record<string, string | undefined> = {};
let home: string;
let configPath: string;

class Exit extends Error {
	constructor(readonly code: number | string | null | undefined) { super(`exit ${code}`); }
}
const exit = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Exit(code); });
const log = vi.spyOn(console, 'log').mockImplementation(() => {});
const error = vi.spyOn(console, 'error').mockImplementation(() => {});

beforeEach(() => {
	for (const k of ['DSI_CONFIG_PATH', 'DSI_TEMPLATE_PATH']) { saved[k] = process.env[k]; delete process.env[k]; }
	home = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'dsi-config-'));
	configPath = join(home, '.dsi', 'settings.yaml');
	process.env.DSI_CONFIG_PATH = configPath;
	exit.mockClear(); log.mockClear(); error.mockClear();
});
afterEach(() => {
	for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
	rmSync(home, { recursive: true, force: true });
});

describe('dsiConfigPath — the LIVE config, never the legacy file', () => {
	it('is $DSI_CONFIG_PATH, else ~/.dsi/settings.yaml', () => {
		expect(dsiConfigPath()).toBe(configPath);
		delete process.env.DSI_CONFIG_PATH;
		expect(dsiConfigPath()).toBe(join(homedir(), '.dsi', 'settings.yaml'));
	});
});

describe('isRecord', () => {
	it('is a non-null, non-array object', () => {
		expect(isRecord({})).toBe(true);
		expect(isRecord([])).toBe(false);
		expect(isRecord(null)).toBe(false);
		expect(isRecord('x')).toBe(false);
	});
});

describe('setDshAuthToken — `dsi dsh --token`, atomic, idempotent', () => {
	it('creates the config with dsh.authToken when none exists (dir included)', () => {
		setDshAuthToken('tok-1');
		expect(parse(readFileSync(configPath, 'utf-8'))).toEqual({ dsh: { authToken: 'tok-1' } });
		expect(log).toHaveBeenCalledWith(`dsi dsh: authToken updated in ${configPath}`);
		expect(readdirSync(join(home, '.dsi'))).toEqual(['settings.yaml']); // no tmp left behind
	});

	it('merges into the existing dsh section and leaves every other key alone', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'dsh:\n  foo: 1\nother: x\n');
		setDshAuthToken('tok-2');
		expect(parse(readFileSync(configPath, 'utf-8'))).toEqual({ dsh: { foo: 1, authToken: 'tok-2' }, other: 'x' });
	});

	it('a byte-identical token is a no-op — the file is not rewritten', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'dsh:\n  authToken: same\n');
		const before = readFileSync(configPath, 'utf-8');
		setDshAuthToken('same');
		expect(readFileSync(configPath, 'utf-8')).toBe(before);
		expect(log).toHaveBeenCalledWith(`dsi dsh: ${configPath} already has this authToken — nothing to do`);
		expect(readdirSync(join(home, '.dsi'))).toEqual(['settings.yaml']);
	});

	it('refuses (exit 65) a config that is not a YAML mapping or does not parse', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, '- just\n- a list\n');
		try { setDshAuthToken('t'); throw new Error('should have exited'); } catch (e) { expect(e).toBeInstanceOf(Exit); expect((e as Exit).code).toBe(65); }
		expect(error).toHaveBeenCalledWith(expect.stringContaining('not a YAML mapping'));
		writeFileSync(configPath, 'dsh: [unclosed\n');
		try { setDshAuthToken('t'); throw new Error('should have exited'); } catch (e) { expect((e as Exit).code).toBe(65); }
		expect(readFileSync(configPath, 'utf-8')).toBe('dsh: [unclosed\n'); // never rewritten on refusal
	});
});

describe('dsiTemplatePath — the ONE name of the shipped template home (ADR-0109 D1)', () => {
	it('with the env unset ends in template/dsi-preset', () => {
		expect(dsiTemplatePath()).toMatch(/template[/\\]dsi-preset$/);
	});

	it('is the env value when DSI_TEMPLATE_PATH is set', () => {
		process.env.DSI_TEMPLATE_PATH = '/x/y';
		expect(dsiTemplatePath()).toBe('/x/y');
	});
});

describe('ensureDsiConfig — the first-run seed (ENOENT 2026-11-04)', () => {
	it('clones the shipped template settings.yaml into a fresh home, before any child spawns', () => {
		const template = join(home, 'template', '.dsi');
		mkdirSync(template, { recursive: true });
		writeFileSync(join(template, 'settings.yaml'), 'home:\n  refreshMs: 9\n');
		process.env.DSI_TEMPLATE_PATH = template;
		ensureDsiConfig();
		expect(readFileSync(configPath, 'utf-8')).toBe('home:\n  refreshMs: 9\n');
		expect(log).toHaveBeenCalledWith(`dsi dsh: seeded first-run config at ${configPath}`);
		expect(error).not.toHaveBeenCalled(); // the template was there: nothing to announce
	});

	it('degrades to an empty mapping when the template is absent — still a writable target', () => {
		process.env.DSI_TEMPLATE_PATH = join(home, 'no-such-template');
		ensureDsiConfig();
		expect(readFileSync(configPath, 'utf-8')).toBe('{}\n');
		// ADR-0109 D2: the degrade names the path it looked at — exactly one line.
		expect(error).toHaveBeenCalledTimes(1);
		const line = error.mock.calls[0].join(' ');
		expect(line).toBe(`dsi dsh: no shipped template settings at ${join(home, 'no-such-template', 'settings.yaml')} — wrote an empty settings file`);
		expect(line.split('\n')).toHaveLength(1);
	});

	it('never touches an existing config — the operator\'s file is the user layer', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'dsh:\n  authToken: keep\n');
		process.env.DSI_TEMPLATE_PATH = join(home, 'template'); // would clobber if consulted
		ensureDsiConfig();
		expect(readFileSync(configPath, 'utf-8')).toBe('dsh:\n  authToken: keep\n');
		expect(log).not.toHaveBeenCalled();
		expect(existsSync(join(home, 'template'))).toBe(false);
	});
});
describe('ensureDsiToken — ADR-0116 D2/D3 bridge secret bootstrap and migration', () => {
	it('migrates legacy telegram.token -> dsitoken directly before telegram: with backup and never leaks secret', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		const secret = 'legacy-bridge-secret-1234567890abcdef';
		const before = `dsh:\n  authToken: keep\ntelegram:\n  token: ${secret}\n  bots: []\n`;
		writeFileSync(configPath, before, 'utf-8');
		const res = ensureDsiToken();
		expect(res.action).toBe('migrated');
		expect(res.token).toBe(secret);
		const after = readFileSync(configPath, 'utf-8');
		const doc = parse(after) as Record<string, unknown>;
		const keys = Object.keys(doc);
		expect(keys.indexOf('dsitoken')).toBe(keys.indexOf('telegram') - 1);
		expect(doc['dsitoken']).toBe(secret);
		expect((doc['telegram'] as Record<string, unknown>)['token']).toBeUndefined();
		const backups = readdirSync(join(home, '.dsi')).filter((f) => f.startsWith('settings.yaml.bak-'));
		expect(backups).toHaveLength(1);
		expect(readFileSync(join(home, '.dsi', backups[0]!), 'utf-8')).toBe(before);
		expect(log).toHaveBeenCalledTimes(1);
		const msg = String(log.mock.calls[0]![0]);
		expect(msg).toContain('migrated telegram.token -> dsitoken');
		expect(msg).not.toContain(secret);
	});

	it('mints a 48-hex dsitoken when empty or absent and never leaks it in logs', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'dsitoken: ""\ntelegram:\n  bots: []\n', 'utf-8');
		const res = ensureDsiToken();
		expect(res.action).toBe('minted');
		expect(res.token).toMatch(/^[0-9a-f]{48}$/);
		const doc = parse(readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
		expect(doc['dsitoken']).toBe(res.token);
		const msg = String(log.mock.calls[0]![0]);
		expect(msg).toContain('generated dsitoken');
		expect(msg).not.toContain(res.token);
	});

	it('is a no-op when dsitoken is already populated (zero backups, zero logs)', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		const raw = 'dsitoken: already-present-secret\ntelegram:\n  bots: []\n';
		writeFileSync(configPath, raw, 'utf-8');
		const res = ensureDsiToken();
		expect(res).toEqual({ action: 'kept', token: 'already-present-secret' });
		expect(readFileSync(configPath, 'utf-8')).toBe(raw);
		expect(readdirSync(join(home, '.dsi'))).toEqual(['settings.yaml']);
		expect(log).not.toHaveBeenCalled();
	});

	it('returns missing without creating the file when config does not exist', () => {
		const res = ensureDsiToken();
		expect(res).toEqual({ action: 'missing', token: '' });
		expect(existsSync(configPath)).toBe(false);
		expect(log).not.toHaveBeenCalled();
	});

	it('leaves unparseable YAML untouched', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'telegram: [unclosed\n', 'utf-8');
		const res = ensureDsiToken();
		expect(res).toEqual({ action: 'unparseable', token: '' });
		expect(readFileSync(configPath, 'utf-8')).toBe('telegram: [unclosed\n');
		expect(readdirSync(join(home, '.dsi'))).toEqual(['settings.yaml']);
	});
});


describe('setTlsBlock / readTlsBlock (ADR-0158 D4(b), Task 3.1-T)', () => {
	it('(AC20) preserves dsh.authToken and dsitoken, writes the three fields, and reads them back', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'dsh:\n  authToken: secret\ndsitoken: t\n');
		setTlsBlock({ hostname: 'h.dynu.net', username: 'dsi', password: 'p' });
		const doc = parse(readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
		expect((doc['dsh'] as { authToken: string }).authToken).toBe('secret');
		expect(doc['dsitoken']).toBe('t');
		expect(readTlsBlock()).toEqual({ hostname: 'h.dynu.net', username: 'dsi', password: 'p' });
	});

	it('(AC20) a missing file is created with the block, mode 0600', () => {
		setTlsBlock({ hostname: 'h.dynu.net', username: 'dsi', password: 'p' });
		expect(existsSync(configPath)).toBe(true);
		expect(statSync(configPath).mode & 0o777).toBe(0o600);
		expect(readTlsBlock()).toEqual({ hostname: 'h.dynu.net', username: 'dsi', password: 'p' });
	});

	it('(AC20) a file without tls → readTlsBlock() is null; a second setTlsBlock replaces only what changed', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'dsh:\n  authToken: secret\n');
		expect(readTlsBlock()).toBeNull();
		setTlsBlock({ hostname: 'h.dynu.net', username: 'dsi', password: 'p1' });
		setTlsBlock({ hostname: 'h.dynu.net', username: 'dsi', password: 'p2' });
		expect(readTlsBlock()).toEqual({ hostname: 'h.dynu.net', username: 'dsi', password: 'p2' });
		expect(parse(readFileSync(configPath, 'utf-8'))).toEqual({ dsh: { authToken: 'secret' }, tls: { hostname: 'h.dynu.net', username: 'dsi', password: 'p2' } });
	});

	it('(AC20) an existing file keeps its mode', () => {
		mkdirSync(join(home, '.dsi'), { recursive: true });
		writeFileSync(configPath, 'dsitoken: t\n');
		chmodSync(configPath, 0o644);
		setTlsBlock({ hostname: 'h.dynu.net', username: 'dsi', password: 'p' });
		expect(statSync(configPath).mode & 0o777).toBe(0o644);
	});
});
