/**
 * floor-plan — the pure half of the ONE command behind the dsi-telegram /
 * dsi-whatsapp skills (ADR-0091 D3–D6; extracted per ADR-0098 D1; many bots
 * per floor per ADR-0100 D2).
 *
 *   status [--slot k] [--bot name]   one row per declared bot: running · pid · uptime · upstream — exit 0 always (D6)
 *   on    [--slot k] [--bot name]    slot from the DSI_UI stamp (or --slot), spawn that bot detached, poll ITS port (D3/D4, ADR-0100 D2)
 *   off   [--slot k] [--bot name]    ask the bot's port for the pid, verify the command line AND the --bot name, SIGTERM (D5, ADR-0100 D2)
 *
 * Face-neutral: the bot's name, its status port arithmetic and its status URL
 * arrive as a FaceConfig; the side effects (probe, spawn, ps, kill, clock) are
 * FloorEffects. Nothing is scanned, nothing is remembered, nothing is typed —
 * and nothing is ever killed unverified. ADR-0100 D2: bot i lives on the i-th
 * port of the face's band and carries `--bot <name>` on its command line, so a
 * named bot's kill can never take the default bot's process, nor vice versa.
 * The declared bots arrive as a FaceConfig seam (`botsFor`) — this module never
 * reads settings and never imports bots-config.
 */
import { get as httpGetRaw } from 'node:http';

import { assertSlot, slotFromStamp } from './slot.ts';
import type { BotStatus } from './status-listener.ts';

export type Verb = 'status' | 'on' | 'off';

/** The one bot a face without `botsFor` declares. */
export const DEFAULT_BOT = 'default';

export interface FloorArgs {
	verb: Verb;
	/** null = derive from the stamp (on/off) or sweep 1–9 (status). */
	slot: number | null;
	/** ADR-0100 D2: which declared bot. Default = the one bot of a flat settings block. */
	bot: string;
}

export class UsageError extends Error {}

/** The face-neutral fallback; a face passes its own USAGE so the die-loud line names its real spelling. */
export const DEFAULT_USAGE = 'usage: floor <status|on|off> [--slot k] [--bot name]';

/** A declared bot and its place in the band (= its index in the settings list). */
export interface DeclaredBot {
	name: string;
	index: number;
}

/**
 * What makes a bot a face: its package name (the ps check, D5) and where its
 * status ports live. `botsFor` is the many-bot seam (ADR-0100 D1/D2): the FACE
 * reads its settings and injects the declared bots; absent = a one-bot face.
 */
export interface FaceConfig {
	pkgName: string;
	portForSlot(slot: number, index?: number): number;
	statusUrlFor(slot: number, index?: number): string;
	botsFor?(env: Record<string, string | undefined>, slot: number): DeclaredBot[];
}

/** A bot name is a settings key, an argv token and a file name — same rule as bots-config's BOT_NAME_RE. */
const BOT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** Bare = status. Slot 0 / 10 / junk, a missing or malformed --bot → a die-loud UsageError (ADR-0091 D7, ADR-0100 D2). */
export function parseArgs(argv: string[], usage: string = DEFAULT_USAGE): FloorArgs {
	const [head, ...rest] = argv;
	let verb: Verb;
	if (head === undefined) verb = 'status';
	else if (head === 'status' || head === 'on' || head === 'off') verb = head;
	else throw new UsageError(`unknown command "${head}" — ${usage}`);
	let slot: number | null = null;
	let bot = DEFAULT_BOT;
	let botGiven = false;
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]!;
		let raw: string | undefined;
		let isBot = false;
		if (arg === '--slot') raw = rest[++i];
		else if (arg.startsWith('--slot=')) raw = arg.slice('--slot='.length);
		else if (arg === '--bot') {
			raw = rest[++i];
			isBot = true;
		} else if (arg.startsWith('--bot=')) {
			raw = arg.slice('--bot='.length);
			isBot = true;
		}
		else throw new UsageError(`unexpected argument "${arg}" — ${usage}`);
		if (isBot) {
			if (raw === undefined) throw new UsageError(`--bot needs a name (got nothing) — ${usage}`);
			if (botGiven) throw new UsageError(`--bot given twice (${bot}, ${raw}) — one bot per command — ${usage}`);
			if (!BOT_NAME_RE.test(raw)) {
				throw new UsageError(`--bot needs a name matching ${BOT_NAME_RE.source} (got "${raw}") — ${usage}`);
			}
			bot = raw;
			botGiven = true;
			continue;
		}
		if (raw === undefined || !/^\d+$/.test(raw)) throw new UsageError(`--slot needs a number 1–9 (got ${raw ?? 'nothing'}) — ${usage}`);
		try {
			slot = assertSlot(Number(raw));
		} catch (err) {
			throw new UsageError(err instanceof Error ? err.message : String(err));
		}
	}
	return { verb, slot, bot };
}

export interface OnPlan {
	slot: number;
	port: number;
	/** = DSI_UI verbatim — the stamp names the port the bot dials (D3). */
	upstream: string;
	logPath: string;
	/**
	 * Set ONLY for a named bot (ADR-0100 D2): its name and its index in the band.
	 * Absent = the default bot at index 0 — the plan, and so the spawn, is
	 * byte-identical to a single-bot install's (BC-7).
	 */
	bot?: string;
	index?: number;
}

/** The bots a face declares on a floor; a face without the seam declares exactly the default bot. */
function declaredBots(face: FaceConfig, env: Record<string, string | undefined>, slot: number): DeclaredBot[] {
	const bots = face.botsFor === undefined ? [{ name: DEFAULT_BOT, index: 0 }] : face.botsFor(env, slot);
	if (bots.length === 0) throw new Error(`slot ${slot}: the face declares no bots`);
	return bots;
}

/** The named bot's index in the band; a name the face does not declare dies loud naming the declared ones. */
function botIndexFor(face: FaceConfig, env: Record<string, string | undefined>, slot: number, bot: string): number {
	const bots = declaredBots(face, env, slot);
	const found = bots.find((b) => b.name === bot);
	if (!found) {
		throw new Error(`no bot named "${bot}" — declared: ${bots.map((b) => b.name).join(', ')} (ADR-0100 D1)`);
	}
	return found.index;
}

type LogPathFor = (slot: number, bot?: string) => string;

/**
 * on: DSI_UI is ALWAYS the upstream (unset → die loud, naming the stamp).
 * --slot overrides only WHICH slot the bot is filed under; --bot names WHICH
 * declared bot, and so which port of the band it answers on (ADR-0100 D2).
 * The 4-argument form is the one-bot face's (ADR-0098 D1): the default bot.
 */
export function planOn(env: Record<string, string | undefined>, slotArg: number | null, logPathFor: LogPathFor, face: FaceConfig): OnPlan;
export function planOn(env: Record<string, string | undefined>, slotArg: number | null, bot: string, logPathFor: LogPathFor, face: FaceConfig): OnPlan;
export function planOn(
	env: Record<string, string | undefined>,
	slotArg: number | null,
	...rest: [logPathFor: LogPathFor, face: FaceConfig] | [bot: string, logPathFor: LogPathFor, face: FaceConfig]
): OnPlan {
	const [first, second, third] = rest;
	const legacy = third === undefined;
	const bot = legacy ? DEFAULT_BOT : (first as string);
	const logPathFor = (legacy ? first : second) as LogPathFor;
	const face = (legacy ? second : third) as FaceConfig;
	const upstream = env['DSI_UI'];
	if (upstream === undefined || upstream.trim() === '') {
		// Reuse slot.ts's die-loud line — no second copy of the message.
		slotFromStamp(upstream);
		throw new Error('unreachable');
	}
	const slot = slotArg ?? slotFromStamp(upstream).slot;
	const index = botIndexFor(face, env, slot, bot);
	const plan: OnPlan = { slot, port: face.portForSlot(slot, index), upstream: upstream.trim(), logPath: logPathFor(slot, bot) };
	return bot === DEFAULT_BOT ? plan : { ...plan, bot, index };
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

/** The identity body; `bot` is present since ADR-0100 D2 (absent on a pre-0100 bot and on WhatsApp). */
export type StatusBody = BotStatus & { ok: true; bot?: string };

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
	const bot = typeof b['bot'] === 'string' ? b['bot'] : undefined;
	return {
		ok: true,
		slot: b['slot'] as number | null,
		pid: b['pid'],
		upstream: b['upstream'],
		startedAt: b['startedAt'],
		allowCount: b['allowCount'],
		...(bot === undefined ? {} : { bot })
	};
}

/**
 * D5 — the only pid we may signal: `ps -o command= -p <pid>` must contain
 * the face's package name AND the entry path "dist/index.js" (spawned by absolute
 * path, so it does; "src/index.ts" also qualifies — a 0.1.0 bot still running from
 * the source tree, 0.1.1 RELEASE D4). floor-cli itself is excluded so the CLI can
 * never qualify as the bot.
 *
 * ADR-0100 D2 — the --bot clause: with a NAMED bot the line must also carry
 * `--bot <name>` as a whole argument; with the default bot it must carry NO
 * `--bot` at all. So a kill is never ambiguous: default's --off cannot take a
 * named bot's process and a named bot's --off cannot take default's. (Still a
 * test on the ps line, as the base check is — the pidfile is another ADR's.)
 */
export function isBotCommand(command: string | null | undefined, pkgName: string, botName?: string): boolean {
	if (!command) return false;
	const base =
		command.includes(pkgName) &&
		(command.includes('dist/index.js') || command.includes('src/index.ts')) &&
		!command.includes('floor-cli');
	if (!base || botName === undefined) return base;
	if (botName === DEFAULT_BOT) return !/(?:^|\s)--bot(?:\s|=)/.test(command);
	const escaped = botName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(?:^|\\s)--bot(?:\\s|=)${escaped}(?:\\s|$)`).test(command);
}

export interface FloorEffects {
	env: Record<string, string | undefined>;
	/**
	 * Ask a status port of the face's band: bot `index` on slot `slot` (index 0 =
	 * the single-bot port). 1 s timeout in production; a refused connection is
	 * `down` (D6).
	 */
	probe(slot: number, index?: number): Promise<Probe>;
	spawnBot(plan: OnPlan): number;
	/** `ps -o command= -p <pid>`; null when there is no such process. */
	psCommand(pid: number): string | null;
	kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
	isAlive(pid: number): boolean;
	sleep(ms: number): Promise<void>;
	now(): number;
	/** The log of bot `bot` on a slot (absent = the default bot's, unchanged). */
	logPathFor(slot: number, bot?: string): string;
	say(line: string): void;
}

export const OFF_TIMEOUT_MS = 3000;
export const ON_POLL_MS = 5000;
export const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Verified = the port says it is the bot AND the pid command line agrees — for THIS bot (ADR-0100 D2). */
async function verifiedBot(e: FloorEffects, status: StatusBody, face: FaceConfig, bot: string = DEFAULT_BOT): Promise<boolean> {
	return isBotCommand(e.psCommand(status.pid), face.pkgName, bot);
}

export interface StatusRow {
	slot: number;
	/** Which declared bot this row is (ADR-0100 D2). */
	bot: string;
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

export async function rowFor(e: FloorEffects, slot: number, face: FaceConfig, bot: DeclaredBot = { name: DEFAULT_BOT, index: 0 }): Promise<StatusRow> {
	const p = await e.probe(slot, bot.index);
	const row = (over: Omit<StatusRow, 'slot' | 'bot'>): StatusRow => ({ slot, bot: bot.name, ...over });
	if (p.kind === 'down') return row({ state: 'down', pid: null, uptimeMs: null, upstream: null, note: '' });
	if (p.kind === 'foreign') {
		return row({ state: 'foreign', pid: null, uptimeMs: null, upstream: null, note: `port held by something that is not the bot: ${p.detail}` });
	}
	const cmd = e.psCommand(p.status.pid);
	if (p.status.bot !== undefined && p.status.bot !== bot.name) {
		return row({
			state: 'foreign',
			pid: p.status.pid,
			uptimeMs: null,
			upstream: p.status.upstream,
			note: `status port answers for bot "${p.status.bot}" but this row is bot "${bot.name}" -- --off will refuse`
		});
	}
	if (!isBotCommand(cmd, face.pkgName, bot.name)) {
		return {
			slot,
			bot: bot.name,
			state: 'foreign',
			pid: p.status.pid,
			uptimeMs: null,
			upstream: p.status.upstream,
			note: `status port names pid ${p.status.pid} but its command is not the bot command (${cmd ?? 'no such process'}) -- --off will refuse`
		};
	}
	const started = Date.parse(p.status.startedAt);
	return row({
		state: 'up',
		pid: p.status.pid,
		uptimeMs: Number.isNaN(started) ? 0 : Math.max(0, e.now() - started),
		upstream: p.status.upstream,
		note: ''
	});
}

/**
 * The status table. The `bot` column appears only where there is something to
 * tell apart: a face that declares MORE THAN ONE bot (ADR-0100 D2). A
 * one-bot face keeps the exact table it always printed (BC-7) — a column that
 * reads "default" on every row is noise, and other one-bot faces own their pins.
 */
export function renderTable(rows: StatusRow[], showBot: boolean = rows.some((r) => r.bot !== DEFAULT_BOT)): string {
	const head = showBot ? ['slot', 'bot', 'running', 'pid', 'uptime', 'upstream'] : ['slot', 'running', 'pid', 'uptime', 'upstream'];
	const cells = rows.map((r) => [
		String(r.slot),
		...(showBot ? [r.bot] : []),
		r.state,
		r.pid === null ? '—' : String(r.pid),
		r.uptimeMs === null ? '—' : formatUptime(r.uptimeMs),
		r.upstream ?? '—'
	]);
	const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i]!.length)));
	const line = (c: string[]): string => c.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd();
	const out = [line(head), line(widths.map((w) => '-'.repeat(w))), ...cells.map(line)];
	for (const r of rows) if (r.note) out.push(`slot ${r.slot}${r.bot === DEFAULT_BOT ? '' : ` ${r.bot}`}: ${r.note}`);
	return out.join('\n');
}

/** One row per declared bot per slot; `--bot name` keeps only that bot's rows. A report, never a gate. */
export async function runStatus(e: FloorEffects, slotArg: number | null, face: FaceConfig, botArg: string | null = null): Promise<number> {
	const slots = slotArg === null ? [...SLOTS] : [slotArg];
	let rows: StatusRow[];
	let showBot = false;
	try {
		showBot = slots.some((s) => declaredBots(face, e.env, s).length > 1);
		rows = await Promise.all(
			slots.flatMap((s) =>
				declaredBots(face, e.env, s)
					.filter((b) => botArg === null || b.name === botArg)
					.map((b) => rowFor(e, s, face, b))
			)
		);
	} catch (err) {
		e.say(`no status: ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	e.say(renderTable(rows, showBot));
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

export async function runOn(e: FloorEffects, slotArg: number | null, face: FaceConfig, bot: string = DEFAULT_BOT): Promise<number> {
	let plan: OnPlan;
	try {
		plan = planOn(e.env, slotArg, bot, e.logPathFor, face);
	} catch (err) {
		e.say(`not starting: ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	const index = plan.index ?? 0;
	const at = face.statusUrlFor(plan.slot, index);
	const where = `slot ${plan.slot}${plan.bot === undefined ? '' : `, bot ${plan.bot}`}`;
	// Own port first.
	const own = await e.probe(plan.slot, index);
	if (own.kind === 'foreign') {
		e.say(`not starting: ${at} is held by something that is not the bot (${own.detail}) -- stop it yourself`);
		return 1;
	}
	if (own.kind === 'status') {
		if (await verifiedBot(e, own.status, face, bot)) {
			e.say(`already running (${where}, pid ${own.status.pid}, upstream ${own.status.upstream})`);
			return 0;
		}
		const cmd = e.psCommand(own.status.pid);
		e.say(`not starting: ${at} names pid ${own.status.pid} but that process is not the bot (${cmd ?? 'no such process'}) -- stop it yourself`);
		return 1;
	}
	// Weakest point (ADR-0091 D6 give-up): one Telegram token = one live bot —
	// now per bot (ADR-0100 D2): another floor running THIS bot is the same
	// token; another floor running a different declared bot is not.
	const others = await Promise.all(
		SLOTS.filter((s) => s !== plan.slot).map(async (s) => ({
			s,
			p: await e.probe(s, declaredBots(face, e.env, s).find((b) => b.name === bot)?.index ?? index)
		}))
	);
	for (const { s, p } of others) {
		if (p.kind === 'status' && (await verifiedBot(e, p.status, face, bot))) {
			e.say(
				`not starting: another floor's bot${bot === DEFAULT_BOT ? '' : ` ${bot}`} is already running -- slot ${s}, pid ${p.status.pid}, upstream ${p.status.upstream}. One Telegram token = one live bot (ADR-0091 D6); --off slot ${s}${bot === DEFAULT_BOT ? '' : ` --bot ${bot}`} first.`
			);
			return 1;
		}
	}
	const pid = e.spawnBot(plan);
	e.say(`spawned pid ${pid} (${where}, upstream ${plan.upstream}, log ${plan.logPath}) -- waiting for ${at}`);
	const deadline = e.now() + ON_POLL_MS;
	for (;;) {
		const p = await e.probe(plan.slot, index);
		if (p.kind === 'status' && (await verifiedBot(e, p.status, face, bot))) {
			e.say(`running (${where}, pid ${p.status.pid}, upstream ${p.status.upstream}, log ${plan.logPath})`);
			return 0;
		}
		if (e.now() >= deadline) break;
		await e.sleep(200);
	}
	e.say(`spawned pid ${pid} but ${at} did not answer within ${ON_POLL_MS / 1000} s -- read ${plan.logPath}`);
	return 1;
}

export async function runOff(e: FloorEffects, slotArg: number | null, face: FaceConfig, bot: string = DEFAULT_BOT): Promise<number> {
	let slot: number;
	let index: number;
	try {
		slot = slotForThisFloor(e.env, slotArg);
		index = botIndexFor(face, e.env, slot, bot);
	} catch (err) {
		e.say(`${slotArg === null ? 'which floor? ' : ''}${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	const at = face.statusUrlFor(slot, index);
	const p = await e.probe(slot, index);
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
	if (!isBotCommand(cmd, face.pkgName, bot)) {
		e.say(`refusing: ${at} names pid ${pid} but that process is not the bot${bot === DEFAULT_BOT ? '' : ` ${bot}`} -- ${cmd ?? 'no such process'} (ADR-0091 D5)`);
		return 1;
	}
	e.kill(pid, 'SIGTERM');
	const deadline = e.now() + OFF_TIMEOUT_MS;
	while (e.isAlive(pid) && e.now() < deadline) await e.sleep(100);
	if (e.isAlive(pid)) {
		e.kill(pid, 'SIGKILL');
		e.say(`SIGTERM was ignored for ${OFF_TIMEOUT_MS / 1000} s -- sent SIGKILL to pid ${pid}`);
	}
	e.say(`stopped (slot ${slot}${bot === DEFAULT_BOT ? '' : `, bot ${bot}`}, pid ${pid})`);
	return 0;
}

/** The verb dispatch; a face's floor-cli passes its USAGE and FaceConfig in. */
export async function main(argv: string[], e: FloorEffects, face: FaceConfig, usage: string = DEFAULT_USAGE): Promise<number> {
	let args: FloorArgs;
	try {
		args = parseArgs(argv, usage);
	} catch (err) {
		e.say(err instanceof Error ? err.message : String(err));
		return 1;
	}
	switch (args.verb) {
		case 'status':
			return runStatus(e, args.slot, face, args.bot === DEFAULT_BOT ? null : args.bot);
		case 'on':
			return runOn(e, args.slot, face, args.bot);
		case 'off':
			return runOff(e, args.slot, face, args.bot);
	}
}
