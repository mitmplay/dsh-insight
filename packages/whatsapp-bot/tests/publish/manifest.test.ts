import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');

// Task 2.1-T — the publish contract of the WhatsApp face, retargeted from telegram-bot's manifest
// (ADR-0093 D1/D2/D3/D5 + ADR-0098 D1/E1: the bridge is compiled into dist/, a DEV dependency).
describe('publish manifest (W2 2.1-T)', () => {
	const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));

  it('is public, versioned 0.14.0, with exactly baileys + qrcode-terminal (the 2.3 renderer) + marked + yaml as runtime deps and chat-bridge (workspace) as a DEV dep (ADR-0098 D1/D2/E1)', () => {
		expect(pkg).not.toHaveProperty('private');
  expect(pkg.version).toBe('0.14.0');
		expect(pkg.name).toBe('@deepseek-insight/whatsapp-bot');
		expect(pkg.type).toBe('module');
		// ADR-0125 D3 as amended (2026-12-16): the door compiles the bridge's diagram pipeline into its own dist (E1), so it
		// declares the renderer's two deps itself — the published tarball would otherwise die on import (install.test.ts class).
		expect(Object.keys(pkg.dependencies).sort()).toEqual(['baileys', 'marked', 'mermaid', 'playwright-core', 'qrcode-terminal', 'yaml']);
		expect(pkg.dependencies['playwright-core']).toBe('1.61.0');
		expect(pkg.dependencies.baileys).toMatch(/\^7\./);
		expect(pkg.devDependencies['@deepseek-insight/chat-bridge']).toBe('workspace:*');
	});

	it('bin is the shim, files is exactly dist + bin + README.md (no src), engines >= 22.19 (D3)', () => {
		expect(pkg.bin).toEqual({ 'dsi-whatsapp': 'bin/dsi-whatsapp.mjs' });
		expect(pkg.files).toEqual(['dist', 'bin', 'README.md']);
		expect(pkg.engines.node).toBe('>=22.19');
	});

	it('build bundles the bridge (E1) and every script runs the COMPILED entry', () => {
		expect(pkg.scripts.build).toBe('tsc -p tsconfig.build.json && node scripts/bundle-bridge.mjs');
		expect(pkg.scripts.start).toBe('node dist/index.js');
		expect(pkg.scripts.floor).toContain('node dist/floor-cli.js');
		expect(JSON.stringify(pkg.scripts)).not.toMatch(/\btsx\b/);
		expect(pkg.scripts.prepack).toBe('pnpm run build');
		expect(pkg.scripts.prepublishOnly).toBe('pnpm typecheck && pnpm test && pnpm lint:package');
		expect(pkg.scripts.test).toContain('pnpm run build');
	});

	it('R1 (risk register): baileys resolves from this package and exports the engine — installed on this platform', async () => {
		const baileys = await import('baileys');
		expect(typeof baileys.makeWASocket).toBe('function');
		expect(typeof baileys.useMultiFileAuthState).toBe('function');
		expect(typeof baileys.downloadMediaMessage).toBe('function');
	});

	it('pack gate: the tarball lists bin/ + dist/*.js + the six bridge modules + README.md, no src/*.ts, no scripts/, no tests/ or node_modules/', () => {
		const out = JSON.parse(
			execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
				cwd: PKG_DIR,
				encoding: 'utf8',
				env: { ...process.env, npm_config_cache: join(tmpdir(), 'whatsapp-bot-npm-cache') } // sandbox-safe cache
			})
		);
		const paths: string[] = (out[0]?.files ?? []).map((f: { path: string }) => f.path);
		expect(paths).toContain('bin/dsi-whatsapp.mjs');
		expect(paths).toContain('README.md');
		expect(paths).toContain('dist/index.js');
		expect(paths).toContain('dist/floor-cli.js');
		expect(paths.filter((p) => p.includes('chat-bridge')).sort()).toEqual(
			// 8 since ADR-0101 D7 (2026-12-06): turn-watcher rides in every face's dist (lockstep, shared bridge);
			// 9 since ADR-0110 D4 (2026-12-10): prompt-fallback — what a door does with a refused prompt;
			// 10 since ADR-0116 D2 (2026-12-12): dsi-token — shared bridge secret reader + YAML-AST bootstrap
			// 11 since ADR-0117 D4 (2026-12-13): browser-launch — shared desktop vs VM browser launch policy & /pair URL
			// 14 since ADR-0125 D1 (2026-12-16): the diagram pipeline — mermaid-sources, mermaid-image, diagram-pictures
			// 15 since ADR-0126 D1 (2026-12-16): voice-note — the heard voice note, shared by both doors (lockstep, shared bridge)
			// 17 since ADR-0133 (2026-12-19): notebook — the context notebook, shared by both doors (lockstep, shared bridge)
			// 16 since ADR-0132 D2 (2026-12-18): refusal-line — the bubble's cause sentence, shared by both doors (lockstep, shared bridge)
			// 18 since ADR-0133 Amendment 1 (2026-12-19): cadence — the bot-owned beat's pure model, shared bridge (lockstep)
			// 20 since ADR-0136 D2 / ADR-0138 D1 (2026-12-22): home (the floor's ~/.dsi resolver, every state path) and face-door (the Face Picker) ride in every door's dist (shared bridge, lockstep)
			// 21 since ADR-0154 D1 (2026-12-29): crid — the line builder both doors share (lockstep)
			['bots-config', 'cadence', 'diagram-pictures', 'mermaid-image', 'mermaid-sources', 'notebook', 'browser-launch', 'chat-map', 'crid', 'dsi-client', 'dsi-token', 'floor-plan', 'prompt-fallback', 'refusal-line', 'slot', 'status-listener', 'turn-loop', 'turn-watcher', 'voice-note', 'face-door', 'home'].sort().map((m) => `dist/chat-bridge/src/${m}.js`)
		);
		const compiled = readdirSync(join(PKG_DIR, 'dist')).filter((f) => f.endsWith('.js'));
		for (const f of compiled) expect(paths, `pack list must contain dist/${f}`).toContain(`dist/${f}`);
		expect(paths.filter((p) => p.startsWith('src/') || p.startsWith('scripts/') || p.endsWith('.ts'))).toEqual([]);
		expect(paths.filter((p) => p.startsWith('tests/') || p.startsWith('node_modules/'))).toEqual([]);
	});

	it('release gate: the first ## heading of RELEASE.md equals package.json version (D5)', () => {
		const rel = readFileSync(join(PKG_DIR, 'RELEASE.md'), 'utf8');
		expect(rel.match(/^## (.+)$/m)?.[1]?.trim()).toBe(pkg.version);
	});
});
