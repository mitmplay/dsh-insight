/**
 * floor-cli — the WhatsApp FACE of the one command behind the dsi-whatsapp skill
 * (ADR-0091 D3–D6, ADR-0098 D8; ADR-0100 D1/D2 as amended 2026-12-06 — W1: this
 * face declares exactly one bot, named `whatsapp`). The planners, the verb dispatch and
 * the die-loud lines live in chat-bridge's floor-plan (ADR-0098 D1); this file owns only
 * what is WhatsApp's: the USAGE line, the FaceConfig (package name + 4k91 + the fixed
 * `botsFor` seam) and the production effects (real http/spawn/ps/kill).
 *
 *   floor status [--slot k] [--bot name]   every floor's bot: running · pid · uptime · upstream — exit 0 always (D6)
 *   floor on    --bot whatsapp [--slot k]  slot from the DSI_UI stamp (or --slot), spawn THE bot detached, poll its port (D3/D4)
 *   floor off   --bot whatsapp [--slot k]  ask the port for the pid, verify the command line AND --bot, SIGTERM (SIGKILL after 3 s, reported) (D5)
 */
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { httpGet, main as planMain, parseStatusBody, type FaceConfig, type FloorEffects } from '@deepseek-insight/chat-bridge/floor-plan.ts';
import { whatsappPortForSlot, whatsappStatusUrl } from '@deepseek-insight/chat-bridge/slot.ts';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const USAGE = 'usage: pnpm --dir packages/whatsapp-bot floor <status|on|off> --bot <name> [--slot k]';

/** The one bot this face declares (ADR-0100 D5′ / W1): its name is its Telegram-username-style spelling, lowercased and hyphenated. */
export const WHATSAPP_BOT_NAME = 'whatsapp';

/**
 * The WhatsApp face: the package name --off verifies, the 4k91 status port (ADR-0098 D8),
 * and — through `botsFor` — the ONE bot it declares, `whatsapp`, at index 0. The seam is
 * required by floor-plan (ADR-0100 D2 as amended); a one-bot face declares one fixed row.
 */
export const WHATSAPP_FACE: FaceConfig = {
	pkgName: 'whatsapp-bot',
	portForSlot: whatsappPortForSlot,
	statusUrlFor: whatsappStatusUrl,
	botsFor: () => [{ name: WHATSAPP_BOT_NAME, index: 0 }]
};

export const STATUS_PORT_ENV = 'DSI_WHATSAPP_PORT';

/** `~/.dsi/logs/whatsapp-bot-<k>-<bot>.log` — the floor log `on` appends to; every bot's log carries its name. */
export function logPathFor(slot: number, bot: string = WHATSAPP_BOT_NAME): string {
	return join(homedir(), '.dsi', 'logs', `whatsapp-bot-${slot}-${bot}.log`);
}

/** The production effects: real http/spawn/ps/kill. */
export function defaultEffects(env: NodeJS.ProcessEnv = process.env): FloorEffects {
	return {
		env,
		probe: async (slot) => {
			try {
				const res = await httpGet(whatsappStatusUrl(slot), 1000);
				const status = parseStatusBody(res.text);
				return status === null
					? { kind: 'foreign', detail: `HTTP ${res.status}: ${res.text.slice(0, 80).replace(/\s+/g, ' ')}` }
					: { kind: 'status', status };
			} catch {
				return { kind: 'down' };
			}
		},
		spawnBot: (plan) => {
			mkdirSync(dirname(plan.logPath), { recursive: true });
			const fd = openSync(plan.logPath, 'a');
			writeSync(fd, `\n--- floor on ${new Date().toISOString()} (slot ${plan.slot}, bot ${plan.bot}, upstream ${plan.upstream}) ---\n`);
			// One node process on the COMPILED entry (ADR-0093 D4 as amended by 0.1.1): its pid IS the bot's
			// process.pid, and the absolute path puts "whatsapp-bot" and "dist/index.js" on its command line for --off.
			// ADR-0100 D2 as amended: the spawn ALWAYS carries `--bot <name>` — the token --off verifies.
			const child = spawn(process.execPath, [join(PKG_ROOT, 'dist', 'index.js'), '--bot', plan.bot], {
				cwd: PKG_ROOT,
				detached: true, // ppid 1: the bot outlives this session (D4)
				stdio: ['ignore', fd, fd],
				env: { ...env, DSI_URL: plan.upstream, DSI_SLOT: String(plan.slot), [STATUS_PORT_ENV]: String(plan.port) }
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
		logPathFor,
		say: (line) => console.log(line)
	};
}

export async function main(argv: string[], e: FloorEffects = defaultEffects()): Promise<number> {
	return planMain(argv, e, WHATSAPP_FACE, USAGE);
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
