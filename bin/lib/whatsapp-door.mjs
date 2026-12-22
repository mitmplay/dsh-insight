// The WhatsApp FACE of the bot door (ADR-0107 D2–D4; ADR-0105 D1/D4/D6). The
// decisions and their order live in bin/lib/bot-door.mjs; this file adds only
// what is WhatsApp's — the words, the package, the bridge's readWhatsAppBots —
// and the one rule Telegram does not need (ADR-0107 D3): a bot that is not
// paired yet is PAIRED, at most once per run, and always announced first.
//
// How the face learns "paired" without looking at a folder: it asks the verb.
// `dsi-whatsapp on --bot <name>` answers `skipped (…) — not paired — …` (exit 0)
// for a declared-but-unpaired bot (chat-bridge floor-plan runOn, ADR-0105 D6),
// so `on` runs with its stdout CAPTURED and the face matches "not paired",
// nothing stricter. `pair` runs with the terminal INHERITED: its own line —
// `pairing (slot k, bot <name>, pid N, log <path>) — scan the QR in the log` —
// must reach the operator, and the launcher never recomputes a log path.
// The launcher writes no settings file: the verb `pair` is the only writer.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as bridge from '@deepseek-insight/chat-bridge/bots-config.js';

import { botPinnedVersion, botVerb, defaultSh, doorTargets, ensureBot, findBin, firstLine, parseFlag, planDoor, readBots, readInstalledBotVersion, settingsWarning, startBots } from './bot-door.mjs';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.js';

/**
 * The shell the face runs through — the door's own (injected in tests).
 * @typedef {import('./bot-door.mjs').defaultSh} Sh
 */

export { defaultSh };

export const WHATSAPP_BOT_PKG = '@deepseek-insight/whatsapp-bot';

/** What `dsi-whatsapp on --bot <name>` says for a declared-but-unpaired bot (ADR-0105 D6). Match on this, nothing stricter. */
const NOT_PAIRED = /not paired/;

/** The words the WhatsApp face answers with (D4: every refusal names the named spelling). */
const FACE = Object.freeze({
	label: '--wa',
	section: 'whatsapp',
	bin: 'dsi-whatsapp',
	installHint: 'DSI_UI=http://127.0.0.1:<DSI port> dsi-whatsapp pair --bot <name>',
	byHand: 'dsi-whatsapp on --bot <name>',
	readme: 'packages/whatsapp-bot/README.md (step 3a)',
	one: '--wa=<name>',
	stop: 'dsi-whatsapp off --bot <name>'
});

/** The bridge's reader: this face never names a settings key (ADR-0102 D1, ADR-0105 D1). */
const reader = (/** @type {Record<string, unknown>} */ doc) => bridge.readWhatsAppBots(doc);

/**
 * Pure: what --wa asked for. `--wa` → every declared bot; `--wa=<name>` →
 * just that one. A value wins over a bare flag; the LAST value wins. An empty
 * value (`--wa=`) is kept as '' so it is reported as undeclared, never as "all".
 * @param {string[]} rest
 * @returns {{ flag: boolean, only: string | null }}
 */
export function parseWa(rest) {
	return parseFlag(rest, 'wa');
}

/**
 * Pure: which bots does this install declare? The reader is the bridge's
 * (readWhatsAppBots — the flat block is lifted into the one bot `whatsapp`).
 * Any failure (YAML or shape) is returned as text, never thrown.
 * @param {string} settingsText
 * @returns {{ bots: string[] } | { error: string }}
 */
export function readWhatsAppBots(settingsText) {
	return readBots(settingsText, reader, FACE.section);
}

/** Pure: what --wa has to do, given the settings text, the bin, the optional name, and optional versions.
 * @param {{ settingsText: string, binPath: string | null, only?: string | null, installedVersion?: string | null, pinnedVersion?: string | null }} input
 * @returns {{ install: boolean, start: boolean, bots: string[], only: string | null, error: string | null }}
 */
export function planWhatsAppDoor({ settingsText, binPath, only = null, installedVersion = null, pinnedVersion = null }) {
	return planDoor({ settingsText, binPath, reader, label: FACE.section, only, installedVersion, pinnedVersion });
}

/**
 * The one warning the operator sees when the settings are invalid (D7: warn, never start).
 * @param {string} error — the reader's own message
 * @param {string} settingsPath
 * @returns {string}
 */
export function whatsappSettingsWarning(error, settingsPath) {
	return settingsWarning({ label: FACE.label, see: FACE.readme + ', then: ' + FACE.installHint }, error, settingsPath);
}

/**
 * Where `dsi-whatsapp` resolves on this machine, or null.
 * @param {Sh} sh
 * @returns {string | null}
 */
export function findWhatsAppBin(sh) {
	return findBin(sh, FACE.bin);
}

/**
 * Step 1 — install or align the package when the bin is missing or its installed
 * version disagrees with the root pin (ADR-0118 D1–D3). Never throws: a failed
 * install is one loud line and the floor boots without the bot (D7).
 * @param {{ sh?: Sh, log?: (line: string) => void, version?: string | null, readInstalledVersion?: (binPath: string, pkg: string) => string | null, env?: Record<string, string | undefined> }} [opts]
 * @returns {{ installed: boolean, path: string | null, ranInstall: boolean }}
 */
export function ensureWhatsAppBot({ sh = defaultSh, log = (line) => console.log(line), version = botPinnedVersion(FACE.section), readInstalledVersion = readInstalledBotVersion, env = process.env } = {}) {
	return ensureBot({ pkg: WHATSAPP_BOT_PKG, label: FACE.label, bin: FACE.bin, installHint: FACE.installHint, version, stopHint: FACE.stop, sh, log, readInstalledVersion, env });
}

/**
 * Step 2 + 3 — read the declared bots, then start this floor's bot(s) with the
 * floor stamp as their upstream, each BY NAME, after the page answers. Per bot:
 * `on --bot` (captured) → paired or running: its line is repeated, `started`;
 * `not paired`: the FIRST unpaired bot of the run (or the one `--wa=<name>`
 * named) is announced, then `pair --bot` (inherited stdio) → `paired`; every
 * other unpaired bot is `listed` with the skill line. A refusal for one bot is
 * recorded and the loop continues (D2).
 * @param {{ uiPort: string | number, settingsPath?: string, env?: Record<string, string | undefined>, sh?: Sh, log?: (line: string) => void, pageUp?: boolean, only?: string | null }} opts
 * @returns {{ verdicts: { bot: string, verdict: 'started' | 'paired' | 'listed' | 'refused' | string }[] } | 'warned' | 'unknown' | 'no-page' | 'no-bin' | 'none'}
 */
export function startWhatsAppBots({ uiPort, env = process.env, settingsPath = env.DSI_CONFIG_PATH || join(dsiHome(env), 'settings.yaml'), sh = defaultSh, log = (line) => console.log(line), pageUp = true, only = null }) {
	const plan = doorTargets({ settingsText: readFileSync(settingsPath, 'utf8'), settingsPath, reader, ...FACE, only, pageUp, uiPort, sh, log });
	if (!('targets' in plan)) return plan.verdict;
	const envFor = { ...env, DSI_UI: 'http://127.0.0.1:' + uiPort };
	let pairIssued = false;
	return startBots({
		targets: plan.targets,
		label: FACE.label,
		log,
		step(name) {
			const on = sh(['-c', botVerb(FACE.bin + ' on', name)], { capture: true, env: envFor });
			const out = firstLine(on.stdout);
			if (on.status === 0 && NOT_PAIRED.test(out)) {
				if (only === null && pairIssued) {
					log(`dsi dsh: ${FACE.label} — ${name} is not paired — one QR per run; next: /dsi-whatsapp --pair --bot ${name}`);
					return 'listed';
				}
				log(`dsi dsh: ${FACE.label} — ${name} is not paired: starting it for the QR — scan within 3 minutes`);
				pairIssued = true; // issued, whether or not pair succeeds: one QR per run
				const pair = sh(['-c', botVerb(FACE.bin + ' pair', name)], { env: envFor });
				return pair.status === 0 ? 'paired' : 'refused';
			}
			if (on.status === 0) {
				if (out !== '') log(out); // the verb's own line (already running … / spawned pid …), on the terminal as if inherited
				return 'started';
			}
			const why = [out, firstLine(on.stderr)].filter((l) => l !== '').join(' | ');
			log(`dsi dsh: ${FACE.label} — ${FACE.bin} on --bot ${name} refused (exit ${on.status ?? 1})${why !== '' ? ': ' + why : ''}`);
			return 'refused';
		}
	});
}
