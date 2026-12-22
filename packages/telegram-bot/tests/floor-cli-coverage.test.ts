import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FloorEffects, OnPlan } from '@deepseek-insight/chat-bridge/floor-plan.ts';

const mocks = vi.hoisted(() => ({
	httpGet: vi.fn<(url: string, timeoutMs?: number) => Promise<{ status: number; text: string }>>(),
	execFileSync: vi.fn<(...args: unknown[]) => string>(),
	planMainImpl: null as ((...args: unknown[]) => Promise<number>) | null,
}));

vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:child_process')>();
	return {
		...actual,
		execFileSync: (...args: unknown[]) => mocks.execFileSync(...args),
	};
});

vi.mock('@deepseek-insight/chat-bridge/floor-plan.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@deepseek-insight/chat-bridge/floor-plan.ts')>();
	return {
		...actual,
		httpGet: (url: string, timeoutMs?: number) => mocks.httpGet(url, timeoutMs),
		main: (...args: Parameters<typeof actual.main>) =>
			mocks.planMainImpl ? mocks.planMainImpl(...args) : actual.main(...args),
	};
});

import { defaultEffects, settingsPathFor } from '../src/floor-cli.ts';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

const origArgv = [...process.argv];
const origExitCode = process.exitCode;

afterEach(() => {
	vi.restoreAllMocks();
	mocks.httpGet.mockReset();
	mocks.execFileSync.mockReset();
	mocks.planMainImpl = null;
	process.argv = [...origArgv];
	process.exitCode = origExitCode;
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('telegram floor-cli — settingsPathFor & defaultEffects defaults', () => {
	it('settingsPathFor returns DSI_CONFIG_PATH when set and the bare-boot ~/.dsi/settings.yaml when unset (ADR-0140 D1: per call, no module constant)', () => {
		expect(settingsPathFor({ DSI_CONFIG_PATH: '/tmp/custom-settings.yaml' })).toBe('/tmp/custom-settings.yaml');
		expect(settingsPathFor({})).toBe(join(homedir(), '.dsi', 'settings.yaml'));
		expect(settingsPathFor({ DSI_CONFIG_PATH: undefined })).toBe(join(homedir(), '.dsi', 'settings.yaml'));
	});

	it('defaultEffects() with default arguments binds process.env and safe read-only helpers', () => {
		const effects = defaultEffects();
		expect(effects.env).toBe(process.env);
		expect(typeof effects.now()).toBe('number');
		expect(effects.logPathFor(1, 'ops')).toBe(join(homedir(), '.dsi', 'logs', 'telegram-bot-1-ops.log'));
	});
});

describe('telegram floor-cli — production effects coverage', () => {
	it('probe returns status when parseStatusBody succeeds (using default index = 0)', async () => {
		const statusPayload = {
			ok: true,
			slot: 1,
			pid: 5151,
			upstream: 'http://127.0.0.1:5175',
			startedAt: '2026-12-09T10:00:00.000Z',
			allowCount: 2,
			bot: 'default',
		};
		mocks.httpGet.mockResolvedValueOnce({ status: 200, text: JSON.stringify(statusPayload) });
		const effects = defaultEffects({});
		const result = await effects.probe(1);
		expect(mocks.httpGet).toHaveBeenCalledWith('http://127.0.0.1:4190/', 1000);
		expect(result).toEqual({ kind: 'status', status: statusPayload });
	});

	it('probe returns foreign with collapsed whitespace when response is not a status body', async () => {
		const body = '<html>\n  <body>   Not   a\tbot   ' + 'x'.repeat(100) + '</body></html>';
		mocks.httpGet.mockResolvedValueOnce({ status: 502, text: body });
		const effects = defaultEffects({});
		const result = await effects.probe(1, 2);
		expect(mocks.httpGet).toHaveBeenCalledWith('http://127.0.0.1:4193/', 1000);
		expect(result).toEqual({
			kind: 'foreign',
			detail: `HTTP 502: ${body.slice(0, 80).replace(/\s+/g, ' ')}`,
		});
	});

	it('probe returns down when httpGet rejects', async () => {
		mocks.httpGet.mockRejectedValueOnce(new Error('ECONNREFUSED'));
		const effects = defaultEffects({});
		expect(await effects.probe(2, 1)).toEqual({ kind: 'down' });
	});

	it('spawnBot logs spawn errors and falls back to -1 when child.pid is undefined', () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const dir = makeTempDir('tg-floor-cov-');
		const logPath = join(dir, 'logs', 'telegram-bot-1-ops.log');
		const emitter = new EventEmitter();
		const unref = vi.fn();
		const fakeChild = Object.assign(emitter, { pid: undefined as number | undefined, unref });
		const fakeSpawn = vi.fn(() => fakeChild as unknown as ChildProcess) as unknown as typeof nodeSpawn;

		const effects = defaultEffects({ DSI_UI: 'http://127.0.0.1:5175' }, fakeSpawn);
		const plan: OnPlan = {
			slot: 1,
			port: 4192,
			upstream: 'http://127.0.0.1:5175',
			logPath,
			bot: 'ops',
			index: 1,
		};
		expect(effects.spawnBot(plan)).toBe(-1);
		expect(unref).toHaveBeenCalledTimes(1);
		expect(readFileSync(logPath, 'utf8')).toContain('(slot 1, bot ops, upstream http://127.0.0.1:5175)');

		emitter.emit('error', new Error('spawn ENOENT'));
		expect(errorSpy).toHaveBeenCalledWith('[floor] spawn failed: spawn ENOENT');
	});

	it('psCommand trims non-empty output, returns null on blank output, and returns null on throw', () => {
		const effects = defaultEffects({});

		mocks.execFileSync.mockReturnValueOnce('  node /repo/packages/telegram-bot/dist/index.js --bot ops  \n');
		expect(effects.psCommand(1234)).toBe('node /repo/packages/telegram-bot/dist/index.js --bot ops');
		expect(mocks.execFileSync).toHaveBeenCalledWith('ps', ['-o', 'command=', '-p', '1234'], { encoding: 'utf8' });

		mocks.execFileSync.mockReturnValueOnce('   \n');
		expect(effects.psCommand(1234)).toBeNull();

		mocks.execFileSync.mockImplementationOnce(() => {
			throw new Error('ps failed');
		});
		expect(effects.psCommand(1234)).toBeNull();
	});

	it('kill delegates to process.kill without signalling real processes', () => {
		const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
		const effects = defaultEffects({});
		effects.kill(999991, 'SIGTERM');
		effects.kill(999991, 'SIGKILL');
		expect(killSpy).toHaveBeenNthCalledWith(1, 999991, 'SIGTERM');
		expect(killSpy).toHaveBeenNthCalledWith(2, 999991, 'SIGKILL');
	});

	it('isAlive returns true on signal 0 success, true on EPERM, and false on ESRCH', () => {
		const killSpy = vi.spyOn(process, 'kill');
		const effects = defaultEffects({});

		killSpy.mockImplementationOnce(() => true);
		expect(effects.isAlive(4242)).toBe(true);
		expect(killSpy).toHaveBeenLastCalledWith(4242, 0);

		killSpy.mockImplementationOnce(() => {
			throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
		});
		expect(effects.isAlive(4242)).toBe(true);

		killSpy.mockImplementationOnce(() => {
			throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
		});
		expect(effects.isAlive(4242)).toBe(false);
	});

	it('sleep resolves after timeout and say delegates to console.log', async () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const effects = defaultEffects({});
		const before = effects.now();
		await effects.sleep(1);
		expect(effects.now()).toBeGreaterThanOrEqual(before);
		effects.say('hello telegram floor');
		expect(logSpy).toHaveBeenCalledWith('hello telegram floor');
	});
	it('defaultEffects writeSettingsFile writes atomically with backup and cleans up on error; notice delegates to console.error', () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const dir = makeTempDir('tg-write-');
		const file = join(dir, 'settings.yaml');
		writeFileSync(file, 'telegram:\n  bots: []\n', { mode: 0o600 });
		const effects = defaultEffects({ DSI_CONFIG_PATH: file });
		const { backup } = effects.writeSettingsFile('dsitoken: abc\ntelegram:\n  bots: []\n');
		expect(readFileSync(backup, 'utf8')).toBe('telegram:\n  bots: []\n');
		expect(effects.readSettingsFile()).toContain('dsitoken: abc');
		effects.notice?.('[telegram-bot] test notice');
		expect(errSpy).toHaveBeenCalledWith('[telegram-bot] test notice');

		// Denied write (target is a directory) cleans up backup and throws
		const locked = join(dir, 'locked');
		mkdirSync(locked);
		const denied = defaultEffects({ DSI_CONFIG_PATH: locked });
		expect(() => denied.writeSettingsFile('x')).toThrow();
	});
});

describe('telegram floor-cli — direct entrypoint (isMain)', () => {
	const floorCliPath = realpathSync(resolve(import.meta.dirname, '../src/floor-cli.ts'));

	it('does not invoke main when process.argv[1] is undefined or missing on disk', async () => {
		const invoked = vi.fn<(...args: unknown[]) => Promise<number>>(async () => 0);
		mocks.planMainImpl = invoked;

		process.argv = [process.execPath];
		vi.resetModules();
		await import('../src/floor-cli.ts');
		expect(invoked).not.toHaveBeenCalled();

		const missingDir = makeTempDir('tg-floor-missing-');
		process.argv = [process.execPath, join(missingDir, 'does-not-exist.ts')];
		vi.resetModules();
		await import('../src/floor-cli.ts');
		expect(invoked).not.toHaveBeenCalled();
	});

	it('invokes main(process.argv.slice(2)) and sets process.exitCode on resolve', async () => {
		const seen: { argv: string[]; effects: FloorEffects }[] = [];
		mocks.planMainImpl = async (...args: unknown[]) => {
			seen.push({ argv: args[0] as string[], effects: args[1] as FloorEffects });
			return 42;
		};
		process.argv = [process.execPath, floorCliPath, 'status', '--slot', '1'];
		vi.resetModules();
		await import('../src/floor-cli.ts');

		await vi.waitFor(() => {
			expect(process.exitCode).toBe(42);
		});
		expect(seen).toHaveLength(1);
		expect(seen[0]!.argv).toEqual(['status', '--slot', '1']);
		expect(seen[0]!.effects.env).toBe(process.env);
	});

	it('logs fatal Error message and sets process.exitCode = 1 when main rejects with an Error', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.planMainImpl = async () => {
			throw new Error('fatal telegram boom');
		};
		process.argv = [process.execPath, floorCliPath, 'status'];
		vi.resetModules();
		await import('../src/floor-cli.ts');

		await vi.waitFor(() => {
			expect(errorSpy).toHaveBeenCalledWith('[floor] fatal: fatal telegram boom');
		});
		expect(process.exitCode).toBe(1);
	});

	it('logs fatal stringified value and sets process.exitCode = 1 when main rejects with a non-Error', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.planMainImpl = async () => {
			throw 'plain-telegram-rejection';
		};
		process.argv = [process.execPath, floorCliPath, 'status'];
		vi.resetModules();
		await import('../src/floor-cli.ts');

		await vi.waitFor(() => {
			expect(errorSpy).toHaveBeenCalledWith('[floor] fatal: plain-telegram-rejection');
		});
		expect(process.exitCode).toBe(1);
	});
});
