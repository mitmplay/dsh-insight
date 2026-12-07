import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OnPlan } from '@deepseek-insight/chat-bridge/floor-plan.ts';

import { defaultEffects, main, TELEGRAM_FACE, USAGE } from '../src/floor-cli.ts';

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
		expect(USAGE).toBe('usage: pnpm --dir packages/telegram-bot floor <status|on|off> --bot <name> [--slot k]'); // ADR-0100 D2 as amended: --bot is required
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

	const OPS_YAML = 'telegram:\n  token: t\n  bots:\n    - name: default\n      botToken: a\n      allowUserIds: [1]\n    - name: ops\n      botToken: b\n      allowUserIds: [2]\n';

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
		expect(TELEGRAM_FACE.botsFor!({ DSI_CONFIG_PATH: settingsPath }, 1)).toEqual([{ name: 'default', index: 0 }, { name: 'ops', index: 1 }]);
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
