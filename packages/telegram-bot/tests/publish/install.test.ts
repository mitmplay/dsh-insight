import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');
const NPM_ENV = { ...process.env, npm_config_cache: join(tmpdir(), 'telegram-bot-npm-cache'), npm_config_update_notifier: 'false' };

// E1 (ADR-0098 D1 amendment, task 1.7-T): the tarball must run OUTSIDE the workspace. The previous
// version unpacked under the package's own node_modules/, where the pnpm workspace symlink made
// `@deepseek-insight/chat-bridge` resolve — so it passed while an npm consumer got ERR_MODULE_NOT_FOUND.
// Now: a mkdtemp dir far from the checkout, the tarball pnpm pack writes, a real consumer install
// (a fresh project that installs the tarball as a DEPENDENCY — the `npm i -g` shape of RELEASE 0.1.0),
// and the import from under that node_modules/, the exact path class of the 0.1.1 type-stripping bug.
describe('installed tarball runs outside the checkout (E1 — self-contained dist/)', () => {
	const ROOT = mkdtempSync(join(tmpdir(), 'telegram-bot-install-'));
	const APP = join(ROOT, 'app'); // the consumer's project
	const INSTALLED = join(APP, 'node_modules', '@deepseek-insight', 'telegram-bot');
	const installTimeout = 180_000;

	beforeAll(() => {
		expect(ROOT.startsWith(PKG_DIR)).toBe(false); // the whole point: not inside the checkout
		// pnpm pack, not npm pack: pnpm is the workspace tool and rewrites `workspace:*` → the bridge's version
		// in the tarball's package.json (npm leaves the raw protocol, which `npm install` rejects with
		// EUNSUPPORTEDPROTOCOL). --config.ignore-scripts: `pnpm test` built dist/ a moment ago; no second build.
		execFileSync('pnpm', ['pack', '--config.ignore-scripts=true', '--pack-destination', ROOT], { cwd: PKG_DIR, encoding: 'utf8', env: NPM_ENV });
		const tarball = join(ROOT, readdirSync(ROOT).find((n) => n.endsWith('.tgz')) as string);
		mkdirSync(APP, { recursive: true });
		writeFileSync(join(APP, 'package.json'), JSON.stringify({ name: 'consumer', private: true }));
		execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], { cwd: APP, encoding: 'utf8', env: NPM_ENV, timeout: 150_000 });
	}, installTimeout);
	afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

	it('the installed package has dist/ and no src/ or scripts/', () => {
		const entries = readdirSync(INSTALLED);
		expect(entries).toContain('dist');
		expect(entries).not.toContain('src');
		expect(entries).not.toContain('scripts');
	});

	it('the bridge rides inside dist/ and is NOT an installed package', () => {
		const bridge = readdirSync(join(INSTALLED, 'dist', 'chat-bridge', 'src')).sort();
		expect(bridge).toEqual(// 14 since ADR-0125 D1 (2026-12-16): the diagram pipeline rides in every door's dist
		// 15 since ADR-0126 D1 (2026-12-16): voice-note rides in every door's dist
		// 16 since ADR-0132 D2 (2026-12-18): refusal-line — the bubble's cause sentence, shared by both doors
		// 20 since ADR-0136 D2 / ADR-0138 D1 (2026-12-22): home (the floor's ~/.dsi resolver, every state path) and face-door (the Face Picker) ride in every door's dist (shared bridge, lockstep)
		// 21 since ADR-0154 D1 (2026-12-29): crid — the line builder both doors share (lockstep)
		['bots-config.js', 'browser-launch.js', 'cadence.js', 'chat-map.js', 'crid.js', 'diagram-pictures.js', 'dsi-client.js', 'dsi-token.js', 'face-door.js', 'floor-plan.js', 'home.js', 'mermaid-image.js', 'mermaid-sources.js', 'notebook.js', 'prompt-fallback.js', 'refusal-line.js', 'slot.js', 'status-listener.js', 'turn-loop.js', 'turn-watcher.js', 'voice-note.js']);
		const pkg = JSON.parse(readFileSync(join(INSTALLED, 'package.json'), 'utf8'));
		expect(pkg.dependencies).not.toHaveProperty('@deepseek-insight/chat-bridge');
		expect(existsSync(join(APP, 'node_modules', '@deepseek-insight', 'chat-bridge'))).toBe(false);
		expect(existsSync(join(INSTALLED, 'node_modules'))).toBe(false);
	});

	it('no dist file names the bridge as a package specifier (bundle-bridge rewrote them all)', () => {
		const js = readdirSync(join(INSTALLED, 'dist')).filter((f) => f.endsWith('.js'));
		for (const f of js) expect(readFileSync(join(INSTALLED, 'dist', f), 'utf8')).not.toContain('@deepseek-insight/chat-bridge');
	});

	it('import(dist/index.js) resolves under a node_modules path — no ERR_MODULE_NOT_FOUND, no type-stripping error', () => {
		const r = spawnSync(process.execPath, ['-e', "import('@deepseek-insight/telegram-bot/dist/index.js').then(() => console.log('LOADED'))"], {
			cwd: APP,
			encoding: 'utf8',
			timeout: 30_000
		});
		const output = r.stdout + r.stderr;
		expect(output).not.toMatch(/ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING|ERR_PACKAGE_PATH_NOT_EXPORTED/);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain('LOADED');
	});

	// 0.1.1 regression kept: the bin npm links, run on plain node from an unrelated cwd
	it('the linked dsi-telegram bin → exit 0 and the slot table', () => {
		const r = spawnSync(process.execPath, [join(INSTALLED, 'bin', 'dsi-telegram.mjs'), 'status'], { cwd: tmpdir(), encoding: 'utf8', timeout: 30_000 });
		const output = r.stdout + r.stderr;
		expect(output).not.toMatch(/ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING|fatal:/);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^slot(?:\s+bot)?\s+running/m);
	});
});
