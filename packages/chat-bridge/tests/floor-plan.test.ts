import { describe, expect, it } from 'vitest';

import { createServer } from 'node:net';

import { statusUrl, telegramPortForSlot, whatsappPortForSlot, whatsappStatusUrl } from '../src/slot.ts';
import { startStatusListener } from '../src/status-listener.ts';
import {
	httpGet,
	OFF_TIMEOUT_MS,
	formatUptime,
	isBotCommand,
	parseArgs,
	parseStatusBody,
	planOn,
	runOff,
	runOn,
	runStatus,
	slotForThisFloor,
	type FaceConfig,
	type FloorEffects,
	type OnPlan,
	type Probe,
	type StatusBody
} from '../src/floor-plan.ts';

const UP = 'http://127.0.0.1:5175';

/** The two faces (a FaceConfig is the bot's name + where its status port lives). */
const TG: FaceConfig = { pkgName: 'telegram-bot', portForSlot: telegramPortForSlot, statusUrlFor: statusUrl };
const WA: FaceConfig = { pkgName: 'whatsapp-bot', portForSlot: whatsappPortForSlot, statusUrlFor: whatsappStatusUrl };

function body(pid: number, over: Partial<StatusBody> = {}): StatusBody {
	return { ok: true, slot: 1, pid, upstream: UP, startedAt: '2026-12-02T16:00:00.000Z', allowCount: 1, ...over };
}

const BOT_CMD = 'node --import tsx /repo/packages/telegram-bot/src/index.ts';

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
		logPathFor: (slot) => `/home/op/.dsi/logs/telegram-bot-${slot}.log`,
		say: (line) => said.push(line)
	};
	return { e, said, spawns, kills, answers, commands, alive, markAlive: (pid: number) => alive.add(pid), ignoreSigterm: () => { ignoreTerm = true; } };
}

describe('parseArgs / planOn / slotForThisFloor — the stamp decides, --slot overrides (D3/D7)', () => {
	it('bare = status; on/off with --slot k', () => {
		expect(parseArgs([])).toEqual({ verb: 'status', slot: null });
		expect(parseArgs(['on', '--slot', '3'])).toEqual({ verb: 'on', slot: 3 });
		expect(parseArgs(['off', '--slot=9'])).toEqual({ verb: 'off', slot: 9 });
		expect(parseArgs(['status', '--slot', '2'])).toEqual({ verb: 'status', slot: 2 });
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
		const log = (k: number) => `/logs/${k}`;
		expect(planOn({ DSI_UI: UP }, null, log, TG)).toEqual({ slot: 1, port: 4190, upstream: UP, logPath: '/logs/1' });
		expect(planOn({ DSI_UI: 'http://127.0.0.1:5274' }, null, log, TG)).toEqual({ slot: 2, port: 4290, upstream: 'http://127.0.0.1:5274', logPath: '/logs/2' });
	});

	it('unstamped without --slot → die-loud naming DSI_UI; --slot 3 overrides the slot, not the upstream', () => {
		expect(() => planOn({}, null, () => '', TG)).toThrow(/DSI_UI/);
		expect(() => planOn({ DSI_UI: 'http://127.0.0.1:5180' }, null, () => '', TG)).toThrow(/DSI_UI/);
		expect(planOn({ DSI_UI: UP }, 3, (k) => `/logs/${k}`, TG)).toEqual({ slot: 3, port: 4390, upstream: UP, logPath: '/logs/3' });
		expect(() => planOn({}, 3, () => '', TG)).toThrow(/DSI_UI/); // DSI_UI is always the upstream
		expect(slotForThisFloor({ DSI_UI: UP }, null)).toBe(1);
		expect(slotForThisFloor({}, 4)).toBe(4);
		expect(() => slotForThisFloor({}, null)).toThrow(/DSI_UI/);
	});

	// ADR-0098 D1/D8: the port is the FACE's, never a Telegram literal inside the planner.
	it('the face decides the port: the same stamp plans 4190 for telegram-bot and 4191 for whatsapp-bot', () => {
		const log = (k: number) => `/logs/${k}`;
		expect(planOn({ DSI_UI: UP }, null, log, TG)).toMatchObject({ slot: 1, port: 4190 });
		expect(planOn({ DSI_UI: UP }, null, log, WA)).toMatchObject({ slot: 1, port: 4191 });
		expect(planOn({ DSI_UI: UP }, 9, log, WA)).toMatchObject({ slot: 9, port: 4991 });
		expect(WA.statusUrlFor(1)).toBe('http://127.0.0.1:4191/');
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
		expect(await runOn(f.e, null, TG)).toBe(0);
		expect(f.spawns).toHaveLength(1);
		expect(f.spawns[0]).toEqual({ slot: 1, port: 4190, upstream: UP, logPath: '/home/op/.dsi/logs/telegram-bot-1.log' });
		expect(f.said.at(-1)).toBe('running (slot 1, pid 4242, upstream http://127.0.0.1:5175, log /home/op/.dsi/logs/telegram-bot-1.log)');
	});

	it('unstamped without --slot → die-loud message, no spawn, exit 1', async () => {
		const f = fake({});
		expect(await runOn(f.e, null, TG)).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/not starting: DSI_UI/);
	});

	it('--slot 3 overrides the slot/port', async () => {
		const f = fake({ env: { DSI_UI: UP }, commands: { 5: BOT_CMD } });
		f.answers[3] = { kind: 'status', status: body(5, { slot: 3 }) };
		expect(await runOn(f.e, 3, TG)).toBe(0);
		expect(f.said[0]).toMatch(/already running \(slot 3, pid 5/);
	});

	it('on against an answering port → already running, no spawn, exit 0', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } }, commands: { 777: BOT_CMD } });
		expect(await runOn(f.e, null, TG)).toBe(0);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/already running/);
	});

	it('the port answers but the pid is NOT the bot → foreign, exit 1, no spawn', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } }, commands: { 777: 'node something.ts' } });
		expect(await runOn(f.e, null, TG)).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/names pid 777 but that process is not the bot/);
	});

	it('the port answers with something that is not the identity body → exit 1, no spawn', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'foreign', detail: 'HTTP 200: hello' } } });
		expect(await runOn(f.e, null, TG)).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/held by something that is not the bot/);
	});

	it('ANOTHER slot has a verified bot → refuse, name it, no spawn, exit 1 (one Telegram token)', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 2: { kind: 'status', status: body(88, { slot: 2, upstream: 'http://127.0.0.1:5275' }) } }, commands: { 88: BOT_CMD } });
		f.e.spawnBot = (plan) => {
			f.spawns.push(plan);
			return 1;
		};
		expect(await runOn(f.e, null, TG)).toBe(1);
		expect(f.spawns).toHaveLength(0);
		expect(f.said[0]).toMatch(/another floor.*slot 2, pid 88, upstream http:\/\/127\.0\.0\.1:5275/);
		expect(f.said[0]).toMatch(/--off slot 2 first/);
	});

	it('spawned but the port never answers within 5 s → exit 1, names the log', async () => {
		const f = fake({ env: { DSI_UI: UP } });
		f.e.spawnBot = () => 999;
		expect(await runOn(f.e, null, TG)).toBe(1);
		expect(f.said.at(-1)).toMatch(/did not answer within 5 s -- read .*telegram-bot-1\.log/);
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
			'slot 2: status port names pid 55 but its command is not the bot command (node something.ts) -- --off will refuse',
			'slot 3: port held by something that is not the bot: HTTP 200: hello'
		]);
		expect(lines[0]).toMatch(/^slot\s+running\s+pid\s+uptime\s+upstream$/);
		expect(lines[2]).toMatch(/^1\s+up\s+4242\s+1m05s\s+http:\/\/127\.0\.0\.1:5175$/);
		expect(lines[3]).toMatch(/^2\s+foreign\s+55\s+—\s+http:\/\/127\.0\.0\.1:5175$/);
		expect(lines[4]).toMatch(/^3\s+foreign\s+—\s+—\s+—$/);
		expect(lines[5]).toMatch(/^4\s+down\s+—\s+—\s+—$/);
		expect(lines[10]).toMatch(/^9\s+down\s+—\s+—\s+—$/);
		expect(table).toMatch(/slot 2: .*--off will refuse/);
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
		expect(await runOff(f.e, null, TG)).toBe(0);
		expect(f.kills).toHaveLength(0);
		expect(f.said[0]).toMatch(/^no bot for this floor \(slot 1 -- http:\/\/127\.0\.0\.1:4190\/ closed\)$/);
	});

	it('unstamped without --slot → which floor?, exit 1', async () => {
		const f = fake({});
		expect(await runOff(f.e, null, TG)).toBe(1);
		expect(f.said[0]).toMatch(/^which floor\? .*DSI_UI/);
	});

	it('a pid whose command is node something.ts → refuse, name the pid, exit 1, NO kill', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } }, commands: { 777: 'node something.ts' } });
		f.markAlive(777);
		expect(await runOff(f.e, null, TG)).toBe(1);
		expect(f.kills).toHaveLength(0);
		expect(f.said[0]).toBe('refusing: http://127.0.0.1:4190/ names pid 777 but that process is not the bot -- node something.ts (ADR-0091 D5)');
	});

	it('a vanished pid (ps empty) → refuse, exit 1', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(777) } } });
		expect(await runOff(f.e, null, TG)).toBe(1);
		expect(f.kills).toHaveLength(0);
		expect(f.said[0]).toMatch(/no such process/);
	});

	it('a verified pid → SIGTERM, it exits → stopped, exit 0; no SIGKILL', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4242) } }, commands: { 4242: BOT_CMD } });
		f.markAlive(4242);
		expect(await runOff(f.e, null, TG)).toBe(0);
		expect(f.kills).toEqual([[4242, 'SIGTERM']]);
		expect(f.said).toEqual(['stopped (slot 1, pid 4242)']);
	});

	it('SIGTERM ignored → SIGKILL only after the 3 s timeout, and it is reported', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 1: { kind: 'status', status: body(4242) } }, commands: { 4242: BOT_CMD } });
		f.markAlive(4242);
		f.ignoreSigterm();
		const start = f.e.now();
		expect(await runOff(f.e, null, TG)).toBe(0);
		expect(f.kills).toEqual([[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
		expect(f.e.now() - start).toBeGreaterThanOrEqual(OFF_TIMEOUT_MS);
		expect(f.said[0]).toBe('SIGTERM was ignored for 3 s -- sent SIGKILL to pid 4242');
		expect(f.said[1]).toBe('stopped (slot 1, pid 4242)');
	});

	it('--slot 2 targets slot 2', async () => {
		const f = fake({ env: { DSI_UI: UP }, answers: { 2: { kind: 'status', status: body(5, { slot: 2 }) } }, commands: { 5: BOT_CMD } });
		f.markAlive(5);
		expect(await runOff(f.e, 2, TG)).toBe(0);
		expect(f.said[0]).toBe('stopped (slot 2, pid 5)');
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
