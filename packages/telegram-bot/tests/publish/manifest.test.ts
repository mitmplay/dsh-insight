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

	// E1: the bridge is COMPILED INTO dist/ (scripts/bundle-bridge.mjs), so it is a build-time (dev) dependency;
	// as a runtime dep the tarball would demand a private, never-published package and `npm install` would fail.
  it('is public, versioned 0.15.0, with grammy + marked + mermaid + playwright-core + yaml as runtime deps and chat-bridge (workspace) as a DEV dep (D1/D5 + marked (ADR-0097 D1) + ADR-0098 D1/E1 + ADR-0103 D6)', () => {
		expect(pkg).not.toHaveProperty('private');
  expect(pkg.version).toBe('0.15.0');
		expect(pkg.type).toBe('module');
		expect(Object.keys(pkg.dependencies).sort()).toEqual(['grammy', 'marked', 'mermaid', 'playwright-core', 'yaml']);
		// ADR-0103 D6: the picture maker's deps — the same playwright-core the page uses; no browser download is ever attempted.
		expect(pkg.dependencies['playwright-core']).toBe('1.61.0');
		expect(pkg.dependencies['mermaid']).toBe('^11.17.0');
		expect(pkg.devDependencies['@deepseek-insight/chat-bridge']).toBe('workspace:*');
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
		expect(pkg.scripts.build).toBe('tsc -p tsconfig.build.json && node scripts/bundle-bridge.mjs');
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
			execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], { // dist/ is fresh from `pnpm test`'s build; no second prepack build (see install.test.ts)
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
		// 7 since ADR-0098 D1: dsi-client, chat-map, slot and status-listener moved to chat-bridge
		expect(compiled.length).toBeGreaterThanOrEqual(7);
		for (const f of compiled) expect(paths, `pack list must contain dist/${f}`).toContain(`dist/${f}`);
		// 0.2.0 (ADR-0097): the translator and the seam ride along
		for (const f of ['dist/markdown-telegram.js', 'dist/telegram-out.js']) expect(compiled, `${f} must be compiled`).toContain(f.replace('dist/', ''));
		// 0.4.0 (ADR-0103 D6): the picture maker rides along, and the README names the Chrome requirement + override
		// ADR-0125 D1 (2026-12-16): it rides along from the bridge's directory, no longer as this package's own module
		expect(compiled).not.toContain('mermaid-image.js');
		expect(readdirSync(join(PKG_DIR, 'dist', 'chat-bridge', 'src'))).toContain('mermaid-image.js');
		expect(readFileSync(join(PKG_DIR, 'README.md'), 'utf8')).toContain('TELEGRAM_MERMAID_CHROME_PATH');
		expect(paths.filter((p) => p.startsWith('src/'))).toEqual([]); // the source tree stays out of the tarball
		// E1: the bridge is stowed INSIDE dist/ — exactly the six compiled modules, never a src/*.ts nor scripts/
		expect(paths.filter((p) => p.includes('chat-bridge')).sort()).toEqual(
			// 10 since ADR-0116 D2 (2026-12-12): dsi-token rides along;
			// 11 since ADR-0117 D4 (2026-12-13): browser-launch rides in every face's dist (shared bridge)
			// 14 since ADR-0125 D1 (2026-12-16): the diagram pipeline rides in every door's dist (mermaid-sources, mermaid-image, diagram-pictures)
			// 15 since ADR-0126 D1 (2026-12-16): voice-note rides in every door's dist (the heard voice note, shared bridge)
			// 16 since ADR-0132 D2 (2026-12-18): refusal-line — the bubble's cause sentence, shared bridge (lockstep)
			// 18 since ADR-0133 Amendment 1 (2026-12-19): cadence — the bot-owned beat's pure model, shared bridge (lockstep)
			// 20 since ADR-0136 D2 / ADR-0138 D1 (2026-12-22): home (the floor's ~/.dsi resolver, every state path) and face-door (the Face Picker) ride in every door's dist (shared bridge, lockstep)
			// 21 since ADR-0154 D1 (2026-12-29): crid — the line builder both doors share (lockstep)
			['bots-config', 'browser-launch', 'cadence', 'chat-map', 'crid', 'diagram-pictures', 'dsi-client', 'dsi-token', 'face-door', 'floor-plan', 'home', 'mermaid-image', 'mermaid-sources', 'notebook', 'prompt-fallback', 'refusal-line', 'slot', 'status-listener', 'turn-loop', 'turn-watcher', 'voice-note'].map((m) => `dist/chat-bridge/src/${m}.js`)
		);
		expect(paths.filter((p) => p.startsWith('scripts/') || p.endsWith('.ts'))).toEqual([]);
		const stowaways = paths.filter((p) => p.startsWith('tests/') || p.startsWith('node_modules/'));
		expect(stowaways).toEqual([]);
		expect(paths.filter((p) => p.startsWith('bin/'))).toEqual(['bin/dsi-telegram.mjs']);
	});

	it('ADR-0103: the installed package resolves the picture maker with both runtime deps present', () => {
		const deps = Object.keys(pkg.dependencies);
		expect(deps).toEqual(expect.arrayContaining(['mermaid', 'playwright-core']));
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
