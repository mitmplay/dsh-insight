import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classify, flaggedNames, formatRow, GUIDE_LENS, presenceCount, README_LENS, registryNames, runAudit, VERB_RE, WIRE_GAP_WORDS } from '../../scripts/lib/dsh-deprecation-audit.mjs';

// The audit on a throwaway git repo (ADR-0147 D3): two commits, two tags, a
// README and an upgrade guide at `old`, deletions at `new`. Never the real
// clone, never the network. If git is absent the fixture fails loudly — this
// repo already requires git for its hooks.
const GIT = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', [...GIT, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

let repo = '';
const write = (rel: string, text: string) => {
	const full = join(repo, rel);
	mkdirSync(join(full, '..'), { recursive: true });
	writeFileSync(full, text);
};

const REGISTRY = {
	wire: { p: 'foo/bar', q: 'qux/quux' },
	env: { host: ['DSH_FOO_X', 'DSH_BAR_Y', 'DSH_KEEP_Z'], dsi: ['DSH_DSI_ONLY'] },
	// `--gone` is registered but placed nowhere in commit B → the ABSENT row (1.1-T)
	cli: { dsh: ['--foo', '--gone'], chrome: [], vite: [], dsi: [] },
	config: [],
};

beforeAll(() => {
	if (!execFileSync('git', ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] })) throw new Error('git is required for the audit fixture');
	repo = mkdtempSync(join(tmpdir(), 'dsh-deprecation-audit-'));
	git(repo, 'init', '-q');
	// commit A — tag old: the promises
	// The rc.4 sentence shape (packages/api/session-controller/README.md:42): `foo/bar` sits in the
	// `session/page` slot beside the verb; `session/list` — a REAL registry entry (DSH_METHODS.list) —
	// is a live sibling the wire lens must NOT flag (ADR-0148 D2). The CLI, which reads the real
	// registry, exits 1 on this fixture for its ABSENT rows.
	write('packages/api/x/README.md', '# x\n\n`session/events`, the deprecated `foo/bar`, `session/list`, and `session/follow` use this resolver.\nThe replacement is documented separately (see qux/quux).\n');
	write('docs/upgrade-guide/v9.0.0/env-x/guide.md', '# env-x\n\nRemove `DSH_FOO_X` from launch environments.\nRemove `DSH_KEEP_Z` as well.\nThe `--foo` flag is removed from the dsh CLI.\nRemove `DSH_DSI_ONLY` too (a dsi-owned name the guide must not cross).\n');
	write('packages/x/lib.ts', "export const FOO = 'foo/bar';\nexport const BAR = process.env.DSH_FOO_X;\nexport const KEEP = process.env.DSH_KEEP_Z;\nexport const BARY = process.env.DSH_BAR_Y;\nexport const args = ['--foo'];\n");
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'A');
	git(repo, 'tag', 'old');
	// commit B — tag new: the deletions (packages/ no longer names them), a docs-only mention, a survivor
	write('packages/api/x/README.md', '# x\n\nSee the events feed.\n');
	write('packages/x/lib.ts', 'export const KEEP = process.env.DSH_KEEP_Z;\nexport const BARY = process.env.DSH_BAR_Y;\nexport const args = [\'--foo\'];\n');
	write('docs/CHANGELOG.md', 'session/page-style: DSH_FOO_X was removed from the host.\n');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'B');
	git(repo, 'tag', 'new');
}, 60_000);

afterAll(() => {
	if (repo) rmSync(repo, { recursive: true, force: true });
});

describe('scripts/lib/dsh-deprecation-audit.mjs — pure rules', () => {
	it('VERB_RE carries the guide verb list and only that', () => {
		for (const v of ['Removed', 'Remove', 'no longer', 'DEPRECATED', 'renamed', 'replaced', 'stop setting']) expect(VERB_RE.test(v), v).toBe(true);
		expect(VERB_RE.test('still supported')).toBe(false);
	});

	it('flaggedNames reads names off retirement lines only, with their location', () => {
		const text = [
			'packages/api/x/README.md:3:`foo/bar` is deprecated in favour of the events feed.',
			'packages/api/x/README.md:4:The replacement is documented separately (see qux/quux).',
			'docs/upgrade-guide/v9.0.0/env-x/guide.md:3:Remove `DSH_FOO_X` from launch environments.',
		].join('\n');
		expect(flaggedNames({ kind: 'wire', text })).toEqual([{ name: 'foo/bar', flaggedAt: 'packages/api/x/README.md' }]);
		expect(flaggedNames({ kind: 'env.host', text }).map((f) => f.name)).toEqual(['DSH_FOO_X']);
	});

	it('classify: presence > 0 is DEBT, 0 is BREAK, the verdict counts both', () => {
		const flagged = [
			{ surface: 'wire', name: 'a/b', flaggedAt: 'packages/api/a/README.md' },
			{ surface: 'env.host', name: 'DSH_A', flaggedAt: 'docs/upgrade-guide/v1/a' },
		];
		const r = classify({ flagged, presence: new Map([['a/b', 0], ['DSH_A', 3]]) });
		expect(r.rows.map((x) => x.status)).toEqual(['BREAK', 'DEBT']);
		expect(r).toMatchObject({ debts: 1, breaks: 1, verdict: '1 debt, 1 breaks' });
		expect(classify({ flagged: [], presence: new Map() }).verdict).toBe('nothing owed');
		expect(formatRow(r.rows[0])).toBe('wire | a/b | flagged at packages/api/a/README.md | BREAK');
	});

	it('WIRE_GAP_WORDS is a frozen exported list — the second knob beside VERB_SOURCE', () => {
		expect(Object.isFrozen(WIRE_GAP_WORDS)).toBe(true);
		expect(WIRE_GAP_WORDS).toContain('the');
		expect(WIRE_GAP_WORDS).toContain('deprecat');
	});

	// ADR-0148 D2 — the wire lens is verb-adjacent. Content lines only (path:line: prefix).
	const wire = (content: string) => flaggedNames({ kind: 'wire', text: `packages/api/s/README.md:42:${content}`, token: README_LENS.token }).map((f) => f.name);

	it('README_LENS.token — the rc.4 sentence flags only the name beside the verb', () => {
		expect(wire('`session/events`, the deprecated `session/page`, `session/observeEvent`, and `session/follow` use this resolver to read `address.sessionId` for an ordinary Session address; `session/list`, `session/search`, and `session/control` read no resource, so their calls touch the `global` resource; `session/prompt` builds the durable `user-rpc` message source.')).toEqual(['session/page']);
	});

	it('README_LENS.token — verb to the right, verb to the left (a colon is not a barrier)', () => {
		expect(wire('`foo/bar` is deprecated in favour of the events feed.')).toEqual(['foo/bar']);
		expect(wire('Deprecated: `qux/quux`.')).toEqual(['qux/quux']);
	});

	it('README_LENS.token — a verb inside the name does not count (api-session/removed)', () => {
		expect(wire('The `api-session/removed`, and `api-session/status` declare their Session.')).toEqual([]);
	});

	it('README_LENS.token — a coordinated list flags only the name beside the verb (accepted give-up)', () => {
		expect(wire('Remove `a/b`, `c/d` and `e/f` from clients')).toEqual(['a/b']);
		expect(wire('`a/b`, `c/d` and `e/f` were removed from clients')).toEqual(['e/f']);
	});

	it('GUIDE_LENS.token stays line-level: two names under one verb flag both; the default token is the same rule', () => {
		const names = (content: string, token?: typeof GUIDE_LENS.token) => flaggedNames({ kind: 'env.host', text: `docs/upgrade-guide/v/g/guide.md:38:${content}`, token }).map((f) => f.name);
		expect(names('In launchers, stop setting `DSH_BUNDLED_OFFICE_CLI` and `DSH_BUNDLED_OFFICE_NODE`', GUIDE_LENS.token)).toEqual(['DSH_BUNDLED_OFFICE_CLI', 'DSH_BUNDLED_OFFICE_NODE']);
		expect(names('Remove an obsolete `helperPath` override or `DSH_CUA_HELPER` value', GUIDE_LENS.token)).toEqual(['DSH_CUA_HELPER']);
		expect(names('In launchers, stop setting `DSH_BUNDLED_OFFICE_CLI` and `DSH_BUNDLED_OFFICE_NODE`')).toEqual(['DSH_BUNDLED_OFFICE_CLI', 'DSH_BUNDLED_OFFICE_NODE']);
	});

	it('classify: ABSENT — a registered name with presence 0 and no flag; flagged-and-absent stays BREAK', () => {
		const r = classify({ flagged: [], presence: new Map([['session/page', 0], ['session/list', 3]]), registered: [{ surface: 'wire', name: 'session/page' }, { surface: 'wire', name: 'session/list' }] });
		expect(r.rows).toEqual([{ surface: 'wire', name: 'session/page', flaggedAt: '<none>', status: 'ABSENT' }]);
		expect(r.absent).toBe(1);
		expect(r.verdict).toBe('0 debt, 0 breaks (1 absent)');
		expect(formatRow(r.rows[0])).toBe('wire | session/page | flagged at <none> | ABSENT');
		const both = classify({ flagged: [{ surface: 'wire', name: 'a/b', flaggedAt: 'x' }], presence: new Map([['a/b', 0], ['c/d', 0]]), registered: ['a/b', 'c/d'] });
		expect(both.rows.map((x) => x.status)).toEqual(['BREAK', 'ABSENT']);
		expect(both.verdict).toBe('0 debt, 1 breaks (1 absent)');
		expect(classify({ flagged: [], presence: new Map() }).verdict).toBe('nothing owed');
		expect(classify({ flagged: [{ surface: 'env.host', name: 'DSH_A', flaggedAt: 'l' }], presence: new Map([['DSH_A', 3]]) }).verdict).toBe('1 debt, 0 breaks');
	});
	it('registryNames flattens a DSH_SURFACE-shaped registry per lensed surface', () => {
		expect(registryNames(REGISTRY)).toEqual({ wire: ['foo/bar', 'qux/quux'], 'env.host': ['DSH_FOO_X', 'DSH_BAR_Y', 'DSH_KEEP_Z'], 'cli.dsh': ['--foo', '--gone'], config: [] });
	});
});

describe('runAudit on the throwaway repo', () => {
	const result = () => runAudit({ repo, oldTag: 'old', newTag: 'new', registry: REGISTRY });
	const row = (r: ReturnType<typeof result>, name: string) => r.rows.find((x) => x.name === name);

	it('a flagged wire name deleted from code scope is BREAK; a docs-only mention does not rescue it', () => {
		const r = result();
		expect(row(r, 'foo/bar')).toMatchObject({ surface: 'wire', status: 'BREAK', flaggedAt: 'packages/api/x/README.md' });
	});

	it('a registered name never flagged at <old> and absent from code at <new> is ABSENT; one still present has no row', () => {
		const r = result();
		expect(row(r, 'qux/quux')).toMatchObject({ surface: 'wire', status: 'ABSENT', flaggedAt: '<none>' });
		expect(row(r, 'DSH_BAR_Y')).toBeUndefined();
	});

	it('a registered dsh flag placed nowhere in commit B is ABSENT under cli.dsh', () => {
		expect(row(result(), '--gone')).toMatchObject({ surface: 'cli.dsh', status: 'ABSENT', flaggedAt: '<none>' });
	});

	it('the wire lens does not flag a live sibling on the rc.4-shaped line (the guide lens would)', () => {
		const r = result();
		expect(row(r, 'foo/bar')).toMatchObject({ surface: 'wire', status: 'BREAK', flaggedAt: 'packages/api/x/README.md' });
		// session/list is not in REGISTRY, so read the lens directly on the fixture text
		const text = execFileSync('git', ['-C', repo, 'grep', '-n', '-i', '-E', 'remov|no longer|deprecat|renamed|replaced|stop setting', 'old', '--', 'packages/api/*/README.md'], { encoding: 'utf8' }).replace(/^old:/gm, '');
		expect(flaggedNames({ kind: 'wire', text, token: README_LENS.token }).map((f) => f.name)).toEqual(['foo/bar']);
		expect(flaggedNames({ kind: 'wire', text }).map((f) => f.name)).toEqual(expect.arrayContaining(['foo/bar', 'session/list'])); // line-level: the sibling too
	});

	it('a flagged env name is BREAK despite the docs mention at <new>', () => {
		const r = result();
		expect(row(r, 'DSH_FOO_X')).toMatchObject({ surface: 'env.host', status: 'BREAK', flaggedAt: 'docs/upgrade-guide/v9.0.0/env-x' });
	});

	it('a flagged-but-present name is DEBT (env and dsh CLI)', () => {
		const r = result();
		expect(row(r, 'DSH_KEEP_Z')).toMatchObject({ surface: 'env.host', status: 'DEBT' });
		expect(row(r, '--foo')).toMatchObject({ surface: 'cli.dsh', status: 'DEBT' });
	});

	it('a dsi-owned name is never crossed, even on a retirement line', () => {
		expect(row(result(), 'DSH_DSI_ONLY')).toBeUndefined();
	});

	it('verdict and counts reflect the rows; breaks > 0; presence ran over every registered name', () => {
		const r = result();
		expect(r.verdict).toBe('2 debt, 2 breaks (2 absent)'); // qux/quux and --gone
		expect(r.breaks).toBe(2);
		expect(r.absent).toBe(2);
		expect(r.checked).toBe(7);
		expect(r.presence.get('DSH_BAR_Y')).toBe(1);
		expect(r.presence.get('qux/quux')).toBe(0);
	});

	it('presenceCount is word-boundary and code-scoped', () => {
		expect(presenceCount(repo, 'new', 'DSH_FOO_X')).toBe(0); // only docs/ mentions it at new
		expect(presenceCount(repo, 'new', 'DSH_KEEP_Z')).toBe(1);
		expect(presenceCount(repo, 'old', 'DSH_FOO_X')).toBe(1);
	});
});

describe('scripts/audit-dsh-deprecations.mjs — the CLI', () => {
	const cli = resolve(process.cwd(), 'scripts/audit-dsh-deprecations.mjs');
	const run = (...args: string[]) => {
		try {
			return { status: 0, stdout: execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
		} catch (e) {
			return { status: (e as { status: number }).status, stdout: (e as { stdout: string }).stdout };
		}
	};

	it('prints verdict: as the FIRST stdout line; exits 1 with ABSENT rows present, and never a flagged session/list row', () => {
		const r = run('old', 'new', repo);
		expect(r.status).toBe(1);
		expect(r.stdout.split('\n')[0].startsWith('verdict:')).toBe(true);
		// the real registry, read by regex: every lensed host name is absent from this fixture's code…
		expect(r.stdout).toContain('cli.dsh | --port | flagged at <none> | ABSENT');
		// …and --plugin-restart is a dsi flag since 1.2 (not lensed): no row for it at all
		expect(r.stdout).not.toContain('--plugin-restart');
		expect(r.stdout).not.toMatch(/session\/list \| flagged at (?!<none>)/); // ABSENT is honest on a fixture that has no host code; a DEBT/BREAK row is the regression
	});

	it('no args → usage, exit 2; a bogus tag → the tag named, exit 2; a missing clone → exit 2 — never a stack trace', () => {
		const none = run();
		expect(none.status).toBe(2);
		expect(none.stdout).toBe('');
		const bogus = run('old', 'dsh-v9.9.9-nope', repo);
		expect(bogus.status).toBe(2);
		const missing = run('old', 'new', join(repo, 'no-such-clone'));
		expect(missing.status).toBe(2);
	});
});
