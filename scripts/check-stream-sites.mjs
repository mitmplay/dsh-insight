#!/usr/bin/env node
/**
 * check-stream-sites — the "no private stream" gate (ADR-0152 D4).
 *
 * Chrome caps a site at six HTTP/1.1 connections; every private
 * `new EventSource(...)` a panel opened was one more permanent slot the
 * conversation polls could not get (RCA 2026-12-26, "The Floor That Starved
 * Behind Its Own Streams"). Since ADR-0152 every stream a tab opens is a
 * wire module's: the control hub (stream-hub.svelte.ts) and the glass wire
 * (glass-wire.svelte.ts). This script fails `npm run check` the moment a
 * `new EventSource(` appears anywhere else under src/.
 *
 * Allowlist: exactly those two modules. Add to it only through an ADR.

 *
 * Usage: node scripts/check-stream-sites.mjs [root]
 *   exit 0 — clean; exit 1 — prints every stray as file:line.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The only modules allowed to construct an EventSource (ADR-0152 D4). */
export const STREAM_SITE_ALLOWLIST = Object.freeze([
	'src/lib/services/floor/stream-hub.svelte.ts',
	'src/lib/services/floor/glass-wire.svelte.ts'
]);

const SCAN_ROOT = 'src';
const SCAN_EXT = new Set(['.ts', '.svelte']);
const NEEDLE = 'new EventSource(';

/**
 * @param {string} dir
 * @param {string} root
 * @returns {Generator<string>}
 */
function* walk(dir, root) {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name.startsWith('.')) continue;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) yield* walk(full, root);
		else if (SCAN_EXT.has(name.slice(name.lastIndexOf('.')))) yield relative(root, full).split(sep).join('/');
	}
}

/**
 * Scan `root/src` for .ts and .svelte files holding `new EventSource(` outside the
 * allowlist. Returns the strays as `file:line` strings (posix paths,
 * sorted) — empty means clean.
 */
/**
 * @param {string} [root]
 * @param {readonly string[]} [allowlist]
 * @returns {string[]}
 */
export function scanStreamSites(root = process.cwd(), allowlist = STREAM_SITE_ALLOWLIST) {
	const allowed = new Set(allowlist);
	const findings = [];
	const src = join(root, SCAN_ROOT);
	for (const rel of walk(src, root)) {
		if (allowed.has(rel)) continue;
		const lines = readFileSync(join(root, rel), 'utf8').split('\n');
		for (let i = 0; i < lines.length; i++) {
			if (lines[i].includes(NEEDLE)) findings.push(rel + ':' + (i + 1));
		}
	}
	return findings.sort();
}

function main() {
	const findings = scanStreamSites(process.argv[2] ?? process.cwd());
	if (findings.length === 0) {
		console.log('check-stream-sites: no EventSource outside ' + STREAM_SITE_ALLOWLIST.join(', '));
		return;
	}
	console.error('check-stream-sites: EventSource constructed outside the two wire modules (ADR-0152 D4):');
	for (const f of findings) console.error('  ' + f);
	console.error('  subscribe the floor hub / glass wire instead, or amend the allowlist through an ADR');
	process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();