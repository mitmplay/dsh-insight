// The --tg flag (ADR-0093 D7): open the Telegram door from the launcher.
// Three steps, in order — install the bot package when it is missing, check
// the telegram: settings, start THIS floor's bot once the page answers.
// Decisions are pure (missingTelegramKeys / planTelegramDoor); the side
// effects (a shell, a log line) are injected so the tests run nothing.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';

export const TELEGRAM_BOT_PKG = '@deepseek-insight/telegram-bot';
/** The three keys the bot reads from `~/.dsi/settings.yaml → telegram:` (README ## Setup 2). */
export const TELEGRAM_KEYS = ['botToken', 'allowUserIds', 'token'];

/** Pure: which of TELEGRAM_KEYS are absent or empty in a settings.yaml text. */
/**
 * Pure: which of TELEGRAM_KEYS are absent or empty in a settings.yaml text.
 * @param {string} settingsText
 * @returns {string[]}
 */
export function missingTelegramKeys(settingsText) {
	const doc = typeof settingsText === 'string' && settingsText.trim() !== '' ? parse(settingsText) : {};
	const tg = doc !== null && typeof doc === 'object' && doc.telegram !== null && typeof doc.telegram === 'object' ? doc.telegram : {};
	return TELEGRAM_KEYS.filter((key) => {
		const value = tg[key];
		if (value === undefined || value === null) return true;
		if (typeof value === 'string') return value.trim() === '';
		if (Array.isArray(value)) return value.length === 0;
		return false;
	});
}

/** The one warning the operator sees when the settings are incomplete (D7: warn, never start). */
/**
 * The one warning the operator sees when the settings are incomplete (D7: warn, never start).
 * @param {string[]} missing
 * @param {string} settingsPath
 * @returns {string}
 */
export function telegramSettingsWarning(missing, settingsPath) {
	return [
		`dsi dsh: --tg — ${settingsPath} needs its telegram: section updated (${missing.join(', ')} missing or empty) — the bot is NOT started`,
		'dsi dsh:   add telegram.botToken (from @BotFather), telegram.allowUserIds and telegram.token (README of ' + TELEGRAM_BOT_PKG + ', ## Setup), then run:',
		'dsi dsh:   DSI_UI=http://127.0.0.1:<DSI port> dsi-telegram on'
	].join('\n');
}

/** Pure: what --tg has to do, given the settings text and whether the bin resolves. */
/**
 * Pure: what --tg has to do, given the settings text and whether the bin resolves.
 * @param {{ settingsText: string, binPath: string | null }} input
 * @returns {{ install: boolean, start: boolean, missing: string[] }}
 */
export function planTelegramDoor({ settingsText, binPath }) {
	const missing = missingTelegramKeys(settingsText);
	return { install: binPath === null, start: missing.length === 0, missing };
}

/**
 * The shell the door runs through — injected in tests. `capture` pipes stdout
 * (`command -v`), otherwise stdio is inherited so the operator watches npm.
 * @typedef {(args: string[], opts?: { capture?: boolean, env?: Record<string, string | undefined> }) => { status: number | null, stdout?: string | Buffer }} Sh
 */

/**
 * The production shell.
 * @type {Sh}
 */
export function defaultSh(args, { capture = false, env } = {}) {
	return spawnSync('/bin/sh', args, capture ? { encoding: 'utf8' } : { stdio: 'inherit', ...(env ? { env } : {}) });
}

/**
 * Where `dsi-telegram` resolves on this machine, or null.
 * @param {Sh} sh
 * @returns {string | null}
 */
export function findTelegramBin(sh) {
	const r = sh(['-c', 'command -v dsi-telegram'], { capture: true });
	return r.status === 0 && typeof r.stdout === 'string' && r.stdout.trim() !== '' ? r.stdout.trim() : null;
}

/**
 * Step 1 — install the package when the bin is missing. Never throws: a failed
 *  install is one loud line and the floor boots without the bot (D7).
 * @param {{ sh?: Sh, log?: (line: string) => void }} [opts]
 * @returns {{ installed: boolean, path: string | null, ranInstall: boolean }}
 */
export function ensureTelegramBot({ sh = defaultSh, log = (line) => console.log(line) } = {}) {
	const found = findTelegramBin(sh);
	if (found !== null) return { installed: true, path: found, ranInstall: false };
	log(`dsi dsh: --tg — ${TELEGRAM_BOT_PKG} not found on PATH, installing it globally (npm i -g)`);
	const r = sh(['-c', `npm i -g ${TELEGRAM_BOT_PKG}`]);
	if (r.status !== 0) {
		log(`dsi dsh: --tg — npm i -g ${TELEGRAM_BOT_PKG} failed (exit ${r.status ?? 1}) — the floor boots without the bot; install it by hand, then: DSI_UI=http://127.0.0.1:<DSI port> dsi-telegram on`);
		return { installed: false, path: null, ranInstall: true };
	}
	const path = findTelegramBin(sh); // a fresh install may need a new shell to see the bin
	return { installed: true, path, ranInstall: true };
}

/**
 * Step 2 + 3 — check the settings, then start this floor's bot with the floor
 *  stamp as its upstream (ADR-0091 D3). Returns the verdict for the log.
 * @param {{ uiPort: string | number, settingsPath?: string, env?: Record<string, string | undefined>, sh?: Sh, log?: (line: string) => void, pageUp?: boolean }} opts
 * @returns {'warned' | 'no-page' | 'no-bin' | 'started' | 'refused'}
 */
export function startTelegramBot({ uiPort, settingsPath = join(homedir(), '.dsi', 'settings.yaml'), env = process.env, sh = defaultSh, log = (line) => console.log(line), pageUp = true }) {
	const missing = missingTelegramKeys(readFileSync(settingsPath, 'utf8'));
	if (missing.length > 0) {
		log(telegramSettingsWarning(missing, settingsPath));
		return 'warned';
	}
	if (!pageUp) {
		log(`dsi dsh: --tg — the DSI page on ${uiPort} did not answer in time — bot not started; start it yourself: DSI_UI=http://127.0.0.1:${uiPort} dsi-telegram on`);
		return 'no-page';
	}
	if (findTelegramBin(sh) === null) {
		log('dsi dsh: --tg — dsi-telegram is not on PATH — bot not started; see the install line above');
		return 'no-bin';
	}
	const r = sh(['-c', 'dsi-telegram on'], { env: { ...env, DSI_UI: 'http://127.0.0.1:' + uiPort } });
	return r.status === 0 ? 'started' : 'refused';
}
