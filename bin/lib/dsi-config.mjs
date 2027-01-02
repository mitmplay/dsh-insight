/**
 * dsi-config — the ONE writer of the DSI config file ($DSI_CONFIG_PATH or
 * ~/.dsi/settings.yaml — the LIVE config; config.json is the migrated-from
 * legacy file, never read again). Moved whole out of bin/dsi.mjs (ADR-0019,
 * The Thin Batch R4 lane B, wave 4): locate (dsiConfigPath), seed on first
 * run (ensureDsiConfig), store the dsh launch token atomically
 * (setDshAuthToken). The package root is derived from this file's own
 * location (bin/lib → ../..) for the shipped template — the same rule the
 * launcher applies from bin/ (PRD S1).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureDsiTokenFile } from '@deepseek-insight/chat-bridge/dsi-token.js';
import { parse, stringify } from 'yaml';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isRecord(value) {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Config file resolution matches DSI's reader and dsh-web-synced.sh
 *  exactly: $DSI_CONFIG_PATH or ~/.dsi/settings.yaml — the LIVE config
 *  (config.json is the migrated-from legacy file, never read again). */
export function dsiConfigPath() {
	return process.env.DSI_CONFIG_PATH ?? path.join(dsiHome(), 'settings.yaml');
}

/** The shipped template home — one name for every launcher reader: $DSI_TEMPLATE_PATH,
 *  else `template/dsi-preset` under the package root (ADR-0109, The Template Home).
 *  The server's own default (settings-document.ts templateHomePath) is pinned
 *  equal to it by tests/unit/template-default.test.ts. */
export function dsiTemplatePath() {
	return process.env.DSI_TEMPLATE_PATH ?? path.join(packageRoot, 'template', 'dsi-preset');
}
 
/** First-run seed (ENOENT 2026-11-04): when the DSI config file is absent,
 *  clone the shipped template settings.yaml — the same source the server's
 *  first-start bootstrap uses (src/lib/server/settings-document.ts via
 *  DSI_TEMPLATE_PATH) — so the first launch-token announce has a file to
 *  land in. No template (a stripped published tree) degrades to an empty
 *  mapping, still a writable target. An EXISTING config is never touched —
 *  the operator's file is the user layer. */
export function ensureDsiConfig() {
	const configPath = dsiConfigPath();
	if (existsSync(configPath)) return;
	mkdirSync(path.dirname(configPath), { recursive: true });
	const templateSettings = path.join(dsiTemplatePath(), 'settings.yaml');
	if (existsSync(templateSettings)) {
		writeFileSync(configPath, readFileSync(templateSettings, 'utf-8'), 'utf-8');
	} else {
		// The degrade says which case it met (ADR-0109 D2): a quiet fallback is
		// how a renamed template hid for eleven days.
		writeFileSync(configPath, '{}\n', 'utf-8');
		console.error(`dsi dsh: no shipped template settings at ${templateSettings} — wrote an empty settings file`);
	}
	console.log(`dsi dsh: seeded first-run config at ${configPath.startsWith(homedir()) ? `~${configPath.slice(homedir().length)}` : configPath}`);
}

/** Store a dsh launch token as dsh.authToken. Same-file semantics as the
 *  sync script: merge into the existing dsh section, atomic tmp+rename
 *  write. A byte-identical token is a no-op (no mtime churn). Exits
 *  non-zero when the file exists but is not parseable YAML. The token is
 *  never echoed — argv exposure is the caller's choice, output stays clean.
 *  @param {string} token */
export function setDshAuthToken(token) {
	const configPath = dsiConfigPath();

	/** @type {Record<string, any>} */
	let doc = {};
	if (existsSync(configPath)) {
		try {
			const parsed = parse(readFileSync(configPath, 'utf-8'));
			if (!isRecord(parsed)) throw new Error('not a YAML mapping');
			doc = parsed;
		} catch (error) {
			console.error(`dsi dsh: cannot parse ${configPath}: ${/** @type {any} */ (error)?.message ?? error}`);
			process.exit(65);
		}
	}

	const current = isRecord(doc['dsh']) ? doc['dsh'].authToken : undefined;
	if (current === token) {
		console.log(`dsi dsh: ${configPath} already has this authToken — nothing to do`);
		return;
	}
	doc['dsh'] = { ...(isRecord(doc['dsh']) ? doc['dsh'] : {}), authToken: token };

	mkdirSync(path.dirname(configPath), { recursive: true });
	const temp = `${configPath}.${process.pid}.tmp`;
	writeFileSync(temp, stringify(doc), 'utf-8');
	renameSync(temp, configPath);
	// Tilde-compress $HOME so the log line stays portable (no /Users/<you> leak).
	console.log(`dsi dsh: authToken updated in ${configPath.startsWith(homedir()) ? `~${configPath.slice(homedir().length)}` : configPath}`);
}

/** The `tls` block (ADR-0158 D4(b)): the public hostname, the basic-auth user and the PLAINTEXT
 *  password — the ONE place the password lives in the clear (the Caddyfile carries only its bcrypt).
 *  @typedef {{ hostname: string, username: string, password: string }} TlsBlock */

/**
 * Read-modify-write of the `tls` block (ADR-0158 D4(b)): every other key — `dsh.authToken`,
 *  `dsitoken`, the doors — stays byte for byte. A new file is written 0600; an existing file keeps
 * its mode. Atomic tmp+rename, the setDshAuthToken rule. Exits 65 when the file exists but is not
 * parseable YAML. Never logs the password (the installer prints it once, ADR-0158 D6).
 *  @param {TlsBlock} block */
export function setTlsBlock(block) {
	const configPath = dsiConfigPath();
	/** @type {Record<string, any>} */
	let doc = {};
	let mode = 0o600;
	if (existsSync(configPath)) {
		try {
			const parsed = parse(readFileSync(configPath, 'utf-8'));
			if (!isRecord(parsed)) throw new Error('not a YAML mapping');
			doc = parsed;
			mode = statSync(configPath).mode & 0o777;
		} catch (error) {
			console.error(`dsi dsh: cannot parse ${configPath}: ${/** @type {any} */ (error)?.message ?? error}`);
			process.exit(65);
		}
	}
	doc['tls'] = { hostname: block.hostname, username: block.username, password: block.password };
	mkdirSync(path.dirname(configPath), { recursive: true });
	const temp = `${configPath}.${process.pid}.tmp`;
	writeFileSync(temp, stringify(doc), { encoding: 'utf-8', mode });
	renameSync(temp, configPath);
	chmodSync(configPath, mode);
}

/**
 * The `tls` block of the settings document, or null when there is none (ADR-0158 D4(b)).
 *  @returns {TlsBlock | null} */
export function readTlsBlock() {
	const configPath = dsiConfigPath();
	if (!existsSync(configPath)) return null;
	const parsed = parse(readFileSync(configPath, 'utf-8'));
	const tls = isRecord(parsed) ? parsed['tls'] : undefined;
	if (!isRecord(tls) || typeof tls.hostname !== 'string') return null;
	return { hostname: tls.hostname, username: typeof tls.username === 'string' ? tls.username : '', password: typeof tls.password === 'string' ? tls.password : '' };
}

/** Ensure top-level `dsitoken` is populated in `$DSI_CONFIG_PATH` / `~/.dsi/settings.yaml`
 *  (ADR-0116 D2/D3): promotes any legacy bridge secret -> `dsitoken` or mints a fresh 48-hex
 *  secret directly before `telegram:`. Atomic with timestamped backup; no-op when already
 *  set or missing; never logs the secret value. */
export function ensureDsiToken() {
	return ensureDsiTokenFile(dsiConfigPath(), {
		backup: true,
		log: (line) => console.log(`dsi dsh: ${line}`)
	});
}
