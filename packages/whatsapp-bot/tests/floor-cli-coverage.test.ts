import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OnPlan, Probe } from '@deepseek-insight/chat-bridge/floor-plan.ts';

const mocks = vi.hoisted(() => ({
	httpGet: vi.fn<(url: string, timeoutMs?: number) => Promise<{ status: number; text: string }>>(),
	spawn: vi.fn<(...args: unknown[]) => ChildProcess>(),
	execFileSync: vi.fn<(...args: unknown[]) => string>(),
	planMainImpl: null as ((...args: unknown[]) => Promise<number>) | null,
	slotForThisFloorImpl: null as ((env: Record<string, string | undefined>, slotArg: number | null) => number) | null,
	upsertWhatsAppBotImpl: null as ((...args: unknown[]) => string) | null,
	removeWhatsAppBotImpl: null as ((...args: unknown[]) => string) | null,
	authHome: null as string | null,
}));

vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:child_process')>();
	return {
		...actual,
		spawn: (...args: unknown[]) => mocks.spawn(...args),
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
		slotForThisFloor: (env: Record<string, string | undefined>, slotArg: number | null) =>
			mocks.slotForThisFloorImpl ? mocks.slotForThisFloorImpl(env, slotArg) : actual.slotForThisFloor(env, slotArg),
	};
});

vi.mock('../src/auth.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/auth.ts')>();
	return {
		...actual,
		authDirFor: (k: number, name: string, env?: Record<string, string | undefined>) =>
			actual.authDirFor(k, name, env ?? (mocks.authHome ? { DSI_HOME_DIR: mocks.authHome } : undefined)), // the seam is the BASE dir (~): the deprecated alias spells it (ADR-0140 D2)
	};
});

vi.mock('../src/settings-edit.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/settings-edit.ts')>();
	return {
		...actual,
		upsertWhatsAppBot: (...args: Parameters<typeof actual.upsertWhatsAppBot>) =>
			mocks.upsertWhatsAppBotImpl ? mocks.upsertWhatsAppBotImpl(...args) : actual.upsertWhatsAppBot(...args),
		removeWhatsAppBot: (...args: Parameters<typeof actual.removeWhatsAppBot>) =>
			mocks.removeWhatsAppBotImpl ? mocks.removeWhatsAppBotImpl(...args) : actual.removeWhatsAppBot(...args),
	};
});

import {
	IDENTITY_NOTE,
	PAIR_WINDOW_ENV,
	PAIR_WINDOW_MS,
	STATUS_PORT_ENV,
	declaredBotsFromText,
	defaultEffects,
	logPathFor,
	pairOrUnpair,
	settingsPath,
	withFaceEffects,
	type FaceEffectsInput,
	type WhatsAppFaceEffects,
} from '../src/floor-cli.ts';

const UP = 'http://127.0.0.1:5175';
const FLAT = ['dsitoken: t', 'whatsapp:', '  agentPreset: bot-ops', '  allowJids:', '    - "1@s.whatsapp.net"', '  allowGroups: false', ''].join('\n');
const THREE = ['dsitoken: t', 'whatsapp:', '  bots:', '    - name: whatsapp', '      agentPreset: bot-ops', '      allowJids: ["1@s.whatsapp.net"]', '      allowGroups: false', '    - name: sales', '      agentPreset: bot-coder', '      allowJids: ["628123456789"]', '      allowGroups: false', '    - name: ops', '      allowJids: []', '      allowGroups: false', ''].join('\n');
const EMPTY_BOTS = ['dsitoken: t', 'whatsapp:', '  bots: []', ''].join('\n');
const WA_CMD = (bot: string): string => `node /x/packages/whatsapp-bot/dist/index.js --bot ${bot}`;

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeFakeChild(pid?: number): { emitter: EventEmitter; unref: ReturnType<typeof vi.fn>; child: ChildProcess } {
	const emitter = new EventEmitter();
	const unref = vi.fn();
	const child = Object.assign(emitter, { pid, unref }) as unknown as ChildProcess;
	return { emitter, unref, child };
}

function makeEffects(init: {
	settings?: string;
	env?: Record<string, string | undefined>;
	unpaired?: string[];
	answers?: Record<number, Probe>;
	commands?: Record<number, string | null>;
	spawnPairPid?: number;
	logoutExit?: number;
	writeThrows?: boolean;
	folders?: string[];
} = {}) {
	const said: string[] = [];
	const attached: Array<{ slot: number; bot: string; upstream: string }> = [];
	const moved: string[] = [];
	let text = init.settings ?? THREE;
	let nowMs = Date.parse('2026-12-09T10:00:00.000Z');
	const unpaired = new Set(init.unpaired ?? []);
	const folders = new Set(init.folders ?? []);
	const answers: Record<number, Probe> = { ...init.answers };
	const commands: Record<number, string | null> = { ...init.commands };

	const e: WhatsAppFaceEffects = {
		env: init.env ?? { DSI_UI: UP },
		probe: async (slot, index = 0) => answers[4150 + 100 * (slot - 1) + index] ?? { kind: 'down' },
		spawnBot: (plan) => 100 + plan.port,
		spawnPair: () => init.spawnPairPid ?? 4242,
		spawnAttached: async (plan) => {
			attached.push(plan);
			return init.logoutExit ?? 0;
		},
		psCommand: (pid) => commands[pid] ?? null,
		kill: () => {},
		isAlive: () => false,
		sleep: async (ms) => {
			nowMs += ms;
		},
		now: () => nowMs,
		logPathFor,
		readSettingsFile: () => text,
		writeSettingsFile: (next) => {
			if (init.writeThrows) throw new Error('EACCES');
			text = next;
			return { backup: '/tmp/settings.yaml.bak-1' };
		},
		pairingFor: (_slot, bot) => (unpaired.has(bot) ? 'unpaired' : 'paired'),
		folderExists: (dir) => folders.has(dir),
		findMovedAside: (dir) => [...folders].find((f) => f.startsWith(dir + '.logged-out-')) ?? null,
		moveAsideDir: (dir) => {
			moved.push(dir);
			return dir + '.logged-out-x';
		},
		identityNote: IDENTITY_NOTE,
		waitForPairQr: async () => true,
		openBrowser: () => ({ opened: true }),
		say: (line) => said.push(line),
	};
	return { e, said, attached, moved, folders, answers, commands, unpaired };
}

const origArgv = [...process.argv];
const origExitCode = process.exitCode;

afterEach(() => {
	vi.restoreAllMocks();
	mocks.httpGet.mockReset();
	mocks.spawn.mockReset();
	mocks.execFileSync.mockReset();
	mocks.planMainImpl = null;
	mocks.slotForThisFloorImpl = null;
	mocks.upsertWhatsAppBotImpl = null;
	mocks.removeWhatsAppBotImpl = null;
	mocks.authHome = null;
	process.argv = [...origArgv];
	process.exitCode = origExitCode;
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('whatsapp floor-cli — settingsPath, declaredBotsFromText, withFaceEffects', () => {
	it('settingsPath honours DSI_CONFIG_PATH and falls back to the bare-boot ~/.dsi (ADR-0140 D1: resolved per call, no module constant)', () => {
		expect(settingsPath({ DSI_CONFIG_PATH: '/tmp/wa-settings.yaml' })).toBe('/tmp/wa-settings.yaml');
		expect(settingsPath({})).toBe(join(homedir(), '.dsi', 'settings.yaml'));
	});

	it('declaredBotsFromText handles empty / comment-only YAML where YAML.parse returns null', () => {
		expect(declaredBotsFromText('')).toEqual([]);
		expect(declaredBotsFromText('# empty file\n')).toEqual([]);
	});

	it('withFaceEffects fills default pairingFor when omitted and preserves explicit pairingFor when provided', () => {
		const home = makeTempDir('wa-withface-home-');
		mocks.authHome = home;
		const bare: FaceEffectsInput = {
			env: { DSI_UI: UP },
			probe: async () => ({ kind: 'down' }),
			spawnBot: () => 1,
			psCommand: () => null,
			kill: () => {},
			isAlive: () => false,
			sleep: async () => {},
			now: () => 0,
			logPathFor,
			say: () => {},
		};
		const filled = withFaceEffects(bare);
		expect(filled.pairingFor(1, 'whatsapp')).toBe('unpaired');

		const customPairing = vi.fn(() => 'paired' as const);
		const preserved = withFaceEffects({ ...bare, pairingFor: customPairing });
		expect(preserved.pairingFor(1, 'whatsapp')).toBe('paired');
		expect(customPairing).toHaveBeenCalledWith(1, 'whatsapp');
	});
});

describe('whatsapp floor-cli — defaultEffects production seams', () => {
	it('defaultEffects() defaults env to process.env and exposes identityNote and now()', () => {
		const effects = defaultEffects();
		expect(effects.env).toBe(process.env);
		expect(effects.identityNote).toBe(IDENTITY_NOTE);
		expect(typeof effects.now()).toBe('number');
	});

	it('probe handles valid status (with default index = 0), foreign response, and network rejection', async () => {
		const effects = defaultEffects({});
		const payload = {
			ok: true,
			slot: 1,
			pid: 777,
			upstream: UP,
			startedAt: '2026-12-09T10:00:00.000Z',
			allowCount: 1,
			bot: 'whatsapp',
		};
		mocks.httpGet.mockResolvedValueOnce({ status: 200, text: JSON.stringify(payload) });
		expect(await effects.probe(1)).toEqual({ kind: 'status', status: payload });
		expect(mocks.httpGet).toHaveBeenCalledWith('http://127.0.0.1:4150/', 1000);

		const foreignText = '<h1>\n  Foreign   Service\t' + 'z'.repeat(100) + '</h1>';
		mocks.httpGet.mockResolvedValueOnce({ status: 503, text: foreignText });
		expect(await effects.probe(1, 2)).toEqual({
			kind: 'foreign',
			detail: `HTTP 503: ${foreignText.slice(0, 80).replace(/\s+/g, ' ')}`,
		});
		expect(mocks.httpGet).toHaveBeenCalledWith('http://127.0.0.1:4152/', 1000);

		mocks.httpGet.mockRejectedValueOnce(new Error('ECONNREFUSED'));
		expect(await effects.probe(2, 0)).toEqual({ kind: 'down' });
	});

	it('spawnBot and spawnPair log child error events and return -1 when child.pid is undefined', () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const dir = makeTempDir('wa-spawn-cov-');
		const logPath = join(dir, 'logs', 'whatsapp-bot-1-sales.log');
		const { emitter, unref, child } = makeFakeChild(undefined);
		mocks.spawn.mockReturnValueOnce(child);

		const effects = defaultEffects({ DSI_UI: UP } as NodeJS.ProcessEnv);
		const plan: OnPlan = { slot: 1, port: 4151, upstream: UP, logPath, bot: 'sales', index: 1 };
		expect(effects.spawnBot(plan)).toBe(-1);
		expect(unref).toHaveBeenCalledTimes(1);
		emitter.emit('error', new Error('EACCES spawn'));
		expect(errorSpy).toHaveBeenCalledWith('[floor] spawn failed: EACCES spawn');

		const second = makeFakeChild(9191);
		mocks.spawn.mockReturnValueOnce(second.child);
		expect(effects.spawnPair(plan)).toBe(9191);
		const pairOpts = mocks.spawn.mock.calls[1]![2] as { env: Record<string, string> };
		expect(pairOpts.env[PAIR_WINDOW_ENV]).toBe(String(PAIR_WINDOW_MS));
		expect(pairOpts.env[STATUS_PORT_ENV]).toBe('4151');
		expect(readFileSync(logPath, 'utf8')).toContain('--- floor pair ');
	});

	it('spawnAttached resolves with exit code, defaults null exit code to 1, and resolves 1 on error', async () => {
		const effects = defaultEffects({ DSI_UI: UP } as NodeJS.ProcessEnv);

		const c0 = makeFakeChild(1001);
		mocks.spawn.mockReturnValueOnce(c0.child);
		const p0 = effects.spawnAttached({ slot: 1, bot: 'sales', upstream: UP });
		c0.emitter.emit('exit', 0);
		expect(await p0).toBe(0);
		const [cmd, args, opts] = mocks.spawn.mock.calls[0]! as [string, string[], { stdio: string; env: Record<string, string> }];
		expect(cmd).toBe(process.execPath);
		expect(args[0]).toMatch(/whatsapp-bot[/\\]dist[/\\]index\.js$/);
		expect(args.slice(1)).toEqual(['--bot', 'sales', '--logout']);
		expect(opts.stdio).toBe('inherit');
		expect(opts.env['DSI_URL']).toBe(UP);
		expect(opts.env['DSI_SLOT']).toBe('1');

		const cNull = makeFakeChild(1002);
		mocks.spawn.mockReturnValueOnce(cNull.child);
		const pNull = effects.spawnAttached({ slot: 1, bot: 'sales', upstream: UP });
		cNull.emitter.emit('exit', null);
		expect(await pNull).toBe(1);

		const cErr = makeFakeChild(1003);
		mocks.spawn.mockReturnValueOnce(cErr.child);
		const pErr = effects.spawnAttached({ slot: 1, bot: 'sales', upstream: UP });
		cErr.emitter.emit('error', new Error('ENOENT'));
		expect(await pErr).toBe(1);
	});

	it('psCommand trims non-empty output, returns null on whitespace-only output, and returns null on throw', () => {
		const effects = defaultEffects({});

		mocks.execFileSync.mockReturnValueOnce(`  ${WA_CMD('sales')}  \n`);
		expect(effects.psCommand(777)).toBe(WA_CMD('sales'));
		expect(mocks.execFileSync).toHaveBeenCalledWith('ps', ['-o', 'command=', '-p', '777'], { encoding: 'utf8' });

		mocks.execFileSync.mockReturnValueOnce('   \t\n');
		expect(effects.psCommand(777)).toBeNull();

		mocks.execFileSync.mockImplementationOnce(() => {
			throw new Error('ps failed');
		});
		expect(effects.psCommand(777)).toBeNull();
	});

	it('kill and isAlive delegate to process.kill cleanly without signalling real processes', () => {
		const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
		const effects = defaultEffects({});

		effects.kill(888881, 'SIGTERM');
		effects.kill(888881, 'SIGKILL');
		expect(killSpy).toHaveBeenNthCalledWith(1, 888881, 'SIGTERM');
		expect(killSpy).toHaveBeenNthCalledWith(2, 888881, 'SIGKILL');

		killSpy.mockImplementationOnce(() => true);
		expect(effects.isAlive(888881)).toBe(true);

		killSpy.mockImplementationOnce(() => {
			throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
		});
		expect(effects.isAlive(888881)).toBe(true);

		killSpy.mockImplementationOnce(() => {
			throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
		});
		expect(effects.isAlive(888881)).toBe(false);
	});

	it('sleep resolves, now returns epoch ms, and say logs via console.log', async () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const effects = defaultEffects({});
		const t0 = effects.now();
		await effects.sleep(1);
		expect(effects.now()).toBeGreaterThanOrEqual(t0);
		effects.say('hello whatsapp floor');
		expect(logSpy).toHaveBeenCalledWith('hello whatsapp floor');
	});

	it('writeSettingsFile removes the backup file and rethrows when temp-file write fails after backup succeeds', () => {
		const dir = makeTempDir('wa-write-rollback-');
		const target = join(dir, 'settings.yaml');
		writeFileSync(target, 'original: true\n', 'utf8');
		// Pre-create the temp path as a directory so copyFileSync succeeds but writeFileSync throws EISDIR
		mkdirSync(`${target}.tmp-${process.pid}`);

		const effects = defaultEffects({ DSI_CONFIG_PATH: target } as NodeJS.ProcessEnv);
		expect(() => effects.writeSettingsFile('updated: true\n')).toThrow();
		expect(readFileSync(target, 'utf8')).toBe('original: true\n');
		expect(readdirSync(dir).filter((f) => f.includes('.bak-'))).toEqual([]);
	});

	it('pairingFor, folderExists, findMovedAside (catch), and moveAsideDir work against temp directories', () => {
		const home = makeTempDir('wa-fs-home-');
		mocks.authHome = home;
		const effects = defaultEffects({});

		// pairingFor: unpaired when creds.json absent, paired when creds.json has me.id + signedIdentityKey
		expect(effects.pairingFor(1, 'whatsapp')).toBe('unpaired');
		const authDir = join(home, '.dsi', 'whatsapp-auth-1');
		mkdirSync(authDir, { recursive: true });
		writeFileSync(
			join(authDir, 'creds.json'),
			JSON.stringify({ me: { id: '628123456:1@s.whatsapp.net' }, signedIdentityKey: { private: 'a', public: 'b' } }),
			'utf8'
		);
		expect(effects.pairingFor(1, 'whatsapp')).toBe('paired');

		// folderExists
		expect(effects.folderExists(authDir)).toBe(true);
		expect(effects.folderExists(join(home, 'nonexistent'))).toBe(false);

		// findMovedAside when parent dir does not exist → catch returns null
		expect(effects.findMovedAside(join(home, 'missing-parent', 'whatsapp-auth-1-sales'))).toBeNull();

		// moveAsideDir renames a real folder in temp dir
		const salesDir = join(home, 'whatsapp-auth-1-sales');
		mkdirSync(salesDir);
		const movedTo = effects.moveAsideDir(salesDir);
		expect(movedTo).toMatch(/whatsapp-auth-1-sales\.logged-out-/);
		expect(existsSync(salesDir)).toBe(false);
		expect(existsSync(movedTo)).toBe(true);
	});
});

describe('whatsapp floor-cli — pairOrUnpair edge branches', () => {
	it('pair / unpair without --bot on empty settings prints declared: (none)', async () => {
		const w = makeEffects({ settings: EMPTY_BOTS });
		expect(await pairOrUnpair(w.e, { verb: 'pair', slot: 1, bot: null })).toBe(1);
		expect(w.said[0]).toBe('not pairing: --bot <name> is required — which bot? declared: (none)');
	});

	it('pairOrUnpair formats non-Error throw from slotForThisFloor via String(err)', async () => {
		mocks.slotForThisFloorImpl = () => {
			throw 'non-error-floor-failure';
		};
		const w = makeEffects();
		expect(await pairOrUnpair(w.e, { verb: 'pair', slot: null, bot: 'sales' })).toBe(1);
		expect(w.said).toEqual(['not pairing: which floor? non-error-floor-failure']);
	});

	it('pair catches both Error and non-Error throws from upsertWhatsAppBot', async () => {
		const w1 = makeEffects({ unpaired: ['BAD_NAME'] });
		expect(await pairOrUnpair(w1.e, { verb: 'pair', slot: 1, bot: 'BAD_NAME' })).toBe(1);
		expect(w1.said[0]).toMatch(/^not pairing: bot name must match/);

		mocks.upsertWhatsAppBotImpl = () => {
			throw 'raw-upsert-error';
		};
		const w2 = makeEffects({ unpaired: ['newbot'] });
		expect(await pairOrUnpair(w2.e, { verb: 'pair', slot: 1, bot: 'newbot' })).toBe(1);
		expect(w2.said).toEqual(['not pairing: raw-upsert-error']);
	});

	it('pair forwards non-spawn startBot refusal lines and returns 1 when port is held by foreign process', async () => {
		const w = makeEffects({
			settings: FLAT,
			unpaired: ['sales'],
			answers: { 4151: { kind: 'foreign', detail: 'HTTP 200: foreign' } },
		});
		expect(await pairOrUnpair(w.e, { verb: 'pair', slot: 1, bot: 'sales' })).toBe(1);
		expect(w.said).toHaveLength(1);
		expect(w.said[0]).toMatch(/^not starting: http:\/\/127\.0\.0\.1:4151\/ is held by something that is not the bot/);
	});

	it('pair exits 1 with diagnostics when status port never answers (ADR-0116 D7), and falls back to pid -1 when already running lacks digits', async () => {
		// Branch 1: spawnPair returns -1 and status port never answers → startBot times out (exit 1), NO scan-the-QR lie
		const w1 = makeEffects({ settings: FLAT, unpaired: ['sales'], spawnPairPid: -1 });
		expect(await pairOrUnpair(w1.e, { verb: 'pair', slot: 1, bot: 'sales' })).toBe(1);
		expect(w1.said.join('\n')).not.toContain('scan the QR');
		expect(w1.said.some((l) => l.includes('did not answer within 5 s'))).toBe(true);

		// Branch 2: newly added bot is already running with negative pid (spawnPair never called so pid === null)
		// → startBot exits 0, /pid (\d+)/ misses AND pid is null → falls back to -1
		const w2 = makeEffects({
			settings: FLAT,
			unpaired: ['sales'],
			answers: {
				4151: {
					kind: 'status',
					status: { ok: true, slot: 1, pid: -5, upstream: UP, startedAt: '2026-12-09T10:00:00.000Z', allowCount: 1, bot: 'sales' },
				},
			},
			commands: { [-5]: WA_CMD('sales') },
		});
		expect(await pairOrUnpair(w2.e, { verb: 'pair', slot: 1, bot: 'sales' })).toBe(0);
		expect(w2.said[0]).toContain('pairing (slot 1, bot sales, pid -1,');
	});

	it('unpair on empty settings names declared: (none)', async () => {
		const w = makeEffects({ settings: EMPTY_BOTS });
		expect(await pairOrUnpair(w.e, { verb: 'unpair', slot: 1, bot: 'ghost' })).toBe(1);
		expect(w.said).toEqual(['no bot named ghost — declared: (none)']);
	});

	it('unpair without DSI_UI passes empty upstream and reports non-zero/non-2 logout exit code', async () => {
		const home = makeTempDir('wa-unpair-home-');
		mocks.authHome = home;
		const w = makeEffects({ env: {}, logoutExit: 5 });
		expect(await pairOrUnpair(w.e, { verb: 'unpair', slot: 1, bot: 'ops' })).toBe(0);
		expect(w.attached).toEqual([{ slot: 1, bot: 'ops', upstream: '' }]);
		expect(w.said).toContain('logout ended with exit 5 — remove the device in WhatsApp → Linked devices by hand');
	});

	it('unpair catches Error (flat refusal) and non-Error throws from removeWhatsAppBot', async () => {
		const home = makeTempDir('wa-unpair-flat-');
		mocks.authHome = home;
		const w1 = makeEffects({ settings: FLAT });
		expect(await pairOrUnpair(w1.e, { verb: 'unpair', slot: 1, bot: 'whatsapp' })).toBe(1);
		expect(w1.said.at(-1)).toBe("not unpairing: unpair the section's only bot by removing the whatsapp: block by hand");

		mocks.removeWhatsAppBotImpl = () => {
			throw 'raw-remove-error';
		};
		const w2 = makeEffects({ settings: THREE });
		expect(await pairOrUnpair(w2.e, { verb: 'unpair', slot: 1, bot: 'ops' })).toBe(1);
		expect(w2.said.at(-1)).toBe('not unpairing: raw-remove-error');
	});

	it('unpair handles writeSettingsFile failure both when credentials were moved aside and when none existed', async () => {
		const home = makeTempDir('wa-unpair-writefail-');
		mocks.authHome = home;
		const salesDir = join(home, '.dsi', 'whatsapp-auth-1-sales');

		// Case 1: folder existed and was moved aside → message names moved path
		const wMoved = makeEffects({ settings: THREE, writeThrows: true, folders: [salesDir] });
		expect(await pairOrUnpair(wMoved.e, { verb: 'unpair', slot: 1, bot: 'sales' })).toBe(1);
		expect(wMoved.said.at(-1)).toBe(
			`not unpairing: this session cannot write ${join(homedir(), '.dsi', 'settings.yaml')} — run from a session with full file access; the credentials are at ${salesDir}.logged-out-x`
		);

		// Case 2: no folder existed → moved is null, message falls back to dir
		const opsDir = join(home, '.dsi', 'whatsapp-auth-1-ops');
		const wNone = makeEffects({ settings: THREE, writeThrows: true });
		expect(await pairOrUnpair(wNone.e, { verb: 'unpair', slot: 1, bot: 'ops' })).toBe(1);
		expect(wNone.said.at(-1)).toBe(
			`not unpairing: this session cannot write ${join(homedir(), '.dsi', 'settings.yaml')} — run from a session with full file access; the credentials are at ${opsDir}`
		);
	});

	it('unpair reports missing .logged-out- copy when folder disappeared during logout and findMovedAside returns null', async () => {
		const home = makeTempDir('wa-unpair-vanished-');
		mocks.authHome = home;
		const salesDir = join(home, '.dsi', 'whatsapp-auth-1-sales');
		const w = makeEffects({ settings: THREE, folders: [salesDir] });
		w.e.spawnAttached = async () => {
			w.folders.clear();
			return 0;
		};
		expect(await pairOrUnpair(w.e, { verb: 'unpair', slot: 1, bot: 'sales' })).toBe(0);
		expect(w.said.at(-1)).toBe(
			`unpaired (slot 1, bot sales) — credentials moved to ${salesDir} (moved aside by the logout; its .logged-out- copy was not found)`
		);
	});
});

describe('whatsapp floor-cli — direct entrypoint (isMain)', () => {
	const floorCliPath = realpathSync(resolve(import.meta.dirname, '../src/floor-cli.ts'));

	it('does not invoke main when process.argv[1] is undefined or nonexistent', async () => {
		const invoked = vi.fn<(...args: unknown[]) => Promise<number>>(async () => 0);
		mocks.planMainImpl = invoked;

		process.argv = [process.execPath];
		vi.resetModules();
		await import('../src/floor-cli.ts');
		expect(invoked).not.toHaveBeenCalled();

		const missingDir = makeTempDir('wa-floor-missing-');
		process.argv = [process.execPath, join(missingDir, 'nope.ts')];
		vi.resetModules();
		await import('../src/floor-cli.ts');
		expect(invoked).not.toHaveBeenCalled();
	});

	it('invokes main(process.argv.slice(2)) and sets process.exitCode on resolve', async () => {
		const seen: string[][] = [];
		mocks.planMainImpl = async (...args: unknown[]) => {
			seen.push(args[0] as string[]);
			return 7;
		};
		process.argv = [process.execPath, floorCliPath, 'status', '--slot', '1'];
		vi.resetModules();
		await import('../src/floor-cli.ts');

		await vi.waitFor(() => {
			expect(process.exitCode).toBe(7);
		});
		expect(seen).toEqual([['status', '--slot', '1']]);
	});

	it('logs fatal Error message and sets process.exitCode = 1 when main rejects with an Error', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.planMainImpl = async () => {
			throw new Error('fatal whatsapp boom');
		};
		process.argv = [process.execPath, floorCliPath, 'status'];
		vi.resetModules();
		await import('../src/floor-cli.ts');

		await vi.waitFor(() => {
			expect(errorSpy).toHaveBeenCalledWith('[floor] fatal: fatal whatsapp boom');
		});
		expect(process.exitCode).toBe(1);
	});

	it('logs fatal stringified value and sets process.exitCode = 1 when main rejects with a non-Error', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.planMainImpl = async () => {
			throw 'plain-whatsapp-rejection';
		};
		process.argv = [process.execPath, floorCliPath, 'status'];
		vi.resetModules();
		await import('../src/floor-cli.ts');

		await vi.waitFor(() => {
			expect(errorSpy).toHaveBeenCalledWith('[floor] fatal: plain-whatsapp-rejection');
		});
		expect(process.exitCode).toBe(1);
	});
});
