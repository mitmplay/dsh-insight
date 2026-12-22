/**
 * floor-cli — the Telegram FACE of the one command behind the dsi-telegram skill
 * (ADR-0091 D3–D6, amended ADR-0116 D3/D5). The planners, the verb dispatch and the die-loud
 * lines live in chat-bridge's floor-plan (ADR-0098 D1); this file owns only what is Telegram's:
 * the USAGE line, the FaceConfig (package name + 4k90) and the production effects
 * (real http/spawn/ps/kill/fs, including lazy pre-spawn `dsitoken` upgrade/mint).
 *
 *   floor status [--slot k]   every floor's bot: running · pid · uptime · upstream — exit 0 always (D6)
 *   floor on    [--slot k]    slot from the DSI_UI stamp (or --slot), spawn the bot detached, poll its port (D3/D4)
 *   floor off   [--slot k]    ask the port for the pid, verify the command line, SIGTERM (SIGKILL after 3 s, reported) (D5)
*   floor probe [--bot <name>] [--profile <name>]   blueprint health per declared bot — listed · broken · mounted from · host message (ADR-0132 D1)
 *   floor cadence --bot <name> --chat <id> --every <Nm|Nh|off> [--task <text>] [--slot k]   ADR-0133 Amendment 2 (D14): the model's hand — POST the bot's one write route
*/
import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_BOT_PRESET } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { ensureDsiTokenInText, formatDsiTokenNotice } from '@deepseek-insight/chat-bridge/dsi-token.ts';
import { httpGet, httpPost, main as planMain, parseStatusBody, readProfileDepsFromDisk, type FaceConfig, type FloorEffects } from '@deepseek-insight/chat-bridge/floor-plan.ts';
import { statusUrl, telegramPortForSlot } from '@deepseek-insight/chat-bridge/slot.ts';

import { readTelegramSettings, settingsPathFor } from './index.ts';
import { homedir } from 'node:os';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.ts';

/** ADR-0140 D1: defined once in index.ts (the boot's resolver) and re-exported for the face's callers. */
export { settingsPathFor };

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const USAGE =
	'usage: pnpm --dir packages/telegram-bot floor <status|probe|on|off|cadence> --bot <name> [--slot k]' +
	'\nfloor cadence --bot <name> --chat <id> --every <Nm|Nh|off> [--task <text>]' +
	'\nfloor ctx --bot <name> --chat <id> [--slot k]';

export interface TelegramFaceEffects extends FloorEffects {
	/** The settings file's text. */
	readSettingsFile(): string;
	/** Atomic write: backup first, mode-preserving temp file beside it, rename over. Throws on denied write. */
	writeSettingsFile(text: string): { backup: string };
	/** ADR-0116 D5: diagnostic/migration notice sink — defaults to `console.error` (`stderr`), NEVER `stdout`. */
	notice?(line: string): void;
}

export type TelegramFaceEffectsInput = FloorEffects & Partial<TelegramFaceEffects>;

function stamp(d: Date): string {
	return d.toISOString().replace(/[:.]/g, '-');
}

/** ADR-0116 D3/D5: lazy pre-spawn `dsitoken` upgrade/mint for `on`. Zero writes when already set. */
function ensureTokenBeforeSpawn(e: TelegramFaceEffects): string | null {
	const file = settingsPathFor(e.env);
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
	const sink = e.notice ?? ((line: string) => console.error(line));
	sink(`[telegram-bot] ${formatDsiTokenNotice(tok.action, file, homedir())}`); // `~` abbreviates the notice for display (ADR-0140 D3: the base is the caller's to name)
	return null;
}

/**
 * The Telegram face: the package name --off verifies, the 4k90 band's status
 * ports (ADR-0091 D1 as a band, ADR-0100 D2), and — through `botsFor` — every
 * bot `telegram.bots[]` declares, read by chat-bridge's one reader (ADR-0100 D1).
 * The planner never reads settings itself; a malformed bots[] throws here and
 * `floor on` dies loud naming the bot.
 */
export const TELEGRAM_FACE: FaceConfig = {
	pkgName: 'telegram-bot',
	portForSlot: telegramPortForSlot,
	statusUrlFor: statusUrl,
	botsFor: (env) =>
		readTelegramSettings(settingsPathFor(env)).bots.map((spec, index) => ({
			name: spec.name,
			index,
			// ADR-0132 D1: the blueprint `probe` asks the host about — the settings agentPreset, defaulted by the reader (ADR-0108 D2).
			preset: spec.agentPreset ?? DEFAULT_BOT_PRESET
		}))
};

/** The production effects: real http/spawn/ps/kill/fs. `spawn` is a seam so the argv a bot is started with is testable. */
export function defaultEffects(env: NodeJS.ProcessEnv = process.env, spawn: typeof nodeSpawn = nodeSpawn): TelegramFaceEffects {
	const path = (): string => settingsPathFor(env);
	const fx: TelegramFaceEffects = {
		env,
		probe: async (slot, index = 0) => {
			try {
				const res = await httpGet(statusUrl(slot, index), 1000);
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
			writeSync(
				fd,
				`\n--- floor on ${new Date().toISOString()} (slot ${plan.slot}, bot ${plan.bot}, upstream ${plan.upstream}) ---\n`
			);
			// One node process, no wrapper — plain node on the COMPILED entry (0.1.1 RELEASE D4; Node
			// refuses to strip types under node_modules, so an installed package cannot run src/*.ts):
			// its pid IS the bot process.pid, and the absolute entry path puts "telegram-bot" and
			// "dist/index.js" on its command line for --off, in a checkout and an installed package alike.
			// ADR-0100 D2 as amended (2026-12-06): EVERY bot is started with `--bot <name>` — the token --off
			// verifies on every face; no bot is bare-named, a bot called default included.
			const child = spawn(
				process.execPath,
				[join(PKG_ROOT, 'dist', 'index.js'), '--bot', plan.bot],
				{
					cwd: PKG_ROOT,
					detached: true, // ppid 1: the bot outlives this session (D4)
					stdio: ['ignore', fd, fd],
					env: { ...env, DSI_URL: plan.upstream, DSI_SLOT: String(plan.slot), DSI_TELEGRAM_PORT: String(telegramPortForSlot(plan.slot, plan.index)) }
				}
			);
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
		// every bot's log carries its name: telegram-bot-<slot>-<bot>.log (ADR-0100 D2 as amended)
		// ADR-0140 D2: the log follows the home the env this face was handed names
		logPathFor: (slot, bot, envArg = env) => join(dsiHome(envArg), 'logs', `telegram-bot-${slot}-${bot}.log`),
		// ADR-0132 D1: `probe` reads the profile's mounts — one read of package.json, never a write.
		readProfileDeps: readProfileDepsFromDisk,
		// ADR-0133 Amendment 2 (D14): the cadence verb's one POST (node:http — the band is fetch-blocked).
		httpPost,
		readSettingsFile: () => readFileSync(path(), 'utf8'),
		writeSettingsFile: (text) => {
			const target = path();
			const backup = `${target}.bak-${stamp(new Date())}`;
			copyFileSync(target, backup);
			const tmp = `${target}.tmp-${process.pid}`;
			try {
				const mode = statSync(target).mode & 0o777;
				writeFileSync(tmp, text, { mode });
				chmodSync(tmp, mode);
				renameSync(tmp, target);
			} catch (err) {
				try {
					if (existsSync(tmp)) unlinkSync(tmp);
				} catch {
					/* best effort */
				}
				try {
					unlinkSync(backup);
				} catch {
					/* best effort */
				}
				throw err;
			}
			return { backup };
		},
		beforeSpawn: () => ensureTokenBeforeSpawn(fx),
		notice: (line) => console.error(line),
		say: (line) => console.log(line)
	};
	return fx;
}

/** Fill face-specific fs/notice defaults when a caller passes a bare FloorEffects. */
export function withFaceEffects(e: TelegramFaceEffectsInput): TelegramFaceEffects {
	const prod = defaultEffects(e.env as NodeJS.ProcessEnv);
	const merged: TelegramFaceEffects = {
		...prod,
		...e,
		notice: e.notice ?? prod.notice ?? ((line: string) => console.error(line))
	};
	if (e.beforeSpawn === undefined) {
		merged.beforeSpawn = () => ensureTokenBeforeSpawn(merged);
	}
	return merged;
}

export async function main(argv: string[], e: TelegramFaceEffectsInput = defaultEffects()): Promise<number> {
	const fx = withFaceEffects(e);
	return planMain(argv, fx, TELEGRAM_FACE, USAGE);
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
