import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');

// Task 1.1-T (ADR-0093 D1/D2/D3/D5): the publish contract is machine-checked —
// the tarball IS the source tree (Node >= 22.19 strips types), the bin is the shim,
// and nothing under tests/ or node_modules/ rides along.
describe('publish manifest (W1 1.1-T)', () => {
	const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));

	it('is public, versioned 0.1.0, with exactly grammy + yaml as runtime deps (D1/D5)', () => {
		expect(pkg).not.toHaveProperty('private');
		expect(pkg.version).toBe('0.1.0');
		expect(pkg.type).toBe('module');
		expect(Object.keys(pkg.dependencies).sort()).toEqual(['grammy', 'yaml']);
	});

	it('bin is the shim, files is exactly src + bin + README.md, engines >= 22.19 (D2/D3)', () => {
		expect(pkg.bin).toEqual({ 'dsi-telegram': 'bin/dsi-telegram.mjs' });
		expect(pkg.files).toEqual(['src', 'bin', 'README.md']);
		expect(pkg.engines.node).toBe('>=22.19');
	});

	it('tsx is gone from every dependency block and every script (D2)', () => {
		expect(JSON.stringify(pkg.dependencies)).not.toMatch(/\btsx\b/);
		expect(JSON.stringify(pkg.devDependencies)).not.toMatch(/\btsx\b/);
		expect(JSON.stringify(pkg.scripts)).not.toMatch(/\btsx\b/);
		expect(pkg.scripts.start).toBe('node src/index.ts');
		expect(pkg.scripts.floor).toBe('node src/floor-cli.ts');
	});

	it('pack gate: the dry-run tarball lists bin/ + every src/*.ts + README.md and nothing from tests/ or node_modules/', () => {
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
		const sources = readdirSync(join(PKG_DIR, 'src')).filter((f) => f.endsWith('.ts'));
		expect(sources.length).toBeGreaterThanOrEqual(8);
		for (const f of sources) expect(paths, `pack list must contain src/${f}`).toContain(`src/${f}`);
		const stowaways = paths.filter((p) => p.startsWith('tests/') || p.startsWith('node_modules/'));
		expect(stowaways).toEqual([]);
		expect(paths.filter((p) => p.startsWith('bin/') || p.startsWith('dist/'))).toEqual(['bin/dsi-telegram.mjs']);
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
