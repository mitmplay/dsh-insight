import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'));

// Named Door W1 1.3-T (ADR-0102 D1, ADR-0093 D1): the root depends on the PUBLISHED bridge so the
// launcher's --tg door can import parseBots from dist/; root `test` builds the bridge first because the
// door's tests exercise dist/ (the thing the launcher loads), never an alias to src/ (R4).
describe('root manifest — the bridge dependency (Named Door W1 1.3-T)', () => {
	it('dependencies has @deepseek-insight/chat-bridge as workspace:^', () => {
		expect(pkg.dependencies['@deepseek-insight/chat-bridge']).toBe('workspace:^');
	});

	it('scripts.test starts with the bridge build, then vitest', () => {
		expect(pkg.scripts.test.startsWith('pnpm --dir packages/chat-bridge run build && ')).toBe(true);
		expect(pkg.scripts.test.endsWith('vitest run')).toBe(true);
	});

	it('files does not ship the workspace (no packages/), and bin/ still ships', () => {
		expect(pkg.files).toContain('bin');
		expect(pkg.files.some((f: string) => f.startsWith('packages'))).toBe(false);
	});

	it('no Telegram client and no bot package in the root import graph (BC-5 / ADR-0093 D1)', () => {
		expect(pkg.dependencies).not.toHaveProperty('grammy');
		expect(pkg.dependencies).not.toHaveProperty('@deepseek-insight/telegram-bot');
		expect(pkg.devDependencies).not.toHaveProperty('grammy');
		expect(pkg.devDependencies).not.toHaveProperty('@deepseek-insight/telegram-bot');
	});
});