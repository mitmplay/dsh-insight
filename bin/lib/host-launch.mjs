/**
 * host-launch — which dsh runs the host, from where, on which port, and
 * whether the first run is a download (ADR-0019, The Thin Batch R4 lane B,
 * wave 2). Six functions moved whole out of bin/dsi.mjs: the DSH_PATH /
 * DSH_VERSION sugar (2026-11-11), the package.json pin, the npx-cache probe,
 * the first-run warning and the --port parse. Reads env, package.json and
 * the npm cache; writes only DSH_WEB_CMD / DSH_WEB_VERSION and the log.
 * The package root is derived from this file's own location (bin/lib → ../..),
 * the same rule the launcher applies from bin/ — never a second source of truth.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** DSH_PATH sugar (2026-11-11): when DSH_PATH points at a DSH source
 *  checkout and no explicit DSH_WEB_CMD is set, synthesize the launcher the
 *  sync script already honors (`pnpm --dir <path> dsh`). Fails LOUD on a
 *  missing checkout or a missing node_modules — a silent pnpm install would
 *  hide real breakage behind a slow first launch. An explicit DSH_WEB_CMD
 *  always wins: explicit intent beats ambient env (the DSH_PORT rule). */
export function applyDshPathSugar() {
	const p = process.env.DSH_PATH;
	if (!p || process.env.DSH_WEB_CMD) return;
	const root = p.startsWith('~') ? path.join(homedir(), p.slice(1)) : path.resolve(p);
	if (!existsSync(path.join(root, 'package.json'))) {
		console.error(`dsi dsh: DSH_PATH=${p} has no package.json — not a DSH checkout (${root})`);
		process.exit(66);
	}
	if (!existsSync(path.join(root, 'node_modules'))) {
		console.error(`dsi dsh: DSH_PATH=${root} has no node_modules — run \`pnpm install\` in the checkout first, then retry`);
		process.exit(66);
	}
	process.env.DSH_WEB_CMD = `pnpm --dir ${root} dsh`;
	if (process.env.DSH_VERSION || process.env.DSH_WEB_VERSION) {
		console.log(`dsi dsh: DSH_VERSION ignored — DSH_PATH takes precedence (source tree runs whatever the checkout has)`);
	}
	console.log(`dsi dsh: DSH_PATH=${p} — the host runs from the SOURCE tree (${root}), not the npm pin`);
}

/** DSH_VERSION sugar (2026-11-11): run the host from a SPECIFIC npm version
 *  instead of the package.json pin — `DSH_VERSION=0.2.2-rc.1 pnpm dsi dsh
 *  --sync` downgrades past a publish lag. Maps onto DSH_WEB_VERSION, the
 *  ambient override the sync script and plugin launcher already honor. No
 *  npm-view preflight: a typo version fails with npx's own clear notarget
 *  error (zero added latency; the operator said let-npx-fail). DSH_PATH
 *  takes precedence (a source tree runs what the checkout has); explicit
 *  DSH_WEB_CMD beats both. */
export function applyDshVersionSugar() {
	const v = process.env.DSH_VERSION;
	if (!v) return;
	if (process.env.DSH_WEB_CMD) return; // DSH_PATH's synthesized launcher (or an explicit one) already owns the launch
	if (!process.env.DSH_WEB_VERSION) process.env.DSH_WEB_VERSION = v;
	console.log(`dsi dsh: DSH_VERSION=${v} — the host runs npm @deepseek-ai/dsh@${process.env.DSH_WEB_VERSION} instead of the package.json pin`);
}

/** The pinned published dsh version for `dsi dsh --sync`, from this
 *  package.json's dsh.webVersion (empty when absent — the sync script then
 *  falls back to the registry's latest tag). An exact pin, not a range: a
 *  range drifts to whatever the registry resolves, and the pin exists
 *  precisely because latest can change the API contract under DSI. */

export function dshWebVersion() {
	const doc = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf-8'));
	const version = doc?.dsh?.webVersion;
	return typeof version === 'string' && version !== '' ? version : 'latest';
}

/** This DSI package's own version from package.json (ADR-0121 D2).
 *  Degrades to "unknown" on missing or unreadable manifests — never throws. */
/** @param {string} [pkgPath] @returns {string} */
export function dsiVersion(pkgPath = path.join(packageRoot, 'package.json')) {
	try {
		const doc = JSON.parse(readFileSync(pkgPath, 'utf-8'));
		const version = doc?.version;
		return typeof version === 'string' && version.trim() !== '' ? version.trim() : 'unknown';
	} catch {
		return 'unknown';
	}
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '0.0.0.0', '::1', '[::1]', '::', '[::]']);

/** Build the browser URL for a serving host/port (ADR-0121 D3).
 *  Rewrites loopback and wildcard bind addresses to `localhost` so `dsi web`
 *  shares one browser origin with `dsi dsh --sync` and `--wa` `/pair`, while
 *  preserving explicit LAN IPs or custom hostnames. */
/** @param {string | undefined} host @param {string | number} port @returns {string} */
export function browserOpenUrl(host, port) {
	const raw = typeof host === 'string' ? host.trim() : '';
	if (raw === '' || LOOPBACK_HOSTS.has(raw.toLowerCase())) {
		return `http://localhost:${port}/`;
	}
	const needsBrackets = raw.includes(':') && !raw.startsWith('[') && !raw.endsWith(']');
	const displayHost = needsBrackets ? `[${raw}]` : raw;
	return `http://${displayHost}:${port}/`;
}
/** True when @deepseek-ai/dsh@version already sits in an npx cache —
 *  the probe scans the same cache layout npm exec populates
 *  (the _npx cache dirs npm exec populates).
 *  @param {string} version
 *  @returns {boolean} */
export function dshPackageCached(version) {
	const npxCache = path.join(process.env.npm_config_cache ?? path.join(homedir(), '.npm'), '_npx');
	if (!existsSync(npxCache)) return true; // no cache dir — skip the guess, stay quiet
	try {
		for (const entry of readdirSync(npxCache)) {
			const manifest = path.join(npxCache, entry, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
			if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf-8')).version === version) return true;
		}
	} catch {
		// unreadable cache — stay quiet rather than warn on a guess
	}
	return false;
}

/** The silent-minutes bug (2026-11-06): piped through the token watcher,
 *  npm exec suppresses its download progress entirely, so a FIRST run of a
 *  new pinned dsh installs for minutes with zero output while the DSI half
 *  is already serving a floor whose every /api call fails. This heads-up
 *  fires before the host spawns, only when the pin is NOT yet cached.
 *  Returns true when the pin needs downloading — the readiness gate below
 *  spends a longer budget waiting for the host in that case. */
export function warnIfFirstRunDownload() {
	if (process.env.DSH_WEB_CMD !== undefined) return false;
	// The env override (same one dsh-web-synced.sh honors) wins over the pin.
	const version = process.env.DSH_WEB_VERSION ?? dshWebVersion();
	if (dshPackageCached(version)) return false;
	console.log(`dsi dsh: fetching @deepseek-ai/dsh@${version} — first run for this pin, the download can take a few minutes; the browser opens once the host answers`);
	return true;
}

/** The host port a forwarded --port <n> (or --port=<n>) names, else null.
 *  Only the LAST occurrence wins — the same value `dsh web` would resolve.
 *  @param {string[]} args
 *  @returns {number | null} */
export function hostPortFromArgs(args) {
	let port = null;
	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--port' && /^\d+$/.test(args[i + 1] ?? '')) port = Number(args[i + 1]);
		const eq = /^--port=(\d+)$/.exec(args[i] ?? '');
		if (eq) port = Number(eq[1]);
	}
	return port;
}
