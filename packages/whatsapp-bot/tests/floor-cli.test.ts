import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import YAML from 'yaml';
import { isBotCommand, planOn, type FaceConfig, type FloorEffects, type OnPlan, type Probe } from '@deepseek-insight/chat-bridge/floor-plan.ts';

const spawnCalls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
const fakeChild = { pid: 4242, on: vi.fn(), unref: vi.fn() };
// hoisted by vitest: floor-cli's spawn never starts a process from a test
vi.mock('node:child_process', () => ({
	spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => {
		spawnCalls.push({ cmd, args, opts });
		return fakeChild;
	},
	execFileSync: vi.fn(() => 'node /x/packages/whatsapp-bot/dist/index.js --bot whatsapp')
}));

import { PAIR_WINDOW_ENV, PAIR_WINDOW_MS, STATUS_PORT_ENV, USAGE, WHATSAPP_BOT_NAME, WHATSAPP_FACE, declaredBotsFromText, defaultEffects, logPathFor, main, settingsPath, whatsappFace, type FaceEffectsInput, type WhatsAppFaceEffects } from '../src/floor-cli.ts';

const FACE_SRC = ['../src/floor-cli.ts', '../../chat-bridge/src/floor-plan.ts'].map((f) => readFileSync(join(import.meta.dirname, f), 'utf8'));

/** A flat whatsapp: block — every install today. */
const FLAT = ['dsitoken: t', 'whatsapp:', '  agentPreset: bot-ops', '  allowJids:', '    - "1@s.whatsapp.net"', '  allowGroups: false', ''].join('\n');
/** Three declared bots: whatsapp, sales, ops. */
const THREE = ['dsitoken: t', 'whatsapp:', '  bots:', '    - name: whatsapp', '      agentPreset: bot-ops', '      allowJids: ["1@s.whatsapp.net"]', '      allowGroups: false', '    - name: sales', '      agentPreset: bot-coder', '      allowJids: ["628123456789"]', '      allowGroups: false', '    - name: ops', '      allowJids: []', '      allowGroups: false', ''].join('\n');
const UP = 'http://127.0.0.1:5175';
const WA_CMD = (bot: string): string => `node /x/packages/whatsapp-bot/dist/index.js --bot ${bot}`;

/** A face world over a settings text: probes keyed by PORT, the file as a string with the write order recorded, the pair/unpair seams as spies. */
function world(init: { settings?: string; env?: Record<string, string | undefined>; unpaired?: string[]; answers?: Record<number, Probe>; commands?: Record<number, string | null>; spawnPairSilent?: boolean; openBrowserResult?: { opened: true } | { opened: false; reason: string } } = {}) {
	const events: string[] = [];
	const said: string[] = [];
	const notices: string[] = [];
	const openedUrls: string[] = [];
	const waitedQr: Array<{ upstream: string; bot: string }> = [];
	const spawns: OnPlan[] = [];
	const attached: Array<{ slot: number; bot: string; upstream: string }> = [];
	const kills: number[] = [];
	const moved: string[] = [];
	let t = Date.parse('2026-12-09T10:00:00.000Z');
	const unpaired = new Set(init.unpaired ?? []);
	const folders = new Set<string>();
	const answers: Record<number, Probe> = { ...init.answers };
	const commands: Record<number, string | null> = { ...init.commands };
	const face = (): FaceConfig => whatsappFace({ ...e, readSettingsFile: () => state.text });
	const e: WhatsAppFaceEffects = {
		env: init.env ?? { DSI_UI: UP },
		probe: async (slot, index = 0) => answers[4150 + 100 * (slot - 1) + index] ?? { kind: 'down' },
		spawnBot: (plan) => {
			spawns.push(plan);
			return 100 + plan.port;
		},
		spawnPair: (plan) => {
			events.push('spawn-pair');
			spawns.push(plan);
			if (!state.spawnPairSilent) {
				answers[plan.port] = { kind: 'status', status: { ok: true, slot: plan.slot, pid: 4242, upstream: plan.upstream, startedAt: '2026-12-09T10:00:00.000Z', allowCount: 1, bot: plan.bot, number: null } };
				commands[4242] = WA_CMD(plan.bot);
			}
			return 4242;
		},
		spawnAttached: async (plan) => {
			events.push('logout');
			attached.push(plan);
			return state.logoutExit;
		},
		psCommand: (pid) => commands[pid] ?? null,
		kill: (pid) => {
			events.push('kill');
			kills.push(pid);
		},
		isAlive: () => false,
		sleep: async (ms) => {
			t += ms; // the clock only moves on sleep — the planner's poll loops end
		},
		now: () => t,
		logPathFor,
		readSettingsFile: () => state.text,
		writeSettingsFile: (text) => {
			events.push('write');
			state.written = text;
			if (state.writeThrows) {
				events.push('write-threw');
				throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
			}
			state.text = text;
			return { backup: '/x/settings.yaml.bak-1' };
		},
		pairingFor: (_slot, bot) => (unpaired.has(bot) ? 'unpaired' : 'paired'),
		folderExists: (dir) => folders.has(dir),
		findMovedAside: (dir) => [...folders].find((f) => f.startsWith(dir + '.logged-out-')) ?? null,

		moveAsideDir: (dir) => {
			events.push('move-aside');
			moved.push(dir);
			return dir + '.logged-out-x';
		},
		notice: (line) => notices.push(line),
		waitForPairQr: async (upstream, bot) => {
			waitedQr.push({ upstream, bot });
			return true;
		},
		openBrowser: (url) => {
			openedUrls.push(url);
			return init.openBrowserResult ?? { opened: true };
		},
		say: (line) => said.push(line)
	};
	const state = { text: init.settings ?? FLAT, written: undefined as string | undefined, writeThrows: false, logoutExit: 0, spawnPairSilent: init.spawnPairSilent ?? false };
	return { e, events, said, notices, openedUrls, waitedQr, spawns, attached, kills, moved, state, unpaired, folders, answers, commands, face };
}

const row = (text: string, i: number): string => text.split('\n')[i]!.replace(/\s+/g, ' ').trim();

describe('floor-cli — the WhatsApp face (ADR-0098 D8; ADR-0105 The Second Number: a list of bots, pair, unpair)', () => {
	it('source gate — floor-cli.ts spawns the COMPILED entry without a loader, ALWAYS with --bot <name>', () => {
		const src = FACE_SRC[0]!;
		expect(src).not.toMatch(/--import/);
		expect(src).not.toMatch(/\btsx\b/);
		expect(src).toMatch(/spawn\(process\.execPath, \[join\(PKG_ROOT, 'dist', 'index\.js'\), '--bot', plan\.bot\]/);
		expect(src).not.toMatch(/4000 \+ 100/); // the arithmetic is chat-bridge's
	});

	it('USAGE is exactly the two-line string; the face belongs to whatsapp-bot (3.3-T)', () => {
		// ADR-0133 Amendment 2 (D14): cadence gains a line — the model's hand (a WhatsApp chat id is a jid)
		expect(USAGE).toBe('usage: pnpm --dir packages/whatsapp-bot floor <status|probe|on|off|pair|unpair|cadence> [--bot <name>] [--slot k]\nfloor pair --bot <name> [--allow <number>]… [--preset <name>]\nfloor cadence --bot <name> --chat <id> --every <Nm|Nh|off> [--task <text>]\nfloor ctx --bot <name> --chat <id> [--slot k]');
		expect(WHATSAPP_FACE.pkgName).toBe('whatsapp-bot');
		expect(STATUS_PORT_ENV).toBe('DSI_WHATSAPP_PORT');
		expect(PAIR_WINDOW_ENV).toBe('DSI_WHATSAPP_PAIR_WINDOW_MS');
		expect(PAIR_WINDOW_MS).toBe(180_000);
	});

	it('the shim still imports ../dist/floor-cli.js and calls main; its comment names the five verbs (3.3-T)', () => {
		const shim = readFileSync(join(import.meta.dirname, '..', 'bin', 'dsi-whatsapp.mjs'), 'utf8');
		expect(shim).toContain("import { main } from '../dist/floor-cli.js';");
		expect(shim).toContain('main(process.argv.slice(2))');
		expect(shim).toContain('status | on | off | pair | unpair');
	});

	it('the production probe never uses fetch() — the WHATWG blocklist would blind slot 1', () => {
		const src = FACE_SRC.join('\n')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, ''); // comments may NAME fetch(); only calls count
		expect(src).not.toMatch(/\bfetch\(/);
		expect(FACE_SRC[1]).toMatch(/from 'node:http'/);
	});

	it('the face declares what the settings file declares, in order: a flat block is the one bot whatsapp; three entries are three (ADR-0105 D1)', () => {
		expect(WHATSAPP_BOT_NAME).toBe('whatsapp');
		// ADR-0132 D1 (1.5): every declared bot carries its blueprint preset — the settings agentPreset, else the sealed default (ADR-0108 D2).
		expect(declaredBotsFromText(FLAT)).toEqual([{ name: 'whatsapp', index: 0, preset: 'bot-ops' }]); // the flat block's own agentPreset
		expect(declaredBotsFromText(THREE)).toEqual([{ name: 'whatsapp', index: 0, preset: 'bot-ops' }, { name: 'sales', index: 1, preset: 'bot-coder' }, { name: 'ops', index: 2, preset: 'bot-std' }]); // ops has no agentPreset → the sealed default
		expect(declaredBotsFromText('whatsapp:\n  bots:\n    - name: ops\n      agentPreset: bot-ops\n')[0]).toEqual({ name: 'ops', index: 0, preset: 'bot-ops' });
		expect(WHATSAPP_FACE.bareOn).toBe(true);
		expect(WHATSAPP_FACE.showsPairing).toBe(true);
	});

	it('planOn with --bot whatsapp → slot 1 / port 4150 / whatsapp-bot-1-whatsapp.log / bot + index set (BC-5: the arithmetic is chat-bridge\'s)', () => {
		const w = world();
		expect(planOn({ DSI_UI: UP }, null, 'whatsapp', logPathFor, w.face())).toEqual({ slot: 1, port: 4150, upstream: UP, logPath: join(homedir(), '.dsi', 'logs', 'whatsapp-bot-1-whatsapp.log'), bot: 'whatsapp', index: 0 });
		const t = world({ settings: THREE });
		expect(planOn({ DSI_UI: UP }, null, 'ops', logPathFor, t.face()).port).toBe(4152);
		expect(planOn({ DSI_UI: UP }, 9, 'sales', logPathFor, t.face()).port).toBe(4951);
		expect(() => planOn({ DSI_UI: UP }, null, 'ghost', logPathFor, t.face())).toThrow(/no bot named "ghost" — declared: whatsapp, sales, ops/);
	});

	it('logPathFor is always suffixed: whatsapp-bot-<slot>-<bot>.log', () => {
		expect(logPathFor(1)).toBe(join(homedir(), '.dsi', 'logs', 'whatsapp-bot-1-whatsapp.log'));
		expect(logPathFor(3, 'sales')).toBe(join(homedir(), '.dsi', 'logs', 'whatsapp-bot-3-sales.log'));
	});

	it('spawnBot spawns dist/index.js --bot <name> detached with DSI_URL, DSI_SLOT and DSI_WHATSAPP_PORT; spawnPair adds the pair-window env (ADR-0105 D4)', () => {
		spawnCalls.length = 0;
		fakeChild.unref.mockClear();
		const logPath = join(mkdtempSync(join(tmpdir(), 'wa-floor-')), 'whatsapp-bot-1-sales.log');
		const effects = defaultEffects({ DSI_UI: UP } as NodeJS.ProcessEnv);
		const plan: OnPlan = { slot: 1, port: 4151, upstream: UP, logPath, bot: 'sales', index: 1 };
		expect(effects.spawnBot(plan)).toBe(4242);
		expect(effects.spawnPair(plan)).toBe(4242);
		expect(spawnCalls).toHaveLength(2);
		for (const c of spawnCalls) {
			expect(c.args[0]).toMatch(/whatsapp-bot\/dist\/index\.js$/);
			expect(c.args.slice(1)).toEqual(['--bot', 'sales']); // the token --off verifies
			expect(c.opts.detached).toBe(true);
		}
		const on = spawnCalls[0]?.opts.env as Record<string, string>;
		expect(on['DSI_WHATSAPP_PORT']).toBe('4151');
		expect(on['DSI_SLOT']).toBe('1');
		expect(on['DSI_URL']).toBe(UP);
		expect(on[PAIR_WINDOW_ENV]).toBeUndefined();
		const pair = spawnCalls[1]?.opts.env as Record<string, string>;
		expect(pair[PAIR_WINDOW_ENV]).toBe('180000');
		expect(pair['DSI_WHATSAPP_PORT']).toBe('4151');
		expect(fakeChild.unref).toHaveBeenCalledTimes(2);
		expect(readFileSync(logPath, 'utf8')).toMatch(/^\n--- floor on .*\(slot 1, bot sales, upstream http:\/\/127\.0\.0\.1:5175\) ---\n\n--- floor pair .*\(slot 1, bot sales, upstream http:\/\/127\.0\.0\.1:5175\) ---\n$/);
	});

	it('status on the flat fixture prints one row, whatsapp; on a three-entry fixture three rows in order with paired/unpaired from the injected pairingFor (ADR-0105 D6)', async () => {
		const w = world();
		expect(await main(['status', '--slot', '1'], w.e)).toBe(0);
		const lines = w.said[0]!.split('\n');
		expect(row(w.said[0]!, 0)).toBe('slot pairing running pid uptime upstream'); // one bot → no bot column, but the pairing column stays (the face asks for it)
		expect(lines).toHaveLength(3);
		expect(row(w.said[0]!, 2)).toBe('1 paired down — — —'); // one bot → no bot column

		const t = world({ settings: THREE, unpaired: ['ops'] });
		t.answers[4151] = { kind: 'status', status: { ok: true, slot: 1, pid: 777, upstream: UP, startedAt: '2026-12-09T09:59:00.000Z', allowCount: 1, bot: 'sales', number: '628123456789' } };
		t.commands[777] = WA_CMD('sales');
		expect(await main(['status', '--slot', '1'], t.e)).toBe(0);
		const out = t.said[0]!.split('\n').map((l) => l.replace(/\s+/g, ' ').trim());
		expect(out).toHaveLength(5);
		expect(out[2]).toMatch(/^1 whatsapp paired down /);
		expect(out[3]).toMatch(/^1 sales paired up 777 1m00s http:\/\/127\.0\.0\.1:5175$/);
		expect(out[4]).toMatch(/^1 ops unpaired down /);
	});

	it('on and off with no --bot reach the planner: every declared bot, an unpaired one skipped (ADR-0105 D6)', async () => {
		const w = world({ settings: THREE, unpaired: ['ops'] });
		expect(await main(['on', '--slot', '1'], w.e)).toBe(1); // spawned, nothing answered within 5 s — the planner\'s verdict
		expect(w.spawns.map((p) => p.bot)).toEqual(['whatsapp', 'sales']);
		expect(w.said).toContain('skipped (slot 1, bot ops) — not paired — /dsi-whatsapp --pair --bot ops');
		expect(w.said[0]).toMatch(/^slot 1, bot whatsapp: spawned pid 4250 /);
	});
});

describe('floor pair — refusals before any write; entry first, then the start inside the pair window (ADR-0105 D4/D8)', () => {
	it('pair --bot sales --allow 6281 on the flat fixture → the file gains sales (lifted whatsapp intact), a backup first, exactly one pair spawn with --bot sales, and the pairing line', async () => {
		const w = world({ unpaired: ['sales'] }); // sales is not declared yet: nothing is paired
		expect(await main(['pair', '--bot', 'sales', '--allow', '6281', '--preset', 'bot-coder', '--slot', '1'], w.e)).toBe(0);
		expect(w.events).toEqual(['write', 'spawn-pair']); // the write IS first
		expect(w.state.written).toContain('name: sales');
		expect(w.state.written).toContain('- "6281"');
		expect(w.state.written).toContain('agentPreset: bot-coder');
		expect(w.state.written).toContain('agentPreset: bot-ops'); // the lifted whatsapp entry is intact
		expect(w.spawns).toHaveLength(1);
		expect(w.spawns[0]).toMatchObject({ bot: 'sales', index: 1, port: 4151, slot: 1, upstream: UP });
		expect(w.waitedQr).toEqual([{ upstream: UP, bot: 'sales' }]);
		expect(w.openedUrls).toEqual(['http://localhost:5175/pair?bot=sales']);
		expect(w.said).toEqual([
			'pairing (slot 1, bot sales, pid 4242, log /home/op/.dsi/logs/whatsapp-bot-1-sales.log) — opened QR in browser: http://localhost:5175/pair?bot=sales (scan within 3 minutes)'.replace('/home/op', homedir())
		]);
	});

	it('pair on SSH / OrbStack VM / headless host prints copy-paste URL hint and spawns no opener (ADR-0117 D4)', async () => {
		spawnCalls.length = 0;
		const w = world({
			unpaired: ['sales'],
			openBrowserResult: { opened: false, reason: 'SSH session detected' }
		});
		expect(await main(['pair', '--bot', 'sales', '--slot', '1'], w.e)).toBe(0);
		expect(w.waitedQr).toEqual([{ upstream: UP, bot: 'sales' }]);
		expect(w.openedUrls).toEqual(['http://localhost:5175/pair?bot=sales']);
		expect(spawnCalls).toHaveLength(0);
		expect(w.said).toEqual([
			'pairing (slot 1, bot sales, pid 4242, log /home/op/.dsi/logs/whatsapp-bot-1-sales.log) — scan within 3 minutes'.replace('/home/op', homedir()),
			'browser cannot auto-launch here (SSH session detected) — copy and paste this URL into your browser to see the QR: http://localhost:5175/pair?bot=sales'
		]);
	});

	it('pair --bot whatsapp on the flat fixture → the already-paired refusal (its status port names the number); no write, no spawn', async () => {
		const w = world({ answers: { 4150: { kind: 'status', status: { ok: true, slot: 1, pid: 26917, upstream: UP, startedAt: '2026-12-09T09:13:34.000Z', allowCount: 2, bot: 'whatsapp', number: '6281111' } } } });
		expect(await main(['pair', '--bot', 'whatsapp', '--slot', '1'], w.e)).toBe(1);
		expect(w.said).toEqual(['not pairing: bot whatsapp is already paired to 6281111 — /dsi-whatsapp --unpair --bot whatsapp first']);
		expect(w.events).toEqual([]);
	});

	it('pair on a declared bot that is down but registered → "its number"; a declared bot with a moved-aside folder is RE-PAIRED (the entry was written, the start follows)', async () => {
		const w = world({ settings: THREE });
		expect(await main(['pair', '--bot', 'sales', '--slot', '1'], w.e)).toBe(1);
		expect(w.said).toEqual(['not pairing: bot sales is already paired to its number — /dsi-whatsapp --unpair --bot sales first']);
		w.unpaired.add('sales'); // logged out: the folder is gone, the entry stays
		expect(await main(['pair', '--bot', 'sales', '--allow', '628123456789', '--slot', '1'], w.e)).toBe(0);
		expect(w.events).toEqual(['write', 'spawn-pair']);
		expect(w.said.at(-1)).toMatch(/^pairing \(slot 1, bot sales, pid 4242, log /);
	});

	it('pair --bot ghost on a full floor → refused, no write, no spawn; pair without --bot → refused naming the declared bots; an unstamped floor → refused', async () => {
		let full = THREE.trimEnd();
		for (const n of ['a3', 'a4', 'a5', 'a6']) full += '\n    - name: ' + n + '\n      allowJids: []\n      allowGroups: false';
		full += '\n';
		expect(() => YAML.parse(full)).not.toThrow(); // a valid file
		expect(full.split('\n').filter((l) => l.includes('- name:')).length).toBe(7);
		const w = world({ settings: full, unpaired: ['whatsapp', 'sales', 'ops', 'a3', 'a4', 'a5', 'a6'] });
		expect(await main(['pair', '--bot', 'ghost', '--slot', '1'], w.e)).toBe(1);
		expect(w.said).toEqual(['not pairing: the floor is full — 7 WhatsApp bots on slot 1 already (ADR-0105 D2)']);
		const b = world();
		expect(await main(['pair', '--allow', '6281', '--slot', '1'], b.e)).toBe(1);
		expect(b.said[0]).toMatch(/^not pairing: --bot <name> is required — which bot\? declared: whatsapp/);
		const c = world({ env: {} });
		expect(await main(['pair', '--bot', 'sales', '--allow', '6281'], c.e)).toBe(1);
		expect(c.said[0]).toMatch(/^not pairing: which floor\? .*DSI_UI/);
		expect(w.events.concat(b.events, c.events)).toEqual([]);
	});

	it('a write that is denied → the "cannot write" line, exit 1, nothing spawned', async () => {
		const w = world({ unpaired: ['sales'] });
		w.state.writeThrows = true;
		expect(await main(['pair', '--bot', 'sales', '--slot', '1'], w.e)).toBe(1);
		expect(w.said).toEqual(['not pairing: this session cannot write ' + join(homedir(), '.dsi', 'settings.yaml') + ' — run from a session with full file access']);
		expect(w.events).toEqual(['write', 'write-threw']);
		expect(w.spawns).toHaveLength(0);
	});

	it('the production write: backup first (holding the OLD text), temp file then rename, the mode kept, no temp file left; a denied write throws and leaves no backup', () => {
		const dir = mkdtempSync(join(tmpdir(), 'wa-settings-'));
		const file = join(dir, 'settings.yaml');
		writeFileSync(file, '# mine\nchat: {}\n', { mode: 0o600 });
		const effects = defaultEffects({ DSI_CONFIG_PATH: file } as NodeJS.ProcessEnv);
		const { backup } = effects.writeSettingsFile('# mine\nchat: {}\nwhatsapp:\n  bots: []\n');
		expect(readFileSync(backup, 'utf8')).toBe('# mine\nchat: {}\n'); // the backup is the OLD file
		expect(backup).toMatch(/^.*settings\.yaml\.bak-\d{4}-\d{2}-\d{2}T/);
		expect(readFileSync(file, 'utf8')).toBe('# mine\nchat: {}\nwhatsapp:\n  bots: []\n');
		expect(readdirSync(dir).filter((f) => f.includes('.tmp-'))).toEqual([]);
		expect(effects.readSettingsFile()).toContain('bots: []');

		const locked = join(dir, 'locked');
		// a directory the write cannot complete in: the target is a DIRECTORY, so the temp write lands but the rename fails
		mkdirSync(locked);
		const before = readdirSync(dir).length;
		const denied = defaultEffects({ DSI_CONFIG_PATH: locked } as NodeJS.ProcessEnv);
		expect(() => denied.writeSettingsFile('x')).toThrow();
		expect(readdirSync(dir).length).toBe(before); // no backup left behind, no temp file left
	});
});

describe('floor unpair — stop → logout → move aside → remove, in that order (ADR-0105 D5)', () => {
	it('unpair --bot sales: the kill for its pid, then one attached --logout run, then moveAside, then the file without sales, and the unpaired line', async () => {
		const w = world({ settings: THREE });
		w.answers[4151] = { kind: 'status', status: { ok: true, slot: 1, pid: 777, upstream: UP, startedAt: '2026-12-09T09:59:00.000Z', allowCount: 1, bot: 'sales', number: '628123456789' } };
		w.commands[777] = WA_CMD('sales');
		w.folders.add(join(homedir(), '.dsi', 'whatsapp-auth-1-sales'));
		expect(await main(['unpair', '--bot', 'sales', '--slot', '1'], w.e)).toBe(0);
		expect(w.events).toEqual(['kill', 'logout', 'move-aside', 'write']);
		expect(w.kills).toEqual([777]);
		expect(w.attached).toEqual([{ slot: 1, bot: 'sales', upstream: UP }]);
		expect(w.moved).toEqual([join(homedir(), '.dsi', 'whatsapp-auth-1-sales')]); // keyed by NAME
		expect(w.state.text).not.toContain('name: sales');
		expect(w.state.text).toContain('name: whatsapp');
		expect(w.said).toEqual(['stopped (slot 1, bot sales, pid 777)', 'unpaired (slot 1, bot sales) — credentials moved to ' + join(homedir(), '.dsi', 'whatsapp-auth-1-sales') + '.logged-out-x']);
	});

	it('--logout exiting 2 → the "locally only" line and the entry still removed; a bot that is down says "no bot" and is unpaired anyway', async () => {
		const w = world({ settings: THREE });
		w.state.logoutExit = 2;
		expect(await main(['unpair', '--bot', 'ops', '--slot', '1'], w.e)).toBe(0);
		expect(w.said).toEqual(['no bot for this floor (slot 1, bot ops -- http://127.0.0.1:4152/ closed)', 'logged out locally only — remove the device in WhatsApp → Linked devices', 'unpaired (slot 1, bot ops) — credentials moved to ' + join(homedir(), '.dsi', 'whatsapp-auth-1-ops') + ' (there were none)']);
		expect(w.events).toEqual(['logout', 'write']); // no move-aside: there was no folder
		expect(w.state.text).not.toContain('name: ops');
	});

	it('a folder the LOGOUT already moved aside is named in the unpaired line, not claimed missing (live finding 2026-12-09); the production finder sees the newest .logged-out- copy', async () => {
		const w = world({ settings: THREE });
		w.folders.add(join(homedir(), '.dsi', 'whatsapp-auth-1-sales')); // there BEFORE the logout run
		w.e.spawnAttached = async () => {
			w.folders.clear(); // the bot's own logged-out branch moved it
			w.folders.add(join(homedir(), '.dsi', 'whatsapp-auth-1-sales') + '.logged-out-2026-12-09T10-51-28-524Z');
			return 0;
		};
		expect(await main(['unpair', '--bot', 'sales', '--slot', '1'], w.e)).toBe(0);
		expect(w.said.at(-1)).toBe('unpaired (slot 1, bot sales) — credentials moved to ' + join(homedir(), '.dsi', 'whatsapp-auth-1-sales') + '.logged-out-2026-12-09T10-51-28-524Z');
		expect(w.moved).toEqual([]); // nothing left for the face to move
		// the production finder, against a real temp dir
		const dir = join(mkdtempSync(join(tmpdir(), 'wa-auth-')), 'whatsapp-auth-1-sales');
		mkdirSync(dir + '.logged-out-2026-12-09T10-00-00-000Z');
		mkdirSync(dir + '.logged-out-2026-12-09T10-51-28-524Z');
		expect(defaultEffects({} as NodeJS.ProcessEnv).findMovedAside(dir)).toBe(dir + '.logged-out-2026-12-09T10-51-28-524Z');
		expect(defaultEffects({} as NodeJS.ProcessEnv).findMovedAside(join(dir, '..', 'whatsapp-auth-1-never'))).toBeNull();
	});

	it('unpair --bot ghost → "no bot named … — declared: …", exit 1, nothing done; unpair needs --bot', async () => {
		const w = world({ settings: THREE });
		expect(await main(['unpair', '--bot', 'ghost', '--slot', '1'], w.e)).toBe(1);
		expect(w.said).toEqual(['no bot named ghost — declared: whatsapp, sales, ops']);
		expect(await main(['unpair', '--slot', '1'], w.e)).toBe(1);
		expect(w.said[1]).toMatch(/^not unpairing: --bot <name> is required — which bot\? declared: whatsapp, sales, ops/);
		expect(w.events).toEqual([]);
	});
});

describe('off refuses a pid the face did not verify (ADR-0091 D5, ADR-0100 D2 as amended)', () => {
	it('a telegram-bot command line, a bare process, or another bot\'s --bot is nobody\'s', async () => {
		const wa = 'node /x/packages/whatsapp-bot/dist/index.js';
		expect(isBotCommand('node /x/packages/telegram-bot/dist/index.js', 'whatsapp-bot', 'whatsapp')).toBe(false);
		expect(isBotCommand(wa, 'whatsapp-bot', 'whatsapp')).toBe(false); // a bare process is nobody's
		expect(isBotCommand(wa + ' --bot whatsapp', 'whatsapp-bot', 'whatsapp')).toBe(true);
		expect(isBotCommand(wa + ' --bot=whatsapp', 'whatsapp-bot', 'whatsapp')).toBe(true);
		expect(isBotCommand(wa + ' --bot sales', 'whatsapp-bot', 'whatsapp')).toBe(false);
		expect(isBotCommand(wa + ' --bot sales', 'whatsapp-bot', 'sales')).toBe(true);
		expect(isBotCommand('node /x/packages/telegram-bot/dist/index.js --bot whatsapp', 'whatsapp-bot', 'whatsapp')).toBe(false);
		const kill = vi.fn();
		const w = world();
		const effects: FaceEffectsInput = { ...w.e, probe: async () => ({ kind: 'status', status: { ok: true, slot: 1, pid: 77, upstream: UP, startedAt: 't', allowCount: 1 } }), psCommand: () => 'node /x/packages/telegram-bot/dist/index.js', kill };
		expect(await main(['off', '--bot', 'whatsapp', '--slot', '1'], effects)).not.toBe(0);
		expect(kill).not.toHaveBeenCalled(); // never a pid the face did not verify
	});
});
describe('ADR-0116 D3/D5/D7 — dsitoken ensure (stderr only) and honest pair exit gate', () => {
	it('pair exits 1 with startBot diagnostics (NEVER scan the QR) when the spawned bot dies before answering its status port', async () => {
		const w = world({ unpaired: ['sales'], spawnPairSilent: true });
		expect(await main(['pair', '--bot', 'sales', '--slot', '1'], w.e)).toBe(1);
		expect(w.events).toEqual(['write', 'spawn-pair']);
		expect(w.said.join('\n')).not.toContain('scan the QR');
		expect(w.said.some((l) => l.includes('did not answer within 5 s -- read'))).toBe(true);
	});

	it('pair mints missing dsitoken + adds bot entry in ONE atomic write, emitting notice on stderr only (stdout stays pure)', async () => {
		const blank = ['dsitoken: ""', 'telegram:', '  bots: []', 'whatsapp:', '  bots: []', ''].join('\n');
		const w = world({ settings: blank, unpaired: ['ops'] });
		expect(await main(['pair', '--bot', 'ops', '--allow', '6281', '--slot', '1'], w.e)).toBe(0);
		expect(w.events).toEqual(['write', 'spawn-pair']); // strictly ONE atomic write
		const parsed = YAML.parse(w.state.written!) as Record<string, unknown>;
		expect(parsed['dsitoken']).toMatch(/^[0-9a-f]{48}$/);
		expect(Object.keys(parsed).indexOf('dsitoken')).toBe(Object.keys(parsed).indexOf('telegram') - 1);
		expect(w.notices).toHaveLength(1);
		expect(w.notices[0]).toContain('generated dsitoken');
		expect(w.notices[0]).not.toContain(String(parsed['dsitoken']));
		expect(w.said).toHaveLength(1);
		expect(w.said[0]).toMatch(/^pairing \(slot 1, bot ops, pid 4242, log /);
	});

	it('pair migrates legacy telegram.token -> dsitoken + adds bot entry in ONE atomic write, with stderr notice only', async () => {
		const legacy = ['telegram:', '  token: legacy-wa-secret', '  bots: []', 'whatsapp:', '  bots: []', ''].join('\n');
		const w = world({ settings: legacy, unpaired: ['ops'] });
		expect(await main(['pair', '--bot', 'ops', '--slot', '1'], w.e)).toBe(0);
		expect(w.events).toEqual(['write', 'spawn-pair']);
		const parsed = YAML.parse(w.state.written!) as Record<string, unknown>;
		expect(parsed['dsitoken']).toBe('legacy-wa-secret');
		expect((parsed['telegram'] as Record<string, unknown>)['token']).toBeUndefined();
		expect(w.notices).toHaveLength(1);
		expect(w.notices[0]).toContain('migrated telegram.token -> dsitoken');
		expect(w.notices[0]).not.toContain('legacy-wa-secret');
	});

	it('pair refuses unparseable YAML with exit 1 before writing or spawning', async () => {
		const w = world({ settings: 'telegram: [unclosed\n', unpaired: ['ops'] });
		expect(await main(['pair', '--bot', 'ops', '--slot', '1'], w.e)).toBe(1);
		expect(w.events).toEqual([]);
		expect(w.spawns).toHaveLength(0);
		expect(w.said[0]).toContain('not a valid YAML mapping');
	});

	it('on lazy beforeSpawn: zero writes when dsitoken set; migrates/mints via stderr when absent; stays read-only on unpaired-skip; refuses on denied write', async () => {
		// 1. dsitoken present -> zero writes, zero notices
		const wKept = world({ settings: THREE, unpaired: ['ops'] });
		wKept.e.spawnBot = (plan) => {
			wKept.spawns.push(plan);
			wKept.answers[plan.port] = { kind: 'status', status: { ok: true, slot: plan.slot, pid: 801, upstream: UP, startedAt: '2026-12-09T10:00:00.000Z', allowCount: 1, bot: plan.bot } };
			wKept.commands[801] = WA_CMD(plan.bot);
			return 801;
		};
		expect(await main(['on', '--bot', 'sales', '--slot', '1'], wKept.e)).toBe(0);
		expect(wKept.events).toEqual([]);
		expect(wKept.notices).toEqual([]);

		// 2. unpaired-skip with missing dsitoken -> strictly read-only, stdout line matches whatsapp-door /not paired/
		const noToken = ['telegram:', '  token: legacy-unpaired', 'whatsapp:', '  bots:', '    - name: ops', '      allowJids: []', '      allowGroups: false', ''].join('\n');
		const wSkip = world({ settings: noToken, unpaired: ['ops'] });
		expect(await main(['on', '--bot', 'ops', '--slot', '1'], wSkip.e)).toBe(0);
		expect(wSkip.events).toEqual([]);
		expect(wSkip.notices).toEqual([]);
		expect(wSkip.said).toEqual(['skipped (slot 1, bot ops) — not paired — /dsi-whatsapp --pair --bot ops']);

		// 3. paired bot with legacy telegram.token -> migrates atomically before spawn, stderr notice only
		const wMig = world({ settings: noToken });
		wMig.e.spawnBot = (plan) => {
			wMig.spawns.push(plan);
			wMig.answers[plan.port] = { kind: 'status', status: { ok: true, slot: plan.slot, pid: 802, upstream: UP, startedAt: '2026-12-09T10:00:00.000Z', allowCount: 1, bot: plan.bot } };
			wMig.commands[802] = WA_CMD(plan.bot);
			return 802;
		};
		expect(await main(['on', '--bot', 'ops', '--slot', '1'], wMig.e)).toBe(0);
		expect(wMig.events).toEqual(['write']);
		expect((YAML.parse(wMig.state.text) as Record<string, unknown>)['dsitoken']).toBe('legacy-unpaired');
		expect(wMig.notices).toHaveLength(1);
		expect(wMig.notices[0]).toContain('migrated telegram.token -> dsitoken');
		expect(wMig.said.every((l) => !l.includes('migrated'))).toBe(true);

		// 4. denied write when dsitoken missing -> exit 1 naming dsitoken + path, nothing spawned
		const wDeny = world({ settings: noToken });
		wDeny.state.writeThrows = true;
		expect(await main(['on', '--bot', 'ops', '--slot', '1'], wDeny.e)).toBe(1);
		expect(wDeny.spawns).toHaveLength(0);
		expect(wDeny.said[0]).toContain('dsitoken');
		expect(wDeny.said[0]).toContain('settings.yaml');
	});
});

/** ADR-0140 D1 (Task 1.1-T, probe P1 turned green): the home reaches the resolver through the PARAMETER; the global stays untouched. */
describe('whatsapp floor-cli — settingsPath reads the home from the env it is handed (ADR-0140 D1)', () => {
	const had = 'DSI_HOME' in process.env;
	const orig = process.env['DSI_HOME'];
	afterEach(() => {
		if (had) process.env['DSI_HOME'] = orig;
		else delete process.env['DSI_HOME'];
	});
	beforeEach(() => {
		delete process.env['DSI_HOME'];
	});

	it('{DSI_HOME} through the parameter → <home>/settings.yaml (the global is unset)', () => {
		expect(process.env['DSI_HOME']).toBeUndefined();
		expect(settingsPath({ DSI_HOME: '/x' })).toBe('/x/settings.yaml');
		expect('DSI_HOME' in process.env).toBe(false); // nothing leaked into the global
	});

	it('{DSI_CONFIG_PATH, DSI_HOME} → the typed override wins (term 1 beats term 2)', () => {
		expect(settingsPath({ DSI_CONFIG_PATH: '/y/settings.yaml', DSI_HOME: '/x' })).toBe('/y/settings.yaml');
	});

	it('{} → the bare boot ~/.dsi/settings.yaml (term 3)', () => {
		expect(settingsPath({})).toBe(join(homedir(), '.dsi', 'settings.yaml'));
	});

	it('a relative DSI_HOME resolves against the base dir (home.ts: resolve(base, typed)); the face log follows the same env (D2)', () => {
		expect(settingsPath({ DSI_HOME: '.dsi-2' })).toBe(join(homedir(), '.dsi-2', 'settings.yaml'));
		expect(logPathFor(2, 'whatsapp-1', { DSI_HOME: '.dsi-2' })).toBe(join(homedir(), '.dsi-2', 'logs', 'whatsapp-bot-2-whatsapp-1.log'));
		expect(logPathFor(1)).toBe(join(homedir(), '.dsi', 'logs', 'whatsapp-bot-1-whatsapp.log'));
	});
});
