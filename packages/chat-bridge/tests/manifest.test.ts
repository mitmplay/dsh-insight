import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '..');

// Task 1.1-T (ADR-0098 D1, ADR-0093 D4): chat-bridge is a private workspace package whose
// exports map hands out its TypeScript SOURCE — the bots spawn src/index.ts on Node's own
// type stripping, so nothing is compiled for the checkout.
describe('chat-bridge manifest (W1 1.1-T)', () => {
	const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));

	it('is @deepseek-insight/chat-bridge 0.1.0, private, type module, with yaml as its only runtime dep', () => {
		expect(pkg.name).toBe('@deepseek-insight/chat-bridge');
		expect(pkg.version).toBe('0.1.0');
		expect(pkg.private).toBe(true);
		expect(pkg.type).toBe('module');
		expect(Object.keys(pkg.dependencies)).toEqual(['yaml']);
	});

	it('the exports map resolves ./slot.ts and ./dsi-client.ts to files under src/', () => {
		// `./*.ts` → `./src/*.ts`: the specifier names the module WITH its extension (the source is the export, ADR-0093 D4).
		expect(pkg.exports).toEqual({ './*.ts': './src/*.ts' });
		for (const sub of ['./slot.ts', './dsi-client.ts']) {
			const resolved = import.meta.resolve('@deepseek-insight/chat-bridge' + sub.slice(1));
			expect(resolved, sub).toMatch(/\/packages\/chat-bridge\/src\/[a-z-]+\.ts$/);
			expect(resolved.startsWith('file:')).toBe(true);
		}
	});

	it('test and typecheck scripts exist', () => {
		expect(pkg.scripts.test).toContain('vitest run');
		expect(pkg.scripts.typecheck).toContain('tsc --noEmit');
	});
});
