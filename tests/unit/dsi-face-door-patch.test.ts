/**
 * dsi-face-door-patch unit tests — ADR-0129 The Desk Door (1.1-T).
 * The writer is importable (unlike bin/dsi.mjs), so these run the real
 * Document write on temp files: the js tag round-trips, the operator's
 * rows / comments / `insert:` block survive, parity with the shipped bundle row.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Y from 'yaml';

import { FACE_DOOR_ROW, FaceDoorPatchError, addFaceDoorRow, planFaceDoor } from '../../bin/lib/face-door-patch.mjs';
import { CORDIS_YAML_OPTIONS, isJsExpr, parsePatchDocument } from '../../bin/lib/cordis-dialect.mjs';

const { isMap, isSeq } = Y;
const repo = join(import.meta.dirname, '..', '..');

function tmpFile(name: string, content?: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-face-door-'));
	const file = join(dir, name);
	if (content !== undefined) writeFileSync(file, content);
	return file;
}

/** the patch read back in Include's dialect, as plain values (js-expr kept as { __jsExpr }) */
function rows(file: string) {
	const doc = parsePatchDocument(readFileSync(file, 'utf-8'));
	expect(doc.errors).toEqual([]);
	return /** @type {any[]} */ (doc.toJS());
}

/** every loader ENTRY Include would compose, whether born bare or via `- insert:` —
 *  the only honest count, since a bare `- id:` with no base entry composes to nothing */
function composedEntries(file: string): any[] {
	return rows(file).flatMap((row: { insert?: unknown }) => (Array.isArray(row?.insert) ? row.insert : [row]));
}

describe('planFaceDoor (AC-1, ADR-0129 D3)', () => {
	it('bare --sync does not write the row', () => {
		expect(planFaceDoor({ verb: 'sync', tg: false, wa: false })).toBe(false);
	});
	it('--sync --tg or --wa writes the row', () => {
		expect(planFaceDoor({ verb: 'sync', tg: true, wa: false })).toBe(true);
		expect(planFaceDoor({ verb: 'sync', tg: false, wa: true })).toBe(true);
		expect(planFaceDoor({ verb: 'sync', tg: true, wa: true })).toBe(true);
	});
	it('--blueprints writes the row unconditionally', () => {
		expect(planFaceDoor({ verb: 'blueprints', tg: false, wa: false })).toBe(true);
		expect(planFaceDoor({ verb: 'blueprints', tg: true, wa: true })).toBe(true);
	});
	it('an unknown verb fails loud instead of silently writing nothing', () => {
		expect(() => planFaceDoor({ verb: 'web', tg: true, wa: true })).toThrow(FaceDoorPatchError);
		expect(() => planFaceDoor({ verb: 'web', tg: true, wa: true })).toThrow(/unknown verb/);
	});
});

describe('addFaceDoorRow (AC-2 / AC-3 / AC-4 / AC-6)', () => {
	it('creates a missing file holding exactly the template row, tagged url included (AC-2)', () => {
		const file = tmpFile('cordis.patch.yml');
		rmSync(file, { force: true });
		const first = addFaceDoorRow(file);
		expect(first).toEqual({ added: ['mcp-server-dsi'], path: file });
		const text = readFileSync(file, 'utf-8');
		const parsed = rows(file);
		// the row rides inside ONE `- insert:` entry — the only shape that births an entry (RCA 2026-12-17)
		expect(parsed).toHaveLength(1);
		expect(Array.isArray(parsed[0].insert)).toBe(true);
		const entry = composedEntries(file).find((row) => row.id === 'mcp-server-dsi');
		expect(entry.name).toBe(FACE_DOOR_ROW.name);
		expect(isJsExpr(entry.config.url)).toBe(true);
		expect(text).toContain('- insert:');
		// the tag is spelled by the dialect on stringify — the text carries it, the module does not
		expect(text).toContain('url: !!js ');
		expect(text.endsWith('\n')).toBe(true);
	});

	it('is idempotent — a second call adds nothing and the bytes are unchanged (AC-2)', () => {
		const file = tmpFile('idem');
		addFaceDoorRow(file);
		const before = readFileSync(file, 'utf-8');
		const second = addFaceDoorRow(file);
		expect(second).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
		rmSync(join(file, '..'), { recursive: true, force: true });
	});

	it('the operator row wins: a pre-existing mcp-server-dsi with another url is untouched (AC-3)', () => {
		const file = tmpFile('operator', ['- id: mcp-server-dsi', "  name: '@deepseek-ai/dsh-mcp-manager/server'", '  config:', '    serverName: dsi', '    url: http://127.0.0.1:9999/api/mcp', ''].join('\n'));
		const before = readFileSync(file, 'utf-8');
		expect(addFaceDoorRow(file)).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
	});

	it('a disabled operator row still wins — disabled is a choice, not an absence', () => {
		const file = tmpFile('disabled', ['- id: mcp-server-dsi', '  disabled: true', ''].join('\n'));
		expect(addFaceDoorRow(file).added).toEqual([]);
	});

	it('other entries untouched: the insert block keeps its js cwd and its comment; the row is appended (AC-4)', () => {
		const fixture = [
			'- id: browser-browse',
			"  name: '@deepseek-ai/dsh-mcp-manager/server'",
			'  config: {}',
			'# the operator\'s browse bridge — cwd follows the desk',
			'- insert:',
			'  cwd: !!js process.cwd()',
			'  command: node',
			''].join('\n');
		const file = tmpFile('insert', fixture);
		const before = rows(file);
		expect(addFaceDoorRow(file).added).toEqual(['mcp-server-dsi']);
		const text = readFileSync(file, 'utf-8');
		const after = rows(file);
		expect(after).toHaveLength(3);
		expect(after.slice(0, 2)).toEqual(before); // other entries value-equal
		expect(isJsExpr(/** @type {any} */ (after[1]).cwd)).toBe(true);
		expect(/** @type {any} */ (after[1]).cwd.__jsExpr).toBe('process.cwd()');
		expect(Array.isArray(after[2].insert)).toBe(true); // appended as an insert entry, like the operator's own browse row
		expect(isJsExpr(after[2].insert[0].config.url)).toBe(true);
		expect(composedEntries(file).filter((row) => row.id === 'mcp-server-dsi')).toHaveLength(1);
		expect(text).toContain("# the operator's browse bridge — cwd follows the desk");
		expect(text).toContain('cwd: !!js process.cwd()');
		// the Document round-trip kept the operator's quoted name style
		expect(text).toContain("name: '@deepseek-ai/dsh-mcp-manager/server'");
	});

	it('an empty file and a comments-only file are an empty sequence — the row is written (AC-6)', () => {
		for (const content of ['', '# nothing here yet\n']) {
			const file = tmpFile('empty', content);
			expect(addFaceDoorRow(file).added).toEqual(['mcp-server-dsi']);
			expect(composedEntries(file).filter((row: { id?: string }) => row.id === 'mcp-server-dsi')).toHaveLength(1);
		}
	});

	it('RCA 2026-12-17 — the operator already carries the row inside their own `- insert:` list: it wins, nothing is written', () => {
		const file = tmpFile('operator-insert', ['- insert:', '    - id: mcp-server-dsi', "      name: '@deepseek-ai/dsh-mcp-manager/server'", '      config:', '        serverName: dsi', '        url: http://127.0.0.1:9999/api/mcp', ''].join('\n'));
		const before = readFileSync(file, 'utf-8');
		expect(addFaceDoorRow(file)).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
	});

	it('RCA 2026-12-17 — the written shape is what Include composes: `- insert:` holding the row, never a bare orphan `- id:`', () => {
		const file = tmpFile('shape');
		rmSync(file, { force: true });
		addFaceDoorRow(file);
		const text = readFileSync(file, 'utf-8');
		expect(text.startsWith('- insert:')).toBe(true);
		expect(text).not.toMatch(/^- id: mcp-server-dsi/m); // a bare id with no base entry is dropped by applyPatches
	});

	it('a scalar item is not a patch array → FaceDoorPatchError naming the file (AC-6)', () => {
		const file = tmpFile('scalar', '- foo\n');
		expect(() => addFaceDoorRow(file)).toThrow(FaceDoorPatchError);
		expect(() => addFaceDoorRow(file)).toThrow(new RegExp(`is not a Cordis patch array`));
	});

	it('an unparsable file → FaceDoorPatchError naming the file', () => {
		const file = tmpFile('broken', '- id: [unclosed\n');
		expect(() => addFaceDoorRow(file)).toThrow(FaceDoorPatchError);
		expect(() => addFaceDoorRow(file)).toThrow(/cannot parse .*broken/);
	});
});

describe('parity with the shipped bundle row (AC-5)', () => {
	it('FACE_DOOR_ROW equals the template row in id, name and every config key but url; the url source is equal', () => {
		// a patch file is a list of loader entries; the bundle ships one `- insert: [...]`
		// entry (same lookup as template-pack-gate.test.ts rowsOf)
		const template = Y.parse(readFileSync(join(repo, 'template', 'bot-presets', 'cordis.patch.yml'), 'utf-8'), CORDIS_YAML_OPTIONS) as { insert?: any[] }[];
		const shipped = (template[0]?.insert ?? []).find((row) => row.id === 'mcp-server-dsi');
		expect(shipped).toBeDefined();
		expect(FACE_DOOR_ROW.id).toBe(shipped.id);
		expect(FACE_DOOR_ROW.name).toBe(shipped.name);
		const { url: shippedUrl, ...shippedConfig } = shipped.config;
		const { url: constantUrl, ...constantConfig } = FACE_DOOR_ROW.config;
		expect(constantConfig).toEqual(shippedConfig);
		expect(isJsExpr(shippedUrl)).toBe(true);
		expect(isJsExpr(constantUrl)).toBe(true);
		expect(constantUrl.__jsExpr).toBe(shippedUrl.__jsExpr);
		expect(Object.keys(shippedConfig).sort()).toEqual(Object.keys(constantConfig).sort());
	});

	it('the module spells no js tag itself — the dialect is the only speller (D11)', () => {
		const src = readFileSync(join(repo, 'bin', 'lib', 'face-door-patch.mjs'), 'utf-8');
		expect(src).not.toContain('!!js');
	});
});
