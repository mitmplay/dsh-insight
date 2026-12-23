import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Y from 'yaml';

/** ADR-0141 D6 (Task 2.5-T): the blueprint shelves mount the FLOOR's skills — the `!!js` rows read the DSI_HOME stamp. */
describe('bot-presets cordis.patch.yml — the shelves read process.env.DSI_HOME (ADR-0141 D6)', () => {
	const file = join(import.meta.dirname, '..', '..', 'template', 'bot-presets', 'cordis.patch.yml');
	const text = readFileSync(file, 'utf8');

	it('exactly three shelf expressions carry the DSI_HOME fallback (bot-ops, bot-coder, bot-std)', () => {
		const shelves = [...text.matchAll(/join\(process\.env\.DSI_HOME \?\? process\.getBuiltinModule\('node:os'\)\.homedir\(\), '\.dsi', 'skills', '(bot-[a-z]+)'\)/g)];
		expect(shelves.map((m) => m[1]).sort()).toEqual(['bot-coder', 'bot-ops', 'bot-std']);
	});

	it('the dsiHome expression carries the same fallback — one occurrence', () => {
		expect(text.match(/dsiHome: !!js process\.getBuiltinModule\('node:path'\)\.join\(process\.env\.DSI_HOME \?\? process\.getBuiltinModule\('node:os'\)\.homedir\(\), '\.dsi'\)/g)).toHaveLength(1);
	});

	it('no expression builds the shelves without the env fallback', () => {
		expect(text).not.toMatch(/join\(process\.getBuiltinModule\('node:os'\)\.homedir\(\), '\.dsi', 'skills'/);
		expect(text).not.toMatch(/dsiHome: !!js process\.getBuiltinModule\('node:path'\)\.join\(process\.getBuiltinModule\('node:os'\)/);
	});

	it('only process.env and node: builtins appear in the !!js rows (the :214 convention)', () => {
		const rows = [...text.matchAll(/^\s*(?:- )?(?:\w+: )?!!js (.+)$/gm)].map((m) => m[1]); // code rows only — the :57 comment is prose
		expect(rows).toHaveLength(8);
		for (const row of rows) {
			expect(row).not.toMatch(/\brequire\(|\bimport\(/);
			expect(row).toMatch(/^(\(|process\.)/);
		}
	});

	it('the file still parses with the yaml package (tags preserved as strings)', () => {
		const doc = Y.parse(text, { logLevel: 'silent', customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (v: string) => v }] }) as Record<string, unknown>;
		expect(doc).toBeTypeOf('object');
		const dumped = JSON.stringify(doc);
		expect(dumped.includes('process.env.DSI_HOME')).toBe(true);
	});
});
