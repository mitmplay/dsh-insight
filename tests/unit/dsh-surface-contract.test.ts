import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DSH_SURFACE } from '../../src/lib/server/dsh-surface';
import { DSH_METHODS } from '../../src/lib/server/dsh-rpc';

// The drift guard (ADR-0147 D4): the registry and the code must agree, both
// ways. A name the code touches but the registry lacks is red with file:line;
// a name the registry lists but the code never touches is red too (a registry
// that lies is the design's anti-goal). Resolve from process.cwd() (the vitest
// root) — same convention as agents-md-contract.test.ts.
const ROOT = process.cwd();

// ---------------------------------------------------------------------------
// scan helpers — the guard's eyes. Nothing here knows a specific name.
// ---------------------------------------------------------------------------

const SKIP_DIRS = new Set(['tests', '.svelte-kit', 'build', 'node_modules', '.worktrees', '.git', '.pnpm']);
const SCAN_EXTS = new Set(['.ts', '.mts', '.js', '.mjs', '.cjs', '.svelte']);

/** Every source file under the given roots, depth-first, skipping build/test/vendor dirs. */
export function walkSources(roots: string[]): string[] {
	const out: string[] = [];
	const visit = (dir: string) => {
		for (const entry of readdirSync(dir).sort()) {
			const full = join(dir, entry);
			if (statSync(full).isDirectory()) {
				if (!SKIP_DIRS.has(entry)) visit(full);
				continue;
			}
			const ext = full.slice(full.lastIndexOf('.'));
			if (SCAN_EXTS.has(ext)) out.push(full);
		}
	};
	for (const root of roots) visit(resolve(ROOT, root));
	return out;
}

export interface EnvAccessSite {
	name: string;
	file: string;
	line: number;
	form: 'process.env.DSH_X' | "process.env['DSH_X']" | 'env.DSH_X';
}

/**
 * The three env-access matchers. `env.DSH_X` is the destructured/parameter
 * form used ~50× in bin/ (host-target.mjs, slot-sugar.mjs, …); it also covers
 * `process.env.DSH_X` (the `.` before `env` is a word boundary), so a
 * process.env site reports under both forms — harmless, the name is what the
 * guard asserts. None of them treat a bare identifier as an access.
 */
export const ENV_ACCESS_MATCHERS: ReadonlyArray<{ form: EnvAccessSite['form']; re: RegExp }> = [
	{ form: 'process.env.DSH_X', re: /process\.env\.(DSH_[A-Z0-9_]+)/g },
	{ form: "process.env['DSH_X']", re: /process\.env\[['"](DSH_[A-Z0-9_]+)['"]\]/g },
	{ form: 'env.DSH_X', re: /\benv\.(DSH_[A-Z0-9_]+)/g },
];

/** Apply the matchers to text; one site per (line, form, name). */
export function envAccessSitesIn(text: string, file: string): EnvAccessSite[] {
	const sites: EnvAccessSite[] = [];
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		for (const { form, re } of ENV_ACCESS_MATCHERS) {
			re.lastIndex = 0;
			let m: RegExpExecArray | null;
			while ((m = re.exec(lines[i])) !== null) sites.push({ name: m[1], file, line: i + 1, form });
		}
	}
	return sites;
}

/** Flag literals: a quoted `--lowercase-flag` token (`'--port'`). */
export const FLAG_LITERAL_RE = /'(--[a-z][a-z-]+)'/g;

export interface FlagSite {
	flag: string;
	file: string;
	line: number;
}

export function flagLiteralsIn(text: string, file: string): FlagSite[] {
	const out: FlagSite[] = [];
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		FLAG_LITERAL_RE.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = FLAG_LITERAL_RE.exec(lines[i])) !== null) out.push({ flag: m[1], file, line: i + 1 });
	}
	return out;
}

// ---------------------------------------------------------------------------
// the scan — the guard's scan set (Tasks.md 1.1-T)
// ---------------------------------------------------------------------------

const ENV_SCAN_ROOTS = ['src', 'bin', 'scripts'];
/** Files that spawn or forward to dsh (the planner's set: bin/dsi.mjs, bin/lib/*.mjs). */
function flagScanFiles(): string[] {
	const libDir = resolve(ROOT, 'bin/lib');
	return [
		resolve(ROOT, 'bin/dsi.mjs'),
		...readdirSync(libDir)
			.filter((f) => f.endsWith('.mjs'))
			.sort()
			.map((f) => join(libDir, f)),
	];
}

const rel = (p: string) => relative(ROOT, p);
const envSites: EnvAccessSite[] = walkSources(ENV_SCAN_ROOTS).flatMap((f) => envAccessSitesIn(readFileSync(f, 'utf8'), rel(f)));
const flagSites: FlagSite[] = flagScanFiles().flatMap((f) => flagLiteralsIn(readFileSync(f, 'utf8'), rel(f)));
/** All of bin/, for the reverse flag check (a registered literal appears somewhere under bin/). */
const binText = walkSources(['bin']).map((f) => readFileSync(f, 'utf8')).join('\n');

const ENV_REGISTERED: string[] = [...DSH_SURFACE.env.host, ...DSH_SURFACE.env.dsi];
const CLI_REGISTERED: string[] = [
	...DSH_SURFACE.cli.dsh,
	...DSH_SURFACE.cli.chrome,
	...DSH_SURFACE.cli.vite,
	...DSH_SURFACE.cli.dsi,
	...DSH_SURFACE.cli.caddy,
];

// ---------------------------------------------------------------------------
// matcher fixtures — each of the three forms is proven on a string, and a
// bare identifier is proven NOT to be an access (karpathy L2.4: the real tree
// has 0 bracket-form sites, so only a fixture exercises that matcher)
// ---------------------------------------------------------------------------

describe('drift guard — matchers (fixture)', () => {
	it('process.env.DSH_X is an access site', () => {
		expect(envAccessSitesIn("const p = process.env.DSH_PORT ?? '5174';", 'f.ts').map((s) => s.name)).toContain('DSH_PORT');
	});

	it("process.env['DSH_X'] is an access site", () => {
		expect(envAccessSitesIn("it.skipIf(process.env['DSH_LIVE'] !== '1')", 'f.ts').map((s) => s.name)).toContain('DSH_LIVE');
	});

	it('the destructured env.DSH_X form is an access site', () => {
		const sites = envAccessSitesIn('const port = env.DSH_PORT;\nif (env.DSH_HOME === undefined) env.DSH_HOME = home;', 'f.mjs');
		expect(sites.map((s) => s.name)).toEqual(['DSH_PORT', 'DSH_HOME', 'DSH_HOME']);
		expect(sites.every((s) => s.form === 'env.DSH_X' || s.form === 'process.env.DSH_X')).toBe(true);
	});

	it('a bare DSH_ identifier is NOT an access (DSH_METHODS, DSH_ARGS, DSH_VERSION the constant)', () => {
		const text = 'const DSH_METHODS = 1;\nexport const DSH_ARGS = {};\nexport const DSH_VERSION: string = v;\n// DSH_SESSION_ID shape\nenv -u DSH_HOME -u DSH_HOME';
		expect(envAccessSitesIn(text, 'f.ts')).toEqual([]);
	});

	it('the flag literal matcher catches a quoted flag and nothing else', () => {
		const text = "spawn('dsh', ['--port', '9']);\nconst u = 'usage: dsi dsh --plugin <add|remove>';\nx.startsWith('--tg=');";
		expect(flagLiteralsIn(text, 'f.mjs').map((s) => s.flag)).toEqual(['--port']);
	});
});

// ---------------------------------------------------------------------------
// forward direction — the code touches nothing the registry lacks
// ---------------------------------------------------------------------------

describe('drift guard — every env access site in src/, bin/, scripts/ is registered', () => {
	it('holds on the unedited tree, naming file:line for a miss', () => {
		const misses = envSites.filter((s) => !ENV_REGISTERED.includes(s.name));
		expect(
			misses.map((s) => `${s.name} at ${s.file}:${s.line} (${s.form})`),
			'unregistered DSH_* env access — add it to DSH_SURFACE.env in src/lib/server/dsh-surface.ts (ADR-0147 D1)'
		).toEqual([]);
	});

	it('the scan set is the one the task names — and it is not empty', () => {
		expect(new Set(envSites.map((s) => s.file.split('/')[0]))).toEqual(new Set(ENV_SCAN_ROOTS));
		expect(envSites.length).toBeGreaterThan(50);
		console.log(`[dsh-surface census] env access sites: ${envSites.length} in ${new Set(envSites.map((s) => s.file)).size} files; names: ${[...new Set(envSites.map((s) => s.name))].sort().join(' ')}; flag literals: ${flagSites.length} in ${new Set(flagSites.map((s) => s.file)).size} files`);
	});
});

describe('drift guard — every flag literal on the dsh spawn/forward path is registered', () => {
	it('bin/dsi.mjs and bin/lib/*.mjs quote no flag outside the cli buckets', () => {
		const misses = flagSites.filter((s) => !CLI_REGISTERED.includes(s.flag));
		expect(
			misses.map((s) => `${s.flag} at ${s.file}:${s.line}`),
			'unregistered flag literal — file it under the program that defines it in DSH_SURFACE.cli (ADR-0147 D1)'
		).toEqual([]);
	});

	it('scans bin/dsi.mjs plus every bin/lib/*.mjs', () => {
		const files = new Set(flagScanFiles().map(rel));
		expect(files.has('bin/dsi.mjs')).toBe(true);
		expect([...files].some((f) => f === 'bin/lib/dev-mode.mjs')).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// reverse direction — the registry does not lie
// ---------------------------------------------------------------------------

describe('registry does not lie — every registered name has a site', () => {
	it('every registered env name has ≥ 1 access site in the scan set', () => {
		const seen = new Set(envSites.map((s) => s.name));
		const silent = ENV_REGISTERED.filter((n) => !seen.has(n));
		expect(silent, 'registered env names the code never touches — remove them or find the read').toEqual([]);
	});

	it('every registered flag literal appears under bin/', () => {
		const silent = CLI_REGISTERED.filter((f) => !binText.includes(f));
		expect(silent, 'registered flags bin/ never quotes').toEqual([]);
	});

	it('scoped-out names stay unregistered AND untouched — a later read site forces a decision', () => {
		// PRD §1 listed these among the "read" names; the reverse guard proved
		// they are not env accesses in src/bin/scripts (wave-1 note, 2026-12-25):
		//   DSH_SESSION_ID — comments only; host-owned, but a retirement breaks nothing in DSI
		//   DSH_REMOTE_MUX_WS_PATH — a path constant (dsh-rpc.ts)
		//   DSH_DEFAULT_BASE_URL — a constant (config.ts)
		//   DSH_LIVE — a vitest gate: object-literal write in scripts/spike-dsh-wire.mjs,
		//              bracket-form read under packages/ (outside the scan set)
		const scopedOut = ['DSH_SESSION_ID', 'DSH_REMOTE_MUX_WS_PATH', 'DSH_DEFAULT_BASE_URL', 'DSH_LIVE'];
		const seen = new Set(envSites.map((s) => s.name));
		for (const name of scopedOut) {
			expect(ENV_REGISTERED, name).not.toContain(name);
			expect(seen.has(name), `${name} gained an access site — register it and drop it from this list`).toBe(false);
		}
	});
});

// ---------------------------------------------------------------------------
// shape
// ---------------------------------------------------------------------------

describe('registry shape', () => {
	it('wire === DSH_METHODS — the same reference, never a copy', () => {
		expect(DSH_SURFACE.wire).toBe(DSH_METHODS);
	});

	it('no name is registered twice across the env, cli and config buckets', () => {
		const all = [...ENV_REGISTERED, ...CLI_REGISTERED, ...DSH_SURFACE.config];
		const dupes = all.filter((n, i) => all.indexOf(n) !== i);
		expect(dupes).toEqual([]);
	});

	it('config is an array (empty: DSI only resolves the settings.yaml path)', () => {
		expect(Array.isArray(DSH_SURFACE.config)).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// ownership snapshot (task 1.2-T) — whole-repo git grep -c -w at
// dsh-v0.4.0-alpha.1, 2026-12-25 — re-run when the pin moves:
//   for n in <names>; do git -C ~/agentic-ai/deepseek-harness grep -c -w $n dsh-v0.4.0-alpha.1 -- packages bin apps lib scripts; done
// Count > 0 ⇒ host. DSH_VERSION: 0 in code scope (its 6 hits are .gitlab-ci.yml).
// ---------------------------------------------------------------------------

describe('cli buckets — host flags only under dsh', () => {
	it('cli.dsh is exactly the four flags the host defines', () => {
		// host counts at dsh-v0.4.0-alpha.1, code scope: --port 93, --plugin 83, --profile 471, --yes 11, --plugin-restart 0
		expect([...DSH_SURFACE.cli.dsh].sort()).toEqual(['--plugin', '--port', '--profile', '--yes']);
	});

	it('--plugin-restart is a dsi flag', () => {
		expect(DSH_SURFACE.cli.dsi).toContain('--plugin-restart');
		expect(DSH_SURFACE.cli.dsh).not.toContain('--plugin-restart');
	});

	it('--voice and --tls are dsi flags — parsed by bin/dsi.mjs, stripped before the host spawn (ADR-0156 debt, ADR-0158 D4)', () => {
		expect(DSH_SURFACE.cli.dsi).toContain('--voice');
		expect(DSH_SURFACE.cli.dsi).toContain('--tls');
		expect(DSH_SURFACE.cli.dsh).not.toContain('--voice');
		expect(DSH_SURFACE.cli.dsh).not.toContain('--tls');
	});

	it('cli.caddy is exactly the two Caddy flags DSI spawns (ADR-0158 D7; W5-D1)', () => {
		expect([...DSH_SURFACE.cli.caddy].sort()).toEqual(['--config', '--plaintext']);
	});
});

describe('ownership snapshot', () => {
	it('env.host and env.dsi are exactly the 2026-12-25 classification', () => {
		expect([...DSH_SURFACE.env.host].sort()).toEqual(['DSH_HOME', 'DSH_PROFILE']);
		expect([...DSH_SURFACE.env.dsi].sort()).toEqual([
			'DSH_BASE_URL',
			'DSH_HOST_INTROSPECT',
			'DSH_HOST_PORT',
			'DSH_PATCH_PATH',
			'DSH_PATH',
			'DSH_PORT',
			'DSH_SETTINGS_PATH',
			'DSH_VERSION',
			'DSH_WEB_CMD',
			'DSH_WEB_VERSION',
		]);
	});
});

// D2 (ADR-0147): use the registry only where a literal exists to replace. The
// forwarded dsh flags are a chain of `if (flag === '--x')` checks
// (bin/dsi.mjs:234-316, bin/lib/dev-mode.mjs:25-45) and one spread at
// bin/dsi.mjs:671 — no plain array to import. The finding is pinned here so
// the day a plain array appears, this goes red and the import happens.
describe('D2 — no plain flag array; spawn argv untouched', () => {
	it('bin/lib/host-launch.mjs and bin/dsi.mjs do not import dsh-surface', () => {
		for (const f of ['bin/lib/host-launch.mjs', 'bin/dsi.mjs']) {
			expect(readFileSync(resolve(ROOT, f), 'utf8'), f).not.toContain('dsh-surface');
		}
	});
});

// ---------------------------------------------------------------------------
// skill lockstep (task 2.3-T, ADR-0147 D5): the release skill's step 2d runs
// the audit script after the README grep it keeps as the explanation, and the
// self-audit asks. A reword is a two-file edit — never a loosened match.
// ---------------------------------------------------------------------------
const releaseSkill = readFileSync(resolve(ROOT, 'skills/dsi-release/SKILL.md'), 'utf8');
const step2d = releaseSkill.slice(releaseSkill.indexOf('**d. The deprecations'), releaseSkill.indexOf('## 3. Check'));
const selfAudit = releaseSkill.slice(releaseSkill.indexOf('## 6. The self-audit'), releaseSkill.indexOf('## 7. Mirror'));

describe('skill lockstep — skills/dsi-release/SKILL.md runs the audit (ADR-0147 D5)', () => {
	it('step 2d names the audit script AFTER the README grep line it explains', () => {
		const grepAt = step2d.indexOf('git grep -n -i "deprecated"');
		const scriptAt = step2d.indexOf('scripts/audit-dsh-deprecations.mjs');
		expect(grepAt, 'step 2d lost its README grep explanation').toBeGreaterThan(-1);
		expect(scriptAt, 'step 2d must run scripts/audit-dsh-deprecations.mjs').toBeGreaterThan(grepAt);
	});

	it('self-audit item 1 asks whether the script ran and whether this contract test is green', () => {
		expect(selfAudit).toContain('audit-dsh-deprecations.mjs');
		expect(selfAudit).toContain('dsh-surface-contract.test.ts');
	});

	it('2d legend names ABSENT and the granularity sentence is the per-lens one', () => {
		expect(step2d).toContain('**ABSENT**');
		expect(step2d).toContain('verb-adjacent');
		expect(step2d).not.toContain('The lens is line-level');
		expect(selfAudit).toContain('ABSENT');
	});

	it('the README grep line is still present verbatim (amended, never replaced)', () => {
		expect(step2d).toContain(`git grep -n -i "deprecated" <old> -- 'packages/api/*/README.md'`);
	});
});
