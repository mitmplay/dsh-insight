import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The Brain Slot guard (ADR-0134 D1-D5). Three pins that keep the default floor
 * from splitting again: no code path may still name the old brain port, the CDP
 * band stays where it is, and the unit-test band stays where it is.
 */
const root = join(import.meta.dirname, '..', '..');

function walk(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) walk(full, out);
		else out.push(full);
	}
	return out;
}

describe('The Brain Slot guard (ADR-0134)', () => {
	it('(a) no 9515 survives in bin/, plugins/, src/, scripts/ — the old default is gone from every code path', () => {
		const hits: string[] = [];
		for (const dir of ['bin', 'plugins', 'src', 'scripts']) {
			for (const file of walk(join(root, dir))) {
				if (/\b9515\b/.test(readFileSync(file, 'utf8'))) hits.push(file.slice(root.length + 1));
			}
		}
		expect(hits).toEqual([]);
	});

	it('(b) the CDP band 9400..9499 is untouched (D5)', () => {
		const src = readFileSync(join(root, 'src/lib/server/browser/birth-chassis.ts'), 'utf8');
		expect(src).toContain('for (let p = 9400; p < 9500; p++)');
	});

	it('(c) the unit-test band 19515 is untouched (D4)', () => {
		const src = readFileSync(join(root, 'tests/unit/browser-mcp-inprocess.test.ts'), 'utf8');
		expect(src).toContain("process.env.GLASS_PORT = '19515';");
	});
});
