/**
 * template-pack-gate — says what ships under template/ (ADR-0109 D3, The
 * Template Home). `package.json` `files` ships the WORKING TREE, so a file
 * git ignores (a SQLite -shm / -wal sidecar left by a local run) still
 * reached npm — the old template/.dsi shipped holding only two of them.
 *
 * Two functions, one CLI:
 *   clean(templateRoot)  deletes sidecars only: files named `*-shm` or
 *                        `*.sqlite-wal`. Nothing else is ever removed.
 *   verify(templateRoot) the relative paths that differ from EXPECTED in
 *                        either direction (extra or missing); [] = clean.
 * CLI: `--clean`, `--verify`, default both; exit 1 when verify is not empty,
 * naming every difference. `prepublishOnly` runs the default mode first.
 *
 * A new legitimate template file: add it to EXPECTED — that is the step.
 */
import { readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Every file the package may hold under template/, as `/`-joined paths relative to it. */
export const EXPECTED = Object.freeze([
	'bot-presets/blueprints.json',
	'bot-presets/cordis.patch.yml',
	'bot-presets/markers/coder-marker/SKILL.md',
	'bot-presets/markers/ops-marker/SKILL.md',
	'bot-presets/markers/std-marker/SKILL.md',
	'bot-presets/package.json',
	'dsh-fs-read-guard/README.md',
	'dsh-fs-read-guard/cordis.patch.yml',
	'dsh-fs-read-guard/package.json',
	'dsh-fs-read-guard/src/fence.js',
	'dsh-fs-read-guard/src/index.js',
	'dsh-fs-read-guard/src/refusal.js',
	'dsh-fs-read-guard/src/roots.js',
	'dsi-preset/a2a.sqlite',
	'dsi-preset/config.json',
	'dsi-preset/prompts.sqlite',
	'dsi-preset/settings.yaml',
	'dsi-preset/resources/plugins-reff.md',
	'dsi-preset/resources/skills-reff.md',
	'local-chat-preset/cordis.patch.yml',
	'local-chat-preset/package.json',
	'tool-dispatch/cordis.patch.yml',
	'tool-dispatch/package.json',
	'tool-dispatch/src/host.js',
	'tool-dispatch/src/index.js',
	'tool-dispatch/src/peers.js',
	'tool-dispatch/src/protocol.js'
]);

/** A SQLite sidecar: `*-shm` or `*.sqlite-wal`. */
/** @param {string} name */
export function isSidecar(name) {
	return name.endsWith('-shm') || name.endsWith('.sqlite-wal');
}

/** @returns {string[]} every file under dir, `/`-joined relative to prefix, sorted */
/** @param {string} dir @param {string} [prefix] @returns {string[]} */
function listFiles(dir, prefix = '') {
	const out = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const rel = `${prefix}${entry.name}`;
		if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), `${rel}/`));
		else if (entry.isFile()) out.push(rel);
	}
	return out.sort();
}

/** Delete the sidecars under templateRoot. @returns {string[]} the relative paths removed. */
/** @param {string} [templateRoot] */
export function clean(templateRoot = join(packageRoot, 'template')) {
	const removed = [];
	for (const rel of listFiles(templateRoot)) {
		if (!isSidecar(rel)) continue;
		rmSync(join(templateRoot, ...rel.split('/')));
		removed.push(rel);
	}
	return removed;
}

/** The relative paths that differ from EXPECTED (extra or missing), sorted. */
/** @param {string} [templateRoot] @returns {string[]} */
export function verify(templateRoot = join(packageRoot, 'template')) {
	const present = new Set(listFiles(templateRoot));
	return [
		...EXPECTED.filter((rel) => !present.has(rel)),
		...[...present].filter((rel) => !EXPECTED.includes(rel))
	].sort();
}

/** @param {string[]} argv @returns {number} the exit code */
export function main(argv = process.argv.slice(2)) {
	const templateRoot = join(packageRoot, 'template');
	const wantsClean = argv.includes('--clean') || !argv.includes('--verify');
	const wantsVerify = argv.includes('--verify') || !argv.includes('--clean');
	if (wantsClean) {
		for (const rel of clean(templateRoot)) console.log(`template-pack-gate: removed sidecar ${rel}`);
	}
	if (!wantsVerify) return 0;
	const differences = verify(templateRoot);
	if (differences.length === 0) {
		console.log(`template-pack-gate: template/ holds the ${EXPECTED.length} expected files, nothing else`);
		return 0;
	}
	const present = new Set(listFiles(templateRoot));
	for (const rel of differences) {
		console.error(`template-pack-gate: ${present.has(rel) ? 'unexpected file' : 'missing file'} template/${rel}`);
	}
	return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = main();
}
