/**
 * dsi-home-guard — ADR-0136 D2: `dsiHome()` is the ONLY place the floor's home
 * is built. Sixteen-plus sites across three packages and bin/ were written by
 * nine ADRs over three months; a convention ("always homedir()/.dsi… except…")
 * is what produced them. This test greps the production tree for the stray
 * spellings and fails on any hit outside the two resolver files and tests.
 *
 * ADR-0139 (2026-12-23) — THE GUARD ASKS THE RESOURCE. The first version of this
 * guard was the sweep's own grep (bin/ + src/lib/server, .ts/.mjs, `homedir(),
 * '.dsi'`) and so could only see what its author had already found: it missed
 * `scripts/dsh-web-synced.sh`, which spells the home `$HOME/.dsi` in shell under
 * `scripts/` — the one file that writes the Harness launch token. Now: roots and
 * languages are the resource's WRITERS, patterns are every spelling a writer can
 * produce, and a planted-stray test proves the guard catches a site its author did
 * not find. A guard that cannot catch a planted stray is not trusted.
 *
 * ADR-0140 D3 (2026-12-23) — THE GUARD ASKS THE ENV. The spelling question passed on both
 * bot packages while their resolvers were blind to the env they were handed: a module
 * constant `export const P = dsiJoin('settings.yaml')` freezes the home at import, and a
 * parameter default `home: string = homedir()` bypasses `dsiHome(env)`. Neither spells
 * `~/.dsi`. Two more questions, each proved on a planted stray under `packages/`.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const repo = join(import.meta.dirname, '..', '..');

/** every stray spelling of the home: the pinned literal, and the same literal joined under a base seam (`join(home, '.dsi', …)`, `${base}/.dsi/…`) */
const STRAY = [
	/homedir\(\),\s*['"]\.dsi['"]/,
	/(?:\bjoin|\bresolve)\(\s*[A-Za-z_$][\w$]*(?:\(\))?\s*,\s*['"]\.dsi['"]/,
	/\}\/\.dsi\//,
	// shell spellings (ADR-0139 D2): $HOME/.dsi, ${HOME}/.dsi, and the tilde form,
	// any of which builds the home by hand in a script or config
	/\$\{?HOME\}?\/\.dsi\b/,
	/~\/(?:\.dsi)\b/,
	// ADR-0140 D3 (a): a home path FROZEN at module scope — correct resolver, wrong moment
	/^\s*export const \w+ = dsiJoin\(/,
	// ADR-0140 D3 (b): a base-dir default that bypasses the stamp — `home: string = homedir()`
	/=\s*homedir\(\)\s*\)/
];

/**
 * Languages the tilde pattern (`~/.dsi`) applies to. Prose and UI strings legitimately
 * SAY `~/.dsi/settings.yaml`; a shell script, YAML or TS module that builds it does not.
 * (karpathy weakest point — the planted-stray test pins a `.md` is NOT flagged.)
 */
const TILDE_CODE_LANGUAGES = /\.(sh|yml|yaml|mjs|js|ts)$/;
const TILDE_PATTERN_INDEX = STRAY.length - 3;
const MODULE_CONST_INDEX = STRAY.length - 2;
const HOMEDIR_DEFAULT_INDEX = STRAY.length - 1;
/** (a) applies to module code; (b) only under packages/<pkg>/src, never to the one resolver. */
const MODULE_LANGUAGES = /\.(mjs|js|ts)$/;
const HOMEDIR_DEFAULT_SCOPE = /^packages\/[^/]+\/src\//;
const HOMEDIR_DEFAULT_ALLOW = new Set(['packages/chat-bridge/src/home.ts']);

/**
 * Files whose ONLY `.dsi` spellings are legitimate: the two resolvers, and — each with its
 * reason — the files the widened guard (ADR-0139) flagged on its first honest run:
 *  - `scripts/dsh-web-synced.sh`, `scripts/init-config.mjs`: `.dsi` under `$HOME`/`homedir()` is the LAST fallback after `DSI_HOME` (ADR-0139 D3) — the shell/Node-side home resolvers.
 *  - `bin/dsi.mjs`, `bin/lib/slot-sugar.mjs`, `src/lib/server/mcp/dsi-face-server.ts`,
 *    `packages/chat-bridge/src/floor-plan.ts`: `~/.dsi` appears only inside operator-facing
 *    strings (usage text, tool descriptions, `info()` lines, a `mountedFrom` label). Not builders.
 *  - `template/bot-presets/cordis.patch.yml`: since ADR-0141 D6 its four `!!js` expressions read
 *    `process.env.DSI_HOME ?? join(homedir(), '.dsi', …)` — the same LAST-fallback-after-DSI_HOME
 *    class as `scripts/init-config.mjs`, so the ADR-0139 REAL-stray follow-up is closed. It stays
 *    allowed because the matcher still sees the fallback spelling plus three `description:` prose
 *    strings that say `~/.dsi/skills/…` (observed 2026-12-23: 7 hits on removal — Task 2.6 of
 *    ADR-0141 expected 0; filed as a spec deviation for the planner).
 */
const ALLOW = new Set([
	'src/lib/server/settings-home.ts',
	'packages/chat-bridge/src/home.ts',
	'scripts/dsh-web-synced.sh',
	'scripts/init-config.mjs', // `join(homedir(), '.dsi')` is the LAST fallback after DSI_HOME (ADR-0139 D3) — the shell/Node-side home resolver for init:config
	'bin/dsi.mjs',
	'bin/lib/slot-sugar.mjs',
	'src/lib/server/mcp/dsi-face-server.ts',
	'packages/chat-bridge/src/floor-plan.ts',
	'template/bot-presets/cordis.patch.yml' // DSI_HOME ?? homedir() fallback in !!js (ADR-0141 D6) + prose descriptions — see header
]);

function* walk(dir: string): Generator<string> {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name === 'dist' || name === 'build' || name === '.svelte-kit') continue;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) yield* walk(full);
		else if (/\.(ts|mjs|js|svelte|sh|yml|yaml)$/.test(name)) yield full;
	}
}

function productionFiles(): string[] {
	const roots = [join(repo, 'bin'), join(repo, 'scripts'), join(repo, 'template'), join(repo, 'src', 'lib', 'server')];
	for (const pkg of readdirSync(join(repo, 'packages'))) {
		const src = join(repo, 'packages', pkg, 'src');
		try {
			if (statSync(src).isDirectory()) roots.push(src);
		} catch {
			/* a package without src */
		}
	}
	const out: string[] = [];
	for (const root of roots) for (const file of walk(root)) out.push(relative(repo, file));
	return out.sort();
}

/** One file's stray hits, by line. Exported shape (not exported: same module) so the planted-stray test runs the SAME matcher. */
function strayHits(rel: string, text: string): string[] {
	const hits: string[] = [];
	text.split('\n').forEach((line, i) => {
		if (/^\s*(#|\/\/|\*|\/\*)/.test(line)) return; // a comment that merely NAMES the spelling is not a builder
		STRAY.forEach((re, idx) => {
			if (idx === TILDE_PATTERN_INDEX && !TILDE_CODE_LANGUAGES.test(rel)) return;
			if (idx === MODULE_CONST_INDEX && !MODULE_LANGUAGES.test(rel)) return;
			if (idx === HOMEDIR_DEFAULT_INDEX && (!HOMEDIR_DEFAULT_SCOPE.test(rel) || HOMEDIR_DEFAULT_ALLOW.has(rel))) return;
			if (re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
		});
	});
	return hits;
}

describe('dsi-home-guard — no stray ~/.dsi builder outside the resolver (ADR-0136 D2)', () => {
	it('walks bin/, scripts/, template/, src/lib/server and packages/*/src — every directory a writer of the settings file can live in', () => {
		const files = productionFiles();
		expect(files.length).toBeGreaterThan(100);
		expect(files).toContain('src/lib/server/settings-home.ts');
		expect(files).toContain('packages/chat-bridge/src/home.ts');
		expect(files).toContain('scripts/dsh-web-synced.sh');
	});


	it('every `homedir(), \'.dsi\'` / `join(x, \'.dsi\')` / `${x}/.dsi/` lives in settings-home.ts, chat-bridge/src/home.ts, or a test', () => {
		const hits: string[] = [];
		for (const rel of productionFiles()) {
			if (ALLOW.has(rel) || /\/tests\//.test(rel) || /\.test\.(ts|mjs|js)$/.test(rel)) continue;
			hits.push(...strayHits(rel, readFileSync(join(repo, rel), 'utf8')));
		}
		expect(hits, 'stray ~/.dsi builder — route it through dsiHome()/dsiJoin()/resolveAsset() (ADR-0136 D2)').toEqual([]);
	});

	it('the guard discriminates: each stray spelling is caught, the resolver spellings are not', () => {
		const caught = [
			"join(homedir(), '.dsi', 'logs', x)",
			"path.join(homedir(), '.dsi','settings.yaml')",
			"join(home, '.dsi', `whatsapp-auth-${k}`)",
			"resolve(base, \".dsi\", 'x')",
			'return `${base}/.dsi/telegram-chats.json`;',
		];
		for (const line of caught) expect(STRAY.some((re) => re.test(line)), line).toBe(true);
		const allowed = [
			"dsiJoin('logs', x)",
			"join(dsiHome(), 'settings.yaml')",
			"join(dsiJoinIn(home), 'notebook')",
			"resolveAsset('bundles')",
			"join(base, '.dsh', 'sessions')",
		];
		for (const line of allowed) expect(STRAY.some((re) => re.test(line)), line).toBe(false);
	});

	it('ADR-0140 D3 — the env question discriminates: the frozen constant and the homedir() default are caught; the per-call resolver spellings are not', () => {
		const caughtPkg = [
			"export const P = dsiJoin('settings.yaml');",
			"export const DEFAULT_SETTINGS_PATH = dsiJoin('settings.yaml')",
			'function x(home: string = homedir()) {}',
			'export function authDirForSlot(k: number, home: string = homedir()): string {',
			'export function f(a: string, home = homedir()) {'
		];
		const rel = 'packages/example-bot/src/x.ts';
		for (const line of caughtPkg) expect(strayHits(rel, line), line).not.toEqual([]);
		// per-call, through the handed env — the ADR-0140 D1/D2 spellings
		const clean = [
			"export function settingsPath(env) { return env['DSI_CONFIG_PATH'] ?? join(dsiHome(env), 'settings.yaml'); }",
			'export function authDirForSlot(k: number, env: Record<string, string | undefined> = process.env): string {',
			'const settingsFile = settingsPath(env);',
			'return join(dsiHome(env), \'notebook\', botName, `${chatId}.jsonl`);',
			"export const MISSING_BOT_LINE = '--bot <name> is required';",
			'// no `homedir()` default remains (a comment)',
			' * no `homedir()` base that bypasses the stamp.'
		];
		for (const line of clean) expect(strayHits(rel, line), line).toEqual([]);
		// (b) is scoped: the same default outside packages/*/src is not this question's, and the resolver itself is exempt
		expect(strayHits('bin/lib/x.mjs', 'function x(home: string = homedir()) {}')).toEqual([]);
		expect(strayHits('src/lib/server/x.ts', 'function x(home: string = homedir()) {}')).toEqual([]);
		expect(strayHits('packages/chat-bridge/src/home.ts', 'export function dsiHome(env = process.env, base: string = homedir()): string {')).toEqual([]);
		// (a) is not asked of shell/yaml prose
		expect(strayHits('scripts/x.sh', "export const P = dsiJoin('settings.yaml');")).toEqual([]);
	});

	it('ADR-0139 D2 / ADR-0140 D3 — the guard catches a PLANTED stray its author did not find: one per language per spelling, walks the nested packages/ fixture, and does not flag prose or comments', () => {
		const fixtureRoot = join(repo, 'tests', 'unit', 'fixtures', 'home-guard-strays');
		const expectFlagged = [
			'stray.ts', 'stray.sh', 'stray2.sh', 'stray.mjs', 'stray.yml',
			// ADR-0140 D3: one planted stray per new question, under a packages/<pkg>/src path so (b) is in scope
			'packages/example-bot/src/constant.ts',
			'packages/example-bot/src/default.ts'
		];
		const expectClean = ['comment-only.sh', 'label.md', 'README.md'];
		const results: Record<string, string[]> = {};
		// walk the fixture root (nested packages/ included); keys are paths relative to the fixture root
		const fixtureFiles: string[] = [];
		const walkFixtures = (dir: string): void => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) walkFixtures(full);
				else fixtureFiles.push(relative(fixtureRoot, full));
			}
		};
		walkFixtures(fixtureRoot);
		for (const name of fixtureFiles) {
			// the .md is walked by nobody — assert that explicitly rather than feeding it to the matcher
			if (!/\.(ts|mjs|js|svelte|sh|yml|yaml)$/.test(name)) { results[name] = []; continue; }
			// the planted packages/ tree is fed with its real-shaped relative path so the (b) scope applies exactly as in production
			results[name] = strayHits(name, readFileSync(join(fixtureRoot, name), 'utf8'));
		}
		expect(fixtureFiles).toEqual(expect.arrayContaining(expectFlagged));
		expect(fixtureFiles).toHaveLength(expectFlagged.length + expectClean.length);
		for (const name of expectFlagged) expect(results[name], `${name} must be flagged`).not.toEqual([]);
		for (const name of expectClean) expect(results[name], `${name} must NOT be flagged`).toEqual([]);
		// and the fixture root itself is a test tree, so the production walk never sees it
		expect(productionFiles().some((f) => f.includes('fixtures/home-guard-strays'))).toBe(false);
	});

});
