import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');

// Task 1.1-T (ADR-0093 D1/D2/D3/D5, amended by 0.1.1): the publish contract is machine-checked —
// the tarball ships COMPILED dist/ (Node refuses to strip types under node_modules), the bin is the
// shim, package.json owns the publish ritual, and nothing under tests/ or node_modules/ rides along.
describe('publish manifest (W1 1.1-T)', () => {
	const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));

	it('is public, versioned 0.2.0, with exactly grammy + marked + yaml as runtime deps (D1/D5 + marked (ADR-0097 D1))', () => {
		expect(pkg).not.toHaveProperty('private');
		expect(pkg.version).toBe('0.2.0');
		expect(pkg.type).toBe('module');
		expect(Object.keys(pkg.dependencies).sort()).toEqual(['grammy', 'marked', 'yaml']);
	});

	it('bin is the shim, files is exactly dist + bin + README.md (no src), engines >= 22.19 (D2 amended/D3)', () => {
		expect(pkg.bin).toEqual({ 'dsi-telegram': 'bin/dsi-telegram.mjs' });
		expect(pkg.files).toEqual(['dist', 'bin', 'README.md']);
		expect(pkg.engines.node).toBe('>=22.19');
	});

	it('tsx is gone from every dependency block and every script (D2)', () => {
		expect(JSON.stringify(pkg.dependencies)).not.toMatch(/\btsx\b/);
		expect(JSON.stringify(pkg.devDependencies)).not.toMatch(/\btsx\b/);
		expect(JSON.stringify(pkg.scripts)).not.toMatch(/\btsx\b/);
		// both spellings run the COMPILED floor-cli; the checkout spelling builds it first
		expect(pkg.scripts.build).toBe('tsc -p tsconfig.build.json');
		expect(pkg.scripts.start).toBe('node dist/index.js');
		expect(pkg.scripts.floor).toContain('node dist/floor-cli.js');
	});

	// 0.1.1 — package.json carries the publish ritual itself, so no release can forget the build.
	it('publish ritual lives in package.json: prepack builds, prepublishOnly = typecheck → test → publint (0.1.1 D2)', () => {
		expect(pkg.scripts.prepack).toBe('pnpm run build');
		expect(pkg.scripts.prepublishOnly).toBe('pnpm typecheck && pnpm test && pnpm lint:package');
		expect(pkg.scripts.test).toContain('pnpm run build');
	});

	it('pack gate: the dry-run tarball lists bin/ + every dist/*.js + README.md, no src/*.ts, nothing from tests/ or node_modules/', () => {
		const out = JSON.parse(
			execFileSync('npm', ['pack', '--dry-run', '--json'], {
				cwd: PKG_DIR,
				encoding: 'utf8',
				// sandbox-safe npm cache: never touch the operator's ~/.npm
				env: { ...process.env, npm_config_cache: join(tmpdir(), 'telegram-bot-npm-cache') }
			})
		);
		const paths: string[] = (out[0]?.files ?? []).map((f: { path: string }) => f.path);
		expect(paths).toContain('bin/dsi-telegram.mjs');
		expect(paths).toContain('README.md');
		expect(paths).toContain('package.json');
		const compiled = readdirSync(join(PKG_DIR, 'dist')).filter((f) => f.endsWith('.js'));
		expect(compiled.length).toBeGreaterThanOrEqual(10);
		for (const f of compiled) expect(paths, `pack list must contain dist/${f}`).toContain(`dist/${f}`);
		// 0.2.0 (ADR-0097): the translator and the seam ride along
		for (const f of ['dist/markdown-telegram.js', 'dist/telegram-out.js']) expect(compiled, `${f} must be compiled`).toContain(f.replace('dist/', ''));
		expect(paths.filter((p) => p.startsWith('src/'))).toEqual([]); // the source tree stays out of the tarball
		const stowaways = paths.filter((p) => p.startsWith('tests/') || p.startsWith('node_modules/'));
		expect(stowaways).toEqual([]);
		expect(paths.filter((p) => p.startsWith('bin/'))).toEqual(['bin/dsi-telegram.mjs']);
	});

	it('publint gate: the package-local publint exits 0 with no error line', () => {
		const stdout = execFileSync(join(PKG_DIR, 'node_modules', '.bin', 'publint'), [], { cwd: PKG_DIR, encoding: 'utf8' });
		expect(stdout).not.toMatch(/^\s*error\b/im);
	});

	// Task 2.1-T (ADR-0093 D5): RELEASE.md's first ## heading is the manifest version —
	// the container-base 0.3.3 constant-drift lesson, as a test.
	it('release gate: the first ## heading of RELEASE.md equals package.json version (D5)', () => {
		const rel = readFileSync(join(PKG_DIR, 'RELEASE.md'), 'utf8');
		const first = rel.match(/^## (.+)$/m)?.[1]?.trim();
		expect(first).toBe(pkg.version);
	});
});
