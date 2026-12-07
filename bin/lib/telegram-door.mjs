// The --tg flag (ADR-0093 D7, amended by ADR-0102 D1–D4): open the Telegram
// door from the launcher. Three steps, in order — install the bot package when
// it is missing, read which bots THIS install declares, start them once the
// page answers. The door knows no settings key and no bare command: it asks
// the one parser that knows the shape (parseBots, from the published
// chat-bridge) and starts each bot by NAME. Root cause it fixes (RCA 2026-12-07
// "The Door That Kept the Old Names"): a contract copied instead of imported.
// Decisions are pure (parseTg / readTelegramBots / planTelegramDoor); the side
// effects (a shell, a log line) are injected so the tests run nothing.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';

import { parseBots, BotsConfigError } from '@deepseek-insight/chat-bridge/bots-config.js';

export const TELEGRAM_BOT_PKG = '@deepseek-insight/telegram-bot';

/** A name is single-quoted into one shell word; anything outside this set is refused BEFORE any shell (R7). */
const DOOR_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Pure: what --tg asked for. `--tg` → every declared bot; `--tg=<name>` →
 * just that one. A value wins over a bare flag; the LAST value wins. An empty
 * value (`--tg=`) is kept as '' so it is reported as undeclared, never as "all".
 * @param {string[]} rest
 * @returns {{ flag: boolean, only: string | null }}
 */
export function parseTg(rest) {
	let only = null;
	for (const arg of rest) {
		// a bare --tg never clears an earlier value; only a value sets one
		if (typeof arg === 'string' && arg.startsWith('--tg=')) only = arg.slice('--tg='.length);
	}
	return { flag: only !== null || rest.includes('--tg'), only };
}

/**
 * Pure: which bots does this install declare? The parser is the bridge's
 * (parseBots) — this module never names a key. Any failure (YAML or shape)
 * is returned as text, never thrown.
 * @param {string} settingsText
 * @returns {{ bots: string[] } | { error: string }}
 */
export function readTelegramBots(settingsText) {
	let doc;
	try {
		doc = typeof settingsText === 'string' && settingsText.trim() !== '' ? parse(settingsText) : {};
	} catch (e) {
		return { error: 'settings.yaml is not valid YAML: ' + (e && e.message ? e.message.split('\n')[0] : String(e)) };
	}
	try {
		const specs = parseBots(doc !== null && typeof doc === 'object' ? doc : {}, 'telegram');
		return { bots: specs.map((s) => s.name) };
	} catch (e) {
		if (e instanceof BotsConfigError) return { error: e.message };
		throw e;
	}
}

/**
 * The one warning the operator sees when the settings are invalid (D7: warn, never start).
 * @param {string} error — the parser's own message
 * @param {string} settingsPath
 * @returns {string}
 */
export function telegramSettingsWarning(error, settingsPath) {
	return [
		`dsi dsh: --tg — ${settingsPath}: ${error} — the bot is NOT started`,
		'dsi dsh:   see packages/telegram-bot/README.md (Many bots), then: DSI_UI=http://127.0.0.1:<DSI port> dsi-telegram on --bot <name>'
	].join('\n');
}

/** Pure: what --tg has to do, given the settings text, the bin and the optional name. */
/**
 * Pure: what --tg has to do, given the settings text, the bin and the optional name.
 * @param {{ settingsText: string, binPath: string | null, only?: string | null }} input
 * @returns {{ install: boolean, start: boolean, bots: string[], only: string | null, error: string | null }}
 */
export function planTelegramDoor({ settingsText, binPath, only = null }) {
	const read = readTelegramBots(settingsText);
	if ('error' in read) return { install: binPath === null, start: false, bots: [], only, error: read.error };
	const bots = read.bots;
	if (only !== null && !bots.includes(only)) {
		return { install: binPath === null, start: false, bots, only, error: `no bot named "${only}" is declared — declared: ${bots.join(', ')}` };
	}
	return { install: binPath === null, start: true, bots, only, error: null };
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
		log(`dsi dsh: --tg — npm i -g ${TELEGRAM_BOT_PKG} failed (exit ${r.status ?? 1}) — the floor boots without the bot; install it by hand, then: DSI_UI=http://127.0.0.1:<DSI port> dsi-telegram on --bot <name>`);
		return { installed: false, path: null, ranInstall: true };
	}
	const path = findTelegramBin(sh); // a fresh install may need a new shell to see the bin
	return { installed: true, path, ranInstall: true };
}

/**
 * Step 2 + 3 — read the declared bots, then start this floor's bot(s) with the
 * floor stamp as their upstream (ADR-0091 D3), each BY NAME (ADR-0100 D1/D2).
 * Order: settings → page → bin → announce → spawn loop. A refusal for one bot
 * (its own `floor on` exit code) is recorded and the loop continues (D2).
 * @param {{ uiPort: string | number, settingsPath?: string, env?: Record<string, string | undefined>, sh?: Sh, log?: (line: string) => void, pageUp?: boolean, only?: string | null }} opts
 * @returns {{ verdicts: { bot: string, verdict: 'started' | 'refused' }[] } | 'warned' | 'unknown' | 'no-page' | 'no-bin'}
 */
export function startTelegramBot({ uiPort, settingsPath = join(homedir(), '.dsi', 'settings.yaml'), env = process.env, sh = defaultSh, log = (line) => console.log(line), pageUp = true, only = null }) {
	const read = readTelegramBots(readFileSync(settingsPath, 'utf8'));
	if ('error' in read) {
		log(telegramSettingsWarning(read.error, settingsPath));
		return 'warned';
	}
	const bots = read.bots;
	if (only !== null && !bots.includes(only)) {
		log(`dsi dsh: --tg — no bot named "${only}" is declared — declared: ${bots.join(', ')} — nothing started (one only: --tg=<name>)`);
		return 'unknown';
	}
	const targets = only === null ? bots : [only];
	if (!pageUp) {
		log(`dsi dsh: --tg — the DSI page on ${uiPort} did not answer in time — bot not started; start it yourself: DSI_UI=http://127.0.0.1:${uiPort} dsi-telegram on --bot <name>`);
		return 'no-page';
	}
	if (findTelegramBin(sh) === null) {
		log('dsi dsh: --tg — dsi-telegram is not on PATH — bot not started; see the install line above');
		return 'no-bin';
	}
	log(`dsi dsh: --tg — starting ${targets.length} bot(s) for this floor: ${targets.join(', ')} — one only: --tg=<name>; stop one: dsi-telegram off --bot <name>`);
	/** @type {{ bot: string, verdict: 'started' | 'refused' }[]} */
	const verdicts = [];
	for (const name of targets) {
		if (!DOOR_NAME_RE.test(name)) {
			log(`dsi dsh: --tg — bot name ${JSON.stringify(name)} is not allowed here — refused before any shell`);
			verdicts.push({ bot: name, verdict: 'refused' });
			continue;
		}
		const r = sh(['-c', "dsi-telegram on --bot '" + name + "'"], { env: { ...env, DSI_UI: 'http://127.0.0.1:' + uiPort } });
		verdicts.push({ bot: name, verdict: r.status === 0 ? 'started' : 'refused' });
	}
	return { verdicts };
}
