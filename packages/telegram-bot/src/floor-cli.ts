/**
 * floor-cli — the ONE command behind the dsi-telegram skill (ADR-0091 D3–D6).
 *
 *   floor status [--slot k]   every floor's bot: running · pid · uptime · upstream — exit 0 always (D6)
 *   floor on    [--slot k]    slot from the DSI_UI stamp (or --slot), spawn the bot detached, poll its port (D3/D4)
 *   floor off   [--slot k]    ask the port for the pid, verify the command line, SIGTERM (SIGKILL after 3 s, reported) (D5)
 *
 * All arithmetic is slot.ts's. Decisions are pure and exported; the side effects
 * (probe, spawn, ps, kill, clock) are injected. Nothing is scanned, nothing is
 * remembered, nothing is typed — and nothing is ever killed unverified.
 */
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs';
import { get as httpGetRaw } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertSlot, slotFromStamp, statusUrl, telegramPortForSlot } from './slot.ts';
import type { BotStatus } from './status-listener.ts';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export type Verb = 'status' | 'on' | 'off';

export interface FloorArgs {
	verb: Verb;
	/** null = derive from the stamp (on/off) or sweep 1–9 (status). */
	slot: number | null;
}

export class UsageError extends Error {}

const USAGE = 'usage: pnpm --dir packages/telegram-bot floor <status|on|off> [--slot k]';

/** Bare = status. Slot 0 / 10 / junk → a die-loud UsageError (ADR-0091 D7). */
export function parseArgs(argv: string[]): FloorArgs {
	const [head, ...rest] = argv;
	let verb: Verb;
	if (head === undefined) verb = 'status';
	else if (head === 'status' || head === 'on' || head === 'off') verb = head;
	else throw new UsageError(`unknown command "${head}" — ${USAGE}`);
	let slot: number | null = null;
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]!;
		let raw: string | undefined;
		if (arg === '--slot') raw = rest[++i];
		else if (arg.startsWith('--slot=')) raw = arg.slice('--slot='.length);
		else throw new UsageError(`unexpected argument "${arg}" — ${USAGE}`);
		if (raw === undefined || !/^\d+$/.test(raw)) throw new UsageError(`--slot needs a number 1–9 (got ${raw ?? 'nothing'}) — ${USAGE}`);
		try {
			slot = assertSlot(Number(raw));
		} catch (err) {
			throw new UsageError(err instanceof Error ? err.message : String(err));
		}
	}
	return { verb, slot };
}

export interface OnPlan {
	slot: number;
	port: number;
	/** = DSI_UI verbatim — the stamp names the port the bot dials (D3). */
	upstream: string;
	logPath: string;
}

/**
 * on: DSI_UI is ALWAYS the upstream (unset → die loud, naming the stamp).
 * --slot overrides only WHICH slot/port the bot is filed under.
 */
export function planOn(env: Record<string, string | undefined>, slotArg: number | null, logPathFor: (slot: number) => string): OnPlan {
	const upstream = env['DSI_UI'];
	if (upstream === undefined || upstream.trim() === '') {
		// Reuse slot.ts's die-loud line — no second copy of the message.
		slotFromStamp(upstream);
		throw new Error('unreachable');
	}
	const slot = slotArg ?? slotFromStamp(upstream).slot;
	return { slot, port: telegramPortForSlot(slot), upstream: upstream.trim(), logPath: logPathFor(slot) };
}

/** off/status --slot absent: the stamp says which floor. Unstamped → die loud. */
export function slotForThisFloor(env: Record<string, string | undefined>, slotArg: number | null): number {
	return slotArg ?? slotFromStamp(env['DSI_UI']).slot;
}

/**
 * GET over node:http — deliberately NOT fetch(): 4190 (slot 1) is on the WHATWG
 * bad-port blocklist, so fetch() fails with "bad port" before any connection is
 * made (found live 2026-12-03; ADR-0091 amendment). Resolves with the status and
 * body; rejects on connection refused / timeout / any error.
 */
export function httpGet(url: string, timeoutMs = 1000): Promise<{ status: number; text: string }> {
	return new Promise((resolve, reject) => {
		const req = httpGetRaw(url, (res) => {
			const chunks: Buffer[] = [];
			res.on('data', (c: Buffer) => chunks.push(c));
			res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
			res.on('error', reject);
		});
		req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout after ${timeoutMs} ms`)));
		req.on('error', reject);
		req.end();
	});
}

/** What a status port answered: nothing, a bot identity, or something that is not the bot. */
export type Probe =
	| { kind: 'down' }
	| { kind: 'status'; status: StatusBody }
	| { kind: 'foreign'; detail: string };

export type StatusBody = BotStatus & { ok: true };

/** Strict shape check: anything that is not exactly the identity body is foreign. */
export function parseStatusBody(text: string): StatusBody | null {
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		return null;
	}
	if (v === null || typeof v !== 'object') return null;
	const b = v as Record<string, unknown>;
	if (b['ok'] !== true) return null;
	if (typeof b['pid'] !== 'number' || !Number.isInteger(b['pid']) || b['pid'] <= 0) return null;
	if (typeof b['upstream'] !== 'string' || typeof b['startedAt'] !== 'string') return null;
	if (!(b['slot'] === null || (typeof b['slot'] === 'number' && Number.isInteger(b['slot'])))) return null;
	if (typeof b['allowCount'] !== 'number') return null;
	return {
		ok: true,
		slot: b['slot'] as number | null,
		pid: b['pid'],
		upstream: b['upstream'],
		startedAt: b['startedAt'],
		allowCount: b['allowCount']
	};
}

/**
 * D5 — the only pid we may signal: `ps -o command= -p <pid>` must contain
 * "telegram-bot" AND the entry path "dist/index.js" (spawned by absolute path, so it does;
 * "src/index.ts" also qualifies — a 0.1.0 bot still running from the source tree, 0.1.1 RELEASE D4).
 * floor-cli itself is excluded so the CLI can never qualify as the bot.
 */
export function isBotCommand(command: string | null | undefined): boolean {
	if (!command) return false;
	return (
		command.includes('telegram-bot') &&
		(command.includes('dist/index.js') || command.includes('src/index.ts')) &&
		!command.includes('floor-cli')
	);
}

export interface FloorEffects {
	env: Record<string, string | undefined>;
	/** Ask a slot status port. 1 s timeout in production; a refused connection is `down` (D6). */
	probe(slot: number): Promise<Probe>;
	spawnBot(plan: OnPlan): number;
	/** `ps -o command= -p <pid>`; null when there is no such process. */
	psCommand(pid: number): string | null;
	kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
	isAlive(pid: number): boolean;
	sleep(ms: number): Promise<void>;
	now(): number;
	logPathFor(slot: number): string;
	say(line: string): void;
}

export const OFF_TIMEOUT_MS = 3000;
export const ON_POLL_MS = 5000;
export const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Verified = the port says it is the bot AND the pid command line agrees. */
async function verifiedBot(e: FloorEffects, status: StatusBody): Promise<boolean> {
	return isBotCommand(e.psCommand(status.pid));
}

export interface StatusRow {
	slot: number;
	state: 'up' | 'down' | 'foreign';
	pid: number | null;
	uptimeMs: number | null;
	upstream: string | null;
	note: string;
}

export function formatUptime(ms: number): string {
	if (ms < 0) return '0s';
	const s = Math.floor(ms / 1000);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
	const h = Math.floor(m / 60);
	return `${h}h${String(m % 60).padStart(2, '0')}m`;
}

export async function rowFor(e: FloorEffects, slot: number): Promise<StatusRow> {
	const p = await e.probe(slot);
	if (p.kind === 'down') return { slot, state: 'down', pid: null, uptimeMs: null, upstream: null, note: '' };
	if (p.kind === 'foreign') {
		return { slot, state: 'foreign', pid: null, uptimeMs: null, upstream: null, note: `port held by something that is not the bot: ${p.detail}` };
	}
	const cmd = e.psCommand(p.status.pid);
	if (!isBotCommand(cmd)) {
		return {
			slot,
			state: 'foreign',
			pid: p.status.pid,
			uptimeMs: null,
			upstream: p.status.upstream,
			note: `status port names pid ${p.status.pid} but its command is not the bot command (${cmd ?? 'no such process'}) -- --off will refuse`
		};
	}
	const started = Date.parse(p.status.startedAt);
	return {
		slot,
		state: 'up',
		pid: p.status.pid,
		uptimeMs: Number.isNaN(started) ? 0 : Math.max(0, e.now() - started),
		upstream: p.status.upstream,
		note: ''
	};
}

export function renderTable(rows: StatusRow[]): string {
	const head = ['slot', 'running', 'pid', 'uptime', 'upstream'];
	const cells = rows.map((r) => [
		String(r.slot),
		r.state,
		r.pid === null ? '—' : String(r.pid),
		r.uptimeMs === null ? '—' : formatUptime(r.uptimeMs),
		r.upstream ?? '—'
	]);
	const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i]!.length)));
	const line = (c: string[]): string => c.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd();
	const out = [line(head), line(widths.map((w) => '-'.repeat(w))), ...cells.map(line)];
	for (const r of rows) if (r.note) out.push(`slot ${r.slot}: ${r.note}`);
	return out.join('\n');
}

export async function runStatus(e: FloorEffects, slotArg: number | null): Promise<number> {
	const slots = slotArg === null ? [...SLOTS] : [slotArg];
	const rows = await Promise.all(slots.map((s) => rowFor(e, s)));
	e.say(renderTable(rows));
	const here = e.env['DSI_UI'];
	if (slotArg === null) {
		let k: number | null = null;
		if (here !== undefined && here.trim() !== '') {
			try {
				k = slotFromStamp(here).slot;
			} catch {
				k = null;
			}
		}
		e.say(k === null ? 'this floor: unstamped (no DSI_UI) -- pass --slot k to act on a floor' : `this floor: slot ${k} (DSI_UI ${here})`);
	}
	return 0; // D6: a report, never a gate
}

export async function runOn(e: FloorEffects, slotArg: number | null): Promise<number> {
	let plan: OnPlan;
	try {
		plan = planOn(e.env, slotArg, e.logPathFor);
	} catch (err) {
		e.say(`not starting: ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	const at = statusUrl(plan.slot);
	// Own port first.
	const own = await e.probe(plan.slot);
	if (own.kind === 'foreign') {
		e.say(`not starting: ${at} is held by something that is not the bot (${own.detail}) -- stop it yourself`);
		return 1;
	}
	if (own.kind === 'status') {
		if (await verifiedBot(e, own.status)) {
			e.say(`already running (slot ${plan.slot}, pid ${own.status.pid}, upstream ${own.status.upstream})`);
			return 0;
		}
		const cmd = e.psCommand(own.status.pid);
		e.say(`not starting: ${at} names pid ${own.status.pid} but that process is not the bot (${cmd ?? 'no such process'}) -- stop it yourself`);
		return 1;
	}
	// Weakest point (ADR-0091 D6 give-up): one Telegram token = one live bot.
	const others = await Promise.all(SLOTS.filter((s) => s !== plan.slot).map(async (s) => ({ s, p: await e.probe(s) })));
	for (const { s, p } of others) {
		if (p.kind === 'status' && (await verifiedBot(e, p.status))) {
			e.say(
				`not starting: another floor's bot is already running -- slot ${s}, pid ${p.status.pid}, upstream ${p.status.upstream}. One Telegram token = one live bot (ADR-0091 D6); --off slot ${s} first.`
			);
			return 1;
		}
	}
	const pid = e.spawnBot(plan);
	e.say(`spawned pid ${pid} (slot ${plan.slot}, upstream ${plan.upstream}, log ${plan.logPath}) -- waiting for ${at}`);
	const deadline = e.now() + ON_POLL_MS;
	for (;;) {
		const p = await e.probe(plan.slot);
		if (p.kind === 'status' && (await verifiedBot(e, p.status))) {
			e.say(`running (slot ${plan.slot}, pid ${p.status.pid}, upstream ${p.status.upstream}, log ${plan.logPath})`);
			return 0;
		}
		if (e.now() >= deadline) break;
		await e.sleep(200);
	}
	e.say(`spawned pid ${pid} but ${at} did not answer within ${ON_POLL_MS / 1000} s -- read ${plan.logPath}`);
	return 1;
}

export async function runOff(e: FloorEffects, slotArg: number | null): Promise<number> {
	let slot: number;
	try {
		slot = slotForThisFloor(e.env, slotArg);
	} catch (err) {
		e.say(`which floor? ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	const at = statusUrl(slot);
	const p = await e.probe(slot);
	if (p.kind === 'down') {
		e.say(`no bot for this floor (slot ${slot} -- ${at} closed)`);
		return 0; // D5: a no-op, exit 0
	}
	if (p.kind === 'foreign') {
		e.say(`refusing: ${at} is held by something that is not the bot (${p.detail}) -- left alone`);
		return 1;
	}
	const { pid } = p.status;
	const cmd = e.psCommand(pid);
	if (!isBotCommand(cmd)) {
		e.say(`refusing: ${at} names pid ${pid} but that process is not the bot -- ${cmd ?? 'no such process'} (ADR-0091 D5)`);
		return 1;
	}
	e.kill(pid, 'SIGTERM');
	const deadline = e.now() + OFF_TIMEOUT_MS;
	while (e.isAlive(pid) && e.now() < deadline) await e.sleep(100);
	if (e.isAlive(pid)) {
		e.kill(pid, 'SIGKILL');
		e.say(`SIGTERM was ignored for ${OFF_TIMEOUT_MS / 1000} s -- sent SIGKILL to pid ${pid}`);
	}
	e.say(`stopped (slot ${slot}, pid ${pid})`);
	return 0;
}

/** The production effects: real http/spawn/ps/kill. */
export function defaultEffects(env: NodeJS.ProcessEnv = process.env): FloorEffects {
	return {
		env,
		probe: async (slot) => {
			try {
				const res = await httpGet(statusUrl(slot), 1000);
				const text = res.text;
				const status = parseStatusBody(text);
				return status === null
					? { kind: 'foreign', detail: `HTTP ${res.status}: ${text.slice(0, 80).replace(/\s+/g, ' ')}` }
					: { kind: 'status', status };
			} catch {
				return { kind: 'down' };
			}
		},
		spawnBot: (plan) => {
			mkdirSync(dirname(plan.logPath), { recursive: true });
			const fd = openSync(plan.logPath, 'a');
			writeSync(fd, `\n--- floor on ${new Date().toISOString()} (slot ${plan.slot}, upstream ${plan.upstream}) ---\n`);
			// One node process, no wrapper — plain node on the COMPILED entry (0.1.1 RELEASE D4; Node
			// refuses to strip types under node_modules, so an installed package cannot run src/*.ts):
			// its pid IS the bot process.pid, and the absolute entry path puts "telegram-bot" and
			// "dist/index.js" on its command line for --off, in a checkout and in an installed package alike.
			const child = spawn(process.execPath, [join(PKG_ROOT, 'dist', 'index.js')], {
				cwd: PKG_ROOT,
				detached: true, // ppid 1: the bot outlives this session (D4)
				stdio: ['ignore', fd, fd],
				env: { ...env, DSI_URL: plan.upstream, DSI_SLOT: String(plan.slot), DSI_TELEGRAM_PORT: String(plan.port) }
			});
			child.on('error', (err) => console.error(`[floor] spawn failed: ${err.message}`));
			child.unref();
			closeSync(fd);
			return child.pid ?? -1;
		},
		psCommand: (pid) => {
			try {
				return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim() || null;
			} catch {
				return null;
			}
		},
		kill: (pid, signal) => process.kill(pid, signal),
		isAlive: (pid) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch (err) {
				return (err as NodeJS.ErrnoException).code === 'EPERM';
			}
		},
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		now: () => Date.now(),
		logPathFor: (slot) => join(homedir(), '.dsi', 'logs', `telegram-bot-${slot}.log`),
		say: (line) => console.log(line)
	};
}

export async function main(argv: string[], e: FloorEffects = defaultEffects()): Promise<number> {
	let args: FloorArgs;
	try {
		args = parseArgs(argv);
	} catch (err) {
		e.say(err instanceof Error ? err.message : String(err));
		return 1;
	}
	switch (args.verb) {
		case 'status':
			return runStatus(e, args.slot);
		case 'on':
			return runOn(e, args.slot);
		case 'off':
			return runOff(e, args.slot);
	}
}

const isMain = (() => {
	try {
		return process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
	} catch {
		return false;
	}
})();
if (isMain) {
	main(process.argv.slice(2))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((err) => {
			console.error(`[floor] fatal: ${err instanceof Error ? err.message : String(err)}`);
			process.exitCode = 1;
		});
}
