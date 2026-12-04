/**
 * dsi-config unit tests — the ONE writer of ~/.dsi/settings.yaml, moved whole
 * out of bin/dsi.mjs (ADR-0019, The Thin Batch R4 lane B, wave 4). Before the
 * move `dsi dsh --token` had no direct test. Direct import: a tmp
 * DSI_CONFIG_PATH / DSI_TEMPLATE_PATH stand in for the home, and process.exit
 * / console are the GLOBAL objects, which vi.spyOn reaches in the natively
 * loaded lib (karpathy Layer 2.5). The real HOME is never written.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dsiConfigPath, ensureDsiConfig, isRecord, setDshAuthToken } from '../../bin/lib/dsi-config.mjs';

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

describe('ensureDsiConfig — the first-run seed (ENOENT 2026-11-04)', () => {
	it('clones the shipped template settings.yaml into a fresh home, before any child spawns', () => {
		const template = join(home, 'template', '.dsi');
		mkdirSync(template, { recursive: true });
		writeFileSync(join(template, 'settings.yaml'), 'home:\n  refreshMs: 9\n');
		process.env.DSI_TEMPLATE_PATH = template;
		ensureDsiConfig();
		expect(readFileSync(configPath, 'utf-8')).toBe('home:\n  refreshMs: 9\n');
		expect(log).toHaveBeenCalledWith(`dsi dsh: seeded first-run config at ${configPath}`);
	});

	it('degrades to an empty mapping when the template is absent — still a writable target', () => {
		process.env.DSI_TEMPLATE_PATH = join(home, 'no-such-template');
		ensureDsiConfig();
		expect(readFileSync(configPath, 'utf-8')).toBe('{}\n');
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
