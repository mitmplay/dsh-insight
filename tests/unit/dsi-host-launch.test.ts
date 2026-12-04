/**
 * host-launch unit tests — which dsh runs the host, moved whole out of
 * bin/dsi.mjs (ADR-0019, The Thin Batch R4 lane B, wave 2). Before the move
 * none of these six functions had a direct test (14 of the launcher's symbols
 * appeared nowhere under tests/). Direct import: the lib is natively loaded,
 * so the seams are the real ones — a tmp fs, process.env, and the GLOBAL
 * process.exit / console.log, which vi.spyOn reaches (karpathy Layer 2.5).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	applyDshPathSugar,
	applyDshVersionSugar,
	dshPackageCached,
	dshWebVersion,
	hostPortFromArgs,
	warnIfFirstRunDownload
} from '../../bin/lib/host-launch.mjs';

const ENV_KEYS = ['DSH_PATH', 'DSH_VERSION', 'DSH_WEB_CMD', 'DSH_WEB_VERSION', 'npm_config_cache'] as const;
const saved: Record<string, string | undefined> = {};
let sandbox: string;

class Exit extends Error {
	constructor(readonly code: number | string | null | undefined) { super(`exit ${code}`); }
}
const exit = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Exit(code); });
const log = vi.spyOn(console, 'log').mockImplementation(() => {});
const error = vi.spyOn(console, 'error').mockImplementation(() => {});

beforeEach(() => {
	for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
	sandbox = mkdtempSync(join(tmpdir(), 'dsi-host-launch-'));
	exit.mockClear(); log.mockClear(); error.mockClear();
});
afterEach(() => {
	for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
	rmSync(sandbox, { recursive: true, force: true });
});

describe('hostPortFromArgs — the port a forwarded --port names', () => {
	it('reads --port <n> and --port=<n>; the LAST occurrence wins; otherwise null', () => {
		expect(hostPortFromArgs(['--port', '3081'])).toBe(3081);
		expect(hostPortFromArgs(['--port=3081'])).toBe(3081);
		expect(hostPortFromArgs(['--port', '3081', '--port=3082', '--other'])).toBe(3082);
		expect(hostPortFromArgs([])).toBeNull();
		expect(hostPortFromArgs(['--port'])).toBeNull();
		expect(hostPortFromArgs(['--port', 'abc'])).toBeNull();
		expect(hostPortFromArgs(['--port='])).toBeNull();
	});
});

describe('dshWebVersion — the package.json pin', () => {
	it('reads dsh.webVersion from THIS package (derived packageRoot), an exact string', () => {
		const pin = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf-8')).dsh.webVersion;
		expect(dshWebVersion()).toBe(pin);
		expect(typeof dshWebVersion()).toBe('string');
		// the "latest" fallback arm needs a package without the key — the root is
		// derived from the module's own location by design (PRD S1), so that arm
		// stays covered by the source, not here.
	});
});

describe('applyDshVersionSugar — DSH_VERSION maps onto DSH_WEB_VERSION', () => {
	it('sets DSH_WEB_VERSION only when unset, and says so', () => {
		process.env.DSH_VERSION = '0.2.2-rc.1';
		applyDshVersionSugar();
		expect(process.env.DSH_WEB_VERSION).toBe('0.2.2-rc.1');
		expect(log).toHaveBeenCalledWith(expect.stringContaining('DSH_VERSION=0.2.2-rc.1'));
	});

	it('never clobbers an ambient DSH_WEB_VERSION, and yields to DSH_WEB_CMD', () => {
		process.env.DSH_VERSION = '0.2.2-rc.1';
		process.env.DSH_WEB_VERSION = '9.9.9';
		applyDshVersionSugar();
		expect(process.env.DSH_WEB_VERSION).toBe('9.9.9');
		delete process.env.DSH_WEB_VERSION;
		process.env.DSH_WEB_CMD = 'dsh';
		applyDshVersionSugar();
		expect(process.env.DSH_WEB_VERSION).toBeUndefined();
	});

	it('is a no-op without DSH_VERSION', () => {
		applyDshVersionSugar();
		expect(log).not.toHaveBeenCalled();
	});
});

describe('applyDshPathSugar — DSH_PATH runs the host from a source checkout', () => {
	it('synthesizes `pnpm --dir <root> dsh` for a checkout with package.json + node_modules', () => {
		mkdirSync(join(sandbox, 'node_modules'));
		writeFileSync(join(sandbox, 'package.json'), '{}');
		process.env.DSH_PATH = sandbox;
		applyDshPathSugar();
		expect(process.env.DSH_WEB_CMD).toBe(`pnpm --dir ${sandbox} dsh`);
		expect(log).toHaveBeenCalledWith(expect.stringContaining('runs from the SOURCE tree'));
	});

	it('fails LOUD (exit 66) on a path without package.json or without node_modules', () => {
		process.env.DSH_PATH = sandbox;
		expect(() => applyDshPathSugar()).toThrow(Exit);
		try { applyDshPathSugar(); } catch (e) { expect((e as Exit).code).toBe(66); }
		expect(error).toHaveBeenCalledWith(expect.stringContaining('has no package.json'));
		writeFileSync(join(sandbox, 'package.json'), '{}');
		try { applyDshPathSugar(); throw new Error('should have exited'); } catch (e) { expect((e as Exit).code).toBe(66); }
		expect(error).toHaveBeenCalledWith(expect.stringContaining('has no node_modules'));
	});

	it('yields to an explicit DSH_WEB_CMD and is a no-op without DSH_PATH', () => {
		process.env.DSH_WEB_CMD = 'dsh';
		process.env.DSH_PATH = sandbox;
		applyDshPathSugar();
		expect(process.env.DSH_WEB_CMD).toBe('dsh');
		delete process.env.DSH_PATH;
		applyDshPathSugar();
		expect(log).not.toHaveBeenCalled();
	});
});

describe('dshPackageCached / warnIfFirstRunDownload — the first-run heads-up', () => {
	it('a cache dir with the pinned dsh is cached; another version is not', () => {
		const cache = join(sandbox, 'npm');
		process.env.npm_config_cache = cache;
		expect(dshPackageCached('1.2.3')).toBe(true); // no _npx dir at all — skip the guess, stay quiet
		const pkg = join(cache, '_npx', 'abc123', 'node_modules', '@deepseek-ai', 'dsh');
		mkdirSync(pkg, { recursive: true });
		writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '1.2.3' }));
		expect(dshPackageCached('1.2.3')).toBe(true);
		expect(dshPackageCached('1.2.4')).toBe(false);
	});

	it('warns and returns true ONLY when the pin is not cached and no DSH_WEB_CMD owns the launch', () => {
		// an npx cache that EXISTS but lacks the pin — an absent cache dir is the
		// quiet "skip the guess" arm pinned above
		process.env.npm_config_cache = join(sandbox, 'npm');
		mkdirSync(join(sandbox, 'npm', '_npx'), { recursive: true });
		process.env.DSH_WEB_VERSION = '0.0.0-not-cached';
		expect(warnIfFirstRunDownload()).toBe(true);
		expect(log).toHaveBeenCalledWith(expect.stringContaining('fetching @deepseek-ai/dsh@0.0.0-not-cached'));
		process.env.DSH_WEB_CMD = 'dsh';
		log.mockClear();
		expect(warnIfFirstRunDownload()).toBe(false);
		expect(log).not.toHaveBeenCalled();
	});
});
