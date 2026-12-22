import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '..');

// Task 1.1-T (ADR-0098 D1, amended by ADR-0102 D1/D5): chat-bridge is a PUBLISHED package with two
// spellings — `./*.ts` hands out the TypeScript SOURCE (the bots bundle it at build, ADR-0093 D4),
// `./*.js` hands out the COMPILED dist/ (the plain-Node launcher imports it — Node refuses to strip
// types under node_modules, ADR-0093 D8). The pack contract itself is pinned in tests/publish/.
describe('chat-bridge manifest (Named Door W1 1.1-T)', () => {
	const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));

	// ADR-0125 D3 (2026-12-16): the picture pipeline moved in, and its deps moved with it — marked (the pure
	// block finder), mermaid + playwright-core (the Chrome renderer). The gates below still pin the exact set.
  it('is @deepseek-insight/chat-bridge 0.11.0, PUBLIC, type module, with exactly marked + mermaid + playwright-core + yaml as runtime deps', () => {
		expect(pkg.name).toBe('@deepseek-insight/chat-bridge');
  expect(pkg.version).toBe('0.11.0');
		expect(pkg).not.toHaveProperty('private');
		expect(pkg.type).toBe('module');
		expect(Object.keys(pkg.dependencies).sort()).toEqual(['marked', 'mermaid', 'playwright-core', 'yaml']);
		expect(pkg.dependencies['playwright-core']).toBe('1.61.0'); // the same pin the root and the page use
		expect(pkg.dependencies['mermaid']).toMatch(/^\^11\.17\.0$/);
	});

	it('the exports map is exactly the two spellings: ./*.ts → src/, ./*.js → dist/', () => {
		expect(pkg.exports).toEqual({ './*.ts': './src/*.ts', './*.js': './dist/*.js' });
	});

	it('`./*.ts` resolves to a file under src/, `./*.js` to a file under dist/ — and both exist on disk (R6)', () => {
		const ts = import.meta.resolve('@deepseek-insight/chat-bridge/bots-config.ts');
		const js = import.meta.resolve('@deepseek-insight/chat-bridge/bots-config.js');
		expect(ts).toMatch(/\/packages\/chat-bridge\/src\/bots-config\.ts$/);
		expect(js).toMatch(/\/packages\/chat-bridge\/dist\/bots-config\.js$/);
		// the URL alone is not the proof: assert the compiled file the launcher will load is there
		expect(existsSync(fileURLToPath(ts))).toBe(true);
		expect(existsSync(fileURLToPath(js))).toBe(true);
	});

	it('files is exactly dist + src + README.md + RELEASE.md (D5: both spellings ship, docs ride along)', () => {
		expect(pkg.files).toEqual(['dist', 'src', 'README.md', 'RELEASE.md']);
	});

	it('build / test / typecheck stay; the publish ritual lives in package.json: prepack builds, prepublishOnly = typecheck → test → publint', () => {
		expect(pkg.scripts.build).toBe('tsc -p tsconfig.build.json');
		expect(pkg.scripts.test).toContain('vitest run');
		expect(pkg.scripts.typecheck).toContain('tsc --noEmit');
		expect(pkg.scripts.prepack).toBe('pnpm run build');
		expect(pkg.scripts.prepublishOnly).toBe('pnpm typecheck && pnpm test && pnpm lint:package');
		expect(pkg.scripts['lint:package']).toBe('publint');
		expect(pkg.devDependencies.publint).toMatch(/^\^?\d/);
	});

	it('no Telegram client, no bot package, no tsx anywhere in the manifest (ADR-0093 D1 — the bridge is face-neutral)', () => {
		const text = JSON.stringify(pkg);
		for (const banned of ['@deepseek-insight/telegram-bot', 'grammy', 'tsx', 'whatsapp']) {
			expect(text, banned).not.toContain(banned);
		}
	});
});
