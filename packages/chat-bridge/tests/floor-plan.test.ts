import { describe, expect, it } from 'vitest';

import { createServer } from 'node:net';

import { statusUrl, telegramPortForSlot, whatsappPortForSlot, whatsappStatusUrl } from '../src/slot.ts';
import { startStatusListener } from '../src/status-listener.ts';
import { NOTEBOOK_USAGE } from '../src/notebook.ts';
import {
	httpGet,
	OFF_TIMEOUT_MS,
	formatUptime,
	isBotCommand,
	parseArgs,
	parseStatusBody,
	planOn,
	runCadence,
	runCtx,
	runOff,
	runOn,
	runStatus,
	main,
	renderTable,
	slotForThisFloor,
	startBot,
	UsageError,
	DEFAULT_IDENTITY_NOTE,
	type FaceConfig,
	type FloorEffects,
	type OnPlan,
	type Probe,
	type StatusBody
} from '../src/floor-plan.ts';

const UP = 'http://127.0.0.1:5175';

/** The two faces (a FaceConfig is the bot's name + where its status port lives). */
const TG: FaceConfig = { pkgName: 'telegram-bot', portForSlot: telegramPortForSlot, statusUrlFor: statusUrl, botsFor: () => [{ name: 'default', index: 0, preset: 'bot-std' }] };
const WA: FaceConfig = { pkgName: 'whatsapp-bot', portForSlot: whatsappPortForSlot, statusUrlFor: whatsappStatusUrl, botsFor: () => [{ name: 'whatsapp', index: 0, preset: 'bot-std' }] };

function body(pid: number, over: Partial<StatusBody> = {}): StatusBody {
	return { ok: true, slot: 1, pid, upstream: UP, startedAt: '2026-12-02T16:00:00.000Z', allowCount: 1, ...over };
}

const BOT_CMD = 'node --import tsx /repo/packages/telegram-bot/src/index.ts --bot default';
/** The default bot compiled process line — every bot carries --bot <name> (ADR-0100 D2 as amended). */
const DEFAULT_CMD = 'node /repo/packages/telegram-bot/dist/index.js --bot default';

/** Fake world: canned port answers, canned ps command lines, a clock that only moves on sleep. */
function fake(init: { env?: Record<string, string | undefined>; answers?: Record<number, Probe>; commands?: Record<number, string | null> } = {}) {
	let t = Date.parse('2026-12-02T16:01:05.000Z');
	const answers: Record<number, Probe> = { ...init.answers };
	const commands: Record<number, string | null> = { ...init.commands };
	const alive = new Set<number>();
	const said: string[] = [];
	const spawns: OnPlan[] = [];
	const kills: Array<[number, string]> = [];
	let ignoreTerm = false;
	const e: FloorEffects = {
		env: init.env ?? {},
		probe: async (slot) => answers[slot] ?? { kind: 'down' },
		spawnBot: (plan) => {
			spawns.push(plan);
			return 0; // tests wire the answer themselves
		},
		psCommand: (pid) => commands[pid] ?? null,
		kill: (pid, signal) => {
			kills.push([pid, signal]);
			if (signal === 'SIGKILL' || !ignoreTerm) alive.delete(pid);
		},
		isAlive: (pid) => alive.has(pid),
		sleep: async (ms) => {
			t += ms;
		},
		now: () => t,
		logPathFor: (slot, bot = 'default') => `/home/op/.dsi/logs/telegram-bot-${slot}-${bot}.log`,
		say: (line) => said.push(line)
	};
	return { e, said, spawns, kills, answers, commands, alive, markAlive: (pid: number) => alive.add(pid), ignoreSigterm: () => { ignoreTerm = true; } };
}

describe('parseArgs / planOn / slotForThisFloor — the stamp decides, --slot overrides (D3/D7)', () => {
	it('bare = status; on/off with --slot k', () => {
		expect(parseArgs([])).toEqual({ verb: 'status', slot: null, bot: null });
		expect(parseArgs(['on', '--slot', '3'])).toEqual({ verb: 'on', slot: 3, bot: null });
		expect(parseArgs(['off', '--slot=9'])).toEqual({ verb: 'off', slot: 9, bot: null });
		expect(parseArgs(['status', '--slot', '2'])).toEqual({ verb: 'status', slot: 2, bot: null });
	});

	it('slot 0, 10, junk and unknown verbs die loud naming 1–9', () => {
		expect(() => parseArgs(['on', '--slot', '0'])).toThrow(/1–9/);
		expect(() => parseArgs(['on', '--slot=10'])).toThrow(/1–9/);
		expect(() => parseArgs(['on', '--slot', 'x'])).toThrow(/--slot needs a number 1–9/);
		expect(() => parseArgs(['on', '--slot'])).toThrow(/--slot needs a number 1–9/);
		expect(() => parseArgs(['restart'])).toThrow(/usage/);
		expect(() => parseArgs(['on', '--force'])).toThrow(/usage/);
	});

	it('DSI_UI 5175 → slot 1 / port 4190 / upstream 5175 / log path', () => {
		const log = (k: number, bot = 'default') => `/logs/${k}/${bot}`;
		expect(planOn({ DSI_UI: UP }, null, 'default', log, TG)).toEqual({ slot: 1, port: 4190, upstream: UP, logPath: '/logs/1/default', bot: 'default', index: 0 });
		expect(planOn({ DSI_UI: 'http://127.0.0.1:5274' }, null, 'default', log, TG)).toEqual({ slot: 2, port: 4290, upstream: 'http://127.0.0.1:5274', logPath: '/logs/2/default', bot: 'default', index: 0 });
	});

	it('unstamped without --slot → die-loud naming DSI_UI; --slot 3 overrides the slot, not the upstream', () => {
		expect(() => planOn({}, null, 'default', () => '', TG)).toThrow(/DSI_UI/);
		expect(() => planOn({ DSI_UI: 'http://127.0.0.1:5180' }, null, 'default', () => '', TG)).toThrow(/DSI_UI/);
		expect(planOn({ DSI_UI: UP }, 3, 'default', (k, bot = 'default') => `/logs/${k}/${bot}`, TG)).toEqual({ slot: 3, port: 4390, upstream: UP, logPath: '/logs/3/default', bot: 'default', index: 0 });
		expect(() => planOn({}, 3, 'default', () => '', TG)).toThrow(/DSI_UI/); // DSI_UI is always the upstream
		expect(slotForThisFloor({ DSI_UI: UP }, null)).toBe(1);
		expect(slotForThisFloor({}, 4)).toBe(4);
		expect(() => slotForThisFloor({}, null)).toThrow(/DSI_UI/);
	});

	// ADR-0098 D1/D8, ADR-0105 D2: the port is the FACE's, never a literal inside the planner.
	it('the face decides the port: the same stamp plans 4190 for telegram-bot and 4150 for whatsapp-bot (bot i on 4k50 + i)', () => {
		const log = (k: number, bot = 'default') => `/logs/${k}/${bot}`;
		expect(planOn({ DSI_UI: UP }, null, 'default', log, TG)).toMatchObject({ slot: 1, port: 4190 });
		expect(planOn({ DSI_UI: UP }, null, 'whatsapp', log, WA)).toMatchObject({ slot: 1, port: 4150 });
		expect(planOn({ DSI_UI: UP }, 9, 'whatsapp', log, WA)).toMatchObject({ slot: 9, port: 4950 });
		expect(WA.statusUrlFor(1)).toBe('http://127.0.0.1:4150/');
		expect(WA.statusUrlFor(2, 3)).toBe('http://127.0.0.1:4253/');
	});
});

describe('isBotCommand / parseStatusBody — what counts as the bot (D5)', () => {
	it('command must contain telegram-bot AND the entry path; floor-cli and unrelated processes never qualify', () => {
		expect(isBotCommand(BOT_CMD, 'telegram-bot')).toBe(true);
		expect(isBotCommand('node something.ts', 'telegram-bot')).toBe(false);
		expect(isBotCommand('tsx /repo/packages/telegram-bot/src/floor-cli.ts status', 'telegram-bot')).toBe(false);
		expect(isBotCommand('node /repo/src/index.ts', 'telegram-bot')).toBe(false);
		expect(isBotCommand('', 'telegram-bot')).toBe(false);
		expect(isBotCommand(null, 'telegram-bot')).toBe(false);
	});

	// ADR-0093 D4 as amended by 0.1.1: the bot is spawned by plain node on dist/index.js in both
	// layouts, so --off must recognise it; a 0.1.0 bot (src/index.ts) or a pre-swap loader line still counts.
	it('the compiled spawn line counts in the installed layout and the checkout layout; src/index.ts (0.1.0), legacy loader and the floor-cli line are told apart (ADR-0093 D4, 0.1.1)', () => {
		const installed = 'node /Users/x/.nvm/versions/node/v26.12.1/lib/node_modules/@deepseek-insight/telegram-bot/dist/index.js';
		const checkout = 'node /Users/x/agentic-ai/deepseek-insight/packages/telegram-bot/dist/index.js';
		expect(isBotCommand(installed, 'telegram-bot')).toBe(true);
		expect(isBotCommand(checkout, 'telegram-bot')).toBe(true);
		expect(isBotCommand(installed.replace('/dist/index.js', '/src/index.ts'), 'telegram-bot')).toBe(true); // a 0.1.0 bot still running
		expect(isBotCommand(`node ${installed.replace('/dist/index.js', '/dist/floor-cli.js')} off`, 'telegram-bot')).toBe(false);
		expect(isBotCommand(`node ${installed.replace('/dist/index.js', '/src/floor-cli.ts')} off`, 'telegram-bot')).toBe(false);
		expect(isBotCommand(BOT_CMD, 'telegram-bot')).toBe(true); // legacy loader line from a pre-swap bot
	});

	// ADR-0098 D1: the package name is a parameter — one face's CLI never verifies (or signals) the other face's bot.
	it('pkgName tells the faces apart: a telegram-bot command line is not the whatsapp-bot and vice versa', () => {
		const waCmd = 'node /Users/x/agentic-ai/deepseek-insight/packages/whatsapp-bot/dist/index.js';
		const tgCmd = 'node /Users/x/agentic-ai/deepseek-insight/packages/telegram-bot/dist/index.js';
		expect(isBotCommand(tgCmd, 'whatsapp-bot')).toBe(false);
		expect(isBotCommand(BOT_CMD, 'whatsapp-bot')).toBe(false);
		expect(isBotCommand(waCmd, 'whatsapp-bot')).toBe(true);
		expect(isBotCommand(waCmd, 'telegram-bot')).toBe(false);
		expect(isBotCommand(`node ${waCmd.replace('/dist/index.js', '/dist/floor-cli.js')} off`, 'whatsapp-bot')).toBe(false);
		expect(isBotCommand(null, 'whatsapp-bot')).toBe(false);
	});

	it('only the exact identity body is a status; anything else is foreign', () => {
		expect(parseStatusBody(JSON.stringify(body(4242)))).toEqual(body(4242));
		expect(parseStatusBody(JSON.stringify(body(4242, { slot: null })))).toMatchObject({ slot: null });
		expect(parseStatusBody(JSON.stringify({ ok: false, pid: 4242 }))).toBeNull();
		expect(parseStatusBody(JSON.stringify({ ...body(4242), pid: '4242' }))).toBeNull();
		expect(parseStatusBody('<html>not the bot</html>')).toBeNull();
		expect(parseStatusBody('')).toBeNull();
	});
});

describe('runOn — spawn detached with the stamp as upstream (D3/D4), one bot per token (D6)', () => {
	it('DSI_UI 5175 → plans slot 1 / port 4190 / upstream 5175, spawns once with the log path, reports running', async () => {
		const f = fake({ env: { DSI_UI: UP } });
		f.commands[4242] = BOT_CMD;
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			f.answers[plan.slot] = { kind: 'status', status: body(4242) };
			return 4242;
		};
		expect(await runOn(f.e, null, TG, 'default')).toBe(0);
		expect(f.spawns).toHaveLength(1);
		expect(f.spawns[0]).toEqual({ slot: 1, port: 4190, upstream: UP, logPath: '/home/op/.dsi/logs/telegram-bot-1-default.log', bot: 'default', index: 0 });
		expect(f.said.at(-1)).toBe('running (slot 1, bot default, pid 4242, upstream http://127.0.0.1:5175, log /home/op/.dsi/logs/telegram-bot-1-default.log)');
	});

	it('unstamped without --slot → die-loud message, no spawn, exit 1', async () => {
		const f = fake({});
		expect(await runOn(f.e, null, TG, 'default')).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/not starting: DSI_UI/);
	});

	it('--slot 3 overrides the slot/port', async () => {
		const f = fake({ env: { DSI_UI: UP }, commands: { 5: BOT_CMD } });
		f.answers[3] = { kind: 'status', status: body(5, { slot: 3 }) };
		expect(await runOn(f.e, 3, TG, 'default')).toBe(0);
		expect(f.said[0]).toMatch(/already running \(slot 3, bot default, pid 5/);
	});

	it('on against an answering port → already running, no spawn, exit 0', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } }, commands: { 777: BOT_CMD } });
		expect(await runOn(f.e, null, TG, 'default')).toBe(0);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/already running/);
	});

	it('the port answers but the pid is NOT the bot → foreign, exit 1, no spawn', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } }, commands: { 777: 'node something.ts' } });
		expect(await runOn(f.e, null, TG, 'default')).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/names pid 777 but that process is not the bot/);
	});

	it('the port answers with something that is not the identity body → exit 1, no spawn', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'foreign', detail: 'HTTP 200: hello' } } });
		expect(await runOn(f.e, null, TG, 'default')).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/held by something that is not the bot/);
	});

	it('ANOTHER slot has a verified bot → refuse, name it, no spawn, exit 1 (one Telegram token)', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 2: { kind: 'status', status: body(88, { slot: 2, upstream: 'http://127.0.0.1:5275' }) } }, commands: { 88: BOT_CMD } });
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			return 1;
		};
		expect(await runOn(f.e, null, TG, 'default')).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/another floor.*slot 2, pid 88, upstream http:\/\/127\.0\.0\.1:5275/);
		expect(f.said[0]).toMatch(/--off slot 2 --bot default first/);
	});

	it('spawned but the port never answers within 5 s → exit 1, names the log', async () => {
		const f = fake({ env: { DSI_UI: UP } });
		f.e.spawnBot = () => 999;
		expect(await runOn(f.e, null, TG, 'default')).toBe(1);
		expect(f.said.at(-1)).toMatch(/did not answer within 5 s -- read .*telegram-bot-1-default\.log/);
	});
});

describe('runStatus — a report, never a gate (D6)', () => {
	it('renders up / down / foreign rows from canned answers, sweeps 1–9, exit 0', async () => {
		const f = fake({
			answers: {
				1: { kind: 'status', status: body(4242, { startedAt: '2026-12-02T16:00:00.000Z' }) }, // 65 s before the fake clock
				2: { kind: 'status', status: body(55, { slot: 2 }) },
				3: { kind: 'foreign', detail: 'HTTP 200: hello' }
			},
			commands: { 4242: BOT_CMD, 55: 'node something.ts' }
		});
		expect(await runStatus(f.e, null, TG)).toBe(0);
		const table = f.said[0]!;
		// header + rule + 9 rows, then one note line per foreign row (slots 2 and 3 here)
		const lines = table.split('\n');
		expect(lines.slice(0, 11)).toHaveLength(11);
		expect(lines.slice(11)).toEqual([
			'slot 2 default: status port names pid 55 but its command is not the bot command (node something.ts) -- --off will refuse',
			'slot 3 default: port held by something that is not the bot: HTTP 200: hello'
		]);
		expect(lines[0]).toMatch(/^slot\s+running\s+pid\s+uptime\s+upstream$/);
		expect(lines[2]).toMatch(/^1\s+up\s+4242\s+1m05s\s+http:\/\/127\.0\.0\.1:5175$/);
		expect(lines[3]).toMatch(/^2\s+foreign\s+55\s+—\s+http:\/\/127\.0\.0\.1:5175$/);
		expect(lines[4]).toMatch(/^3\s+foreign\s+—\s+—\s+—$/);
		expect(lines[5]).toMatch(/^4\s+down\s+—\s+—\s+—$/);
		expect(lines[10]).toMatch(/^9\s+down\s+—\s+—\s+—$/);
		expect(table).toMatch(/slot 2 default: .*--off will refuse/);
		expect(f.said[1]).toMatch(/^this floor: unstamped/);
	});

	it('names this floor from the stamp; --slot k narrows to one row', async () => {
		const f = fake({ env: { DSI_UI: UP } });
		expect(await runStatus(f.e, null, TG)).toBe(0);
		expect(f.said[1]).toBe('this floor: slot 1 (DSI_UI http://127.0.0.1:5175)');
		expect(await runStatus(f.e, 4, TG)).toBe(0);
		expect(f.said[2]!.split('\n')).toHaveLength(3);
	});

	it('formatUptime', () => {
		expect(formatUptime(0)).toBe('0s');
		expect(formatUptime(12_300)).toBe('12s');
		expect(formatUptime(65_000)).toBe('1m05s');
		expect(formatUptime(3_725_000)).toBe('1h02m');
	});
});

describe('runOff — only a verified pid is ever signalled (D5)', () => {
	it('dead port → no bot for this floor, exit 0, nothing signalled', async () => {
		const f = fake({ env: { DSI_UI: UP } });
		expect(await runOff(f.e, null, TG, 'default')).toBe(0);
		expect(f.kills).toHaveLength(0);
		expect(f.said[0]).toMatch(/^no bot for this floor \(slot 1, bot default -- http:\/\/127\.0\.0\.1:4190\/ closed\)$/);
	});

	it('unstamped without --slot → which floor?, exit 1', async () => {
		const f = fake({});
		expect(await runOff(f.e, null, TG, 'default')).toBe(1);
		expect(f.said[0]).toMatch(/^which floor\? .*DSI_UI/);
	});

	it('a pid whose command is node something.ts → refuse, name the pid, exit 1, NO kill', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } }, commands: { 777: 'node something.ts' } });
		f.markAlive(777);
		expect(await runOff(f.e, null, TG, 'default')).toBe(1);
		expect(f.kills).toHaveLength(0);
		expect(f.said[0]).toBe('refusing: http://127.0.0.1:4190/ names pid 777 but that process is not the bot default -- node something.ts (ADR-0091 D5)');
	});

	it('a vanished pid (ps empty) → refuse, exit 1', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } } });
		expect(await runOff(f.e, null, TG, 'default')).toBe(1);
		expect(f.kills).toHaveLength(0);
		expect(f.said[0]).toMatch(/no such process/);
	});

	it('a verified pid → SIGTERM, it exits → stopped, exit 0; no SIGKILL', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4242) } }, commands: { 4242: BOT_CMD } });
		f.markAlive(4242);
		expect(await runOff(f.e, null, TG, 'default')).toBe(0);
		expect(f.kills).toEqual([[4242, 'SIGTERM']]);
		expect(f.said).toEqual(['stopped (slot 1, bot default, pid 4242)']);
	});

	it('SIGTERM ignored → SIGKILL only after the 3 s timeout, and it is reported', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4242) } }, commands: { 4242: BOT_CMD } });
		f.markAlive(4242);
		f.ignoreSigterm();
		const start = f.e.now();
		expect(await runOff(f.e, null, TG, 'default')).toBe(0);
		expect(f.kills).toEqual([[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
		expect(f.e.now() - start).toBeGreaterThanOrEqual(OFF_TIMEOUT_MS);
		expect(f.said[0]).toBe('SIGTERM was ignored for 3 s -- sent SIGKILL to pid 4242');
		expect(f.said[1]).toBe('stopped (slot 1, bot default, pid 4242)');
	});

	it('--slot 2 targets slot 2', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 2: { kind: 'status', status: body(5, { slot: 2 }) } }, commands: { 5: BOT_CMD } });
		f.markAlive(5);
		expect(await runOff(f.e, 2, TG, 'default')).toBe(0);
		expect(f.said[0]).toBe('stopped (slot 2, bot default, pid 5)');
	});
});

describe('httpGet — the real HTTP path (node:http, not fetch: 4190 is a fetch-blocked port)', () => {
	async function freePort(): Promise<number> {
		const s = createServer();
		const port: number = await new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve((s.address() as { port: number }).port)));
		await new Promise((resolve) => s.close(() => resolve(null)));
		return port;
	}

	it('reads a real status listener; a refused connection and a timeout both reject (→ down)', async () => {
		const port = await freePort();
		const l = startStatusListener({ port, status: body(4242) });
		try {
			const res = await httpGet(`http://127.0.0.1:${port}/`);
			expect(res.status).toBe(200);
			expect(parseStatusBody(res.text)).toEqual(body(4242));
			expect((await httpGet(`http://127.0.0.1:${port}/x`)).status).toBe(404);
		} finally {
			await l.close();
		}
		await expect(httpGet(`http://127.0.0.1:${port}/`, 500)).rejects.toThrow();
		const silent = createServer();
		const sockets = new Set<import('node:net').Socket>();
		silent.on('connection', (s) => sockets.add(s));
		const silentPort: number = await new Promise((resolve) => silent.listen(0, '127.0.0.1', () => resolve((silent.address() as { port: number }).port)));
		try {
			await expect(httpGet(`http://127.0.0.1:${silentPort}/`, 150)).rejects.toThrow(/timeout/);
		} finally {
			for (const s of sockets) s.destroy(); // the destroyed client leaves a server-side socket; without this close() never calls back
			await new Promise((resolve) => silent.close(() => resolve(null)));
		}
	});
});

// ADR-0100 D2: a floor runs several declared bots; bot i answers on the i-th port of the band and carries
// --bot <name> on its command line. The declared bots arrive through the FaceConfig seam (botsFor) — floor-plan
// never reads settings — so these tests inject them the way the Telegram face will.
describe('--bot — one row, one port and one kill per declared bot (ADR-0100 D2)', () => {
	const OPS_CMD = 'node /repo/packages/telegram-bot/dist/index.js --bot ops';
	const DECLARED = [
		{ name: 'default', index: 0, preset: 'bot-std' },
		{ name: 'ops', index: 1, preset: 'bot-ops' }
	];
	const MANY: FaceConfig = { ...TG, botsFor: () => DECLARED };

	/** A world keyed by `slot:index`; records every port asked. */
	function fakeMany(init: Parameters<typeof fake>[0] = {}) {
		const f = fake(init);
		const answers: Record<string, Probe> = {};
		const asked: string[] = [];
		f.e.probe = async (slot, index = 0) => {
			asked.push(`${slot}:${index}`);
			return answers[`${slot}:${index}`] ?? { kind: 'down' };
		};
		f.e.logPathFor = (slot, bot = 'default') => `/home/op/.dsi/logs/telegram-bot-${slot}-${bot}.log`;
		return { ...f, answers, asked };
	}

	// BC-7′: a bot called default is an ordinary name — it too needs its own --bot argument. A kill is never ambiguous.
	it('isBotCommand — the --bot clause is uniform: every bot, default included, needs its own --bot argument', () => {
		const plain = 'node /repo/packages/telegram-bot/dist/index.js';
		expect(isBotCommand(OPS_CMD, 'telegram-bot', 'ops')).toBe(true);
		expect(isBotCommand(OPS_CMD, 'telegram-bot', 'default')).toBe(false);
		expect(isBotCommand(plain, 'telegram-bot', 'default')).toBe(false); // no bare process is any bot's (BC-7′)
		expect(isBotCommand(`${plain} --bot default`, 'telegram-bot', 'default')).toBe(true);
		expect(isBotCommand(BOT_CMD, 'telegram-bot', 'default')).toBe(true); // BOT_CMD itself carries --bot default
		expect(isBotCommand(OPS_CMD, 'telegram-bot', 'qa')).toBe(false);
		expect(isBotCommand(plain, 'telegram-bot', 'ops')).toBe(false);
		// the name is a whole argument: "ops" does not match a process started as "--bot ops-2"
		expect(isBotCommand(`${plain} --bot ops-2`, 'telegram-bot', 'ops')).toBe(false);
		expect(isBotCommand(`${plain} --bot=ops`, 'telegram-bot', 'ops')).toBe(true);
		// the base check still applies under a named bot
		expect(isBotCommand('node something.ts --bot ops', 'telegram-bot', 'ops')).toBe(false);
		expect(isBotCommand(`node /repo/packages/telegram-bot/dist/floor-cli.js on --bot ops`, 'telegram-bot', 'ops')).toBe(false);
		expect(isBotCommand(null, 'telegram-bot', 'ops')).toBe(false);
		// without a bot name the check is exactly what it was (ADR-0091 D5)
		expect(isBotCommand(OPS_CMD, 'telegram-bot')).toBe(true);
		expect(isBotCommand(`${plain} --bot=whatsapp`, 'whatsapp-bot', 'whatsapp')).toBe(false); // wrong package
		expect(isBotCommand('node /repo/packages/whatsapp-bot/dist/index.js --bot whatsapp', 'whatsapp-bot', 'whatsapp')).toBe(true);
		expect(isBotCommand('node /repo/packages/whatsapp-bot/dist/index.js', 'whatsapp-bot', 'whatsapp')).toBe(false);
	});

	it('parseArgs: --bot ops and --bot=ops; nothing, a malformed name or a second --bot dies loud', () => {
		expect(parseArgs(['on', '--bot', 'ops'])).toEqual({ verb: 'on', slot: null, bot: 'ops' });
		expect(parseArgs(['off', '--slot', '2', '--bot=ops'])).toEqual({ verb: 'off', slot: 2, bot: 'ops' });
		expect(parseArgs(['status', '--bot', 'ops'])).toEqual({ verb: 'status', slot: null, bot: 'ops' });
		expect(parseArgs(['on', '--bot', 'default']).bot).toBe('default');
		expect(() => parseArgs(['on', '--bot'])).toThrow(/--bot needs a name \(got nothing\)/);
		expect(() => parseArgs(['on', '--bot='])).toThrow(/--bot needs a name/);
		for (const bad of ['Ops', '1a', 'a_b', 'a'.repeat(33), 'ops bot', '']) {
			expect(() => parseArgs(['on', '--bot', bad]), JSON.stringify(bad)).toThrow(/--bot needs a name matching \^\[a-z\]\[a-z0-9-\]/);
		}
		expect(() => parseArgs(['on', '--bot', 'ops', '--bot', 'qa'])).toThrow(/--bot given twice \(ops, qa\)/);
		expect(() => parseArgs(['on', '--bots', 'ops'])).toThrow(/unexpected argument/);
	});

	it('planOn with --bot ops → slot 1 / port 4192 / the ops log; --bot default is an ordinary named plan on 4190 (BC-7′)', () => {
		const log = (k: number, bot = 'default') => `/logs/${k}/${bot}`;
		expect(planOn({ DSI_UI: UP }, null, 'ops', log, MANY)).toEqual({ slot: 1, port: 4192, upstream: UP, logPath: '/logs/1/ops', bot: 'ops', index: 1 });
		expect(planOn({ DSI_UI: UP }, 9, 'ops', log, MANY)).toMatchObject({ slot: 9, port: 4992, bot: 'ops', index: 1 });
		// every plan carries bot and index — no bare-named path remains (ADR-0100 D2 as amended)
		expect(planOn({ DSI_UI: UP }, null, 'default', log, MANY)).toEqual({ slot: 1, port: 4190, upstream: UP, logPath: '/logs/1/default', bot: 'default', index: 0 });
		expect(planOn({ DSI_UI: UP }, null, 'default', log, TG)).toEqual({ slot: 1, port: 4190, upstream: UP, logPath: '/logs/1/default', bot: 'default', index: 0 });
	});

	it('a name the face does not declare dies loud naming the declared bots', () => {
		const log = () => '';
		expect(() => planOn({ DSI_UI: UP }, null, 'ghost', log, MANY)).toThrow(/no bot named "ghost" — declared: default, ops \(ADR-0100 D1\)/);
		// a one-bot face declares exactly its one bot; whatsapp is not declared on the telegram face and vice versa
		expect(() => planOn({ DSI_UI: UP }, null, 'ops', log, TG)).toThrow(/no bot named "ops" — declared: default/);
		expect(() => planOn({ DSI_UI: UP }, null, 'default', log, WA)).toThrow(/no bot named "default" — declared: whatsapp/);
		expect(parseArgs([]).bot).toBeNull(); // --bot absent → null → on/off refuse (ADR-0100 D2 as amended)
	});

	it('runStatus renders a bot column with one row per declared bot, each asked on ITS port', async () => {
		const f = fakeMany();
		f.answers['1:0'] = { kind: 'status', status: body(4242, { bot: 'default' }) };
		f.commands[4242] = DEFAULT_CMD;
		expect(await runStatus(f.e, 1, MANY)).toBe(0);
		const lines = f.said[0]!.split('\n');
		expect(lines).toHaveLength(4); // header + rule + two bots
		expect(lines[0]).toMatch(/^slot\s+bot\s+running\s+pid\s+uptime\s+upstream$/);
		expect(lines[2]).toMatch(/^1\s+default\s+up\s+4242\s+1m05s\s+http:\/\/127\.0\.0\.1:5175$/);
		expect(lines[3]).toMatch(/^1\s+ops\s+down\s+—\s+—\s+—$/);
		expect(f.asked.sort()).toEqual(['1:0', '1:1']);
		// the sweep: every slot × every declared bot
		f.said.length = 0;
		f.asked.length = 0;
		expect(await runStatus(f.e, null, MANY)).toBe(0);
		expect(f.asked).toHaveLength(18);
		expect(f.said[0]!.split('\n')).toHaveLength(20);
		// --bot ops keeps only that bot's row
		f.said.length = 0;
		f.asked.length = 0;
		expect(await runStatus(f.e, 1, MANY, 'ops')).toBe(0);
		expect(f.asked).toEqual(['1:1']);
		expect(f.said[0]!.split('\n')).toHaveLength(3);
	});

	it('a face that declares ONE bot prints the unchanged table — no bot column; renderTable takes showBot explicitly, derived from the list not from a word', async () => {
		const f = fakeMany();
		const ONE: FaceConfig = { ...TG, botsFor: () => [{ name: 'default', index: 0, preset: 'bot-std' }] };
		expect(await runStatus(f.e, 1, ONE)).toBe(0);
		expect(f.said[0]!.split('\n')).toHaveLength(3);
		expect(f.said[0]).toMatch(/^slot\s+running\s+pid\s+uptime\s+upstream\n[- ]+\n1\s+down\s+—\s+—\s+—$/);
		expect(f.said[0]).not.toMatch(/\bdefault\b/);
		expect(renderTable([{ slot: 1, bot: 'default', state: 'down', pid: null, uptimeMs: null, upstream: null, note: '' }], false)).not.toMatch(/\bdefault\b/);
		// showBot is required: a one-bot face called whatsapp prints no column either; the note line always names the bot
		expect(renderTable([{ slot: 1, bot: 'whatsapp', state: 'down', pid: null, uptimeMs: null, upstream: null, note: '' }], false)).not.toMatch(/\bwhatsapp\b/);
		expect(renderTable([{ slot: 1, bot: 'whatsapp', state: 'foreign', pid: 1, uptimeMs: null, upstream: null, note: 'x' }], false)).toMatch(/^slot 1 whatsapp: x$/m);
	});

	it('a port answering for ANOTHER bot than the row declares is foreign, and --off will refuse it', async () => {
		const f = fakeMany({ commands: { 77: OPS_CMD } });
		f.answers['1:0'] = { kind: 'status', status: body(77, { bot: 'ops' }) };
		expect(await runStatus(f.e, 1, MANY)).toBe(0);
		expect(f.said[0]).toMatch(/^1\s+default\s+foreign\s+77\s+—\s+http/m);
		expect(f.said[0]).toContain('slot 1 default: status port answers for bot "ops" but this row is bot "default" -- --off will refuse');
	});

	it('runOn --bot ops asks 4192, is NOT refused by the running default bot, and spawns a plan carrying bot ops', async () => {
		const f = fakeMany({ env: { DSI_UI: UP }, commands: { 4242: BOT_CMD } });
		f.answers['1:0'] = { kind: 'status', status: body(4242, { bot: 'default' }) }; // the first bot is up and untouched
		f.commands[4242] = DEFAULT_CMD;
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			f.answers[`1:${plan.index}`] = { kind: 'status', status: body(5151, { bot: plan.bot ?? 'ops' }) };
			f.commands[5151] = OPS_CMD;
			return 5151;
		};
		expect(await runOn(f.e, null, MANY, 'ops')).toBe(0);
		expect(f.spawns).toEqual([{ slot: 1, port: 4192, upstream: UP, logPath: '/home/op/.dsi/logs/telegram-bot-1-ops.log', bot: 'ops', index: 1 }]);
		expect(f.said[0]).toMatch(/^spawned pid 5151 \(slot 1, bot ops, upstream http:\/\/127\.0\.0\.1:5175, log .*telegram-bot-1-ops\.log\) -- waiting for http:\/\/127\.0\.0\.1:4192\/$/);
		expect(f.said[1]).toBe('running (slot 1, bot ops, pid 5151, upstream http://127.0.0.1:5175, log /home/op/.dsi/logs/telegram-bot-1-ops.log)');
	});

	it('bare runOn (no --bot) is a usage error: exit 1, NOTHING spawned, the message names the declared bots (ADR-0100 D2 as amended)', async () => {
		const f = fakeMany({ env: { DSI_UI: UP } });
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			return 4242;
		};
		expect(await runOn(f.e, null, MANY, null)).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said).toEqual(['--bot <name> is required — which bot? declared: default, ops']);
		// same via the CLI entry point
		const g = fakeMany({ env: { DSI_UI: UP } });
		expect(await main(['on'], g.e, MANY)).toBe(1);
		expect(g.spawns).toHaveLength(0);
		expect(g.said[0]).toBe('--bot <name> is required — which bot? declared: default, ops');
		// unstamped floor: still a usage error, naming --slot too
		const h = fakeMany({});
		expect(await main(['on'], h.e, MANY)).toBe(1);
		expect(h.spawns).toHaveLength(0);
		expect(h.said[0]).toMatch(/--bot <name> is required/);
	});

	it('on --bot ops while ops already runs → already running; --bot ghost → not starting, exit 1, no spawn', async () => {
		const f = fakeMany({ env: { DSI_UI: UP }, commands: { 5151: OPS_CMD } });
		f.answers['1:1'] = { kind: 'status', status: body(5151, { bot: 'ops' }) };
		expect(await runOn(f.e, null, MANY, 'ops')).toBe(0);
		expect(f.said).toEqual(['already running (slot 1, bot ops, pid 5151, upstream http://127.0.0.1:5175)']);
		const g = fakeMany({ env: { DSI_UI: UP } });
		expect(await runOn(g.e, null, MANY, 'ghost')).toBe(1);
		expect(g.spawns).toHaveLength(0);
		expect(g.said[0]).toMatch(/^not starting: no bot named "ghost" — declared: default, ops/);
	});

	// ADR-0091 D6 as amended (per token): another floor running THIS bot is the same token → refuse;
	// another floor running a different declared bot is a different token → not a collision.
	it('one token = one live bot, per bot: another floor running the same bot refuses; a different bot does not', async () => {
		const same = fakeMany({ env: { DSI_UI: UP }, commands: { 88: OPS_CMD } });
		same.answers['2:1'] = { kind: 'status', status: body(88, { slot: 2, bot: 'ops', upstream: 'http://127.0.0.1:5275' }) };
		expect(await runOn(same.e, null, MANY, 'ops')).toBe(1);
		expect(same.spawns).toHaveLength(0);
		expect(same.said[0]).toMatch(/another floor's bot ops is already running -- slot 2, pid 88, upstream http:\/\/127\.0\.0\.1:5275/);
		expect(same.said[0]).toMatch(/--off slot 2 --bot ops first/);
		const other = fakeMany({ env: { DSI_UI: UP }, commands: { 99: DEFAULT_CMD } });
		other.answers['2:0'] = { kind: 'status', status: body(99, { slot: 2, bot: 'default' }) };
		other.e.spawnBot = (plan) => {
			other.spawns.push(plan);
			other.answers['1:1'] = { kind: 'status', status: body(5151, { bot: 'ops' }) };
			other.commands[5151] = OPS_CMD;
			return 5151;
		};
		expect(await runOn(other.e, null, MANY, 'ops')).toBe(0);
		expect(other.spawns).toHaveLength(1);
	});

	// BC-8, the live shape: `floor off --bot ops` takes only the ops process; the default bot's port is never asked.
	it('runOff --bot ops asks only 4192 and stops the ops pid — the default bot on 4190 is untouched', async () => {
		const f = fakeMany({ env: { DSI_UI: UP }, commands: { 4242: DEFAULT_CMD, 5151: OPS_CMD } });
		f.answers['1:0'] = { kind: 'status', status: body(4242, { bot: 'default' }) };
		f.answers['1:1'] = { kind: 'status', status: body(5151, { bot: 'ops' }) };
		f.markAlive(4242);
		f.markAlive(5151);
		expect(await runOff(f.e, null, MANY, 'ops')).toBe(0);
		expect(f.asked).toEqual(['1:1']);
		expect(f.kills).toEqual([[5151, 'SIGTERM']]);
		expect(f.said).toEqual(['stopped (slot 1, bot ops, pid 5151)']);
		expect(f.alive.has(4242)).toBe(true);
	});

	it('default --off refuses a process started with --bot ops, and ops --off refuses a process without it — two ordinary names (BC-7′)', async () => {
		const a = fakeMany({ env: { DSI_UI: UP }, commands: { 77: OPS_CMD } });
		a.answers['1:0'] = { kind: 'status', status: body(77) };
		a.markAlive(77);
		expect(await runOff(a.e, null, MANY, 'default')).toBe(1);
		expect(a.kills).toHaveLength(0);
		expect(a.said[0]).toBe('refusing: http://127.0.0.1:4190/ names pid 77 but that process is not the bot default -- ' + OPS_CMD + ' (ADR-0091 D5)');
		const b = fakeMany({ env: { DSI_UI: UP }, commands: { 77: BOT_CMD } });
		b.answers['1:1'] = { kind: 'status', status: body(77) };
		b.markAlive(77);
		expect(await runOff(b.e, null, MANY, 'ops')).toBe(1);
		expect(b.kills).toHaveLength(0);
		expect(b.said[0]).toBe('refusing: http://127.0.0.1:4192/ names pid 77 but that process is not the bot ops -- ' + BOT_CMD + ' (ADR-0091 D5)');
	});

	it('off --bot ops with no ops running → no bot for this floor (4192 closed), exit 0; --bot ghost → exit 1 naming it', async () => {
		const f = fakeMany({ env: { DSI_UI: UP } });
		expect(await runOff(f.e, null, MANY, 'ops')).toBe(0);
		expect(f.asked).toEqual(['1:1']);
		expect(f.said).toEqual(['no bot for this floor (slot 1, bot ops -- http://127.0.0.1:4192/ closed)']);
		const g = fakeMany({ env: { DSI_UI: UP } });
		expect(await runOff(g.e, null, MANY, 'ghost')).toBe(1);
		expect(g.kills).toHaveLength(0);
		expect(g.said[0]).toBe('which floor? no bot named "ghost" — declared: default, ops (ADR-0100 D1)');
		const h = fakeMany({});
		expect(await runOff(h.e, 2, MANY, 'ghost')).toBe(1);
		expect(h.said[0]).toMatch(/^no bot named "ghost"/);
	});

	it('main dispatches --bot to every verb and a malformed --bot dies loud before any effect', async () => {
		const f = fakeMany({ env: { DSI_UI: UP }, commands: { 5151: OPS_CMD } });
		f.answers['1:1'] = { kind: 'status', status: body(5151, { bot: 'ops' }) };
		f.markAlive(5151);
		expect(await main(['off', '--bot', 'ops'], f.e, MANY)).toBe(0);
		expect(f.kills).toEqual([[5151, 'SIGTERM']]);
		expect(await main(['status', '--slot', '1', '--bot', 'ops'], f.e, MANY)).toBe(0);
		expect(f.asked.at(-1)).toBe('1:1');
		expect(await main(['on', '--bot', 'Ops'], f.e, MANY)).toBe(1);
		expect(f.said.at(-1)).toMatch(/--bot needs a name matching/);
	});
});

// ─── ADR-0105 The Second Number — W1 ───────────────────────────────────────────
// A WhatsApp-shaped face: several bots, bare on/off, a pairing column, its own identity sentence.
const WAM: FaceConfig = {
	pkgName: 'whatsapp-bot',
	portForSlot: whatsappPortForSlot,
	statusUrlFor: whatsappStatusUrl,
	botsFor: () => [
		{ name: 'whatsapp', index: 0, preset: 'bot-std' },
		{ name: 'sales', index: 1, preset: 'bot-ops' },
		{ name: 'ops', index: 2, preset: 'bot-coder' }
	],
	bareOn: true,
	showsPairing: true,
	pair: async () => 7
};

// The identity sentence rides the EFFECTS (FloorEffects.identityNote), not the face.
const WA_IDENTITY_NOTE = 'One WhatsApp number = one live bot (ADR-0105 D7)';

const WA_CMD = (bot: string): string => `node /repo/packages/whatsapp-bot/dist/index.js --bot ${bot}`;

/** Fake world keyed by PORT (the slot-keyed one above cannot tell three bots of one floor apart). */
function fakePorts(init: { env?: Record<string, string | undefined>; unpaired?: string[]; answers?: Record<number, Probe> } = {}) {
	let t = Date.parse('2026-12-02T16:01:05.000Z');
	const answers: Record<number, Probe> = { ...init.answers };
	const commands: Record<number, string | null> = {};
	const said: string[] = [];
	const spawns: OnPlan[] = [];
	const kills: number[] = [];
	const unpaired = new Set(init.unpaired ?? []);
	const e: FloorEffects = {
		env: init.env ?? {},
		probe: async (_slot, index = 0) => answers[whatsappPortForSlot(_slot, index)] ?? { kind: 'down' },
		spawnBot: (plan) => {
			spawns.push(plan);
			return 100 + plan.port;
		},
		psCommand: (pid) => commands[pid] ?? null,
		kill: (pid) => {
			kills.push(pid);
		},
		isAlive: () => false,
		sleep: async (ms) => {
			t += ms;
		},
		now: () => t,
		logPathFor: (slot, bot) => `/home/op/.dsi/logs/whatsapp-bot-${slot}-${bot}.log`,
		pairingFor: (_slot, bot) => (unpaired.has(bot) ? 'unpaired' : 'paired'),
		identityNote: WA_IDENTITY_NOTE,
		say: (line) => said.push(line)
	};
	return { e, said, spawns, kills, answers, commands, unpaired };
}

/** Wire a running, verified bot on slot 1. */
function upBot(f: ReturnType<typeof fakePorts>, bot: string, index: number, pid: number): void {
	f.answers[whatsappPortForSlot(1, index)] = { kind: 'status', status: body(pid, { bot, number: '6281' + index }) };
	f.commands[pid] = WA_CMD(bot);
}

describe('ADR-0105 D7 — parseStatusBody carries the paired number through (the guard reads it)', () => {
	it('a string number and an explicit null pass; an absent key stays absent; a non-string is dropped', () => {
		expect(parseStatusBody(JSON.stringify(body(7, { bot: 'sales', number: '6281234' })))?.number).toBe('6281234');
		expect(parseStatusBody(JSON.stringify(body(7, { bot: 'ops', number: null })))?.number).toBeNull();
		expect('number' in (parseStatusBody(JSON.stringify(body(7))) ?? {})).toBe(false); // Telegram's body: no key
		expect('number' in (parseStatusBody(JSON.stringify({ ...body(7), number: 42 })) ?? {})).toBe(false);
	});
});

describe('ADR-0105 D4 — parseArgs: pair / unpair are verbs; pair carries --allow and --preset', () => {
	it('pair and unpair parse; pair collects --allow (repeatable) and --preset', () => {
		expect(parseArgs(['pair', '--bot', 'sales', '--allow', '6281'])).toEqual({ verb: 'pair', slot: null, bot: 'sales', allow: ['6281'], preset: null });
		expect(parseArgs(['pair', '--bot', 'sales', '--allow', '6281', '--allow=6282', '--preset', 'bot-coder', '--slot', '2'])).toEqual({
			verb: 'pair',
			slot: 2,
			bot: 'sales',
			allow: ['6281', '6282'],
			preset: 'bot-coder'
		});
		expect(parseArgs(['unpair', '--bot', 'sales'])).toEqual({ verb: 'unpair', slot: null, bot: 'sales' });
	});

	it('pair without --bot, with a bad number or a bad preset dies loud naming the flag', () => {
		// the planner no longer requires --bot at parse time (ADR-0105 D4): the FACE refuses a pair without a bot
		expect(parseArgs(['pair', '--allow', '6281'])).toEqual({ verb: 'pair', slot: null, bot: null, allow: ['6281'], preset: null });
		expect(() => parseArgs(['pair', '--bot', 'sales', '--allow', '+6281'])).toThrow(/--allow needs a number/);
		expect(() => parseArgs(['pair', '--bot', 'sales', '--allow'])).toThrow(/--allow needs a number/);
		expect(() => parseArgs(['pair', '--bot', 'sales', '--preset', 'Bad'])).toThrow(/--preset needs a name/);
		expect(() => parseArgs(['on', '--bot', 'sales', '--allow', '6281'])).toThrow(/unexpected argument/);
		expect(() => parseArgs(['unpair', '--bot', 'sales', '--allow', '6281'])).toThrow(/unexpected argument/);
	});
});

describe('ADR-0105 D6 — bare on/off = every declared bot (bareOn face); Telegram keeps --bot required', () => {
	it('on with no --bot on a bareOn: false face still exits 1 with the --bot-required line (Telegram, unchanged)', async () => {
		const f = fake({ env: { DSI_UI: UP } });
		expect(await runOn(f.e, null, TG, null)).toBe(1);
		expect(f.said[0]).toBe('--bot <name> is required — which bot? declared: default');
		expect(await runOff(f.e, null, TG, null)).toBe(1);
		expect(f.spawns).toHaveLength(0);
	});

	it('on with no --bot on a WhatsApp face with three declared bots spawns the two paired ones, skips the unpaired one, exit 0', async () => {
		const f = fakePorts({ env: { DSI_UI: UP }, unpaired: ['ops'] });
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			upBot(f, plan.bot, plan.index, 500 + plan.index);
			return 500 + plan.index;
		};
		expect(await runOn(f.e, null, WAM, null)).toBe(0);
		expect(f.spawns.map((p) => p.bot)).toEqual(['whatsapp', 'sales']);
		expect(f.spawns.map((p) => p.port)).toEqual([4150, 4151]);
		expect(f.said.filter((l) => l.startsWith('slot 1, bot whatsapp: ')).length).toBe(2); // spawned … + running …
		expect(f.said).toContain('slot 1, bot whatsapp: running (slot 1, bot whatsapp, pid 500, upstream http://127.0.0.1:5175, log /home/op/.dsi/logs/whatsapp-bot-1-whatsapp.log)');
		expect(f.said).toContain('slot 1, bot sales: running (slot 1, bot sales, pid 501, upstream http://127.0.0.1:5175, log /home/op/.dsi/logs/whatsapp-bot-1-sales.log)');
		expect(f.said).toContain('skipped (slot 1, bot ops) — not paired — /dsi-whatsapp --pair --bot ops');
	});

	it('the same with one bot whose port is foreign: that bot is refused, the others still start, exit 1', async () => {
		const f = fakePorts({ env: { DSI_UI: UP }, unpaired: ['ops'] });
		f.answers[4151] = { kind: 'foreign', detail: 'HTTP 200: hello' };
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			upBot(f, plan.bot, plan.index, 500 + plan.index);
			return 500 + plan.index;
		};
		expect(await runOn(f.e, null, WAM, null)).toBe(1);
		expect(f.spawns.map((p) => p.bot)).toEqual(['whatsapp']);
		expect(f.said).toContain('slot 1, bot sales: not starting: http://127.0.0.1:4151/ is held by something that is not the bot (HTTP 200: hello) -- stop it yourself');
	});

	it('on --bot ops (explicit) for an unpaired bot is skipped too, exit 0, nothing spawned; startBot is the unchecked path pair uses', async () => {
		const f = fakePorts({ env: { DSI_UI: UP }, unpaired: ['ops'] });
		expect(await runOn(f.e, null, WAM, 'ops')).toBe(0);
		expect(f.spawns).toHaveLength(0);
		expect(f.said).toEqual(['skipped (slot 1, bot ops) — not paired — /dsi-whatsapp --pair --bot ops']);
		expect(await startBot(f.e, null, WAM, 'ops')).toBe(1); // spawned, nothing answered yet — the pair window is the bot's
		expect(f.spawns.map((p) => p.bot)).toEqual(['ops']);
	});

	it('bare on with an unstamped floor and no --slot dies loud naming the floor; nothing spawned', async () => {
		const f = fakePorts({});
		expect(await runOn(f.e, null, WAM, null)).toBe(1);
		expect(f.said[0]).toMatch(/^which floor\? .*DSI_UI/);
		expect(f.spawns).toHaveLength(0);
	});

	it('off with no --bot stops every running bot and says no bot for a down one, exit 0', async () => {
		const f = fakePorts({ env: { DSI_UI: UP } });
		upBot(f, 'whatsapp', 0, 700);
		upBot(f, 'ops', 2, 702);
		expect(await runOff(f.e, null, WAM, null)).toBe(0);
		expect(f.kills).toEqual([700, 702]);
		expect(f.said).toEqual(['slot 1, bot whatsapp: stopped (slot 1, bot whatsapp, pid 700)', 'slot 1, bot sales: no bot for this floor (slot 1, bot sales -- http://127.0.0.1:4151/ closed)', 'slot 1, bot ops: stopped (slot 1, bot ops, pid 702)']);
	});
});

describe('ADR-0105 D7 — the other-floor refusal carries the identity sentence of the face', () => {
	it('WhatsApp: One WhatsApp number = one live bot (ADR-0105 D7); the Telegram default sentence is unchanged', async () => {
		const f = fakePorts({ env: { DSI_UI: UP } });
		f.answers[whatsappPortForSlot(2, 1)] = { kind: 'status', status: body(88, { slot: 2, bot: 'sales', upstream: 'http://127.0.0.1:5275' }) };
		f.commands[88] = WA_CMD('sales');
		expect(await runOn(f.e, null, WAM, 'sales')).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/^not starting: another floor's bot sales is already running -- slot 2, pid 88, upstream http:\/\/127\.0\.0\.1:5275\. One WhatsApp number = one live bot \(ADR-0105 D7\); --off slot 2 --bot sales first\.$/);

		const g = fake({ env: { DSI_UI: UP }, answers: { 2: { kind: 'status', status: body(88, { slot: 2, upstream: 'http://127.0.0.1:5275' }) } }, commands: { 88: BOT_CMD } });
		expect(await runOn(g.e, null, TG, 'default')).toBe(1);
		expect(g.said[0]).toMatch(/One Telegram token = one live bot \(ADR-0091 D6\); --off slot 2 --bot default first\.$/);
		expect(DEFAULT_IDENTITY_NOTE).toBe('One Telegram token = one live bot (ADR-0091 D6)');
	});
});

describe('ADR-0105 D4/D5 — main dispatches pair / unpair to the seam of the face', () => {
	it('a face without pair answers the usage line and exits 1', async () => {
		const f = fake({});
		expect(await main(['pair', '--bot', 'sales'], f.e, TG, 'usage: test')).toBe(1);
		expect(f.said).toEqual(['unknown command "pair" — usage: test']);
		expect(await main(['unpair', '--bot', 'sales'], f.e, TG, 'usage: test')).toBe(1);
	});

	it('a face with pair: the hook is called once per verb with the effects and the parsed args; its exit code is returned', async () => {
		const f = fake({});
		const calls: unknown[] = [];
		const face: FaceConfig = { ...WAM, pair: async (e, args) => {
			calls.push([e, args]);
			return 0;
		} };
		expect(await main(['pair', '--bot', 'sales', '--allow', '6281', '--preset', 'bot-ops'], f.e, face)).toBe(0);
		expect(await main(['unpair', '--bot', 'sales', '--slot', '3'], f.e, face)).toBe(0);
		expect(calls).toEqual([
			[f.e, { verb: 'pair', slot: null, bot: 'sales', allow: ['6281'], preset: 'bot-ops' }],
			[f.e, { verb: 'unpair', slot: 3, bot: 'sales' }]
		]);
		const g = fake({});
		expect(await main(['pair', '--bot', 'sales'], g.e, WAM)).toBe(7);
	});
});

describe('ADR-0105 D6 — the status table prints a pairing column only when the face asks for it', () => {
	it('WhatsApp: slot · bot · pairing · running …; the Telegram table has no such column', async () => {
		const f = fakePorts({ env: { DSI_UI: UP }, unpaired: ['ops'] });
		upBot(f, 'whatsapp', 0, 700);
		expect(await runStatus(f.e, 1, WAM, null)).toBe(0);
		const [head, rule, r1, r2, r3] = f.said[0]!.split('\n');
		expect(head!.replace(/\s+/g, ' ')).toBe('slot bot pairing running pid uptime upstream');
		expect(rule).toMatch(/^-+/);
		expect(r1!.replace(/\s+/g, ' ')).toMatch(/^1 whatsapp paired up 700 /);
		expect(r2!.replace(/\s+/g, ' ')).toBe('1 sales paired down — — —');
		expect(r3!.replace(/\s+/g, ' ')).toBe('1 ops unpaired down — — —');

		const g = fake({ env: { DSI_UI: UP } });
		g.e.pairingFor = () => 'unpaired';
		expect(await runStatus(g.e, 1, TG, null)).toBe(0);
		expect(g.said[0]).not.toMatch(/pairing/);
		expect(g.said[0]!.split('\n')[0]).toBe('slot  running  pid  uptime  upstream');
	});
});
describe('ADR-0116 D5 — FloorEffects.beforeSpawn lazy pre-spawn gate', () => {
	it('allows spawnBot to proceed when beforeSpawn returns null and receives the OnPlan', async () => {
		const f = fakePorts({ env: { DSI_UI: UP } });
		const seen: string[] = [];
		f.e.beforeSpawn = (plan) => {
			seen.push(`${plan.slot}:${plan.bot}:${plan.port}`);
			return null;
		};
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			upBot(f, plan.bot, plan.index, 601);
			return 601;
		};
		expect(await runOn(f.e, null, WAM, 'sales')).toBe(0);
		expect(seen).toEqual(['1:sales:4151']);
		expect(f.spawns).toHaveLength(1);
	});

	it('emits refusal line, exits 1, and never calls spawnBot when beforeSpawn returns a string', async () => {
		const f = fakePorts({ env: { DSI_UI: UP } });
		f.e.beforeSpawn = () => 'not starting: cannot write dsitoken to ~/.dsi/settings.yaml';
		expect(await runOn(f.e, null, WAM, 'sales')).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said).toEqual(['not starting: cannot write dsitoken to ~/.dsi/settings.yaml']);
	});

	it('is NOT invoked on unpaired-skip, already-running, foreign-port, or other-floor collision', async () => {
		let calls = 0;
		const count = () => { calls += 1; return null; };

		// 1. unpaired-skip (explicit and bare on)
		const f1 = fakePorts({ env: { DSI_UI: UP }, unpaired: ['ops'] });
		f1.e.beforeSpawn = count;
		expect(await runOn(f1.e, null, WAM, 'ops')).toBe(0);
		expect(calls).toBe(0);

		// 2. already running on own port
		const f2 = fakePorts({ env: { DSI_UI: UP } });
		upBot(f2, 'sales', 1, 701);
		f2.e.beforeSpawn = count;
		expect(await runOn(f2.e, null, WAM, 'sales')).toBe(0);
		expect(calls).toBe(0);

		// 3. foreign process holding own port
		const f3 = fakePorts({ env: { DSI_UI: UP } });
		f3.answers[4151] = { kind: 'foreign', detail: 'HTTP 200: hi' };
		f3.e.beforeSpawn = count;
		expect(await runOn(f3.e, null, WAM, 'sales')).toBe(1);
		expect(calls).toBe(0);

		// 4. another floor already running the bot
		const f4 = fakePorts({ env: { DSI_UI: UP } });
		f4.answers[whatsappPortForSlot(2, 1)] = { kind: 'status', status: body(88, { slot: 2, bot: 'sales', upstream: 'http://127.0.0.1:5275' }) };
		f4.commands[88] = WA_CMD('sales');
		f4.e.beforeSpawn = count;
		expect(await runOn(f4.e, null, WAM, 'sales')).toBe(1);
		expect(calls).toBe(0);
	});
});

describe('ADR-0117 D5 — honest live-port pairing probe in runOn and runStatus', () => {
	it('named runOn returns already running (exit 0) when live verified port is up despite missing disk creds', async () => {
		const f = fakePorts({ env: { DSI_UI: UP }, unpaired: ['whatsapp'] });
		upBot(f, 'whatsapp', 0, 777);
		expect(await runOn(f.e, null, WAM, 'whatsapp')).toBe(0);
		expect(f.spawns).toHaveLength(0);
		expect(f.said).toEqual(['already running (slot 1, bot whatsapp, pid 777, upstream http://127.0.0.1:5175)']);
	});

	it('bare runOn returns already running (exit 0) for a live verified bot whose disk creds disappeared while still skipping down unpaired bots', async () => {
		const f = fakePorts({ env: { DSI_UI: UP }, unpaired: ['whatsapp', 'ops'] });
		upBot(f, 'whatsapp', 0, 777);
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			upBot(f, plan.bot, plan.index, 500 + plan.index);
			return 500 + plan.index;
		};
		expect(await runOn(f.e, null, WAM, null)).toBe(0);
		expect(f.spawns.map((p) => p.bot)).toEqual(['sales']);
		expect(f.said).toContain('slot 1, bot whatsapp: already running (slot 1, bot whatsapp, pid 777, upstream http://127.0.0.1:5175)');
		expect(f.said).toContain('skipped (slot 1, bot ops) — not paired — /dsi-whatsapp --pair --bot ops');
	});

	it('runStatus marks a live up bot with a non-empty number as paired even if disk pairingFor returns unpaired', async () => {
		const f = fakePorts({ env: { DSI_UI: UP }, unpaired: ['whatsapp', 'sales', 'ops'] });
		upBot(f, 'whatsapp', 0, 700); // status.number = '62810'
		// Live bot still in pairing mode (number: null) remains unpaired
		f.answers[whatsappPortForSlot(1, 1)] = { kind: 'status', status: body(701, { bot: 'sales', number: null }) };
		f.commands[701] = WA_CMD('sales');
		expect(await runStatus(f.e, 1, WAM, null)).toBe(0);
		const [, , r1, r2, r3] = f.said[0]!.split('\n');
		expect(r1!.replace(/\s+/g, ' ')).toMatch(/^1 whatsapp paired up 700 /);
		expect(r2!.replace(/\s+/g, ' ')).toMatch(/^1 sales unpaired up 701 /);
		expect(r3!.replace(/\s+/g, ' ')).toBe('1 ops unpaired down — — —');
	});
});

// ─── ADR-0133 Amendment 2 (D14) — the model's hand ───────────────────────────
describe('cadence — the model\'s hand carried to the bot\'s ONE write route (ADR-0133 Amendment 2, D14)', () => {
	const NEXT = new Date(2026, 11, 19, 16, 51).getTime();
	const hhmm = (t: number): string => `${String(new Date(t).getHours()).padStart(2, '0')}:${String(new Date(t).getMinutes()).padStart(2, '0')}`;
	/** Telegram slot 1: the port answers for bot `default` AND pid 4242's command line is the bot's. */
	const tgUp = (): ReturnType<typeof fake> =>
		fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4242, { bot: 'default' }) } }, commands: { 4242: DEFAULT_CMD } });
	/** A recording httpPost: every call is kept and answered from `replies` in order (the last one repeats). */
	const recording = (f: ReturnType<typeof fake>, ...replies: Array<{ status: number; text: string } | Error>): Array<[string, unknown]> => {
		const posted: Array<[string, unknown]> = [];
		f.e.httpPost = async (url, payload) => {
			posted.push([url, payload]);
			const r = replies[Math.min(posted.length - 1, replies.length - 1)]!;
			if (r instanceof Error) throw r;
			return r;
		};
		return posted;
	};

	it('parseArgs: cadence carries --chat / --every / --task (off needs no task; a jid is a chat id); a missing one, a bad shape, or the flags on another verb die loud', () => {
		expect(parseArgs(['cadence', '--bot', 'default', '--chat', '7349902759', '--every', '1h', '--task', 'reply with the word PING only'])).toEqual(
			{ verb: 'cadence', slot: null, bot: 'default', chat: '7349902759', every: '1h', task: 'reply with the word PING only' }
		);
		expect(parseArgs(['cadence', '--bot=wa', '--chat=6281123456@s.whatsapp.net', '--every=OFF', '--slot=2'])).toEqual(
			{ verb: 'cadence', slot: 2, bot: 'wa', chat: '6281123456@s.whatsapp.net', every: 'off', task: null }
		);
		// a WhatsApp group jid, and a Telegram supergroup id (negative) — neither is plain digits
		expect(parseArgs(['cadence', '--bot', 'default', '--chat', '120363012345678901@g.us', '--every', '5m'])).toMatchObject({ chat: '120363012345678901@g.us', every: '5m', task: null });
		expect(parseArgs(['cadence', '--bot', 'default', '--chat', '-1001234567890', '--every', '5m']).chat).toBe('-1001234567890');
		// 2m passes the SHAPE here — the bot's parseEveryArg is the ONE parser that refuses it (400 at the port)
		expect(parseArgs(['cadence', '--bot', 'default', '--chat', '7', '--every', '2m']).every).toBe('2m');
		for (const bad of [
			['cadence', '--bot', 'default', '--every', '1h', '--task', 'x'], // no --chat
			['cadence', '--bot', 'default', '--chat', '7'], // no --every
			['cadence', '--bot', 'default', '--chat', '7 3', '--every', '1h'], // whitespace is never a chat id
			['cadence', '--bot', 'default', '--chat', '7', '--every', 'hourly'], // not <Nm|Nh|off>
			['cadence', '--bot', 'default', '--chat', '7', '--every', '1h', '--task', '   '], // a blank task
			['on', '--chat', '7'], // cadence-only flags on another verb
			['status', '--every', '1h'],
			['off', '--task', 'x']
		]) {
			expect(() => parseArgs(bad), bad.join(' ')).toThrow(UsageError);
			expect(() => parseArgs(bad), bad.join(' ')).toThrow(/usage/);
		}
	});

	it('runCadence: POSTs <statusUrl(slot)>/cadence with exactly {chatId, every, task} once the port proves it is THE bot; the printed lines are the router\'s', async () => {
		const f = tgUp();
		const posted = recording(
			f,
			{ status: 200, text: JSON.stringify({ ok: true, every: '1h', nextAt: NEXT, task: 'reply with the word PING only' }) },
			{ status: 200, text: JSON.stringify({ ok: true, cleared: true }) }
		);
		expect(await runCadence(f.e, null, TG, { bot: 'default', chat: '7349902759', every: '1h', task: 'reply with the word PING only' })).toBe(0);
		// the router's own reply to `/notebook every 1h …` on an already-armed chat — byte for byte
		expect(f.said).toEqual([`every 1h — next ${hhmm(NEXT)} · task: reply with the word PING only`]);
		expect(await runCadence(f.e, null, TG, { bot: 'default', chat: '7349902759', every: 'off', task: null })).toBe(0);
		expect(f.said[1]).toBe('notebook every off'); // the router's reply to `/notebook every off`
		expect(posted).toEqual([
			['http://127.0.0.1:4190/cadence', { chatId: '7349902759', every: '1h', task: 'reply with the word PING only' }],
			['http://127.0.0.1:4190/cadence', { chatId: '7349902759', every: 'off' }] // no task key without --task
		]);
		// the face decides the port (the WhatsApp row is 4k50) and a jid rides along untouched
		const w = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4243) } }, commands: { 4243: 'node /repo/packages/whatsapp-bot/dist/index.js --bot whatsapp' } });
		const wPosted = recording(w, { status: 200, text: JSON.stringify({ ok: true, cleared: true }) });
		expect(await runCadence(w.e, null, WA, { bot: 'whatsapp', chat: '6281123456@s.whatsapp.net', every: 'off', task: null })).toBe(0);
		expect(wPosted).toEqual([['http://127.0.0.1:4150/cadence', { chatId: '6281123456@s.whatsapp.net', every: 'off' }]]);
	});

	it('the refusals die loud with exit 1 and never reach the write: a closed or foreign port, an unverified pid, usage (400), unknown-chat (404), no answer, a face without httpPost', async () => {
		const closed = fake({ env: { DSI_UI: UP } });
		const closedPosted = recording(closed, { status: 200, text: '{}' });
		expect(await runCadence(closed.e, null, TG, { bot: 'default', chat: '7', every: '1h', task: 'x' })).toBe(1);
		expect(closed.said).toEqual(['error down — no bot for this floor (slot 1, bot default -- http://127.0.0.1:4190/ closed): start it first']);
		const foreign = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'foreign', detail: 'HTTP 404: not found' } } });
		const foreignPosted = recording(foreign, { status: 200, text: '{}' });
		expect(await runCadence(foreign.e, null, TG, { bot: 'default', chat: '7', every: '1h', task: 'x' })).toBe(1);
		expect(foreign.said).toEqual(['refusing: http://127.0.0.1:4190/ is held by something that is not the bot (HTTP 404: not found) -- left alone']);
		const unverified = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4242, { bot: 'default' }) } } }); // no command line for pid 4242
		const unverifiedPosted = recording(unverified, { status: 200, text: '{}' });
		expect(await runCadence(unverified.e, null, TG, { bot: 'default', chat: '7', every: '1h', task: 'x' })).toBe(1);
		expect(unverified.said).toEqual(['refusing: http://127.0.0.1:4190/ names pid 4242 but that process is not the bot default -- no such process (ADR-0091 D5)']);
		expect([closedPosted, foreignPosted, unverifiedPosted].map((p) => p.length)).toEqual([0, 0, 0]); // no write was attempted
		// the route's own refusals become `error <why>`
		const f = tgUp();
		recording(
			f,
			{ status: 400, text: JSON.stringify({ ok: false, error: 'usage', usage: NOTEBOOK_USAGE }) },
			{ status: 404, text: JSON.stringify({ ok: false, error: 'unknown-chat' }) },
			new Error('boom'),
			{ status: 500, text: 'not json' }
		);
		expect(await runCadence(f.e, null, TG, { bot: 'default', chat: '7', every: '2m', task: 'x' })).toBe(1);
		expect(f.said[0]).toBe(`error usage: ${NOTEBOOK_USAGE}`);
		expect(await runCadence(f.e, null, TG, { bot: 'default', chat: '123456789', every: '1h', task: 'x' })).toBe(1);
		expect(f.said[1]).toBe(`error unknown-chat — no chat 123456789 in slot 1, bot default's map (the id is the one /id answers in that chat)`);
		expect(await runCadence(f.e, null, TG, { bot: 'default', chat: '7', every: '1h', task: 'x' })).toBe(1);
		expect(f.said[2]).toBe('error down — http://127.0.0.1:4190/cadence did not answer (boom)');
		expect(await runCadence(f.e, null, TG, { bot: 'default', chat: '7', every: '1h', task: 'x' })).toBe(1);
		expect(f.said[3]).toBe('error HTTP 500');
		// a face that cannot POST says so; a missing --bot gets the declared names
		const bare = tgUp();
		expect(await runCadence(bare.e, null, TG, { bot: 'default', chat: '7', every: '1h', task: 'x' })).toBe(1);
		expect(bare.said).toEqual(['cadence: this face has no httpPost effect — cannot reach bot default']);
		const noBot = tgUp();
		expect(await runCadence(noBot.e, null, TG, { bot: null, chat: '7', every: '1h', task: 'x' })).toBe(1);
		expect(noBot.said).toEqual(['--bot <name> is required — which bot? declared: default']);
	});

	it('D17 — ctx: parseArgs takes --bot and --chat only (every / task die loud); runCtx POSTs <statusUrl>/ctx with {chatId} and prints the route line verbatim', async () => {
			expect(parseArgs(['ctx', '--bot', 'default', '--chat', '7349902759'])).toEqual({ verb: 'ctx', slot: null, bot: 'default', chat: '7349902759', every: null, task: null });
			expect(parseArgs(['ctx', '--bot', 'wa', '--chat', '6281123456@s.whatsapp.net', '--slot', '2'])).toMatchObject({ verb: 'ctx', slot: 2, bot: 'wa', chat: '6281123456@s.whatsapp.net' });
		for (const bad of [['ctx', '--bot', 'default'], ['ctx', '--bot', 'default', '--chat', '7', '--every', '1h'], ['ctx', '--bot', 'default', '--chat', '7', '--task', 'x']]) { // a missing --bot is run time's line, not a parse error
				expect(() => parseArgs(bad), bad.join(' ')).toThrow(UsageError);
			}
			const f = tgUp();
			const posted = recording(f, { status: 200, text: JSON.stringify({ ok: true, ctx: 'context: 430k of 1000k (43%) — notebook on — every 1h · next 16:51 · beats 3' }) });
			expect(await runCtx(f.e, null, TG, { bot: 'default', chat: '7349902759' })).toBe(0);
			expect(f.said).toEqual(['context: 430k of 1000k (43%) — notebook on — every 1h · next 16:51 · beats 3']); // the router's own /ctx line
			expect(posted).toEqual([['http://127.0.0.1:4190/ctx', { chatId: '7349902759' }]]); // the read carries the chat id and nothing else
	});

	it('D17 — ctx refusals: the same port guard as the write (nothing is POSTed), unknown-chat (404), no session is a 200 line, no answer, a face without httpPost, no --bot', async () => {
			const closed = fake({ env: { DSI_UI: UP } });
			const closedPosted = recording(closed, { status: 200, text: '{}' });
			expect(await runCtx(closed.e, null, TG, { bot: 'default', chat: '7' })).toBe(1);
			expect(closed.said).toEqual(['error down — no bot for this floor (slot 1, bot default -- http://127.0.0.1:4190/ closed): start it first']);
			const unverified = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4242, { bot: 'default' }) } } }); // no command line for pid 4242
			const unverifiedPosted = recording(unverified, { status: 200, text: '{}' });
			expect(await runCtx(unverified.e, null, TG, { bot: 'default', chat: '7' })).toBe(1);
			expect([closedPosted, unverifiedPosted].map((p) => p.length)).toEqual([0, 0]); // no read was attempted
			const f = tgUp();
			recording(
				f,
				{ status: 404, text: JSON.stringify({ ok: false, error: 'unknown-chat' }) },
				{ status: 200, text: JSON.stringify({ ok: true, ctx: 'no session yet — send a message or /new' }) },
				new Error('boom')
			);
			expect(await runCtx(f.e, null, TG, { bot: 'default', chat: '123456789' })).toBe(1);
			expect(f.said).toEqual([`error unknown-chat — no chat 123456789 in slot 1, bot default's map (the id is the one /id answers in that chat)`]);
			expect(await runCtx(f.e, null, TG, { bot: 'default', chat: '8' })).toBe(0); // the door's own no-session line is a 200, not an error
			expect(f.said[1]).toBe('no session yet — send a message or /new');
			expect(await runCtx(f.e, null, TG, { bot: 'default', chat: '7' })).toBe(1);
			expect(f.said[2]).toBe('error down — http://127.0.0.1:4190/ctx did not answer (boom)');
			const bare = tgUp();
			expect(await runCtx(bare.e, null, TG, { bot: 'default', chat: '7' })).toBe(1);
			expect(bare.said).toEqual(['ctx: this face has no httpPost effect — cannot reach bot default']);
			const noBot = tgUp();
			expect(await runCtx(noBot.e, null, TG, { bot: null, chat: '7' })).toBe(1);
			expect(noBot.said).toEqual(['--bot <name> is required — which bot? declared: default']);
	});
});
