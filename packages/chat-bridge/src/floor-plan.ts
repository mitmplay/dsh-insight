/**
 * floor-plan — the pure half of the ONE command behind the dsi-telegram /
 * dsi-whatsapp skills (ADR-0091 D3–D6; extracted per ADR-0098 D1; many bots
 * per floor per ADR-0100 D2 as amended 2026-12-06: no bot is bare-named).
 *
 *   status [--slot k] [--bot name]   one row per declared bot: running · pid · uptime · upstream — exit 0 always (D6)
 *   on    --bot name [--slot k]      slot from the DSI_UI stamp (or --slot), spawn THAT bot detached, poll ITS port (D3/D4, ADR-0100 D2)
 *   off   --bot name [--slot k]      ask the bot's port for the pid, verify the command line AND the --bot name, SIGTERM (D5, ADR-0100 D2)
 *   probe [--bot name] [--slot k] [--profile name]   one row per declared bot: preset · listed · broken · mounted from · host message — a report, never a gate, NO session (ADR-0132 D1).
 *                                        Unlike status (the bot's OWN loopback port) it dials DSI — through PRESETS_PATH, never a URL typed here (ADR-0090 D1)
 *   pair / unpair [--bot name] …     ADR-0105 D4/D5: dispatched to the FACE's `pair` seam — the planner never parses settings
 *   cadence --bot name --chat <id> --every <Nm|Nh|off> [--task <text>] [--slot k]
 *                                        ADR-0133 Amendment 2 (D14): POST the bot's ONE write route — the bot's own writer arms or clears the beat
 * 
 * ADR-0105 D6: a face with `bareOn` takes on/off with no --bot as EVERY declared
 * bot, one line per bot prefixed "slot k, bot name: "; a declared-but-unpaired
 * bot is skipped by on (the `pairingFor` seam), never an error.
 *
 * Face-neutral: the bot's name, its status port arithmetic and its status URL
 * arrive as a FaceConfig; the side effects (probe, spawn, ps, kill, clock) are
 * FloorEffects. Nothing is scanned, nothing is remembered, nothing is typed —
 * and nothing is ever killed unverified. ADR-0100 D2: bot i lives on the i-th
 * port of the face's band and carries `--bot <name>` on its command line, so a
 * kill can never take another bot's process. The declared bots arrive as a
 * FaceConfig seam (`botsFor`, required: every face declares its bots — a
 * one-bot face declares one) — this module never reads settings and never
 * imports bots-config.
 */
import { readFileSync } from 'node:fs';
import { get as httpGetRaw, request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { PRESETS_PATH } from './dsi-client.ts';
import { stripForChat } from './refusal-line.ts';

import { assertSlot, peekSlotFromStamp, slotFromStamp } from './slot.ts';
import type { BotStatus } from './status-listener.ts';
import { dsiJoinIn, harnessJoin } from './home.ts';

export type Verb = 'status' | 'probe' | 'on' | 'off' | 'pair' | 'unpair' | 'cadence' | 'ctx';

export interface FloorArgs {
	verb: Verb;
	/** null = derive from the stamp (on/off) or sweep 1–9 (status). */
	slot: number | null;
	/** ADR-0100 D2 as amended: which declared bot. null = --bot absent — required by on/off, optional for status. */
	bot: string | null;
	/** pair only (ADR-0105 D4): the numbers to allow (--allow, repeatable) and the preset (--preset). */
	allow?: string[];
	preset?: string | null;
	/** probe only (ADR-0132 D1): which DSH profile's package.json names the mounts. Absent = the default profile. */
	profile?: string;
	/** cadence only (ADR-0133 Amendment 2, D14): the chat id as the face's map keys it — digits on Telegram, a jid on WhatsApp. */
	chat?: string | null;
	/** cadence only: `<Nm|Nh>` or `off`, verbatim — the BOT's parseEveryArg is the one parser; the planner only checks the shape. */
	every?: string | null;
	/** cadence only: the task in the operator's words (the bot refuses an arm without it). */
	task?: string | null;
}

export class UsageError extends Error {}

/** The face-neutral fallback; a face passes its own USAGE so the die-loud line names its real spelling. */
export const DEFAULT_USAGE = 'usage: floor <status|probe|on|off|cadence|ctx> --bot name [--slot k]';

/** A declared bot: its place in the band (= its index in the settings list) and the blueprint preset it builds sessions from. */
export interface DeclaredBot {
	name: string;
	index: number;
	/** The settings `agentPreset` (default per ADR-0108 D2) — what `probe` asks the host about. */
	preset: string;
}

// ── ADR-0132 D1 — the probe ──────────────────────────────────────────────

/** The blueprint bundle whose `cordis.patch.yml` declares each preset id — a small constant, never a scan. */
export const PRESET_BUNDLE: Readonly<Record<string, string>> = {
	'bot-ops': '@local/dsh-telegram-presets',
	'bot-coder': '@local/dsh-telegram-presets',
	'bot-std': '@local/dsh-telegram-presets',
	'local-chat': '@local/dsh-local-chat-preset'
};

/** The tool-dispatch bundle, reported on its own line when a probed preset mounts that row. */
export const DISPATCH_BUNDLE = '@local/dsh-tool-dispatch';

/** The presets that mount the dispatch row — hard-coded, tested. */
export const DISPATCH_PRESETS: readonly string[] = ['bot-ops'];

/** The DSH profile `probe` reads the mounts of when `--profile` is absent. */
export const DEFAULT_PROFILE = 'web';

/** Where a DSH profile lives: `<harnessHome>/profiles/<name>` — the home is the runtime's, read through the one resolver (ADR-0141 D2). */
export function profileDirFor(profileName: string): string {
	return harnessJoin('profiles', profileName);
}

/**
 * The production `readProfileDeps`: `<profileDir>/package.json` → its
 * `dependencies` as written (`link:<path>`, `file:<path>`, a range). Null when
 * there is nothing to read — a report, never a throw.
 */
export function readProfileDepsFromDisk(profileDir: string): Record<string, string> | null {
	try {
		const pkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as { dependencies?: unknown };
		const deps = pkg.dependencies;
		if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) return null;
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(deps as Record<string, unknown>)) if (typeof v === 'string') out[k] = v;
		return out;
	} catch {
		return null;
	}
}

/** One probe row per declared bot (ADR-0132 D1, PRD §3). */
export interface ProbeRow {
	bot: string;
	preset: string;
	/** no when the host's preset list (PRESETS_PATH) lacks the preset id. */
	listed: boolean;
	/** yes when the host row carries a non-empty `broken`. */
	broken: boolean;
	/** `~/.dsi/bundles/<bundle>` (the shelf), the dep spec verbatim, or `—`. */
	mountedFrom: string;
	/** true when the mount is a `link:` somewhere other than `~/.dsi/bundles`. */
	staleLink: boolean;
	/** The host's `broken` text, path-stripped; `—` when none. */
	message: string;
}

export interface MountSource {
	mountedFrom: string;
	staleLink: boolean;
}

/** How one dependency spec prints. `home` is a parameter so tests never type a home. */
export function mountSource(spec: string | undefined, home: string): MountSource {
	if (spec === undefined) return { mountedFrom: '—', staleLink: false };
	const m = /^(link|file):(.+)$/.exec(spec);
	if (!m) return { mountedFrom: spec, staleLink: false };
	const path = m[2]!;
	const bundles = join(dsiJoinIn(home), 'bundles') + '/';
	if (path.startsWith(bundles)) return { mountedFrom: `~/.dsi/bundles/${path.slice(bundles.length).split('/')[0]!}`, staleLink: false };
	return { mountedFrom: spec, staleLink: m[1] === 'link' };
}

const cell = (r: ProbeRow): string => [r.bot, r.preset, r.listed ? 'yes' : 'no', r.broken ? 'yes' : 'no', r.mountedFrom + (r.staleLink ? ' — stale link' : ''), r.message].join(' · ');

/** The probe table: `bot · preset · listed · broken · mounted from · host message`, a header, then one row per bot. */
export function renderProbe(rows: ProbeRow[]): string {
	return [['bot', 'preset', 'listed', 'broken', 'mounted from', 'host message'].join(' · '), ...rows.map(cell)].join('\n');
}

const NO_ANSWER = `did not answer — ${PRESETS_PATH}`;

/**
 * probe (ADR-0132 D1): ask DSI — never the host — for `agentPresets/list`
 * through the presets route (PRESETS_PATH, dsi-client.ts), read the profile's mounts through the effect
 * seam, and print one row per declared bot. Opens no session, changes
 * nothing, exits 0 always: a report, never a gate. `--bot` keeps one bot;
 * an undeclared name gets the refusal `on`/`off` give.
 */
export async function runProbe(e: FloorEffects, slotArg: number | null, face: FaceConfig, botArg: string | null = null, profileName: string = DEFAULT_PROFILE): Promise<number> {
	const here = e.env['DSI_UI'];
	if (here === undefined || here.trim() === '') {
		e.say('probe: DSI_UI is unset');
		return 0;
	}
	const upstream = here.trim().replace(/\/$/, '');
	const slot = slotArg ?? peekSlotFromStamp(upstream)?.slot ?? null;
	if (slot === null) {
		e.say(`probe: DSI_UI ${here} is not a floor stamp — pass --slot k`);
		return 0;
	}
	let bots: DeclaredBot[];
	try {
		const declared = declaredBots(face, e.env, slot);
		// An undeclared name gets the refusal `on`/`off` give (botIndexFor), never an empty table.
		const found = botArg === null ? undefined : declared.find((b) => b.name === botArg);
		const only = found ?? (botArg === null ? null : declared[botIndexFor(face, e.env, slot, botArg)] ?? null);
		bots = only === null ? declared : [only];
	} catch (err) {
		e.say(err instanceof Error ? err.message : String(err));
		return 0;
	}
	let res: { status: number; text: string };
	try {
		res = await httpGet(`${upstream}${PRESETS_PATH}`);
	} catch {
		e.say(`probe: DSI_UI ${here} ${NO_ANSWER}`);
		return 0;
	}
	let listed: Array<{ id?: unknown; broken?: unknown }>;
	try {
		if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
		const body = JSON.parse(res.text) as { presets?: unknown };
		if (!Array.isArray(body.presets)) throw new Error('no presets array');
		listed = body.presets as Array<{ id?: unknown; broken?: unknown }>;
	} catch (err) {
		e.say(`probe: DSI_UI ${here} ${NO_ANSWER} (${err instanceof Error ? err.message : String(err)})`);
		return 0;
	}
	const deps = e.readProfileDeps?.(profileDirFor(profileName)) ?? null;
	const home = homedir();
	const rows = bots.map((b): ProbeRow => {
		const host = listed.find((p) => p.id === b.preset);
		const message = typeof host?.broken === 'string' && host.broken !== '' ? stripForChat(host.broken) : '';
		return {
			bot: b.name,
			preset: b.preset,
			listed: host !== undefined,
			broken: message !== '',
			...mountSource(deps?.[PRESET_BUNDLE[b.preset] ?? ''], home),
			message: message === '' ? '—' : message
		};
	});
	e.say(renderProbe(rows));
	const onDispatch = [...new Set(rows.filter((r) => DISPATCH_PRESETS.includes(r.preset)).map((r) => r.preset))];
	if (onDispatch.length > 0) {
		const d = mountSource(deps?.[DISPATCH_BUNDLE], home);
		e.say(`${DISPATCH_BUNDLE} (dispatch row of ${onDispatch.join(', ')}) · ${d.mountedFrom}${d.staleLink ? ' — stale link' : ''}`);
	}
	if (deps === null) e.say(`profile ${profileName}: package.json not read — mount source unknown`);
	return 0;
}

/**
 * What makes a bot a face: its package name (the ps check, D5) and where its
 * status ports live. `botsFor` is the many-bot seam (ADR-0100 D1/D2 as amended
 * 2026-12-06): the FACE reads its settings and injects the declared bots. It is
 * REQUIRED — every face declares its bots; a one-bot face declares exactly one.
 */
export interface FaceConfig {
	pkgName: string;
	portForSlot(slot: number, index?: number): number;
	statusUrlFor(slot: number, index?: number): string;
	botsFor(env: Record<string, string | undefined>, slot: number): DeclaredBot[];
	/** ADR-0105 D6: on/off with no --bot visit every declared bot (Telegram: false — --bot stays required). */
	bareOn?: boolean;
	/** ADR-0105: the status table prints a pairing column (the face has bots that can be declared but unpaired). */
	showsPairing?: boolean;
	/** ADR-0105 D4/D5: the face's pair/unpair — the settings write is ITS effect. Absent → the usage line, exit 1. */
	pair?(e: FloorEffects, args: FloorArgs): Promise<number>
}

/** A bot name is a settings key, an argv token and a file name — same rule as bots-config's BOT_NAME_RE. */
const BOT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * ADR-0133 Amendment 2 (D14) — a chat id as an argv token and a JSON field: digits on Telegram
 * (`7349902759`), a jid on WhatsApp (`6281…@s.whatsapp.net`, `120363…@g.us`). NOT the pair
 * rule (ALLOW_NUM_RE in the Face runner is digits-only): a WhatsApp id is not plain digits.
 * One rule for the CLI and the Face verb — the runner imports this constant.
 */
export const CHAT_ID_RE = /^[0-9A-Za-z_.:@-]{1,128}$/;
/** The SHAPE of `--every` only (`off`, or 1–4 digits then m/h); the bot's parseEveryArg decides the rest. */
export const EVERY_RE = /^(?:off|\d{1,4}[mh])$/i;
/** The longest task text the CLI forwards. */
export const TASK_MAX = 1000;

/** Bare = status. Slot 0 / 10 / junk, a missing or malformed --bot → a die-loud UsageError (ADR-0091 D7, ADR-0100 D2). */
export function parseArgs(argv: string[], usage: string = DEFAULT_USAGE): FloorArgs {
	const [head, ...rest] = argv;
	let verb: Verb;
	if (head === undefined) verb = 'status';
	else if (VERBS.includes(head as Verb)) verb = head as Verb;
	else throw new UsageError(`unknown command "${head}" — ${usage}`);
	let slot: number | null = null;
	let bot: string | null = null;
	let botGiven = false;
	const allow: string[] = [];
	let preset: string | null = null;
	let profile: string | undefined;
	let chat: string | null = null;
	let every: string | null = null;
	let task: string | null = null;
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]!;
		let raw: string | undefined;
		let isBot = false;
		// ADR-0105 D4: --allow / --preset belong to `pair` only; anywhere else they are unexpected.
		if (verb === 'pair' && (arg === '--allow' || arg.startsWith('--allow='))) {
			const number = arg === '--allow' ? rest[++i] : arg.slice('--allow='.length);
			if (number === undefined || !/^[1-9][0-9]{3,19}$/.test(number)) {
				throw new UsageError(`--allow needs a number (digits only, no +, no spaces; got ${number ?? 'nothing'}) — ${usage}`);
			}
			allow.push(number);
			continue;
		}
		if (verb === 'pair' && (arg === '--preset' || arg.startsWith('--preset='))) {
			const name = arg === '--preset' ? rest[++i] : arg.slice('--preset='.length);
			if (name === undefined || !BOT_NAME_RE.test(name)) {
				throw new UsageError(`--preset needs a name matching ${BOT_NAME_RE.source} (got "${name ?? ''}") — ${usage}`);
			}
			preset = name;
			continue;
		}
		// ADR-0132 D1: --profile belongs to `probe` only.
		if (verb === 'probe' && (arg === '--profile' || arg.startsWith('--profile='))) {
			const name = arg === '--profile' ? rest[++i] : arg.slice('--profile='.length);
			if (name === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name === '.' || name === '..') {
				throw new UsageError(`--profile needs a profile name (got "${name ?? ''}") — ${usage}`);
			}
			profile = name;
			continue;
		}
		// ADR-0133 Amendment 2 (D14/D17): --chat belongs to `cadence` and `ctx`, --every / --task to `cadence` only; anywhere else they are unexpected.
		if ((verb === 'cadence' || verb === 'ctx') && (arg === '--chat' || arg.startsWith('--chat='))) {
			const id = arg === '--chat' ? rest[++i] : arg.slice('--chat='.length);
			if (id === undefined || !CHAT_ID_RE.test(id)) {
				throw new UsageError(`--chat needs a chat id (digits on Telegram, a jid like 1@s.whatsapp.net on WhatsApp; got "${id ?? ''}") — ${usage}`);
			}
			chat = id;
			continue;
		}
		if (verb === 'cadence' && (arg === '--every' || arg.startsWith('--every='))) {
			const value = arg === '--every' ? rest[++i] : arg.slice('--every='.length);
			if (value === undefined || !EVERY_RE.test(value)) {
				throw new UsageError(`--every needs <Nm|Nh> or off (got "${value ?? ''}") — ${usage}`);
			}
			every = value.toLowerCase();
			continue;
		}
		if (verb === 'cadence' && (arg === '--task' || arg.startsWith('--task='))) {
			const text = arg === '--task' ? rest[++i] : arg.slice('--task='.length);
			if (text === undefined || text.trim().length === 0 || text.length > TASK_MAX) {
				throw new UsageError(`--task needs the task text (1–${TASK_MAX} characters; got "${text ?? ''}") — ${usage}`);
			}
			task = text.trim();
			continue;
		}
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
	if (verb === 'cadence' || verb === 'ctx') {
		if (chat === null) throw new UsageError(`--chat <id> is required — which chat? — ${usage}`);
		if (verb === 'cadence' && every === null) throw new UsageError(`--every <Nm|Nh|off> is required — ${usage}`);
		return { verb, slot, bot, chat, every, task };
	}
	if (verb === 'pair') return { verb, slot, bot, allow, preset };
	return profile === undefined ? { verb, slot, bot } : { verb, slot, bot, profile };
}

const VERBS: readonly Verb[] = ['status', 'probe', 'on', 'off', 'pair', 'unpair', 'cadence', 'ctx'];

export interface OnPlan {
	slot: number;
	port: number;
	/** = DSI_UI verbatim — the stamp names the port the bot dials (D3). */
	upstream: string;
	logPath: string;
	/** ADR-0100 D2 as amended (2026-12-06): ALWAYS set — the bot's name and its index in the band. No bot is bare-named. */
	bot: string;
	index: number;
}

/** The bots a face declares on a floor; a face that declares none dies loud. */
function declaredBots(face: FaceConfig, env: Record<string, string | undefined>, slot: number): DeclaredBot[] {
	const bots = face.botsFor(env, slot);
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

type LogPathFor = (slot: number, bot: string) => string;

/**
 * on: DSI_UI is ALWAYS the upstream (unset → die loud, naming the stamp).
 * --slot overrides only WHICH slot the bot is filed under; --bot names WHICH
 * declared bot — always required — and so which port of the band it answers on
 * (ADR-0100 D2). The plan always carries `bot` and `index`.
 */
export function planOn(env: Record<string, string | undefined>, slotArg: number | null, bot: string, logPathFor: LogPathFor, face: FaceConfig): OnPlan {
	const upstream = env['DSI_UI'];
	if (upstream === undefined || upstream.trim() === '') {
		// Reuse slot.ts's die-loud line — no second copy of the message.
		slotFromStamp(upstream);
		throw new Error('unreachable');
	}
	const slot = slotArg ?? slotFromStamp(upstream).slot;
	const index = botIndexFor(face, env, slot, bot);
	return { slot, port: face.portForSlot(slot, index), upstream: upstream.trim(), logPath: logPathFor(slot, bot), bot, index };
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

/** The status port's ONE write route (status-listener.ts, ADR-0133 Amendment 2 D14). */
export const CADENCE_ROUTE = '/cadence';

/**
 * POST a JSON body over node:http — for the same reason as `httpGet` (the face's
 * band holds fetch-blocked ports). Resolves with the status and the body; rejects
 * on connection refused / timeout / any error. The production `httpPost` effect.
 */
export function httpPost(url: string, body: unknown, timeoutMs = 2000): Promise<{ status: number; text: string }> {
	return new Promise((resolve, reject) => {
		const target = new URL(url);
		const payload = JSON.stringify(body);
		const req = httpRequest(
			{
				hostname: target.hostname,
				port: target.port,
				path: `${target.pathname}${target.search}`,
				method: 'POST',
				headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c: Buffer) => chunks.push(c));
				res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
				res.on('error', reject);
			}
		);
		req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout after ${timeoutMs} ms`)));
		req.on('error', reject);
		req.end(payload);
	});
}

/** What a status port answered: nothing, a bot identity, or something that is not the bot. */
export type Probe =
	| { kind: 'down' }
	| { kind: 'status'; status: StatusBody }
	| { kind: 'foreign'; detail: string };

/** The identity body; `bot` is present since ADR-0100 D2 on every face (absent only on a pre-0100 bot). */
export type StatusBody = BotStatus & { ok: true; bot?: string }; /* `number` rides along (ADR-0105 D7) */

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
	// ADR-0105 D7: the paired number, when the face reports one (absent = not this face's business, or not paired)
	const number = typeof b['number'] === 'string' && b['number'].length > 0 ? b['number'] : b['number'] === null ? null : undefined;
	return {
		ok: true,
		slot: b['slot'] as number | null,
		pid: b['pid'],
		upstream: b['upstream'],
		startedAt: b['startedAt'],
		allowCount: b['allowCount'],
		...(bot === undefined ? {} : { bot }),
		...(number === undefined ? {} : { number })
	};
}

/**
 * D5 — the only pid we may signal: `ps -o command= -p <pid>` must contain
 * the face's package name AND the entry path "dist/index.js" (spawned by absolute
 * path, so it does; "src/index.ts" also qualifies — a 0.1.0 bot still running from
 * the source tree, 0.1.1 RELEASE D4). floor-cli itself is excluded so the CLI can
 * never qualify as the bot.
 *
 * ADR-0100 D2 as amended (2026-12-06) — the --bot clause is UNIFORM: with a bot
 * name the line must carry `--bot <name>` as a whole argument, for every bot on
 * every face (a bot called `default` too). So a kill is never ambiguous: one
 * bot's --off cannot take another's process. (Still a test on the ps line, as the
 * base check is — the pidfile is another ADR's.)
 */
export function isBotCommand(command: string | null | undefined, pkgName: string, botName?: string): boolean {
	if (!command) return false;
	const base =
		command.includes(pkgName) &&
		(command.includes('dist/index.js') || command.includes('src/index.ts')) &&
		!command.includes('floor-cli');
	if (!base || botName === undefined) return base;
	const escaped = botName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(?:^|\\s)--bot(?:\\s|=)${escaped}(?:\\s|$)`).test(command);
}

export interface FloorEffects {
	env: Record<string, string | undefined>;
	/**
	 * Ask a status port of the face's band: bot `index` on slot `slot`. 1 s timeout
	 * in production; a refused connection is `down` (D6).
	 */
	probe(slot: number, index?: number): Promise<Probe>;
	spawnBot(plan: OnPlan): number;
	/** `ps -o command= -p <pid>`; null when there is no such process. */
	psCommand(pid: number): string | null;
	kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
	isAlive(pid: number): boolean;
	sleep(ms: number): Promise<void>;
	now(): number;
	/** The log of bot `bot` on a slot — always suffixed with the bot's name. */
	logPathFor(slot: number, bot: string): string;
	/**
	 * ADR-0105 D6: is the declared bot paired? Absent on a face whose bots cannot
	 * be declared-but-unpaired (Telegram) — then `on` never skips.
	 */
	pairingFor?(slot: number, bot: string): Promise<'paired' | 'unpaired'> | 'paired' | 'unpaired';
	/**
	 * ADR-0105 D7: the sentence the other-floor refusal appends — the face's
	 * one-identity rule. Absent = Telegram's (ADR-0091 D6).
	 */
	identityNote?: string;
	/**
	 * ADR-0116 D5: lazy pre-spawn gate invoked inside `startBot()` immediately before
	 * `spawnBot(plan)` — AFTER unpaired-skip, already-running, foreign-port, and
	 * other-floor collision checks. Return `null` to proceed, or a non-null refusal
	 * message to emit via `say` and exit `1` without spawning.
	 */
	beforeSpawn?(plan: OnPlan): Promise<string | null> | string | null;
	/**
	 * ADR-0132 D1: the mounts of a DSH profile — `<profileDir>/package.json` →
	 * `dependencies`. Null = nothing read. Absent on a face that cannot read
	 * the profile: `probe` then prints `mounted from: —` and says so.
	 */
	readProfileDeps?(profileDir: string): Record<string, string> | null;
	/**
	 * ADR-0133 Amendment 2 (D14): POST a JSON body to a status port of the band — the
	 * `cadence` verb's one call (production: `httpPost` above). Absent on a face that
	 * cannot POST: `cadence` then dies loud instead of pretending.
	 */
	httpPost?(url: string, body: unknown): Promise<{ status: number; text: string }>;
	say(line: string): void;
}

export const DEFAULT_IDENTITY_NOTE = 'One Telegram token = one live bot (ADR-0091 D6)';

export const OFF_TIMEOUT_MS = 3000;
export const ON_POLL_MS = 5000;
export const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Verified = the port says it is the bot AND the pid command line agrees — for THIS bot (ADR-0100 D2). */
async function verifiedBot(e: FloorEffects, status: StatusBody, face: FaceConfig, bot: string): Promise<boolean> {
	return isBotCommand(e.psCommand(status.pid), face.pkgName, bot);
}

export interface StatusRow {
	slot: number;
	/** Which declared bot this row is (ADR-0100 D2). */
	bot: string;
	state: 'up' | 'down' | 'foreign';
	/** ADR-0105 D6: present only on a face that shows the pairing column. */
	pairing?: 'paired' | 'unpaired';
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

async function probeRowFor(
	e: FloorEffects,
	slot: number,
	face: FaceConfig,
	bot: DeclaredBot
): Promise<{ row: StatusRow; livePaired: boolean }> {
	const p = await e.probe(slot, bot.index);
	const row = (over: Omit<StatusRow, 'slot' | 'bot'>): StatusRow => ({ slot, bot: bot.name, ...over });
	if (p.kind === 'down') return { row: row({ state: 'down', pid: null, uptimeMs: null, upstream: null, note: '' }), livePaired: false };
	if (p.kind === 'foreign') {
		return {
			row: row({ state: 'foreign', pid: null, uptimeMs: null, upstream: null, note: `port held by something that is not the bot: ${p.detail}` }),
			livePaired: false
		};
	}
	const cmd = e.psCommand(p.status.pid);
	if (p.status.bot !== undefined && p.status.bot !== bot.name) {
		return {
			row: row({
				state: 'foreign',
				pid: p.status.pid,
				uptimeMs: null,
				upstream: p.status.upstream,
				note: `status port answers for bot "${p.status.bot}" but this row is bot "${bot.name}" -- --off will refuse`
			}),
			livePaired: false
		};
	}
	if (!isBotCommand(cmd, face.pkgName, bot.name)) {
		return {
			row: {
				slot,
				bot: bot.name,
				state: 'foreign',
				pid: p.status.pid,
				uptimeMs: null,
				upstream: p.status.upstream,
				note: `status port names pid ${p.status.pid} but its command is not the bot command (${cmd ?? 'no such process'}) -- --off will refuse`
			},
			livePaired: false
		};
	}
	const started = Date.parse(p.status.startedAt);
	const livePaired = typeof p.status.number === 'string' && p.status.number.trim().length > 0;
	return {
		row: row({
			state: 'up',
			pid: p.status.pid,
			uptimeMs: Number.isNaN(started) ? 0 : Math.max(0, e.now() - started),
			upstream: p.status.upstream,
			note: ''
		}),
		livePaired
	};
}

export async function rowFor(e: FloorEffects, slot: number, face: FaceConfig, bot: DeclaredBot): Promise<StatusRow> {
	return (await probeRowFor(e, slot, face, bot)).row;
}

/**
 * The status table. The `bot` column appears only where there is something to
 * tell apart: a face that declares MORE THAN ONE bot (ADR-0100 D2) — derived
 * from the list, never from a word. A one-bot face passes `showBot=false`
 * explicitly and keeps the exact table it always printed.
 */
export function renderTable(rows: StatusRow[], showBot: boolean, showPairing: boolean = false): string {
	const head = ['slot', ...(showBot ? ['bot'] : []), ...(showPairing ? ['pairing'] : []), 'running', 'pid', 'uptime', 'upstream'];
	const cells = rows.map((r) => [
		String(r.slot),
		...(showBot ? [r.bot] : []),
		...(showPairing ? [r.pairing ?? '—'] : []),
		r.state,
		r.pid === null ? '—' : String(r.pid),
		r.uptimeMs === null ? '—' : formatUptime(r.uptimeMs),
		r.upstream ?? '—'
	]);
	const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i]!.length)));
	const line = (c: string[]): string => c.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd();
	const out = [line(head), line(widths.map((w) => '-'.repeat(w))), ...cells.map(line)];
	for (const r of rows) if (r.note) out.push(`slot ${r.slot} ${r.bot}: ${r.note}`);
	return out.join('\n');
}

/** One row per declared bot per slot; `--bot name` keeps only that bot's rows. A report, never a gate. */
export async function runStatus(e: FloorEffects, slotArg: number | null, face: FaceConfig, botArg: string | null = null): Promise<number> {
	const slots = slotArg === null ? [...SLOTS] : [slotArg];
	let rows: StatusRow[];
	let showBot = false;
	// ADR-0105 D6: the pairing column appears only when the face asks for it and the effects can answer.
	const showPairing = face.showsPairing === true && e.pairingFor !== undefined;
	try {
		showBot = slots.some((s) => declaredBots(face, e.env, s).length > 1);
		rows = await Promise.all(
			slots.flatMap((s) =>
				declaredBots(face, e.env, s)
					.filter((b) => botArg === null || b.name === botArg)
					.map(async (b) => {
						const { row, livePaired } = await probeRowFor(e, s, face, b);
						if (!showPairing) return row;
						// ADR-0117 D5: a live verified bot serving a paired number is paired even if disk creds were reset.
						const diskPairing = await e.pairingFor!(s, b.name);
						return { ...row, pairing: livePaired ? 'paired' : diskPairing };
					})
			)
		);
	} catch (err) {
		e.say(`no status: ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	e.say(renderTable(rows, showBot, showPairing));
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

/** `--bot` absent on on/off: the usage error names the declared bots so the operator knows what to type. */
function botRequired(e: FloorEffects, slotArg: number | null, face: FaceConfig): string | null {
	let slot: number | null = null;
	const here = e.env['DSI_UI'];
	if (slotArg !== null) slot = slotArg;
	else if (here !== undefined && here.trim() !== '') {
		try {
			slot = slotFromStamp(here).slot;
		} catch {
			slot = null;
		}
	}
	if (slot === null) {
		e.say('--bot <name> is required — which bot? Pass --slot k too when the floor is unstamped');
		return null;
	}
	let names: string;
	try {
		names = declaredBots(face, e.env, slot).map((b) => b.name).join(', ');
	} catch (err) {
		e.say(`--bot <name> is required — which bot? (${err instanceof Error ? err.message : String(err)})`);
		return null;
	}
	e.say(`--bot <name> is required — which bot? declared: ${names}`);
	return null;
}

/** The bots of the floor a bare verb acts on; an unstamped floor without --slot dies loud. */
function bareBots(e: FloorEffects, slotArg: number | null, face: FaceConfig): { slot: number; bots: DeclaredBot[] } | null {
	try {
		const slot = slotForThisFloor(e.env, slotArg);
		return { slot, bots: declaredBots(face, e.env, slot) };
	} catch (err) {
		e.say(`${slotArg === null ? 'which floor? ' : ''}${err instanceof Error ? err.message : String(err)}`);
		return null;
	}
}

async function isUnpaired(e: FloorEffects, slot: number, bot: string): Promise<boolean> {
	return e.pairingFor !== undefined && (await e.pairingFor(slot, bot)) === 'unpaired';
}

/** ADR-0117 D5: probe the bot's own status port before skipping on missing disk creds. */
async function isLiveVerified(e: FloorEffects, slot: number, index: number, face: FaceConfig, bot: string): Promise<boolean> {
	const own = await e.probe(slot, index);
	return own.kind === 'status' && (await verifiedBot(e, own.status, face, bot));
}

/** Run one bot's verb with its lines captured, then say each one prefixed "slot k, bot name: ". */
async function prefixed(e: FloorEffects, slot: number, bot: string, run: (say: (line: string) => void) => Promise<number>): Promise<number> {
	const lines: string[] = [];
	const code = await run((line) => lines.push(line));
	for (const line of lines) e.say(`slot ${slot}, bot ${bot}: ${line}`);
	return code;
}

/** ADR-0105 D6: the line a declared-but-unpaired bot gets from `on` — skipped, never an error. */
function skipLine(slot: number, bot: string): string {
	return `skipped (slot ${slot}, bot ${bot}) — not paired — /dsi-whatsapp --pair --bot ${bot}`;
}

/**
 * on, one declared bot or — on a `bareOn` face with no --bot — every declared
 * bot in order (ADR-0105 D6). A declared-but-unpaired bot is skipped, not an
 * error; the exit code is the worst of the bots'.
 */
export async function runOn(e: FloorEffects, slotArg: number | null, face: FaceConfig, bot: string | null): Promise<number> {
	if (bot === null && face.bareOn === true) {
		const floor = bareBots(e, slotArg, face);
		if (!floor) return 1;
		let worst = 0;
		for (const b of floor.bots) {
			if ((await isUnpaired(e, floor.slot, b.name)) && !(await isLiveVerified(e, floor.slot, b.index, face, b.name))) {
				e.say(skipLine(floor.slot, b.name));
				continue;
			}
			worst = Math.max(worst, await prefixed(e, floor.slot, b.name, (say) => startBot({ ...e, say }, floor.slot, face, b.name)));
		}
		return worst;
	}
	if (bot === null) {
		botRequired(e, slotArg, face);
		return 1;
	}
	// The pairing check needs the floor; an unstamped floor is startBot's die-loud, not a second message.
	try {
		const slot = slotForThisFloor(e.env, slotArg);
		if (await isUnpaired(e, slot, bot)) {
			let live = false;
			try {
				const index = botIndexFor(face, e.env, slot, bot);
				live = await isLiveVerified(e, slot, index, face, bot);
			} catch {
				// Undeclared bot name — skip line / startBot behavior unchanged.
			}
			if (!live) {
				e.say(skipLine(slot, bot));
				return 0;
			}
		}
	} catch {
		// unstamped: fall through — startBot names DSI_UI
	}
	return startBot(e, slotArg, face, bot);
}

/**
 * The single-bot on path (D3/D4) — no pairing check, so a face's `pair` can
 * start a bot that is declared but not yet paired (ADR-0105 D4).
 */
export async function startBot(e: FloorEffects, slotArg: number | null, face: FaceConfig, bot: string): Promise<number> {
	let plan: OnPlan;
	try {
		plan = planOn(e.env, slotArg, bot, e.logPathFor, face);
	} catch (err) {
		e.say(`not starting: ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	const index = plan.index;
	const at = face.statusUrlFor(plan.slot, index);
	const where = `slot ${plan.slot}, bot ${plan.bot}`;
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
	// token; another floor running a different declared bot is not. ADR-0105 D7:
	// the closing sentence is the face's (a WhatsApp bot = one number).
	const others = await Promise.all(
		SLOTS.filter((s) => s !== plan.slot).map(async (s) => ({
			s,
			p: await e.probe(s, declaredBots(face, e.env, s).find((b) => b.name === bot)?.index ?? index)
		}))
	);
	for (const { s, p } of others) {
		if (p.kind === 'status' && (await verifiedBot(e, p.status, face, bot))) {
			e.say(
				`not starting: another floor's bot ${bot} is already running -- slot ${s}, pid ${p.status.pid}, upstream ${p.status.upstream}. ${e.identityNote ?? DEFAULT_IDENTITY_NOTE}; --off slot ${s} --bot ${bot} first.`
			);
			return 1;
		}
	}
	if (e.beforeSpawn !== undefined) {
		const refusal = await e.beforeSpawn(plan);
		if (refusal !== null) {
			e.say(refusal);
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

/**
 * off, one declared bot or — on a `bareOn` face with no --bot — every declared
 * bot in order (ADR-0105 D6): a bot that is down says "no bot" and is no
 * error; the exit code is the worst of the bots'.
 */
export async function runOff(e: FloorEffects, slotArg: number | null, face: FaceConfig, bot: string | null): Promise<number> {
	if (bot === null && face.bareOn === true) {
		const floor = bareBots(e, slotArg, face);
		if (!floor) return 1;
		let worst = 0;
		for (const b of floor.bots) {
			worst = Math.max(worst, await prefixed(e, floor.slot, b.name, (say) => stopBot({ ...e, say }, floor.slot, face, b.name)));
		}
		return worst;
	}
	if (bot === null) {
		botRequired(e, slotArg, face);
		return 1;
	}
	return stopBot(e, slotArg, face, bot);
}

/** The single-bot off path (D5). */
async function stopBot(e: FloorEffects, slotArg: number | null, face: FaceConfig, bot: string): Promise<number> {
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
		e.say(`no bot for this floor (slot ${slot}, bot ${bot} -- ${at} closed)`);
		return 0; // D5: a no-op, exit 0
	}
	if (p.kind === 'foreign') {
		e.say(`refusing: ${at} is held by something that is not the bot (${p.detail}) -- left alone`);
		return 1;
	}
	const { pid } = p.status;
	const cmd = e.psCommand(pid);
	if (!isBotCommand(cmd, face.pkgName, bot)) {
		e.say(`refusing: ${at} names pid ${pid} but that process is not the bot ${bot} -- ${cmd ?? 'no such process'} (ADR-0091 D5)`);
		return 1;
	}
	e.kill(pid, 'SIGTERM');
	const deadline = e.now() + OFF_TIMEOUT_MS;
	while (e.isAlive(pid) && e.now() < deadline) await e.sleep(100);
	if (e.isAlive(pid)) {
		e.kill(pid, 'SIGKILL');
		e.say(`SIGTERM was ignored for ${OFF_TIMEOUT_MS / 1000} s -- sent SIGKILL to pid ${pid}`);
	}
	e.say(`stopped (slot ${slot}, bot ${bot}, pid ${pid})`);
	return 0;
}

/** What the planner needs of the route's JSON answer (the shapes are status-listener.ts's). */
function isRecord(v: unknown): v is Record<string, unknown> {
	return v !== null && typeof v === 'object' && !Array.isArray(v);
}

const hhmm = (t: number): string => `${String(new Date(t).getHours()).padStart(2, '0')}:${String(new Date(t).getMinutes()).padStart(2, '0')}`;

/** The status port's read route (D17) — the model's `/ctx`. */
export const CTX_ROUTE = '/ctx';

/**
 * The guard `off` reads before it trusts a port (ADR-0091 D5), shared by both
 * routes: the port must answer, carry the bot's status body, name THIS bot when
 * it names one, and its pid's command line must be the bot's. Says the refusal
 * itself and answers null when any of that fails.
 */
async function verifiedBase(
	e: FloorEffects,
	slotArg: number | null,
	face: FaceConfig,
	bot: string
): Promise<{ base: string; at: string; where: string } | null> {
	let slot: number;
	let index: number;
	try {
		slot = slotForThisFloor(e.env, slotArg);
		index = botIndexFor(face, e.env, slot, bot);
	} catch (err) {
		e.say(`${slotArg === null ? 'which floor? ' : ''}${err instanceof Error ? err.message : String(err)}`);
		return null;
	}
	const where = `slot ${slot}, bot ${bot}`;
	const base = face.statusUrlFor(slot, index).replace(/\/+$/, '');
	const at = `${base}/`;
	const own = await e.probe(slot, index);
	if (own.kind === 'down') {
		e.say(`error down — no bot for this floor (${where} -- ${at} closed): start it first`);
		return null;
	}
	if (own.kind === 'foreign') {
		e.say(`refusing: ${at} is held by something that is not the bot (${own.detail}) -- left alone`);
		return null;
	}
	if (own.status.bot !== undefined && own.status.bot !== bot) {
		e.say(`refusing: ${at} answers for bot "${own.status.bot}", not ${bot} -- left alone`);
		return null;
	}
	const cmd = e.psCommand(own.status.pid);
	if (!isBotCommand(cmd, face.pkgName, bot)) {
		e.say(`refusing: ${at} names pid ${own.status.pid} but that process is not the bot ${bot} -- ${cmd ?? 'no such process'} (ADR-0091 D5)`);
		return null;
	}
	return { base, at, where };
}

/**
 * ADR-0133 Amendment 2 (D14) — `cadence`: the model's hand. The planner only
 * CARRIES `{chatId, every, task}` to the bot's `POST /cadence`; the bot's own
 * writer (the router's `setCadence`) does the write and its parser judges the
 * interval — there is no second parser here. The port is verified to be THE bot
 * first (the `off` guard), because a write is trusted only as far as its reader.
 * Prints the router's own line (`every 1h — next HH:MM · task: <task>` /
 * `notebook every off`); the route's refusal becomes a die-loud `error …` line.
 */
export async function runCadence(
	e: FloorEffects,
	slotArg: number | null,
	face: FaceConfig,
	args: { bot: string | null; chat: string | null; every: string | null; task: string | null }
): Promise<number> {
	if (args.bot === null) {
		botRequired(e, slotArg, face);
		return 1;
	}
	if (e.httpPost === undefined) {
		e.say(`cadence: this face has no httpPost effect — cannot reach bot ${args.bot}`);
		return 1;
	}
	const v = await verifiedBase(e, slotArg, face, args.bot);
	if (v === null) return 1;
	let res: { status: number; text: string };
	try {
		res = await e.httpPost(`${v.base}${CADENCE_ROUTE}`, { chatId: args.chat, every: args.every, ...(args.task === null ? {} : { task: args.task }) });
	} catch (err) {
		e.say(`error down — ${v.base}${CADENCE_ROUTE} did not answer (${err instanceof Error ? err.message : String(err)})`);
		return 1;
	}
	let body: unknown = null;
	try {
		body = JSON.parse(res.text) as unknown;
	} catch {
		// not JSON: the HTTP status speaks below
	}
	if (res.status === 200 && isRecord(body) && body['ok'] === true) {
		if (body['cleared'] === true) {
			e.say('notebook every off');
			return 0;
		}
		if (typeof body['every'] === 'string' && typeof body['nextAt'] === 'number' && typeof body['task'] === 'string') {
			e.say(`every ${body['every']} — next ${hhmm(body['nextAt'])} · task: ${body['task']}`);
			return 0;
		}
	}
	const error = isRecord(body) && typeof body['error'] === 'string' ? body['error'] : `HTTP ${res.status}`;
	const detail =
		error === 'usage' && isRecord(body) && typeof body['usage'] === 'string'
			? `: ${body['usage']}`
			: error === 'unknown-chat'
				? ` — no chat ${args.chat} in ${v.where}'s map (the id is the one /id answers in that chat)`
				: '';
	e.say(`error ${error}${detail}`);
	return 1;
}

/**
 * ADR-0133 Amendment 2 (D17 — operator decision 2026-12-19) — `ctx`: the READ.
 * The planner carries `{chatId}` to the bot's `POST /ctx` and prints the line the
 * router's `/ctx` replies with (`context: … — notebook on — every 1h · next … · beats N`,
 * or `no session yet`). The same port guard as the write; nothing is written.
 */
export async function runCtx(e: FloorEffects, slotArg: number | null, face: FaceConfig, args: { bot: string | null; chat: string | null }): Promise<number> {
	if (args.bot === null) {
		botRequired(e, slotArg, face);
		return 1;
	}
	if (e.httpPost === undefined) {
		e.say(`ctx: this face has no httpPost effect — cannot reach bot ${args.bot}`);
		return 1;
	}
	const v = await verifiedBase(e, slotArg, face, args.bot);
	if (v === null) return 1;
	let res: { status: number; text: string };
	try {
		res = await e.httpPost(`${v.base}${CTX_ROUTE}`, { chatId: args.chat });
	} catch (err) {
		e.say(`error down — ${v.base}${CTX_ROUTE} did not answer (${err instanceof Error ? err.message : String(err)})`);
		return 1;
	}
	let body: unknown = null;
	try {
		body = JSON.parse(res.text) as unknown;
	} catch {
		// not JSON: the HTTP status speaks below
	}
	if (res.status === 200 && isRecord(body) && body['ok'] === true && typeof body['ctx'] === 'string') {
		e.say(body['ctx']); // the router's own /ctx line, verbatim
		return 0;
	}
	const error = isRecord(body) && typeof body['error'] === 'string' ? body['error'] : `HTTP ${res.status}`;
	e.say(`error ${error}${error === 'unknown-chat' ? ` — no chat ${args.chat} in ${v.where}'s map (the id is the one /id answers in that chat)` : ''}`);
	return 1;
}

/** The verb dispatch; a face's floor-cli passes its USAGE and FaceConfig in. */
export async function main(argv: string[], e: FloorEffects, face: FaceConfig, usage: string = DEFAULT_USAGE): Promise<number> {
	let args: FloorArgs;
	const probe = argv[0] === 'probe'; // ADR-0132 D1: a malformed probe is still a report — exit 0.
	try {
		args = parseArgs(argv, usage);
	} catch (err) {
		e.say(err instanceof Error ? err.message : String(err));
		return probe ? 0 : 1;
	}
	switch (args.verb) {
		case 'status':
			return runStatus(e, args.slot, face, args.bot);
		case 'probe':
			return runProbe(e, args.slot, face, args.bot, args.profile ?? DEFAULT_PROFILE);
		case 'on':
			return runOn(e, args.slot, face, args.bot);
		case 'off':
			return runOff(e, args.slot, face, args.bot);
		case 'cadence':
			return runCadence(e, args.slot, face, { bot: args.bot, chat: args.chat ?? null, every: args.every ?? null, task: args.task ?? null });
		case 'ctx':
		return runCtx(e, args.slot, face, { bot: args.bot, chat: args.chat ?? null });
		case 'pair':
		case 'unpair':
			// ADR-0105 D4/D5: the face owns the settings write; a face without the seam names its usage.
			if (!face.pair) {
				e.say(`unknown command "${args.verb}" — ${usage}`);
				return 1;
			}
			return face.pair(e, args);
	}
}
