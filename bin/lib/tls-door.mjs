/*
 * tls-door — the installer behind `dsi dsh --tls` (ADR-0158 D4/D5/D6).
 *
 * D4 the door is Caddy with the Dynu DNS-01 module, built once by xcaddy (a Go tool, installed via
 *    `go install` — never a Homebrew formula) into ~/.dsi/bin and
 *    run by the launcher as a THIRD child beside the pair; this module only installs.
 * D5 the Caddyfile has exactly ONE reverse_proxy — to 127.0.0.1:<uiPort> — and names no DSH port:
 *    the browser's only origin stays DSI (BC-1).
 * D6 the password is generated once here (24 random bytes, base64url), stored PLAINTEXT only in
 *    settings.yaml (0600), bcrypt'd into the Caddyfile, and printed ONCE by this installer — never
 *    by the launcher's --sync path.
 *
 * The module NEVER reads DYNU_API_KEY — the launcher refuses its absence before this runs (D4c),
 * and Caddy reads it from its environment at run time. Every effect is a seam (`sh`, `exists`,
 * `render`, `hash`, `log`, `warn`, `env`), the ensureVoice shape: no test brews, builds or hashes.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { dsiHome } from '@deepseek-insight/chat-bridge/home.js';
import { readTlsBlock, setTlsBlock } from './dsi-config.mjs';

/** The one port the door listens on (ADR-0158 D5). */
export const TLS_PORT = 443;
/** Random bytes behind the basic-auth password — 32 base64url characters (ADR-0158 D6). */
export const TLS_PASSWORD_BYTES = 24;
/** The basic-auth user the password belongs to. */
export const TLS_USERNAME = 'dsi';
/** The Caddy module xcaddy builds in: the Dynu DNS-01 provider. */
export const CADDY_MODULE = 'github.com/caddy-dns/dynu';

/** @param {Record<string, string | undefined>} [env] @returns {string} */
export const caddyBin = (env = process.env) => path.join(dsiHome(env), 'bin', 'caddy');
/** @param {Record<string, string | undefined>} [env] @returns {string} */
export const caddyDir = (env = process.env) => path.join(dsiHome(env), 'caddy');
/** @param {Record<string, string | undefined>} [env] @returns {string} */
export const caddyfilePath = (env = process.env) => path.join(caddyDir(env), 'Caddyfile');

/**
 * The basic-auth password: `TLS_PASSWORD_BYTES` random bytes as base64url (ADR-0158 D6).
 * @param {(n: number) => Buffer} [rand]
 * @returns {string}
 */
export const genPassword = (rand = (n) => randomBytes(n)) => rand(TLS_PASSWORD_BYTES).toString('base64url');

/**
 * The Caddyfile (ADR-0158 D5): ONE site for the hostname, the Dynu challenge with the key as an env
 * placeholder inside the module's own block — the adapter substitutes the environment at adapt
 * time (the module's own subdirective is `api_token`; it never reads the environment), so an absent
 * key is `missing API token` INSIDE Caddy (fail loud; proven 2027-01-02: a bare
 * `{$DYNU_API_KEY}` line is not a Caddyfile construct and a bare `dns dynu` never reads the env; the
 * module also requires `own_domain`),
 * basic auth, ONE reverse_proxy to the UI port. The key's VALUE never appears in the file.
 * @param {{ hostname: string, uiPort: number | string, username: string, bcrypt: string }} args
 * @returns {string}
 */
export function renderCaddyfile({ hostname, uiPort, username, bcrypt }) {
	return [
		`https://${hostname} {`,
		'\ttls {',
		'\t\tdns dynu {',
		'\t\t\tapi_token {$DYNU_API_KEY}',
		`\t\t\town_domain ${hostname}`, // the Dynu-managed hostname (the module requires it; a subdomain of a Dynu zone would name the zone — planner follow-up)
		'\t\t}',
		'\t}',
		'\tbasic_auth {',
		`\t\t${username} ${bcrypt}`,
		'\t}',
		`\treverse_proxy 127.0.0.1:${uiPort}`,
		'}',
		''
	].join('\n');
}

/** @typedef {{ status: number | null, stdout?: Buffer | string }} ShResult */
/** @typedef {{ hostname?: string | null, uiPort: number | string, env?: Record<string, string | undefined>, settings?: { password?: string }, sh?: (cmd: string) => ShResult, log?: (line: string) => void, warn?: (line: string) => void, exists?: (p: string) => boolean, render?: typeof renderCaddyfile, hash?: (pw: string) => string }} EnsureInput */
/** @typedef {{ ok: boolean, binary: 'already' | 'installed' | 'failed', settings: 'written' | 'kept' | 'failed', caddyfile: string | null, url: string | null, error: string | null }} EnsureReport */

/**
 * Install the door: the binary (brew + xcaddy when absent), the `tls` block (written once, the
 * password printed once), the Caddyfile (bcrypt only). NEVER throws — every path is the report
 * (ADR-0158 D4/D6). Never reads DYNU_API_KEY.
 * @param {EnsureInput} input
 * @returns {EnsureReport}
 */
export function ensureTls({
	env = process.env,
	hostname = null,
	uiPort,
	settings = {},
	sh = (cmd) => spawnSync('/bin/sh', ['-c', cmd], { stdio: 'inherit' }),
	log = console.log,
	warn = console.error,
	exists = existsSync,
	render = renderCaddyfile,
	hash = (pw) => {
		// piped stdio: the default `sh` inherits its output, so the hash gets its own quiet call
		const r = spawnSync(caddyBin(env), ['hash-password', '--plaintext', pw], { stdio: ['ignore', 'pipe', 'inherit'] });
		if (r.status !== 0) throw new Error(`caddy hash-password exited ${r.status}`);
		return (r.stdout ?? '').toString().trim();
	}
}) {
	/** @type {EnsureReport} */
	const report = { ok: false, binary: 'failed', settings: 'failed', caddyfile: null, url: null, error: null };
	try {
		// (a) the binary (ADR-0158 D4)
		const bin = caddyBin(env);
		// xcaddy is a Go tool, not a Homebrew formula (proof 2027-01-02: brew has no `xcaddy`). The ladder:
		// xcaddy on PATH → use it; else Go → `go install` it; else Homebrew → install Go first; else one warn.
		if (exists(bin)) {
			report.binary = 'already'; // nothing shelled — not even a probe
		} else {
			const hasXcaddy = sh('command -v xcaddy').status === 0;
			const hasGo = hasXcaddy || sh('command -v go').status === 0;
			const hasBrew = hasGo || sh('command -v brew').status === 0;
			if (hasGo || hasBrew) {
			if (!hasGo) {
				log('dsi dsh: installing Go (brew install go — xcaddy is a Go tool)');
				sh('HOMEBREW_NO_AUTO_UPDATE=1 brew install go');
			}
			if (!hasXcaddy) {
				log('dsi dsh: installing xcaddy (go install github.com/caddyserver/xcaddy)');
				sh('go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest');
			}
			log('dsi dsh: building caddy with the Dynu module (xcaddy build)');
			sh(`mkdir -p ${path.dirname(bin)}`);
			// go install lands in GOPATH/bin, which need not be on PATH — prefix it for the build only
			sh(`PATH="$(go env GOPATH)/bin:$PATH" xcaddy build --with ${CADDY_MODULE} --output ${bin}`);
				report.binary = exists(bin) ? 'installed' : 'failed';
			} else {
				warn('dsi dsh: building caddy needs xcaddy, a Go tool — install Go first: brew install go (ADR-0158 D4)');
			}
		}
		// (b) the tls block (ADR-0158 D4(b)/D6)
		let block = readTlsBlock();
		if (hostname !== null && block === null) {
			const password = typeof settings?.password === 'string' ? settings.password : genPassword();
			setTlsBlock({ hostname, username: TLS_USERNAME, password });
			log(`dsi dsh: tls block written — keep this password, it is printed once: ${password}`);
			block = readTlsBlock();
			report.settings = 'written';
		} else if (hostname !== null && block !== null) {
			if (block.hostname !== hostname) setTlsBlock({ ...block, hostname });
			block = { ...block, hostname };
			report.settings = 'kept';
		} else if (block === null) {
			warn('dsi dsh: --tls needs a hostname once — run: dsi dsh --tls=<host.dynu.net>');
		} else {
			report.settings = 'kept';
		}
		// (c) the Caddyfile (ADR-0158 D5/D6) — only with a binary and a block
		if (report.binary !== 'failed' && block !== null) {
			mkdirSync(caddyDir(env), { recursive: true });
			const file = caddyfilePath(env);
			writeFileSync(file, render({ hostname: block.hostname, uiPort, username: block.username, bcrypt: hash(block.password) }), { encoding: 'utf-8', mode: 0o600 });
			chmodSync(file, 0o600);
			report.caddyfile = file;
			report.url = `https://${block.hostname}`;
		}
		report.ok = report.binary !== 'failed' && report.settings !== 'failed' && report.caddyfile !== null;
		if (!report.ok) {
			const missing = [report.binary === 'failed' ? 'caddy binary' : null, report.settings === 'failed' ? 'tls block' : null, report.caddyfile === null ? 'Caddyfile' : null].filter(Boolean);
			report.error = `not installed: ${missing.join(', ')}`;
		}
	} catch (error) {
		// a seam threw (a failed brew, a hash that could not run) — one loud line; the report says failed
		report.error = error instanceof Error ? error.message : String(error);
		warn(`dsi dsh: --tls could not finish — ${report.error}`);
	}
	return report;
}

/** The command shape of the Caddy this launcher spawns — DSI's own binary under its home, DSI's own Caddyfile. Anything else on 443 is foreign and never touched. */
export const isDsiCaddy = (command, env = process.env) =>
	typeof command === 'string' && command.startsWith(caddyBin(env) + ' run --config ') && command.includes(caddyfilePath(env));

/**
 * The leftover takeover (ADR-0158 D7, amended 2027-01-02). A Caddy that outlived its launcher is
 * reparented to launchd, so the orphan sweep — which spares every process with a live parent — never
 * reaches it, and the 443 preflight could only name it. This stops exactly that process: SIGTERM, a
 * short wait for the port, SIGKILL. A holder whose command is not DSI's own Caddy is reported, never touched.
 * @param {{ holders: () => number[], commandOf: (pid: number) => string | undefined, terminate: (pid: number, signal: NodeJS.Signals) => void, portFree: () => Promise<boolean>, sleep?: (ms: number) => Promise<void>, now?: () => number, budgetMs?: number, log?: (line: string) => void, env?: NodeJS.ProcessEnv }} edges
 * @returns {Promise<{ stopped: number[], foreign: number[] }>}
 */
export async function stopLeftoverCaddy({ holders, commandOf, terminate, portFree, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, budgetMs = 4000, log = console.log, env = process.env }) {
	/** @type {number[]} */ const stopped = [];
	/** @type {number[]} */ const foreign = [];
	for (const pid of holders()) {
		if (!isDsiCaddy(commandOf(pid), env)) { foreign.push(pid); continue; }
		log(`dsi dsh: leftover caddy (pid ${pid}) from a previous run — stopping it`);
		try { terminate(pid, 'SIGTERM'); } catch { /* already gone — the wait decides */ }
		const deadline = now() + budgetMs;
		while (!(await portFree()) && now() < deadline) await sleep(100);
		if (!(await portFree())) { try { terminate(pid, 'SIGKILL'); } catch { /* already gone */ } }
		stopped.push(pid);
	}
	return { stopped, foreign };
}