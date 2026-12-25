/**
 * glass-patch unit tests — ADR-0150 D4 (Task 1.3-T, cases a–e).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GLASS_ROW, addGlassRow } from '../../bin/lib/glass-patch.mjs';
import { parsePatchDocument } from '../../bin/lib/cordis-dialect.mjs';

const repo = join(import.meta.dirname, '..', '..');

function tmpFile(name: string, content?: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-glass-'));
	const file = join(dir, name);
	if (content !== undefined) writeFileSync(file, content);
	return file;
}
function parsed(file: string) {
	const doc = parsePatchDocument(readFileSync(file, 'utf-8'));
	expect(doc.errors).toEqual([]);
	return { doc, rows: /** @type {any[]} */ (doc.toJS()) };
}

describe('GLASS_ROW parity (a)', () => {
	it('deep-equals the preset\'s row — the SAME { __jsExpr } url the preset\'s own text produces', () => {
		const preset = parsePatchDocument(readFileSync(join(repo, 'plugins', 'dsh-app-dev-preset', 'cordis.patch.yml'), 'utf-8'));
		const entries = /** @type {any[]} */ (preset.toJS());
		const found = entries
			.flatMap((row: any) => (Array.isArray(row?.insert) ? row.insert : [row]))
			.find((row: { id?: string }) => row.id === 'preset-app-dev-glass-browser-mcp');
		expect(found).toBeDefined();
		expect(GLASS_ROW).toEqual(found);
	});
});

describe('addGlassRow (b–e)', () => {
	it('(b) a fresh file → { added: [preset-app-dev-glass-browser-mcp] }; the url text carries the tag', () => {
		const file = tmpFile('b');
		rmSync(file, { force: true });
		expect(addGlassRow(file)).toEqual({ added: ['preset-app-dev-glass-browser-mcp'], path: file });
		expect(readFileSync(file, 'utf-8')).toContain("url: !!js process.env.GLASS_BRAIN_URL ?? 'http://127.0.0.1:8115/sse'");
	});
	it('(c) a second call adds nothing and changes no byte', () => {
		const file = tmpFile('c');
		addGlassRow(file);
		const before = readFileSync(file, 'utf-8');
		expect(addGlassRow(file)).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
	});
	it('(d) operator-wins: a bare glass row already present → not re-added', () => {
		const file = tmpFile('d', '- id: preset-app-dev-glass-browser-mcp\n  disabled: true\n');
		const before = readFileSync(file, 'utf-8');
		expect(addGlassRow(file).added).toEqual([]);
		expect(readFileSync(file, 'utf-8')).toBe(before);
	});
	it('(e) the file parses with doc.errors empty after the write', () => {
		const file = tmpFile('e');
		addGlassRow(file);
		expect(parsed(file).doc.errors).toEqual([]);
		expect(parsed(file).rows).toHaveLength(1);
	});
});
