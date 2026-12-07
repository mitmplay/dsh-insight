import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');

// Named Door W1 1.1-T / 1.2-T (ADR-0102 D5): the publish contract is machine-checked, modelled on
// packages/telegram-bot/tests/publish/manifest.test.ts. dist/ is fresh from `pnpm test`'s build, so the
// pack runs with --ignore-scripts (no second prepack build).
describe('chat-bridge publish manifest (Named Door W1 1.1-T + 1.2-T)', () => {
	const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));

	const pack = () =>
		JSON.parse(
			execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
				cwd: PKG_DIR,
				encoding: 'utf8',
				// sandbox-safe npm cache: never touch the operator's ~/.npm
				env: { ...process.env, npm_config_cache: join(tmpdir(), 'chat-bridge-npm-cache') }
			})
		)[0];

	it('pack gate: the tarball lists every dist/*.js and src/*.ts, package.json, README.md, RELEASE.md — nothing from tests/ or node_modules/', () => {
		const paths: string[] = (pack().files ?? []).map((f: { path: string }) => f.path);
		expect(paths).toContain('package.json');
		const compiled = readdirSync(join(PKG_DIR, 'dist')).filter((f) => f.endsWith('.js'));
		expect(compiled.length).toBeGreaterThanOrEqual(8); // bots-config, chat-map, dsi-client, floor-plan, slot, status-listener, turn-loop, turn-watcher
		for (const f of compiled) expect(paths, `pack list must contain dist/${f}`).toContain(`dist/${f}`);
		const source = readdirSync(join(PKG_DIR, 'src')).filter((f) => f.endsWith('.ts'));
		for (const f of source) expect(paths, `pack list must contain src/${f}`).toContain(`src/${f}`);
		expect(paths).toContain('README.md');
		expect(paths).toContain('RELEASE.md');
		const stowaways = paths.filter((p) => p.startsWith('tests/') || p.startsWith('node_modules/'));
		expect(stowaways).toEqual([]);
	});

	it('the tarball carries no Telegram client and no bot package (ADR-0093 D1)', () => {
		const text = JSON.stringify(pkg);
		expect(text).not.toContain('grammy');
		expect(text).not.toContain('@deepseek-insight/telegram-bot');
	});

	it('publint gate: the package-local publint exits 0 with no error line', () => {
		const stdout = execFileSync(join(PKG_DIR, 'node_modules', '.bin', 'publint'), [], { cwd: PKG_DIR, encoding: 'utf8' });
		expect(stdout).not.toMatch(/^\s*error\b/im);
	});

	// Task 1.2-T (ADR-0102 D5, the bot's convention 20526a95): RELEASE.md's first ## heading is the
	// manifest version — the container-base constant-drift lesson, as a test.
	it('release gate: the first ## heading of RELEASE.md equals package.json version (D5)', () => {
		const rel = readFileSync(join(PKG_DIR, 'RELEASE.md'), 'utf8');
		const first = rel.match(/^## (.+)$/m)?.[1]?.trim();
		expect(first).toBe(pkg.version);
	});
});