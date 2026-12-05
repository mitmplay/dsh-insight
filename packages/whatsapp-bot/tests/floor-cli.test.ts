import { mkdtempSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { isBotCommand, planOn, runOff, type FloorEffects, type OnPlan } from '@deepseek-insight/chat-bridge/floor-plan.ts';

const spawnCalls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
const fakeChild = { pid: 4242, on: vi.fn(), unref: vi.fn() };
// hoisted by vitest: floor-cli's spawn never starts a process from a test
vi.mock('node:child_process', () => ({
	spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => {
		spawnCalls.push({ cmd, args, opts });
		return fakeChild;
	},
	execFileSync: vi.fn(() => 'node /x/packages/whatsapp-bot/dist/index.js')
}));

import { STATUS_PORT_ENV, USAGE, WHATSAPP_FACE, defaultEffects, logPathFor, main } from '../src/floor-cli.ts';

const FACE_SRC = ['../src/floor-cli.ts', '../../chat-bridge/src/floor-plan.ts'].map((f) => readFileSync(join(import.meta.dirname, f), 'utf8'));

describe('floor-cli — the WhatsApp face (W4 4.2-T, ADR-0098 D8)', () => {
	it('source gate — floor-cli.ts spawns the COMPILED entry without a loader', () => {
		const src = FACE_SRC[0]!;
		expect(src).not.toMatch(/--import/);
		expect(src).not.toMatch(/\btsx\b/);
		expect(src).toMatch(/spawn\(process\.execPath, \[join\(PKG_ROOT, 'dist', 'index\.js'\)\]/);
	});

	it('the USAGE line names the checkout spelling and the face the CLI belongs to', () => {
		expect(USAGE).toBe('usage: pnpm --dir packages/whatsapp-bot floor <status|on|off> [--slot k]');
		expect(WHATSAPP_FACE.pkgName).toBe('whatsapp-bot');
		expect(STATUS_PORT_ENV).toBe('DSI_WHATSAPP_PORT');
	});

	it('the production probe never uses fetch() — the WHATWG blocklist would blind slot 1', () => {
		const src = FACE_SRC.join('\n')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, ''); // comments may NAME fetch(); only calls count
		expect(src).not.toMatch(/\bfetch\(/);
		expect(FACE_SRC[1]).toMatch(/from 'node:http'/);
	});

	it('planOn for this face gets port 4k91 and the WhatsApp log path (BC-5: the arithmetic is chat-bridge\'s)', () => {
		expect(planOn({ DSI_UI: 'http://127.0.0.1:5175' }, null, logPathFor, WHATSAPP_FACE)).toEqual({ slot: 1, port: 4191, upstream: 'http://127.0.0.1:5175', logPath: join(homedir(), '.dsi', 'logs', 'whatsapp-bot-1.log') });
		expect(planOn({ DSI_UI: 'http://127.0.0.1:5175' }, 9, logPathFor, WHATSAPP_FACE).port).toBe(4991);
		expect(FACE_SRC[0]).not.toMatch(/4000 \+ 100/);
	});

	it('spawnBot spawns dist/index.js detached with DSI_URL, DSI_SLOT and DSI_WHATSAPP_PORT, appending to the plan\'s log path', () => {
		spawnCalls.length = 0;
		fakeChild.unref.mockClear();
		const logPath = join(mkdtempSync(join(tmpdir(), 'wa-floor-')), 'whatsapp-bot-1.log');
		const effects = defaultEffects({ DSI_UI: 'http://127.0.0.1:5175' } as NodeJS.ProcessEnv);
		const plan: OnPlan = { slot: 1, port: 4191, upstream: 'http://127.0.0.1:5175', logPath };
		expect(effects.spawnBot(plan)).toBe(4242);
		expect(spawnCalls).toHaveLength(1);
		expect(spawnCalls[0]?.args[0]).toMatch(/whatsapp-bot\/dist\/index\.js$/);
		expect(spawnCalls[0]?.opts.detached).toBe(true);
		const env = spawnCalls[0]?.opts.env as Record<string, string>;
		expect(env['DSI_WHATSAPP_PORT']).toBe('4191');
		expect(env['DSI_SLOT']).toBe('1');
		expect(env['DSI_URL']).toBe('http://127.0.0.1:5175');
		expect(fakeChild.unref).toHaveBeenCalled();
		expect(readFileSync(logPath, 'utf8')).toMatch(/^\n--- floor on .*\(slot 1, upstream http:\/\/127\.0\.0\.1:5175\) ---\n$/);
	});

	it('off refuses a pid whose command line names telegram-bot — the ps check is the face\'s own (ADR-0091 D5)', async () => {
		expect(isBotCommand('node /x/packages/telegram-bot/dist/index.js', 'whatsapp-bot')).toBe(false);
		expect(isBotCommand('node /x/packages/whatsapp-bot/dist/index.js', 'whatsapp-bot')).toBe(true);
		const kill = vi.fn();
		const effects: FloorEffects = {
			env: {},
			probe: async () => ({ kind: 'status', status: { ok: true, slot: 1, pid: 77, upstream: 'http://127.0.0.1:5175', startedAt: 't', allowCount: 1 } }),
			spawnBot: () => 1,
			psCommand: () => 'node /x/packages/telegram-bot/dist/index.js', // a Telegram bot holds the port
			kill,
			isAlive: () => true,
			sleep: async () => {},
			now: () => 0,
			logPathFor,
			say: () => {}
		};
		expect(await runOff(effects, 1, WHATSAPP_FACE)).not.toBe(0);
		expect(kill).not.toHaveBeenCalled(); // never a pid the face did not verify
	});

	it('main dispatches through chat-bridge\'s planner with the WhatsApp face: bare = status (exit 0), unknown verb exit 1 naming it', async () => {
		const say = vi.fn();
		const effects: FloorEffects = { env: {}, probe: async () => ({ kind: 'down' }), spawnBot: () => 1, psCommand: () => null, kill: () => {}, isAlive: () => false, sleep: async () => {}, now: () => 0, logPathFor, say };
		expect(await main([], effects)).toBe(0);
		expect(say.mock.calls.some((c) => /slot {2}running/.test(c[0] as string))).toBe(true);
		expect(await main(['frobnicate'], effects)).toBe(1);
		expect(say.mock.calls.some((c) => /frobnicate/.test(c[0] as string))).toBe(true);
	});
});
