// The Telegram FACE of the bot door (ADR-0093 D7, amended by ADR-0102 D1–D4;
// ADR-0107 D1: the second door made this file a face of bin/lib/bot-door.mjs).
// The decisions and their order live there; this file adds only what is
// Telegram's — the words, the package, the bridge reader — and the per-bot
// step: `on --bot <name>` with the terminal inherited, its output unread.
// Every exported name and every log line are the ones the 28 door cases pin.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseBots } from '@deepseek-insight/chat-bridge/bots-config.js';

import { DOOR_NAME_RE, botPinnedVersion, defaultSh, doorTargets, ensureBot, findBin, nameRefusedLine, parseFlag, planDoor, readBots, readInstalledBotVersion, settingsWarning } from './bot-door.mjs';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.js';

export { defaultSh };

export const TELEGRAM_BOT_PKG = '@deepseek-insight/telegram-bot';

/** The words the Telegram face answers with (D7: every refusal names the named spelling). */
const FACE = Object.freeze({
	label: '--tg',
	section: 'telegram',
	bin: 'dsi-telegram',
	installHint: 'DSI_UI=http://127.0.0.1:<DSI port> dsi-telegram on --bot <name>',
	byHand: 'dsi-telegram on --bot <name>',
	readme: 'packages/telegram-bot/README.md (Many bots)',
	one: '--tg=<name>',
	stop: 'dsi-telegram off --bot <name>'
});

/**
 * The shell the face runs through — the door's own (injected in tests).
 * @typedef {import('./bot-door.mjs').defaultSh} Sh
 */

/**
 * The bridge's reader: this face never names a settings key (ADR-0102 D1).
 * @param {Record<string, unknown>} doc
 * @param {string} label
 */
const reader = (doc, label) => parseBots(doc, label);

/**
 * Pure: what --tg asked for. `--tg` → every declared bot; `--tg=<name>` →
 * just that one. A value wins over a bare flag; the LAST value wins. An empty
 * value (`--tg=`) is kept as '' so it is reported as undeclared, never as "all".
 * @param {string[]} rest
 * @returns {{ flag: boolean, only: string | null }}
 */
export function parseTg(rest) {
	return parseFlag(rest, 'tg');
}

/**
 * Pure: which bots does this install declare? The parser is the bridge's
 * (parseBots) — this module never names a key. Any failure (YAML or shape)
 * is returned as text, never thrown.
 * @param {string} settingsText
 * @returns {{ bots: string[] } | { error: string }}
 */
export function readTelegramBots(settingsText) {
	return readBots(settingsText, reader, FACE.section);
}

/** Pure: what --tg has to do, given the settings text, the bin, the optional name, and optional versions.
 * @param {{ settingsText: string, binPath: string | null, only?: string | null, installedVersion?: string | null, pinnedVersion?: string | null }} input
 * @returns {{ install: boolean, start: boolean, bots: string[], only: string | null, error: string | null }}
 */
export function planTelegramDoor({ settingsText, binPath, only = null, installedVersion = null, pinnedVersion = null }) {
	return planDoor({ settingsText, binPath, reader, label: FACE.section, only, installedVersion, pinnedVersion });
}

/**
 * The one warning the operator sees when the settings are invalid (D7: warn, never start).
 * @param {string} error — the parser's own message
 * @param {string} settingsPath
 * @returns {string}
 */
export function telegramSettingsWarning(error, settingsPath) {
	return settingsWarning({ label: FACE.label, see: FACE.readme + ', then: ' + FACE.installHint }, error, settingsPath);
}

/**
 * Where `dsi-telegram` resolves on this machine, or null.
 * @param {Sh} sh
 * @returns {string | null}
 */
export function findTelegramBin(sh) {
	return findBin(sh, FACE.bin);
}

/**
 * Step 1 — install or align the package when the bin is missing or its installed
 * version disagrees with the root pin (ADR-0118 D1–D3). Never throws: a failed
 * install is one loud line and the floor boots without the bot (D7).
 * @param {{ sh?: Sh, log?: (line: string) => void, version?: string | null, readInstalledVersion?: (binPath: string, pkg: string) => string | null, env?: Record<string, string | undefined> }} [opts]
 * @returns {{ installed: boolean, path: string | null, ranInstall: boolean }}
 */
export function ensureTelegramBot({ sh = defaultSh, log = (line) => console.log(line), version = botPinnedVersion(FACE.section), readInstalledVersion = readInstalledBotVersion, env = process.env } = {}) {
	return ensureBot({ pkg: TELEGRAM_BOT_PKG, label: FACE.label, bin: FACE.bin, installHint: FACE.installHint, version, stopHint: FACE.stop, sh, log, readInstalledVersion, env });
}

/**
 * Step 2 + 3 — read the declared bots, then start this floor's bot(s) with the
 * floor stamp as their upstream (ADR-0091 D3), each BY NAME (ADR-0100 D1/D2).
 * A refusal for one bot (its own `floor on` exit code) is recorded and the loop
 * continues (D2). The loop stays in this file: the door's cases pin that the
 * name is re-checked BEFORE the shell, here.
 * @param {{ uiPort: string | number, settingsPath?: string, env?: Record<string, string | undefined>, sh?: Sh, log?: (line: string) => void, pageUp?: boolean, only?: string | null }} opts
 * @returns {{ verdicts: { bot: string, verdict: 'started' | 'refused' }[] } | 'warned' | 'unknown' | 'no-page' | 'no-bin' | 'none'}
 */
export function startTelegramBot({ uiPort, env = process.env, settingsPath = env.DSI_CONFIG_PATH || join(dsiHome(env), 'settings.yaml'), sh = defaultSh, log = (line) => console.log(line), pageUp = true, only = null }) {
	const plan = doorTargets({ settingsText: readFileSync(settingsPath, 'utf8'), settingsPath, reader, ...FACE, only, pageUp, uiPort, sh, log });
	if (!('targets' in plan)) return plan.verdict;
	const { targets } = plan;
	/** @type {{ bot: string, verdict: 'started' | 'refused' }[]} */
	const verdicts = [];
	for (const name of targets) {
		if (!DOOR_NAME_RE.test(name)) {
			log(nameRefusedLine(FACE.label, name));
			verdicts.push({ bot: name, verdict: 'refused' });
			continue;
		}
		const r = sh(['-c', "dsi-telegram on --bot '" + name + "'"], { env: { ...env, DSI_UI: 'http://127.0.0.1:' + uiPort } });
		verdicts.push({ bot: name, verdict: r.status === 0 ? 'started' : 'refused' });
	}
	return { verdicts };
}
