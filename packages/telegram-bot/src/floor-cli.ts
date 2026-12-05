/**
 * floor-cli — the Telegram FACE of the one command behind the dsi-telegram skill
 * (ADR-0091 D3–D6). The planners, the verb dispatch and the die-loud lines live in
 * chat-bridge's floor-plan (ADR-0098 D1); this file owns only what is Telegram's:
 * the USAGE line, the FaceConfig (package name + 4k90) and the production effects
 * (real http/spawn/ps/kill).
 *
 *   floor status [--slot k]   every floor's bot: running · pid · uptime · upstream — exit 0 always (D6)
 *   floor on    [--slot k]    slot from the DSI_UI stamp (or --slot), spawn the bot detached, poll its port (D3/D4)
 *   floor off   [--slot k]    ask the port for the pid, verify the command line, SIGTERM (SIGKILL after 3 s, reported) (D5)
 */
import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { httpGet, main as planMain, parseStatusBody, type FaceConfig, type FloorEffects } from '@deepseek-insight/chat-bridge/floor-plan.ts';
import { statusUrl, telegramPortForSlot } from '@deepseek-insight/chat-bridge/slot.ts';

import { DEFAULT_SETTINGS_PATH, readTelegramSettings } from './index.ts';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const USAGE = 'usage: pnpm --dir packages/telegram-bot floor <status|on|off> [--slot k] [--bot name]';

/** `~/.dsi/settings.yaml` unless DSI_CONFIG_PATH says otherwise — the same file the bot boots from. */
export function settingsPathFor(env: Record<string, string | undefined>): string {
	return env['DSI_CONFIG_PATH'] ?? DEFAULT_SETTINGS_PATH;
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
			index
		}))
};

/** The production effects: real http/spawn/ps/kill. */
/** The production effects: real http/spawn/ps/kill. `spawn` is a seam so the argv a bot is started with is testable. */
export function defaultEffects(env: NodeJS.ProcessEnv = process.env, spawn: typeof nodeSpawn = nodeSpawn): FloorEffects {
	return {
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
				`\n--- floor on ${new Date().toISOString()} (slot ${plan.slot}${plan.bot === undefined ? '' : `, bot ${plan.bot}`}, upstream ${plan.upstream}) ---\n`
			);
			// One node process, no wrapper — plain node on the COMPILED entry (0.1.1 RELEASE D4; Node
			// refuses to strip types under node_modules, so an installed package cannot run src/*.ts):
			// its pid IS the bot process.pid, and the absolute entry path puts "telegram-bot" and
			// "dist/index.js" on its command line for --off, in a checkout and an installed package alike.
			// ADR-0100 D2 (BC-7): a named bot is started with `--bot <name>` — the token --off verifies;
			// the default bot's argv is exactly what it always was, with no --bot at all.
			const child = spawn(
				process.execPath,
				[join(PKG_ROOT, 'dist', 'index.js'), ...(plan.bot === undefined ? [] : ['--bot', plan.bot])],
				{
				cwd: PKG_ROOT,
				detached: true, // ppid 1: the bot outlives this session (D4)
				stdio: ['ignore', fd, fd],
				env: { ...env, DSI_URL: plan.upstream, DSI_SLOT: String(plan.slot), DSI_TELEGRAM_PORT: String(telegramPortForSlot(plan.slot, plan.index ?? 0)) }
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
		// the default bot's log path is unchanged (BC-7); a named bot gets its own file
		logPathFor: (slot, bot = 'default') => join(homedir(), '.dsi', 'logs', `telegram-bot-${slot}${bot === 'default' ? '' : `-${bot}`}.log`),
		say: (line) => console.log(line)
	};
}

export async function main(argv: string[], e: FloorEffects = defaultEffects()): Promise<number> {
	return planMain(argv, e, TELEGRAM_FACE, USAGE);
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
