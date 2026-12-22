import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OnPlan } from '@deepseek-insight/chat-bridge/floor-plan.ts';

import { defaultEffects, main, settingsPathFor, TELEGRAM_FACE, USAGE } from '../src/floor-cli.ts';

// what stays here pins the Telegram FACE: the production effects in floor-cli.ts and the
// face-neutral probe they delegate to (chat-bridge/src/floor-plan.ts).
const FACE_SRC = ['../src/floor-cli.ts', '../../chat-bridge/src/floor-plan.ts'].map((f) => readFileSync(join(import.meta.dirname, f), 'utf8'));

describe('floor-cli — the Telegram face (ADR-0093 D2/D4 as amended by 0.1.1)', () => {
	it('source gate — floor-cli.ts spawns the COMPILED entry without a loader', () => {
		const src = FACE_SRC[0]!;
		expect(src).not.toMatch(/--import/);
		expect(src).not.toMatch(/\btsx\b/);
		// ADR-0100 D2 as amended: --bot <name> is ALWAYS appended after the entry — no bare-named bot (BC-7′)
		expect(src).toMatch(/spawn\(\s*process\.execPath,\s*\[join\(PKG_ROOT, 'dist', 'index\.js'\), '--bot', plan\.bot\]/);
	});

	it('the USAGE line names the checkout spelling and the face the CLI belongs to', () => {
		// ADR-0100 D2 as amended: --bot is required; ADR-0132 D1: probe; ADR-0133 Amendment 2 (D14): cadence — the model's hand
		expect(USAGE).toBe('usage: pnpm --dir packages/telegram-bot floor <status|probe|on|off|cadence> --bot <name> [--slot k]\nfloor cadence --bot <name> --chat <id> --every <Nm|Nh|off> [--task <text>]\nfloor ctx --bot <name> --chat <id> [--slot k]');
	});

	it('the production probe never uses fetch() — the WHATWG blocklist would blind slot 1', () => {
		const src = FACE_SRC.join('\n')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, ''); // comments may NAME fetch(); only calls count
		expect(src).not.toMatch(/\bfetch\(/);
		expect(src).toMatch(/from 'node:http'/);
	});
});

// ADR-0100 D2 as amended (BC-7′): one process per bot. EVERY bot is spawned with `--bot <name>`, answers on ITS port of
// the band, and logs to ITS file — a bot called default included.
describe('floor-cli — spawn with --bot, per-bot port and log (ADR-0100 D2)', () => {
	type Spawned = { file: string; args: string[]; env: Record<string, string | undefined> };

	const OPS_YAML = 'dsitoken: t\ntelegram:\n  bots:\n    - name: default\n      botToken: a\n      allowUserIds: [1]\n    - name: ops\n      botToken: b\n      allowUserIds: [2]\n';

	// The production effects with the spawn seam captured, logging into a tmp dir: records argv + env.
	function capture(plan: OnPlan): { spawned: Spawned | null; logsDir: string } {
		const logsDir = join(mkdtempSync(join(tmpdir(), 'tg-floor-')), 'logs');
		let spawned: Spawned | null = null;
		const fakeSpawn = ((file: string, args: string[], opts: { env: Record<string, string | undefined> }) => {
			spawned = { file, args, env: opts.env };
			return { pid: 4242, on: () => {}, unref: () => {} };
		}) as unknown as typeof nodeSpawn;
		const effects = defaultEffects({ DSI_UI: 'http://127.0.0.1:5175' }, fakeSpawn);
		effects.logPathFor = (slot, bot = 'default') => join(logsDir, `telegram-bot-${slot}-${bot}.log`);
		effects.spawnBot({ ...plan, logPath: effects.logPathFor(plan.slot, plan.bot) });
		return { spawned, logsDir };
	}

	it('spawnBot for ops (slot 1, index 1): argv is the entry + --bot ops, DSI_TELEGRAM_PORT=4192, the log names the bot', () => {
		const { spawned, logsDir } = capture({ slot: 1, port: 4192, upstream: 'http://127.0.0.1:5175', logPath: '', bot: 'ops', index: 1 });
		expect(spawned!.args[0]).toMatch(/telegram-bot[/\\]dist[/\\]index\.js$/);
		expect(spawned!.args.slice(1)).toEqual(['--bot', 'ops']);
		expect(spawned!.file).toBe(process.execPath);
		expect(spawned!.env['DSI_TELEGRAM_PORT']).toBe('4192');
		expect(spawned!.env['DSI_URL']).toBe('http://127.0.0.1:5175');
		expect(readdirSync(logsDir)).toEqual(['telegram-bot-1-ops.log']);
		expect(readFileSync(join(logsDir, 'telegram-bot-1-ops.log'), 'utf8')).toMatch(/\(slot 1, bot ops, upstream http:\/\/127\.0\.0\.1:5175\)/);
	});

	it('spawnBot for --bot default (slot 1, index 0): argv is the entry + --bot default, DSI_TELEGRAM_PORT=4190, the log is telegram-bot-1-default.log (BC-7′: default is an ordinary name)', () => {
		const { spawned, logsDir } = capture({ slot: 1, port: 4190, upstream: 'http://127.0.0.1:5175', logPath: '', bot: 'default', index: 0 });
		expect(spawned!.args[0]).toMatch(/telegram-bot[/\\]dist[/\\]index\.js$/);
		expect(spawned!.args.slice(1)).toEqual(['--bot', 'default']);
		expect(spawned!.env['DSI_TELEGRAM_PORT']).toBe('4190');
		expect(readdirSync(logsDir)).toEqual(['telegram-bot-1-default.log']);
		expect(readFileSync(join(logsDir, 'telegram-bot-1-default.log'), 'utf8')).toMatch(/\(slot 1, bot default, upstream http:\/\/127\.0\.0\.1:5175\)/);
		const e = defaultEffects({});
		expect(e.logPathFor(1, 'default')).toBe(join(homedir(), '.dsi', 'logs', 'telegram-bot-1-default.log'));
		expect(e.logPathFor(2, 'ops')).toBe(join(homedir(), '.dsi', 'logs', 'telegram-bot-2-ops.log'));
	});

	it('the face declares every bots[] entry in order (botsFor), from the file the env names; a malformed list AND a flat block die loud here', () => {
		const settingsPath = join(mkdtempSync(join(tmpdir(), 'tg-face-')), 'settings.yaml');
		writeFileSync(settingsPath, OPS_YAML);
		// ADR-0132 D1 (1.5): every declared bot carries its blueprint preset — the settings agentPreset, else the sealed default (ADR-0108 D2).
		expect(TELEGRAM_FACE.botsFor!({ DSI_CONFIG_PATH: settingsPath }, 1)).toEqual([{ name: 'default', index: 0, preset: 'bot-std' }, { name: 'ops', index: 1, preset: 'bot-std' }]);
		const presetPath = join(mkdtempSync(join(tmpdir(), 'tg-face-')), 'settings.yaml');
		writeFileSync(presetPath, OPS_YAML.replace('- name: ops\n', '- name: ops\n      agentPreset: bot-ops\n'));
		expect(TELEGRAM_FACE.botsFor!({ DSI_CONFIG_PATH: presetPath }, 1)[1]).toEqual({ name: 'ops', index: 1, preset: 'bot-ops' });
		const flat = join(mkdtempSync(join(tmpdir(), 'tg-face-')), 'settings.yaml');
		writeFileSync(flat, 'telegram:\n  botToken: a\n  allowUserIds: [1]\n  token: t\n');
		expect(() => TELEGRAM_FACE.botsFor!({ DSI_CONFIG_PATH: flat }, 1)).toThrow(/has no bots list — wrap the block in bots:/); // no flat alias (ADR-0100 D1 as amended)
		writeFileSync(settingsPath, OPS_YAML.replace('name: ops', 'name: default').replace('botToken: b', 'botToken: c'));
		expect(() => TELEGRAM_FACE.botsFor!({ DSI_CONFIG_PATH: settingsPath }, 1)).toThrow(/duplicate bot name "default"/);
		expect(TELEGRAM_FACE.portForSlot(1, 1)).toBe(4192);
		expect(TELEGRAM_FACE.statusUrlFor(1, 1)).toBe('http://127.0.0.1:4192/');
	});

	it('floor on --bot ops end to end through the real face: one spawn carrying bot ops, waiting on 4192 only', async () => {
		const settingsPath = join(mkdtempSync(join(tmpdir(), 'tg-face-')), 'settings.yaml');
		writeFileSync(settingsPath, OPS_YAML);
		const asked: string[] = [];
		const plans: OnPlan[] = [];
		const said: string[] = [];
		const e = defaultEffects({ DSI_UI: 'http://127.0.0.1:5175', DSI_CONFIG_PATH: settingsPath });
		e.probe = async (slot, index = 0) => {
			asked.push(`${slot}:${index}`);
			return slot === 1 && index === 1 && asked.filter((a) => a === '1:1').length > 1
				? { kind: 'status', status: { ok: true, slot: 1, pid: 5151, upstream: 'http://127.0.0.1:5175', startedAt: 't', allowCount: 2, bot: 'ops' } }
				: { kind: 'down' };
		};
		e.psCommand = (pid) => (pid === 5151 ? 'node /repo/packages/telegram-bot/dist/index.js --bot ops' : null);
		e.spawnBot = (plan) => {
			plans.push(plan);
			return 5151;
		};
		e.say = (l) => said.push(l);
		expect(await main(['on', '--bot', 'ops'], e)).toBe(0);
		expect(plans).toEqual([{ slot: 1, port: 4192, upstream: 'http://127.0.0.1:5175', logPath: join(homedir(), '.dsi', 'logs', 'telegram-bot-1-ops.log'), bot: 'ops', index: 1 }]);
		expect(asked).toContain('1:1');
		expect(asked).not.toContain('1:0'); // the default bot's port is never asked for --bot ops
		expect(said.at(-1)).toMatch(/^running \(slot 1, bot ops, pid 5151/);
		// and a name that is not declared refuses before any spawn
		plans.length = 0;
		expect(await main(['on', '--bot', 'ghost'], e)).toBe(1);
		expect(plans).toHaveLength(0);
		expect(said.at(-1)).toMatch(/^not starting: no bot named "ghost" — declared: default, ops/);
	});
});
describe('ADR-0116 D3/D5 — telegram floor on lazy beforeSpawn dsitoken ensure (stderr only)', () => {
	const LEGACY_YAML = 'telegram:\n  token: legacy-tg-secret\n  bots:\n    - name: ops\n      botToken: b\n      allowUserIds: [2]\n';
	const BLANK_YAML = 'dsitoken: ""\ntelegram:\n  bots:\n    - name: ops\n      botToken: b\n      allowUserIds: [2]\n';

	function stubLiveOn(settingsPath: string) {
		const asked: string[] = [];
		const plans: OnPlan[] = [];
		const said: string[] = [];
		const notices: string[] = [];
		const e = defaultEffects({ DSI_UI: 'http://127.0.0.1:5175', DSI_CONFIG_PATH: settingsPath });
		e.probe = async (slot, index = 0) => {
			asked.push(`${slot}:${index}`);
			return slot === 1 && index === 0 && asked.filter((a) => a === '1:0').length > 1
				? { kind: 'status', status: { ok: true, slot: 1, pid: 5252, upstream: 'http://127.0.0.1:5175', startedAt: 't', allowCount: 1, bot: 'ops' } }
				: { kind: 'down' };
		};
		e.psCommand = (pid) => (pid === 5252 ? 'node /repo/packages/telegram-bot/dist/index.js --bot ops' : null);
		e.spawnBot = (plan) => {
			plans.push(plan);
			return 5252;
		};
		e.notice = (l) => notices.push(l);
		e.say = (l) => said.push(l);
		return { e, plans, said, notices };
	}

	it('kept: zero disk writes, zero backups, and zero notices when dsitoken is already set', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-before-kept-'));
		const settingsPath = join(dir, 'settings.yaml');
		const raw = 'dsitoken: already-set\ntelegram:\n  bots:\n    - name: ops\n      botToken: b\n      allowUserIds: [2]\n';
		writeFileSync(settingsPath, raw);
		const { e, plans, notices } = stubLiveOn(settingsPath);
		expect(await main(['on', '--bot', 'ops'], e)).toBe(0);
		expect(plans).toHaveLength(1);
		expect(readFileSync(settingsPath, 'utf8')).toBe(raw);
		expect(readdirSync(dir)).toEqual(['settings.yaml']);
		expect(notices).toEqual([]);
	});

	it('migrated: atomically promotes legacy telegram.token -> dsitoken with backup and stderr notice only (never leaks secret)', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-before-mig-'));
		const settingsPath = join(dir, 'settings.yaml');
		writeFileSync(settingsPath, LEGACY_YAML);
		const { e, plans, said, notices } = stubLiveOn(settingsPath);
		expect(await main(['on', '--bot', 'ops'], e)).toBe(0);
		expect(plans).toHaveLength(1);
		const updated = readFileSync(settingsPath, 'utf8');
		expect(updated).toContain('dsitoken: legacy-tg-secret');
		expect(updated).not.toContain('  token:');
		const backups = readdirSync(dir).filter((f) => f.startsWith('settings.yaml.bak-'));
		expect(backups).toHaveLength(1);
		expect(readFileSync(join(dir, backups[0]!), 'utf8')).toBe(LEGACY_YAML);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain('[telegram-bot] migrated telegram.token -> dsitoken');
		expect(notices[0]).not.toContain('legacy-tg-secret');
		expect(said.every((l) => !l.includes('migrated'))).toBe(true);
	});

	it('minted: atomically generates 48-hex dsitoken on blank value with stderr notice only', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-before-mint-'));
		const settingsPath = join(dir, 'settings.yaml');
		writeFileSync(settingsPath, BLANK_YAML);
		const { e, plans, said, notices } = stubLiveOn(settingsPath);
		expect(await main(['on', '--bot', 'ops'], e)).toBe(0);
		expect(plans).toHaveLength(1);
		const updated = readFileSync(settingsPath, 'utf8');
		const m = /^dsitoken: ([0-9a-f]{48})$/m.exec(updated);
		expect(m).not.toBeNull();
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain('[telegram-bot] generated dsitoken');
		expect(notices[0]).not.toContain(m![1]!);
		expect(said.every((l) => !l.includes('generated dsitoken'))).toBe(true);
	});

	it('non-spawn paths (already running / foreign port / status) stay strictly read-only even when dsitoken is missing', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-before-ro-'));
		const settingsPath = join(dir, 'settings.yaml');
		writeFileSync(settingsPath, LEGACY_YAML);
		const { e, plans, notices } = stubLiveOn(settingsPath);
		e.probe = async () => ({ kind: 'status', status: { ok: true, slot: 1, pid: 5252, upstream: 'http://127.0.0.1:5175', startedAt: 't', allowCount: 1, bot: 'ops' } });
		expect(await main(['on', '--bot', 'ops'], e)).toBe(0);
		expect(plans).toHaveLength(0);
		expect(readFileSync(settingsPath, 'utf8')).toBe(LEGACY_YAML);
		expect(readdirSync(dir)).toEqual(['settings.yaml']);
		expect(notices).toEqual([]);
	});

	it('refuses with exit 1 naming dsitoken and settingsPath (zero spawn) on denied write or unparseable YAML', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-before-deny-'));
		const settingsPath = join(dir, 'settings.yaml');
		writeFileSync(settingsPath, BLANK_YAML);
		const { e, plans, said, notices } = stubLiveOn(settingsPath);
		e.writeSettingsFile = () => { throw new Error('EACCES'); };
		expect(await main(['on', '--bot', 'ops'], e)).toBe(1);
		expect(plans).toHaveLength(0);
		expect(said[0]).toContain('dsitoken');
		expect(said[0]).toContain(settingsPath);
		expect(notices).toEqual([]);

		const bad = stubLiveOn(settingsPath);
		bad.e.readSettingsFile = () => 'telegram: [unclosed\n';
		expect(await main(['on', '--bot', 'ops'], bad.e)).toBe(1);
		expect(bad.plans).toHaveLength(0);
		expect(bad.said[0]).toContain('dsitoken');
	});
});

/** ADR-0140 D1 (Task 1.3-T, probe P4 turned green): the home reaches the resolver through the PARAMETER; the global stays untouched. */
describe('telegram floor-cli — settingsPathFor reads the home from the env it is handed (ADR-0140 D1)', () => {
	const had = 'DSI_HOME' in process.env;
	const orig = process.env['DSI_HOME'];
	beforeEach(() => {
		delete process.env['DSI_HOME'];
	});
	afterEach(() => {
		if (had) process.env['DSI_HOME'] = orig;
		else delete process.env['DSI_HOME'];
	});

	it('{DSI_HOME} through the parameter → <home>/settings.yaml (the global is unset)', () => {
		expect(process.env['DSI_HOME']).toBeUndefined();
		expect(settingsPathFor({ DSI_HOME: '/x' })).toBe('/x/settings.yaml');
		expect('DSI_HOME' in process.env).toBe(false);
	});

	it('{DSI_CONFIG_PATH, DSI_HOME} → the typed override wins (term 1 beats term 2)', () => {
		expect(settingsPathFor({ DSI_CONFIG_PATH: '/y/settings.yaml', DSI_HOME: '/x' })).toBe('/y/settings.yaml');
	});

	it('{} → the bare boot ~/.dsi/settings.yaml (term 3); a relative stamp resolves against the base dir', () => {
		expect(settingsPathFor({})).toBe(join(homedir(), '.dsi', 'settings.yaml'));
		expect(settingsPathFor({ DSI_HOME: '.dsi-2' })).toBe(join(homedir(), '.dsi-2', 'settings.yaml'));
	});

	it('the face log follows the same env (D2)', () => {
		const e = defaultEffects({ DSI_HOME: '~/.dsi-2'.replace('~', homedir()) });
		expect(e.logPathFor(2, 'telegram-1')).toBe(join(homedir(), '.dsi-2', 'logs', 'telegram-bot-2-telegram-1.log'));
	});
});
