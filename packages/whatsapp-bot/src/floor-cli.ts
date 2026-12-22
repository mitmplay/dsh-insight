/* eslint-disable no-console */
/**
 * floor-cli — the WhatsApp FACE of the one command behind the dsi-whatsapp skill
 * (ADR-0091 D3–D6, ADR-0098 D8; ADR-0105 The Second Number: this face declares a LIST
 * of bots, `whatsapp.bots[]`, and owns two verbs of its own — `pair` and `unpair` —
 * that edit ~/.dsi/settings.yaml themselves, backup first, atomically). The planners, the
 * verb dispatch and the die-loud lines live in chat-bridge's floor-plan (ADR-0098 D1);
 * this file owns only what is WhatsApp's: the USAGE lines, the FaceConfig (package name +
 * the 4k50 + i row + the list + bare on/off + the pairing column + the pair seam) and the
 * production effects (real http/spawn/ps/kill/fs).
 *
 *   floor status [--slot k] [--bot name]        every floor's bot: running · pid · uptime · upstream — exit 0 always (D6)
 *   floor on    [--bot name] [--slot k]         slot from the DSI_UI stamp (or --slot); no --bot = every declared bot, an unpaired one skipped (D6)
 *   floor off   [--bot name] [--slot k]         ask the port for the pid, verify the command line AND --bot, SIGTERM (SIGKILL after 3 s, reported) (D5)
 *   floor pair   --bot name [--allow n]… [--preset p] [--slot k]   write the entry FIRST, then start it inside the pair window; the QR is in the log (D4)
 *   floor unpair --bot name [--slot k]          stop → logout → move the credentials aside → remove the entry (D5)
*   floor probe [--bot name] [--profile name]   blueprint health per declared bot — listed · broken · mounted from · host message (ADR-0132 D1)
 *   floor cadence --bot <name> --chat <id> --every <Nm|Nh|off> [--task <text>] [--slot k]   ADR-0133 Amendment 2 (D14): the model's hand — POST the bot's one write route
*
 * The bot never edits settings (D4); the settings editor (settings-edit.ts) never touches
 * the disk — the face does the backup, the temp file and the rename (D8).
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, closeSync, existsSync, readdirSync, realpathSync, writeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_BOT_PRESET, readWhatsAppBots } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { canAutoOpenBrowser, defaultBrowserLaunchContext, pairUrlFor } from '@deepseek-insight/chat-bridge/browser-launch.ts';
import { createDsiClient } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { ensureDsiTokenInText, formatDsiTokenNotice } from '@deepseek-insight/chat-bridge/dsi-token.ts';
import { httpGet, httpPost, main as planMain, parseStatusBody, readProfileDepsFromDisk, runOff, slotForThisFloor, startBot, type FaceConfig, type FloorEffects, type OnPlan } from '@deepseek-insight/chat-bridge/floor-plan.ts';
import { WHATSAPP_BOTS_PER_FLOOR, whatsappPortForSlot, whatsappStatusUrl } from '@deepseek-insight/chat-bridge/slot.ts';
import YAML from 'yaml';

import { homedir } from 'node:os';
import { authDirFor, isRegistered, moveAside } from './auth.ts';
import { readWhatsAppBotsFromText, removeWhatsAppBot, upsertWhatsAppBot } from './settings-edit.ts';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.ts';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const USAGE =
	'usage: pnpm --dir packages/whatsapp-bot floor <status|probe|on|off|pair|unpair|cadence> [--bot <name>] [--slot k]' +
	'\nfloor pair --bot <name> [--allow <number>]… [--preset <name>]' +
	'\nfloor cadence --bot <name> --chat <id> --every <Nm|Nh|off> [--task <text>]' +
	'\nfloor ctx --bot <name> --chat <id> [--slot k]';

/** The bot every install has today: the flat block is this one bot (ADR-0105 D1). */
export const WHATSAPP_BOT_NAME = 'whatsapp';

/** ADR-0105 D7: the sentence the other-floor refusal appends on this face. */
export const IDENTITY_NOTE = 'One WhatsApp number = one live bot (ADR-0105 D7)';

/** ADR-0105 D4: the pair window the face starts a bot with; the bot gives up after it. */
export const PAIR_WINDOW_MS = 180_000;
export const PAIR_WINDOW_ENV = 'DSI_WHATSAPP_PAIR_WINDOW_MS';
/** ADR-0117 D4: brief pre-open poll budget waiting for QR v1 to land on DSI. */
export const PAIR_QR_WAIT_MS = 4_000;
export const PAIR_QR_POLL_MS = 250;

/**
 * The one file the face writes — and only through pair/unpair (ADR-0105 D4).
 * ADR-0140 D1: resolved per call from the env this function is HANDED, in the one
 * three-term order every home resolver in the repo shares:
 * `DSI_CONFIG_PATH` → `DSI_HOME` (the slot sugar's stamp) → `~/.dsi`. No module constant.
 */
export function settingsPath(env: Record<string, string | undefined>): string {
	return env['DSI_CONFIG_PATH'] ?? join(dsiHome(env), 'settings.yaml');
}

/**
 * What the face needs beyond the planner's effects (ADR-0105 D4/D5/D6/D8). Every member has a
 * production default (real fs / real spawn); tests inject theirs the way they inject spawnBot.
 */
export interface WhatsAppFaceEffects extends FloorEffects {
	/** The settings file's text. */
	readSettingsFile(): string;
	/** The ONE write: backup first, a temp file beside it, rename over. Throws on a denied write. */
	writeSettingsFile(text: string): { backup: string };
	/** Is the declared bot paired? (ADR-0105 D6) */
	pairingFor(slot: number, bot: string): 'paired' | 'unpaired';
	/** Does a credential folder exist? (unpair moves it aside only if it does) */
	folderExists(dir: string): boolean;
	/** The newest `<dir>.logged-out-<ts>` beside a folder the bot's own logout moved aside, or null. */
	findMovedAside(dir: string): string | null;

	moveAsideDir(dir: string): string;
	/** A pair start: the spawn with the pair window in the bot's env (ADR-0105 D4). */
	spawnPair(plan: OnPlan): number;
	/** unpair: `node dist/index.js --bot <name> --logout`, attached; resolves with its exit code (0 logged out, 2 not reached). */
	spawnAttached(plan: { slot: number; bot: string; upstream: string }): Promise<number>;
	/** ADR-0116 D5: diagnostic/migration notice sink — defaults to `console.error` (`stderr`), NEVER `stdout`. */
	notice?(line: string): void;
	/** ADR-0117 D4: brief poll waiting for QR v1 to appear on DSI before opening/printing the /pair URL. */
	waitForPairQr?(upstream: string, bot: string): Promise<boolean>;
	/** ADR-0117 D4: launch desktop browser at /pair URL or return { opened: false, reason } on headless/SSH/VM. */
	openBrowser?(url: string): { opened: true } | { opened: false; reason: string };
}

export type FaceEffectsInput = FloorEffects & Partial<WhatsAppFaceEffects>;

/** A filesystem timestamp that is safe in a filename: 2026-12-09T10-11-12-000Z. */
function stamp(d: Date): string {
	return d.toISOString().replace(/[:.]/g, '-');
}

function emitTokenNotice(e: WhatsAppFaceEffects, action: 'migrated' | 'minted', file: string): void {
	const sink = e.notice ?? ((line: string) => console.error(line));
	sink(`[whatsapp-bot] ${formatDsiTokenNotice(action, file, homedir())}`); // `~` abbreviates the notice for display (ADR-0140 D3: the base is the caller's to name)
}

/** ADR-0116 D3/D5: lazy pre-spawn `dsitoken` upgrade/mint for `on`. Zero writes when already set. */
function ensureTokenBeforeSpawn(e: WhatsAppFaceEffects): string | null {
	const file = settingsPath(e.env);
	let text: string;
	try {
		text = e.readSettingsFile();
	} catch (err) {
		return `not starting: cannot read ${file} for dsitoken (${err instanceof Error ? err.message : String(err)})`;
	}
	const tok = ensureDsiTokenInText(text);
	if (tok.action === 'kept') return null;
	if (tok.action === 'unparseable') {
		return `not starting: ${file} is not a valid YAML mapping — fix it or set top-level dsitoken`;
	}
	try {
		e.writeSettingsFile(tok.text);
	} catch {
		return `not starting: missing dsitoken and this session cannot write ${file} — set top-level dsitoken or run from a session with full file access`;
	}
	emitTokenNotice(e, tok.action, file);
	return null;
}

/** The production spawn of the bot: one node process on the COMPILED entry, detached, its log appended to. */
function spawnDetached(plan: OnPlan, env: Record<string, string | undefined>, extraEnv: Record<string, string>): number {
	mkdirSync(dirname(plan.logPath), { recursive: true });
	const fd = openSync(plan.logPath, 'a');
	const verb = Object.keys(extraEnv).length > 0 ? 'pair' : 'on';
	writeSync(fd, `\n--- floor ${verb} ${new Date().toISOString()} (slot ${plan.slot}, bot ${plan.bot}, upstream ${plan.upstream}) ---\n`);
	// One node process on the COMPILED entry (ADR-0093 D4 as amended by 0.1.1): its pid IS the bot's
	// process.pid, and the absolute path puts "whatsapp-bot" and "dist/index.js" on its command line for --off.
	// ADR-0100 D2 as amended: the spawn ALWAYS carries `--bot <name>` — the token --off verifies.
	const child = spawn(process.execPath, [join(PKG_ROOT, 'dist', 'index.js'), '--bot', plan.bot], {
		cwd: PKG_ROOT,
		detached: true, // ppid 1: the bot outlives this session (D4)
		stdio: ['ignore', fd, fd],
		env: { ...env, DSI_URL: plan.upstream, DSI_SLOT: String(plan.slot), [STATUS_PORT_ENV]: String(plan.port), ...extraEnv }
	});
	child.on('error', (err) => console.error(`[floor] spawn failed: ${err.message}`));
	child.unref();
	closeSync(fd);
	return child.pid ?? -1;
}

/** The production effects: real http/spawn/ps/kill/fs. */
export function defaultEffects(env: NodeJS.ProcessEnv = process.env): WhatsAppFaceEffects {
	const path = (): string => settingsPath(env);
	const fx: WhatsAppFaceEffects = {
		env,
		probe: async (slot, index = 0) => {
			try {
				const res = await httpGet(whatsappStatusUrl(slot, index), 1000);
				const status = parseStatusBody(res.text);
				return status === null
					? { kind: 'foreign', detail: `HTTP ${res.status}: ${res.text.slice(0, 80).replace(/\s+/g, ' ')}` }
					: { kind: 'status', status };
			} catch {
				return { kind: 'down' };
			}
		},
		spawnBot: (plan) => spawnDetached(plan, env, {}),
		spawnPair: (plan) => spawnDetached(plan, env, { [PAIR_WINDOW_ENV]: String(PAIR_WINDOW_MS) }),
		spawnAttached: (plan) =>
			new Promise((resolve) => {
				const child = spawn(process.execPath, [join(PKG_ROOT, 'dist', 'index.js'), '--bot', plan.bot, '--logout'], {
					cwd: PKG_ROOT,
					stdio: 'inherit',
					env: { ...env, DSI_URL: plan.upstream, DSI_SLOT: String(plan.slot) }
				});
				child.on('error', () => resolve(1));
				child.on('exit', (code) => resolve(code ?? 1));
			}),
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
		logPathFor,
		// ADR-0132 D1: `probe` reads the profile's mounts — one read of package.json, never a write.
		readProfileDeps: readProfileDepsFromDisk,
		// ADR-0133 Amendment 2 (D14): the cadence verb's one POST (node:http — the band is fetch-blocked).
		httpPost,
		readSettingsFile: () => readFileSync(path(), 'utf8'),
		writeSettingsFile: (text) => {
			// ADR-0105 D8: the write IS the probe — a denied write throws here and nothing is spawned.
			const target = path();
			const backup = `${target}.bak-${stamp(new Date())}`;
			copyFileSync(target, backup);
			const tmp = `${target}.tmp-${process.pid}`;
			try {
				const mode = statSync(target).mode & 0o777;
				writeFileSync(tmp, text, { mode });
				chmodSync(tmp, mode);
				renameSync(tmp, target); // atomic: the operator's file is never half-written
			} catch (err) {
				try {
					if (existsSync(tmp)) unlinkSync(tmp);
				} catch {
					/* best effort */
				}
				try {
					unlinkSync(backup); // a refused write leaves no backup behind
				} catch {
					/* best effort */
				}
				throw err;
			}
			return { backup };
		},
		pairingFor: (slot, bot) => (isRegistered(authDirFor(slot, bot)) ? 'paired' : 'unpaired'),
		folderExists: (dir) => existsSync(dir),
		findMovedAside: (dir) => {
			try {
				const base = dir.slice(dir.lastIndexOf('/') + 1);
				const hit = readdirSync(dir.slice(0, dir.lastIndexOf('/'))).filter((n) => n.startsWith(base + '.logged-out-')).sort().at(-1);
				return hit === undefined ? null : dir.slice(0, dir.lastIndexOf('/') + 1) + hit;
			} catch {
				return null;
			}
		},

		moveAsideDir: (dir) => moveAside(dir),
		identityNote: IDENTITY_NOTE,
		beforeSpawn: () => ensureTokenBeforeSpawn(fx),
		notice: (line) => console.error(line),
		waitForPairQr: async (upstream, bot) => {
			const client = createDsiClient({ baseUrl: upstream, token: '' });
			const deadline = Date.now() + PAIR_QR_WAIT_MS;
			for (;;) {
				try {
					const res = await client.getWhatsAppPair(bot);
					if (res.record?.state === 'qr') return true;
				} catch {
					// DSI may be booting or briefly unreachable — never fail pair
				}
				if (Date.now() >= deadline) return false;
				await new Promise((r) => setTimeout(r, PAIR_QR_POLL_MS));
			}
		},
		openBrowser: (url) => {
			const decision = canAutoOpenBrowser({ ...defaultBrowserLaunchContext(), env });
			if (!decision.open) return { opened: false, reason: decision.reason };
			try {
				const child = spawn(decision.cmd, decision.args(url), { stdio: 'ignore', detached: true });
				child.on('error', () => {});
				child.unref();
				return { opened: true };
			} catch (err) {
				return { opened: false, reason: err instanceof Error ? err.message : String(err) };
			}
		},
		say: (line) => console.log(line)
	};
	return fx;
}

/** `<home>/logs/whatsapp-bot-<k>-<bot>.log` — the floor log `on` appends to; every bot's log carries its name (ADR-0140 D2: the home comes from the handed env). */
export function logPathFor(slot: number, bot: string = WHATSAPP_BOT_NAME, env: Record<string, string | undefined> = process.env): string {
	return join(dsiHome(env), 'logs', `whatsapp-bot-${slot}-${bot}.log`);
}

export const STATUS_PORT_ENV = 'DSI_WHATSAPP_PORT';

/** The declared bots of the file the effects read: {name, index, preset} in order (ADR-0105 D1; preset per ADR-0132 D1). */
export function declaredBotsFromText(text: string): { name: string; index: number; preset: string }[] {
	const doc = (YAML.parse(text) ?? {}) as Record<string, unknown>;
	// ADR-0132 D1: each declared bot carries its blueprint preset (agentPreset, defaulted by the reader — ADR-0108 D2) for `probe`.
	return readWhatsAppBots(doc).map((b, index) => ({ name: b.name, index, preset: b.agentPreset ?? DEFAULT_BOT_PRESET }));
}

/**
 * The WhatsApp face for a given set of effects: the package name --off verifies, the 4k50 + i row
 * (ADR-0105 D2), the bots the settings file declares, bare on/off (D6), the pairing column,
 * the face's identity sentence (D7) and the pair/unpair seam (D4/D5).
 */
export function whatsappFace(e: WhatsAppFaceEffects): FaceConfig {
	return {
		pkgName: 'whatsapp-bot',
		portForSlot: whatsappPortForSlot,
		statusUrlFor: whatsappStatusUrl,
		botsFor: () => declaredBotsFromText(e.readSettingsFile()),
		bareOn: true,
		showsPairing: true,
		pair: (fx, args) => pairOrUnpair(fx as WhatsAppFaceEffects, { ...args, verb: args.verb as 'pair' | 'unpair' })
	};
}

/** Fill the face's own effects with their production defaults when a caller passes a bare FloorEffects. */
export function withFaceEffects(e: FaceEffectsInput): WhatsAppFaceEffects {
	const prod = defaultEffects(e.env as NodeJS.ProcessEnv);
	const merged: WhatsAppFaceEffects = {
		...prod,
		...e,
		pairingFor: e.pairingFor ?? prod.pairingFor,
		notice: e.notice ?? prod.notice ?? ((line: string) => console.error(line)),
		...(e.waitForPairQr !== undefined ? { waitForPairQr: e.waitForPairQr } : prod.waitForPairQr !== undefined ? { waitForPairQr: prod.waitForPairQr } : {}),
		...(e.openBrowser !== undefined ? { openBrowser: e.openBrowser } : prod.openBrowser !== undefined ? { openBrowser: prod.openBrowser } : {})
	};
	if (e.beforeSpawn === undefined) {
		merged.beforeSpawn = () => ensureTokenBeforeSpawn(merged);
	}
	return merged;
}

/** The face as the skill meets it (production effects, read lazily — nothing is read at import). */
export const WHATSAPP_FACE: FaceConfig = whatsappFace(defaultEffects());

/** pair / unpair — the two verbs this face owns (ADR-0105 D4/D5). Every refusal comes BEFORE any write. */
export async function pairOrUnpair(e: WhatsAppFaceEffects, args: { verb: string; slot: number | null; bot: string | null; allow?: string[]; preset?: string | null }): Promise<number> {
	const verb = args.verb as 'pair' | 'unpair';
	if (args.bot === null) {
		e.say(`not ${verb}ing: --bot <name> is required — which bot? declared: ${declaredBotsFromText(e.readSettingsFile()).map((b) => b.name).join(', ') || '(none)'}`);
		return 1;
	}
	const bot = args.bot;
	let slot: number;
	try {
		slot = slotForThisFloor(e.env, args.slot);
	} catch (err) {
		e.say(`not ${verb}ing: which floor? ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	const file = settingsPath(e.env);
	const text = e.readSettingsFile();
	if (verb === 'pair') {
		const tok = ensureDsiTokenInText(text);
		if (tok.action === 'unparseable') {
			e.say(`not pairing: ${file} is not a valid YAML mapping — fix it before pairing`);
			return 1;
		}
		const declared = readWhatsAppBotsFromText(text).names;
		const index = declared.indexOf(bot);
		// 1. already paired (its folder is registered, or its status port names a number)? → refuse, nothing written.
		const status = index >= 0 ? await e.probe(slot, index) : { kind: 'down' as const };
		const number = status.kind === 'status' && typeof status.status.number === 'string' ? status.status.number : null;
		if (index >= 0 && (number !== null || e.pairingFor(slot, bot) === 'paired')) {
			e.say(`not pairing: bot ${bot} is already paired to ${number ?? 'its number'} — /dsi-whatsapp --unpair --bot ${bot} first`);
			return 1;
		}
		// 2. a new name on a full row → refuse.
		if (index < 0 && declared.length >= WHATSAPP_BOTS_PER_FLOOR) {
			e.say(`not pairing: the floor is full — ${WHATSAPP_BOTS_PER_FLOOR} WhatsApp bots on slot ${slot} already (ADR-0105 D2)`);
			return 1;
		}
		// 3. ensure dsitoken + upsert bot entry in ONE atomic write (ADR-0116 D3). A denied write spawns nothing.
		let next: string;
		try {
			next = upsertWhatsAppBot(tok.text, { name: bot, ...(args.allow !== undefined && args.allow.length > 0 ? { allowJids: args.allow } : {}), ...(args.preset ? { agentPreset: args.preset } : {}) });
		} catch (err) {
			e.say(`not pairing: ${err instanceof Error ? err.message : String(err)}`);
			return 1;
		}
		try {
			e.writeSettingsFile(next);
		} catch {
			e.say(`not pairing: this session cannot write ${file} — run from a session with full file access`);
			return 1;
		}
		if (tok.action === 'migrated' || tok.action === 'minted') {
			emitTokenNotice(e, tok.action, file);
		}
		// 4. the single-bot on path, its spawn carrying the pair window; gate exit 0 on startBot answering its status port (ADR-0116 D7).
		const face = whatsappFace({ ...e, readSettingsFile: () => next });
		let pid: number | null = null;
		const said: string[] = [];
		const code = await startBot({ ...e, beforeSpawn: () => null, spawnBot: (plan) => (pid = e.spawnPair(plan)), say: (line) => said.push(line) }, slot, face, bot);
		if (code === 0) {
			const live = said.find((line) => /^(running|already running)/.test(line));
			const p = Number(/pid (\d+)/.exec(live ?? '')?.[1] ?? pid ?? -1);
			const upstream = /upstream ([^,)]+)/.exec(live ?? '')?.[1]?.trim() || e.env['DSI_UI']?.trim() || 'http://127.0.0.1:5174';
			const mins = Math.round(PAIR_WINDOW_MS / 60_000);
			const logPath = e.logPathFor(slot, bot);
			const url = pairUrlFor(upstream, bot);
			if (e.waitForPairQr) {
				await e.waitForPairQr(upstream, bot).catch(() => false);
			}
			const launched = e.openBrowser ? e.openBrowser(url) : { opened: false as const, reason: 'browser opener unavailable' };
			if (launched.opened) {
				e.say(`pairing (slot ${slot}, bot ${bot}, pid ${p}, log ${logPath}) — opened QR in browser: ${url} (scan within ${mins} minutes)`);
			} else {
				e.say(`pairing (slot ${slot}, bot ${bot}, pid ${p}, log ${logPath}) — scan within ${mins} minutes`);
				e.say(`browser cannot auto-launch here (${launched.reason}) — copy and paste this URL into your browser to see the QR: ${url}`);
			}
			return 0;
		}
		for (const line of said) e.say(line);
		return code;
	}

	const declared = readWhatsAppBotsFromText(text).names;
	const index = declared.indexOf(bot);

	// ── unpair: stop → logout → move aside → remove, in that order (ADR-0105 D5)
	if (index < 0) {
		e.say(`no bot named ${bot} — declared: ${declared.join(', ') || '(none)'}`);
		return 1;
	}
	const face = whatsappFace({ ...e, readSettingsFile: () => text });
	await runOff(e, slot, face, bot); // its own line: stopped (…) or no bot for this floor (…)
	const dir = authDirFor(slot, bot);
	const hadFolder = e.folderExists(dir); // looked at BEFORE the logout run: the bot's own logged-out branch may move it
	const exit = await e.spawnAttached({ slot, bot, upstream: e.env['DSI_UI']?.trim() ?? '' });
	if (exit === 2) e.say('logged out locally only — remove the device in WhatsApp → Linked devices');
	else if (exit !== 0) e.say(`logout ended with exit ${exit} — remove the device in WhatsApp → Linked devices by hand`);
	// ADR-0105 D5: move the folder aside if it is still there; a folder the logout already moved is named, not claimed missing.
	const moved = e.folderExists(dir) ? e.moveAsideDir(dir) : hadFolder ? e.findMovedAside(dir) : null;
	let without: string;
	try {
		without = removeWhatsAppBot(text, bot);
	} catch (err) {
		e.say(`not unpairing: ${err instanceof Error ? err.message : String(err)}`);
		return 1;
	}
	try {
		e.writeSettingsFile(without);
	} catch {
		e.say(`not unpairing: this session cannot write ${file} — run from a session with full file access; the credentials are at ${moved ?? dir}`);
		return 1;
	}
	e.say(`unpaired (slot ${slot}, bot ${bot}) — credentials moved to ${moved ?? (hadFolder ? dir + ' (moved aside by the logout; its .logged-out- copy was not found)' : dir + ' (there were none)')}`);
	return 0;
}

export async function main(argv: string[], e: FaceEffectsInput = defaultEffects()): Promise<number> {
	const fx = withFaceEffects(e);
	return planMain(argv, fx, whatsappFace(fx), USAGE);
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
