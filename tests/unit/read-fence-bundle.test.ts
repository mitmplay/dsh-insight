// The One-Line Blacklist (ADR-0128) 1.3-T — the bundle: the patch is the sanctioned swap
// (disable the base row by id with its name as guard + insert the fence row); the row's
// config is exactly { enforce: true, deny: ['/etc/passwd'] }; the README table spells every
// key's default the same way and says what the fence does and does not cover; package.json's
// peers are exactly what index.js imports; no module imports @deepseek-ai except the binding.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { CONFIG_KEYS } from '../../template/dsh-fs-read-guard/src/roots.js';

const bundle = join(import.meta.dirname, '..', '..', 'template', 'dsh-fs-read-guard');
const read = (rel: string) => readFileSync(join(bundle, rel), 'utf-8');
const pkg = JSON.parse(read('package.json')) as Record<string, any>;
const patch = parse(read('cordis.patch.yml')) as Record<string, any>[];
const readme = read('README.md');

type PatchEntry = { id?: string; insert?: Record<string, any>[]; name?: string; disabled?: boolean; config?: Record<string, any> };
const row = (patch[1] as PatchEntry).insert![0]!;
const config = row.config! as Record<string, unknown>;
const tableRow = (key: string) => readme.split('\n').find((line) => line.startsWith(`| \`${key}\` |`));

describe('cordis.patch.yml — the sanctioned swap', () => {
	it('is exactly two entries: the base row disabled by id with its name as the guard, and one inserted fence row', () => {
		expect(patch).toHaveLength(2);
		const [disable, insert] = patch as PatchEntry[];
		expect(disable).toEqual({ id: 'fs-sandbox', name: '@deepseek-ai/dsh-fs-sandbox', disabled: true });
		expect(insert?.insert).toHaveLength(1);
		expect(row).toMatchObject({ id: 'fs-read-fence', name: pkg.name });
	});

	it('the row\'s keys are exactly [deny, enforce] — no roots, no workspaces, no tempRoots', () => {
		expect(Object.keys(config).sort()).toEqual([...CONFIG_KEYS, 'enforce'].sort());
		expect(Object.keys(config).sort()).toEqual(['deny', 'enforce']);
	});

	it('the base row is never renamed — a by-id patch that names another package is skipped by the loader (fails open)', () => {
		const disable = patch[0] as PatchEntry;
		expect(disable.name).not.toBe(pkg.name); // the guard must EQUAL the base row's name
		expect(disable.name).toBe('@deepseek-ai/dsh-fs-sandbox');
	});
});

describe('config ↔ README table', () => {
	it('defaults: enforce true, deny ["/etc/passwd"] — the one-line blacklist', () => {
		expect(config).toEqual({ enforce: true, deny: ['/etc/passwd'] });
	});

	it('every config key appears in the README table with its default spelled the same way', () => {
		for (const key of [...CONFIG_KEYS, 'enforce', 'dedupeWindowMs', 'logFile']) {
			expect(tableRow(key), key).toBeDefined();
		}
		expect(tableRow('enforce')).toContain('`true`');
		for (const entry of config.deny as string[]) expect(tableRow('deny')).toContain(`\`${entry}\``);
		expect(tableRow('dedupeWindowMs')).toContain('`60000`');
		expect(tableRow('logFile')).toContain('read-fence.jsonl');
	});

	it('the retired keys are in neither the config nor the table', () => {
		for (const key of ['roots', 'workspaces', 'tempRoots']) {
			expect(config).not.toHaveProperty(key);
			expect(tableRow(key), key).toBeUndefined();
		}
	});

	it('the README says what the fence covers: one list, everything else passes, the give-up is named, bash/grep/glob are uncovered', () => {
		expect(readme).toContain('is this path on the deny list?');
		expect(readme).toContain('**Everything else passes untouched**');
		expect(readme).toContain('~/.dsi/settings.yaml');
		expect(readme).toMatch(/\| `bash` and every shell tool \| \*\*no\*\*/);
		expect(readme).toMatch(/\| `grep` \/ `glob`[^\n]*\| \*\*no\*\*/);
		expect(readme).toContain('### The accepted give-up');
	});

	it('the "When the bundle entry will not stay mounted" section stays, with the new keys', () => {
		const section = readme.slice(readme.indexOf('## When the bundle entry will not stay mounted'), readme.indexOf('## Verify it is mounted'));
		expect(section).toContain('~/.dsh/profiles/web/cordis.patch.yml');
		expect(section).toContain("deny: ['/etc/passwd']");
		expect(section).not.toContain('roots:');
	});

	it('every deny entry is absolute or ~/-prefixed and no glob', () => {
		for (const entry of config.deny as string[]) {
			expect(entry === '~' || entry.startsWith('~/') || entry.startsWith('/')).toBe(true);
			expect(entry).not.toMatch(/[*?\[\]{}]/);
		}
	});
});

describe('package.json ↔ index.js', () => {
	it('is the tool-dispatch shape: ESM, main/exports on src/index.js, dsh.bundle.patch, the shipped files', () => {
		expect(pkg).toMatchObject({
			name: '@local/dsh-fs-read-guard',
			type: 'module',
			main: 'src/index.js',
			private: true,
			exports: { '.': './src/index.js', './package.json': './package.json' },
			dsh: { bundle: { patch: './cordis.patch.yml' } },
		});
		expect([...pkg.files].sort()).toEqual(['README.md', 'cordis.patch.yml', 'package.json', 'src']);
	});

	it('declares exactly the @deepseek-ai packages index.js imports — the backend and the error, nothing else — with ranges the 0.3 runtime satisfies', () => {
		const imported = [...read('src/index.js').matchAll(/from '(@deepseek-ai\/[^']+)'/g)].map((m) => m[1]).sort();
		expect(imported).toEqual(['@deepseek-ai/dsh-fs', '@deepseek-ai/dsh-fs-sandbox']);
		expect(Object.keys(pkg.peerDependencies).sort()).toEqual(imported);
		for (const range of Object.values<string>(pkg.peerDependencies)) expect(range).toMatch(/^>=0\.3\.0/);
	});
});

describe('module bleed — only index.js touches @deepseek-ai', () => {
	it('fence.js, roots.js and refusal.js import nothing but node:* and their siblings', () => {
		for (const file of ['src/fence.js', 'src/roots.js', 'src/refusal.js']) {
			const specifiers = [...read(file).matchAll(/from '([^']+)'/g)].map((m) => m[1]);
			expect(specifiers.filter((s) => !s.startsWith('node:') && !s.startsWith('./')), file).toEqual([]);
		}
		expect(read('src/fence.js')).toContain("from './roots.js'");
		expect(read('src/fence.js')).toContain("from './refusal.js'");
		expect(read('src/index.js')).toContain("from './fence.js'");
	});
});