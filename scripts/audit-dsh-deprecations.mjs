#!/usr/bin/env node
/**
 * audit-dsh-deprecations — run the DSH deprecation audit over a tag range
 * (ADR-0147 D3; the dsi-release skill's step 2d runs this).
 *
 *   node scripts/audit-dsh-deprecations.mjs <oldTag> <newTag> [repo=~/agentic-ai/deepseek-harness]
 *
 * stdout: `verdict:` FIRST (nothing owed | N debt, M breaks [(K absent)]), then one
 * row per flagged name and per registered name absent from the host's code.
 * stderr: `registry: regex-read` when the registry could not be imported (see
 * below). Exit 0 = no BREAK and no ABSENT, 1 = at least one BREAK or ABSENT, 2 = usage /
 * missing clone / unknown tag (a message, never a stack trace).
 *
 * Registry: imports DSH_SURFACE from src/lib/server/dsh-surface.ts. Under plain
 * node that import fails today (dsh-rpc.ts imports `$lib`, the SvelteKit alias —
 * wave-1 probe, 2026-12-25), so the CLI falls back to reading the same lists
 * from the file text with a regex and says so on stderr. Both paths read ONE
 * file; the registry stays the single home.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE_PATHSPEC, formatRow, runAudit } from './lib/dsh-deprecation-audit.mjs';

const USAGE = 'usage: node scripts/audit-dsh-deprecations.mjs <oldTag> <newTag> [repo=~/agentic-ai/deepseek-harness]  (run from the DSI repo root; the host clone must have both tags locally — this script never fetches)';

function fail(message) {
	console.error('audit-dsh-deprecations: ' + message);
	console.error(USAGE);
	process.exit(2);
}

const [oldTag, newTag, repoArg] = process.argv.slice(2);
if (!oldTag || !newTag) fail('needs <oldTag> and <newTag>');
const repo = repoArg ? repoArg.replace(/^~(?=$|\/)/, homedir()) : path.join(homedir(), 'agentic-ai', 'deepseek-harness');

// §1 of the skill: the range is read in the DSH checkout, tags present locally.
if (!existsSync(path.join(repo, '.git'))) fail(`host clone not found at ${repo} — clone deepseek-harness or pass [repo] as the third argument`);
for (const tag of [oldTag, newTag]) {
	try {
		execFileSync('git', ['-C', repo, 'rev-parse', '-q', '--verify', tag + '^{commit}'], { stdio: ['ignore', 'pipe', 'ignore'] });
	} catch {
		fail(`tag ${tag} does not resolve in ${repo} — fetch the tags first (the skill's step 1); this script never fetches`);
	}
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

/** Fallback: the same lists, read from the registry file text (the import is preferred). */
function readRegistryByRegex() {
	const quoted = (block) => [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
	// the VALUE (`export const DSH_SURFACE`), never the interface above it — whose
	// `host: string[]` rows quote no names (ADR-0148 wave-1 finding: the env and cli
	// buckets read empty from here, so an ABSENT row could not surface)
	const text = readFileSync(path.join(root, 'src/lib/server/dsh-surface.ts'), 'utf8');
	const surface = text.slice(text.indexOf('export const DSH_SURFACE'));
	const envBlock = surface.slice(surface.indexOf('env: {'), surface.indexOf('cli: {'));
	const cliBlock = surface.slice(surface.indexOf('cli: {'), surface.indexOf('config:'));
	const list = (block, key) => quoted((block.match(new RegExp(key + ':\\s*\\[([^\\]]*)\\]')) ?? ['', ''])[1]);
	const rpc = readFileSync(path.join(root, 'src/lib/server/dsh-rpc.ts'), 'utf8');
	const methods = rpc.slice(rpc.indexOf('export const DSH_METHODS = {'));
	const wire = [...methods.slice(0, methods.indexOf('\n};')).matchAll(/'([a-z][A-Za-z0-9]*\/[A-Za-z0-9][A-Za-z0-9/_-]*)'/g)].map((m) => m[1]);
	return {
		wire: Object.fromEntries(wire.map((w) => [w, w])),
		env: { host: list(envBlock, 'host'), dsi: list(envBlock, 'dsi') },
		cli: { dsh: list(cliBlock, 'dsh'), chrome: list(cliBlock, 'chrome'), vite: list(cliBlock, 'vite'), dsi: list(cliBlock, 'dsi') },
		config: list(surface, 'config'),
	};
}

let registry;
try {
	registry = (await import('../src/lib/server/dsh-surface.ts')).DSH_SURFACE;
} catch {
	registry = readRegistryByRegex();
	console.error('registry: regex-read (plain node cannot import src/lib/server/dsh-surface.ts — lists read from the file text)');
}

const result = runAudit({ repo, oldTag, newTag, registry });
console.log('verdict: ' + result.verdict);
for (const row of result.rows) console.log(formatRow(row));
console.log(`checked ${result.checked} registered names at ${newTag} over ${CODE_PATHSPEC.join(' ')} (docs/ excluded)`);
process.exit(result.breaks > 0 || result.absent > 0 ? 1 : 0);
