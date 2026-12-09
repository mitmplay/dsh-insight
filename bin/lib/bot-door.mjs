// The bot door (ADR-0107 D1): the five decisions behind a launcher flag that
// opens a chat door — parseFlag, readBots, planDoor, ensureBot, startBots —
// FACE-NEUTRAL. A face (bin/lib/telegram-door.mjs, bin/lib/whatsapp-door.mjs)
// supplies its own words (label, bin, package, reader, hints) and its own
// per-bot step; this module owns the order and the refusals, so two doors
// cannot drift apart (RCA 2026-12-07 "The Door That Kept the Old Names": a
// contract copied instead of imported).
//
// Invariants, both faces (ADR-0093 D7, ADR-0102 D2–D4, ADR-0107 D4):
//  - warn, never throw: every refusal is one loud line and the floor boots;
//  - a face never parses a settings shape itself: the reader is the bridge's
//    (parseBots / readWhatsAppBots, from the published chat-bridge);
//  - a bot name is refused BEFORE any shell unless it is one safe word;
//  - decisions are pure; the shell and the log line are injected.
import { spawnSync } from 'node:child_process';

import { parse } from 'yaml';

import { BotsConfigError } from '@deepseek-insight/chat-bridge/bots-config.js';

/** A name is single-quoted into one shell word; anything outside this set is refused BEFORE any shell (R7). */
export const DOOR_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Pure: what the flag asked for. `--x` → every declared bot; `--x=<name>` →
 * just that one. A value wins over a bare flag; the LAST value wins. An empty
 * value (`--x=`) is kept as '' so it is reported as undeclared, never as "all".
 * @param {string[]} rest
 * @param {string} flag — without the dashes, e.g. 'tg'
 * @returns {{ flag: boolean, only: string | null }}
 */
export function parseFlag(rest, flag) {
	const eq = '--' + flag + '=';
	let only = null;
	for (const arg of rest) {
		// a bare flag never clears an earlier value; only a value sets one
		if (typeof arg === 'string' && arg.startsWith(eq)) only = arg.slice(eq.length);
	}
	return { flag: only !== null || rest.includes('--' + flag), only };
}

/**
 * Pure: the settings text as a document, or the one-line YAML error.
 * @param {string} settingsText
 * @returns {{ doc: Record<string, unknown> } | { error: string }}
 */
export function settingsDoc(settingsText) {
	try {
		const doc = typeof settingsText === 'string' && settingsText.trim() !== '' ? parse(settingsText) : {};
		return { doc: doc !== null && typeof doc === 'object' ? /** @type {Record<string, unknown>} */ (doc) : {} };
	} catch (e) {
		return { error: 'settings.yaml is not valid YAML: ' + (e instanceof Error ? e.message.split('\n')[0] : String(e)) };
	}
}

/**
 * Pure: which bots does this install declare? The reader is the bridge's —
 * this module never names a settings key. Any failure (YAML or shape) is
 * returned as text, never thrown.
 * @param {string} settingsText
 * @param {(doc: Record<string, unknown>, label: string) => { name: string }[]} reader
 * @param {string} label — the settings section, e.g. 'telegram'
 * @returns {{ bots: string[] } | { error: string }}
 */
export function readBots(settingsText, reader, label) {
	const doc = settingsDoc(settingsText);
	if ('error' in doc) return doc;
	try {
		return { bots: reader(doc.doc, label).map((s) => s.name) };
	} catch (e) {
		if (e instanceof BotsConfigError) return { error: e.message };
		throw e;
	}
}

/**
 * Pure: what the flag has to do, given the settings text, the bin and the optional name.
 * @param {{ settingsText: string, binPath: string | null, reader: Parameters<typeof readBots>[1], label?: string, only?: string | null }} input
 * @returns {{ install: boolean, start: boolean, bots: string[], only: string | null, error: string | null }}
 */
export function planDoor({ settingsText, binPath, reader, label = 'telegram', only = null }) {
	const read = readBots(settingsText, reader, label);
	if ('error' in read) return { install: binPath === null, start: false, bots: [], only, error: read.error };
	const bots = read.bots;
	if (only !== null && !bots.includes(only)) {
		return { install: binPath === null, start: false, bots, only, error: `no bot named "${only}" is declared — declared: ${bots.join(', ')}` };
	}
	return { install: binPath === null, start: true, bots, only, error: null };
}

/**
 * The shell the door runs through — injected in tests. `capture` pipes stdout
 * (`command -v`, or a verb whose answer the face reads); otherwise stdio is
 * inherited so the operator watches npm.
 * @typedef {(args: string[], opts?: { capture?: boolean, env?: Record<string, string | undefined> }) => { status: number | null, stdout?: string | Buffer, stderr?: string | Buffer }} Sh
 */

/**
 * The production shell.
 * @type {Sh}
 */
export function defaultSh(args, { capture = false, env } = {}) {
	return spawnSync('/bin/sh', args, capture ? { encoding: 'utf8', ...(env ? { env } : {}) } : { stdio: 'inherit', ...(env ? { env } : {}) });
}

/**
 * Where `<bin>` resolves on this machine, or null.
 * @param {Sh} sh
 * @param {string} bin
 * @returns {string | null}
 */
export function findBin(sh, bin) {
	const r = sh(['-c', 'command -v ' + bin], { capture: true });
	return r.status === 0 && typeof r.stdout === 'string' && r.stdout.trim() !== '' ? r.stdout.trim() : null;
}

/**
 * Step 1 — install the package when the bin is missing. Never throws: a failed
 * install is one loud line and the floor boots without the bot (D7).
 * @param {{ pkg: string, label: string, bin: string, installHint: string, sh?: Sh, log?: (line: string) => void }} opts
 *   installHint — the command to run by hand once the package is installed
 * @returns {{ installed: boolean, path: string | null, ranInstall: boolean }}
 */
export function ensureBot({ pkg, label, bin, installHint, sh = defaultSh, log = (line) => console.log(line) }) {
	const find = () => findBin(sh, bin);
	const found = find();
	if (found !== null) return { installed: true, path: found, ranInstall: false };
	log(`dsi dsh: ${label} — ${pkg} not found on PATH, installing it globally (npm i -g)`);
	const r = sh(['-c', `npm i -g ${pkg}`]);
	if (r.status !== 0) {
		log(`dsi dsh: ${label} — npm i -g ${pkg} failed (exit ${r.status ?? 1}) — the floor boots without the bot; install it by hand, then: ${installHint}`);
		return { installed: false, path: null, ranInstall: true };
	}
	const path = find(); // a fresh install may need a new shell to see the bin
	return { installed: true, path, ranInstall: true };
}

/**
 * The two-line warning the operator sees when the settings are invalid (D7: warn, never start).
 * @param {{ label: string, see: string }} face
 *   see — what to read and then run: '<readme>, then: <installHint>'
 * @param {string} error — the reader's own message
 * @param {string} settingsPath
 * @returns {string}
 */
export function settingsWarning({ label, see }, error, settingsPath) {
	return [
		`dsi dsh: ${label} — ${settingsPath}: ${error} — the bot is NOT started`,
		`dsi dsh:   see ${see}`
	].join('\n');
}

/**
 * The shell words of a bot verb: `<verb> --bot '<name>'`. Call it only past
 * DOOR_NAME_RE (startBots does) — the name is single-quoted as one word.
 * @param {string} verb — e.g. 'dsi-telegram on'
 * @param {string} name
 * @returns {string}
 */
export function botVerb(verb, name) {
	return `${verb} --bot '${name}'`;
}

/**
 * Pure: the bots a start call touches, or the one line it answers instead.
 * Order: settings → name → page → bin → announce. Every refusal is ONE log
 * line and a verdict string; nothing is thrown and no shell runs before it.
 * @param {{ settingsText: string, settingsPath: string, reader: Parameters<typeof readBots>[1], label: string, section: string, readme: string, installHint: string, byHand: string, only: string | null, pageUp: boolean, uiPort: string | number, bin: string, sh: Sh, log: (line: string) => void, one: string, stop: string }} face
 *   readme / installHint / byHand — the warning's "see <readme>, then: <installHint>"; byHand — the bare command after a page that never answered
 *   one / stop — the spellings the announce line teaches (`--tg=<name>`, `dsi-telegram off --bot <name>`)
 * @returns {{ targets: string[] } | { verdict: 'warned' | 'unknown' | 'no-page' | 'no-bin' | 'none' }}
 */
export function doorTargets({ settingsText, settingsPath, reader, label, section, readme, installHint, byHand, only, pageUp, uiPort, bin, sh, log, one, stop }) {
	const read = readBots(settingsText, reader, section);
	if ('error' in read) {
		log(settingsWarning({ label, see: readme + ', then: ' + installHint }, read.error, settingsPath));
		return { verdict: 'warned' };
	}
	const bots = read.bots;
	if (only !== null && !bots.includes(only)) {
		log(`dsi dsh: ${label} — no bot named "${only}" is declared — declared: ${bots.join(', ')} — nothing started (one only: ${one})`);
		return { verdict: 'unknown' };
	}
	const targets = only === null ? bots : [only];
	if (targets.length === 0) {
		log(`dsi dsh: ${label} — no bot is declared in ${settingsPath} — nothing started`);
		return { verdict: 'none' };
	}
	if (!pageUp) {
		log(`dsi dsh: ${label} — the DSI page on ${uiPort} did not answer in time — bot not started; start it yourself: DSI_UI=http://127.0.0.1:${uiPort} ${byHand}`);
		return { verdict: 'no-page' };
	}
	if (findBin(sh, bin) === null) {
		log(`dsi dsh: ${label} — ${bin} is not on PATH — bot not started; see the install line above`);
		return { verdict: 'no-bin' };
	}
	log(`dsi dsh: ${label} — starting ${targets.length} bot(s) for this floor: ${targets.join(', ')} — one only: ${one}; stop one: ${stop}`);
	return { targets };
}

/**
 * Step 3 — every target, in order: a name outside DOOR_NAME_RE is refused
 * BEFORE any shell; the rest go through the face's own `step(name)`, whose
 * verdict is recorded and the loop continues (D2: refusals are independent).
 * @param {{ targets: string[], label: string, log: (line: string) => void, step: (name: string) => string }} opts
 * @returns {{ verdicts: { bot: string, verdict: string }[] }}
 */
export function startBots({ targets, label, log, step }) {
	/** @type {{ bot: string, verdict: string }[]} */
	const verdicts = [];
	for (const name of targets) {
		if (!DOOR_NAME_RE.test(name)) {
			log(nameRefusedLine(label, name));
			verdicts.push({ bot: name, verdict: 'refused' });
			continue;
		}
		verdicts.push({ bot: name, verdict: step(name) });
	}
	return { verdicts };
}

/**
 * The one line a refused name gets — after DOOR_NAME_RE, before any shell.
 * @param {string} label
 * @param {string} name
 * @returns {string}
 */
export function nameRefusedLine(label, name) {
	return `dsi dsh: ${label} — bot name ${JSON.stringify(name)} is not allowed here — refused before any shell`;
}

/**
 * The first line of a captured verb's answer ('' when it said nothing).
 * @param {string | Buffer | undefined} out
 * @returns {string}
 */
export function firstLine(out) {
	const text = typeof out === 'string' ? out : Buffer.isBuffer(out) ? out.toString('utf8') : '';
	return text.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
}
