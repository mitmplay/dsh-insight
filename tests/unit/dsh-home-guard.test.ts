/**
 * dsh-home-guard — ADR-0141 D2: `harnessHome()` is the ONLY place the floor's
 * HARNESS home (`~/.dsh`) is built. Modelled on dsi-home-guard.test.ts (ADR-0136 D2,
 * ADR-0139 "the guard asks the resource", ADR-0140 D3 "the guard asks the env"):
 * roots are the resource's writers, patterns are every spelling a writer can
 * produce, and a planted-stray test proves the guard catches a site its author
 * did not find. A hit outside ADR-0141 §8 is a FINDING (Tasks BC-7): stop, report,
 * extend — never allow-list.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const repo = join(import.meta.dirname, '..', '..');

/** every stray spelling of the harness home */
const STRAY = [
	/homedir\(\),\s*['"]\.dsh['"]/,
	/(?:\bjoin|\bresolve)\(\s*[A-Za-z_$][\w$]*(?:\(\))?\s*,\s*['"]\.dsh['"]/,
	/\$\{?HOME\}?\/\.dsh\b/,
	/~\/(?:\.dsh)\b/, // code languages only — prose and operator-facing text may SAY ~/.dsh
	// ADR-0140 D3 (a): a home path FROZEN at module scope — correct resolver, wrong moment
	/^\s*export const \w+ = harnessJoin\(/
];
const TILDE_PATTERN_INDEX = 3;
const MODULE_CONST_INDEX = 4;
const TILDE_CODE_LANGUAGES = /\.(sh|yml|yaml|mjs|js|ts)$/;
const MODULE_LANGUAGES = /\.(mjs|js|ts)$/;
const BUILDER_SPELLINGS = STRAY.slice(0, 3);

/**
 * ALLOW is the resolver ONLY. Two files SAY `~/.dsh` to the operator without
 * building it: `bin/dsi.mjs` (the usage line naming where the patch lives) and
 * `bin/lib/slot-sugar.mjs` (the ADR-0141 D3 greenfield info line) — the same
 * operator-facing-string carve-out dsi-home-guard makes for bin/dsi.mjs. A builder
 * spelling on the same line still counts.
 */
const ALLOW = new Set(['packages/chat-bridge/src/home.ts']);
const ALLOW_TILDE_TEXT = new Set(['bin/dsi.mjs', 'bin/lib/slot-sugar.mjs']);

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

/** One file's stray hits, by line. The planted-stray test runs the SAME matcher. */
function strayHits(rel: string, text: string): string[] {
	const hits: string[] = [];
	text.split('\n').forEach((line, i) => {
		if (/^\s*(#|\/\/|\*|\/\*)/.test(line)) return; // a comment that merely NAMES the spelling is not a builder
		STRAY.forEach((re, idx) => {
			if (idx === TILDE_PATTERN_INDEX && !TILDE_CODE_LANGUAGES.test(rel)) return;
			if (idx === MODULE_CONST_INDEX && !MODULE_LANGUAGES.test(rel)) return;
			if (re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
		});
	});
	return hits;
}

describe('dsh-home-guard — no stray ~/.dsh builder outside harnessHome() (ADR-0141 D2)', () => {
	it('walks bin/, scripts/, template/, src/lib/server and packages/*/src', () => {
		const files = productionFiles();
		expect(files.length).toBeGreaterThan(100);
		expect(files).toContain('packages/chat-bridge/src/home.ts');
		expect(files).toContain('bin/lib/zai-patch.mjs');
	});

	it("every `homedir(), '.dsh'` / `join(x, '.dsh')` / `$HOME/.dsh` / code `~/.dsh` / frozen harnessJoin constant lives in chat-bridge/src/home.ts — expected production hits: 0", () => {
		const hits: string[] = [];
		for (const rel of productionFiles()) {
			if (ALLOW.has(rel) || /\/tests\//.test(rel) || /\.test\.(ts|mjs|js)$/.test(rel)) continue;
			for (const hit of strayHits(rel, readFileSync(join(repo, rel), 'utf8'))) {
				const line = hit.replace(/^\S+: \d+: /, '');
				// operator-facing text (usage lines) may SAY ~/.dsh; a builder spelling on the same line still counts
				if (ALLOW_TILDE_TEXT.has(rel) && /~\/\.dsh\b/.test(line) && !BUILDER_SPELLINGS.some((re) => re.test(line))) continue;
				hits.push(hit);
			}
		}
		expect(hits).toEqual([]);
	});

	it('the matcher discriminates: every spelling caught, the resolver spellings and prose not', () => {
		const caught = [
			"join(homedir(), '.dsh', 'profiles', 'web')",
			"const p = path.join(homedir(), '.dsh','settings.yaml')",
			"join(home, '.dsh', 'profiles', profile, 'package.json')",
			"resolve(base, '.dsh')",
			'[ -f "$HOME/.dsh/sessions" ]',
			'x="${HOME}/.dsh"',
			'cd ~/.dsh && ls',
			"export const DSH_SETTINGS_PATH = harnessJoin('settings.yaml')",
		];
		for (const line of caught) expect(strayHits('bin/lib/x.mjs', line), line).not.toEqual([]);
		const allowed = [
			"return harnessJoin('profiles', profile, 'cordis.patch.yml');",
			'export function dshSettingsPath(configPath?: string): string {',
			"const manifestPath = harnessJoin('profiles', profile, 'package.json');",
			'// see ~/.dsh/profiles/web (a comment)',
			"const p = join(homedir(), '.dsi', 'skills'); // the DSI home, not the harness one",
		];
		for (const line of allowed) expect(strayHits('src/lib/server/x.ts', line), line).toEqual([]);
		expect(strayHits('docs/x.md', 'cd ~/.dsh')).toEqual([]); // prose is not walked
	});

	it('ADR-0141 D2 / ADR-0140 D3 — the guard catches a PLANTED stray its author did not find: one per spelling, walks the nested packages/ fixture, and does not flag prose or comments', () => {
		const fixtureRoot = join(repo, 'tests', 'unit', 'fixtures', 'dsh-home-guard-strays');
		const expectFlagged = ['stray.ts', 'stray.mjs', 'stray.sh', 'stray.yml', 'packages/example-bot/src/constant.ts', 'packages/example-bot/src/stray-fn.mjs'];
		const expectClean = ['comment-only.sh', 'label.md', 'README.md'];
		const results: Record<string, string[]> = {};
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
			if (!/\.(ts|mjs|js|svelte|sh|yml|yaml)$/.test(name)) { results[name] = []; continue; }
			results[name] = strayHits(name, readFileSync(join(fixtureRoot, name), 'utf8'));
		}
		expect(fixtureFiles).toEqual(expect.arrayContaining(expectFlagged));
		expect(fixtureFiles).toHaveLength(expectFlagged.length + expectClean.length);
		for (const name of expectFlagged) expect(results[name], `${name} must be flagged`).not.toEqual([]);
		for (const name of expectClean) expect(results[name], `${name} must NOT be flagged`).toEqual([]);
		expect(productionFiles().some((f) => f.includes('fixtures/dsh-home-guard-strays'))).toBe(false);
	});
});
