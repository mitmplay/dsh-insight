import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import slocMod from 'sloc';

// ADR-0095 D4 — the control matrix + the size line, pinned.
// (a) every `./X.js` edge between the browser/* modules is in the table of
//     ADR-0095 §6 (verbatim); (b) no file in the folder exceeds 500 raw-code
//     lines by the census method (the sloc analyzer's source key). The
//     PENDING allowlist lets the test stay green wave by wave while the class
//     is still being decomposed; it shrinks with every move and is empty when
//     the last wave lands. A module that does not exist yet is skipped.
const DIR = 'src/lib/server/browser';
// CJS interop, read defensively either way (same shape as the census script).
const sloc = (slocMod as unknown as { default?: typeof slocMod }).default ?? slocMod;

/** A row may import a column (ADR-0095 §6 control matrix). */
const ALLOWED: Record<string, string[]> = {
	'registry.ts': ['entry-state', 'birth-local', 'birth-chassis', 'tabs', 'viewport', 'page-verbs', 'brain-lifecycle'],
	'entry-state.ts': [],
	'viewport.ts': ['entry-state'],
	'page-verbs.ts': ['entry-state', 'viewport'],
	'tabs.ts': ['entry-state', 'viewport', 'page-verbs'],
	'birth-chassis.ts': ['entry-state', 'viewport', 'page-verbs'],
	'birth-local.ts': ['entry-state', 'birth-chassis', 'tabs', 'viewport', 'page-verbs', 'brain-lifecycle'],
	'brain-lifecycle.ts': ['entry-state', 'tabs', 'viewport', 'page-verbs']
};

const LIMIT = 500;
const PENDING = new Set<string>(); // empty since 1.8 - every module is under the line

function sources(): { name: string; text: string }[] {
	return readdirSync(DIR)
		.filter((name) => name.endsWith('.ts'))
		.sort()
		.map((name) => ({ name, text: readFileSync(join(DIR, name), 'utf8') }));
}

function importsOf(text: string): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(/from\s+'\.\/(?<mod>[\w-]+)\.js'/g)) out.push(m.groups?.mod ?? '');
	for (const m of text.matchAll(/import\(\s*'\.\/(?<mod>[\w-]+)\.js'\s*\)/g)) out.push(m.groups?.mod ?? '');
	return out;
}

it('the edge reader sees a static and a dynamic sibling import (self-proof)', () => {
	expect(importsOf("import { a } from './tabs.js';\nconst m = await import('./brain-lifecycle.js');\nimport { b } from '$lib/x.js';")).toEqual(['tabs', 'brain-lifecycle']);
});

describe('browser/* module direction (ADR-0095 §6 control matrix)', () => {
	for (const { name, text } of sources()) {
		if (!(name in ALLOWED)) continue;
		it(name + ' imports only its matrix row', () => {
			const row = ALLOWED[name] ?? [];
			const bad = importsOf(text).filter((mod) => mod in ALLOWED && !row.includes(mod));
			expect(bad, name + ' imports outside its ADR-0095 §6 row: ' + bad.join(', ')).toEqual([]);
		});
	}
});

describe('browser/* module size (ADR-0095 D4 — 500 raw-code lines)', () => {
	for (const { name, text } of sources()) {
		it(name + ' is at most ' + LIMIT + ' raw lines', () => {
			const raw: number = sloc(text, 'ts').source;
			if (PENDING.has(name)) {
				expect(raw).toBeGreaterThan(0); // still measured — the exemption only waives the line
				return;
			}
			expect(raw).toBeLessThanOrEqual(LIMIT);
		});
	}
});
