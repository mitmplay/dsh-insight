/**
 * patch-row-kit unit tests — ADR-0150 D7 (Task 1.1-T, cases a–m).
 * The kit is importable (unlike bin/dsi.mjs), so these run the real
 * Document read / append / write on temp files and read back in the
 * Include dialect (js-expr kept as { __jsExpr }).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Y from 'yaml';

import { PatchRowError, appendRows, idPresent, readPatch, writePatch } from '../../bin/lib/patch-row-kit.mjs';
import { parsePatchDocument } from '../../bin/lib/cordis-dialect.mjs';

const { isSeq } = Y;
const rowA = { id: 'a', name: 'x' };
const rowB = { id: 'b', name: 'y' };

function tmpFile(name: string, content?: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-row-kit-'));
	const file = join(dir, name);
	if (content !== undefined) writeFileSync(file, content);
	return file;
}

function parsed(file: string): any[] {
	const doc = parsePatchDocument(readFileSync(file, 'utf-8'));
	expect(doc.errors).toEqual([]);
	return /** @type {any[]} */ (doc.toJS());
}

/** readPatch's contract: contents is never null and always a seq — narrow once. */
function seqOf(doc: Y.Document): Y.YAMLSeq<Y.YAMLMap> {
	if (!(doc.contents instanceof Y.YAMLSeq)) throw new Error('readPatch: contents is not a YAMLSeq');
	return doc.contents as unknown as Y.YAMLSeq<Y.YAMLMap>;
}

describe('readPatch (a–e)', () => {
	it('(a) an absent path is an empty YAMLSeq', () => {
		const doc = readPatch(tmpFile('absent'));
		expect(isSeq(doc.contents)).toBe(true);
		expect(seqOf(doc).items).toHaveLength(0);
	});
	it('(b) a comment-only file is an empty seq', () => {
		const doc = readPatch(tmpFile('comments', '# nothing here yet\n'));
		expect(isSeq(doc.contents)).toBe(true);
		expect(seqOf(doc).items).toHaveLength(0);
	});
	it('(c) a one-row file is a seq of one map', () => {
		const doc = readPatch(tmpFile('one', '- id: a\n  name: x\n'));
		expect(seqOf(doc).items).toHaveLength(1);
		expect(seqOf(doc).items[0].get('id')).toBe('a');
	});
	it('(d) a non-array document throws PatchRowError naming the patch array', () => {
		expect(() => readPatch(tmpFile('map', '{ not: anArray }\n'))).toThrow(PatchRowError);
		expect(() => readPatch(tmpFile('map2', '{ not: anArray }\n'))).toThrow(/not a Cordis patch array/);
	});
	it('(e) an unparsable file throws PatchRowError /cannot parse/', () => {
		expect(() => readPatch(tmpFile('broken', '\t- broken\n'))).toThrow(PatchRowError);
		expect(() => readPatch(tmpFile('broken2', '\t- broken\n'))).toThrow(/cannot parse/);
	});
});

describe('idPresent (f)', () => {
	it('bare row true; row inside an earlier - insert: list true; absent false', () => {
		const bare = readPatch(tmpFile('bare', '- id: a\n  name: x\n'));
		expect(idPresent(seqOf(bare), 'a')).toBe(true);
		const inserted = readPatch(tmpFile('ins', ['- insert:', '  - id: b', '    name: y', ''].join('\n')));
		expect(idPresent(seqOf(inserted), 'b')).toBe(true);
		expect(idPresent(seqOf(inserted), 'a')).toBe(false);
		expect(idPresent(seqOf(readPatch(tmpFile('none'))), 'a')).toBe(false);
	});
});

describe('appendRows (g–m)', () => {
	it('(g) two rows on an empty doc → { added: [a, b] }, one insert entry holding both, in order', () => {
		const file = tmpFile('g');
		rmSync(file, { force: true });
		const r = appendRows(readPatch(file), file, [rowA, rowB]);
		expect(r).toEqual({ added: ['a', 'b'], path: file });
		const top = parsed(file);
		expect(top).toHaveLength(1);
		expect(top[0].insert).toEqual([rowA, rowB]);
	});
	it('(h) a second appendRows with the same rows adds nothing and changes no byte', () => {
		const file = tmpFile('h');
		appendRows(readPatch(file), file, [rowA, rowB]);
		const before = readFileSync(file, 'utf-8');
		expect(appendRows(readPatch(file), file, [rowA, rowB])).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
	});
	it('(i) a disabled operator row id: a is untouched and a is not re-added', () => {
		const file = tmpFile('i', '- id: a\n  disabled: true\n');
		const before = readFileSync(file, 'utf-8');
		expect(appendRows(readPatch(file), file, [rowA, rowB])).toEqual({ added: ['b'], path: file });
		expect(readFileSync(file, 'utf-8').startsWith(before)).toBe(true);
		expect(parsed(file)[0]).toEqual({ id: 'a', disabled: true });
	});
	it('(j) a comment the operator wrote survives above the rows', () => {
		const file = tmpFile('j', '# the operator\'s note\n- id: z\n');
		appendRows(readPatch(file), file, [rowA]);
		const text = readFileSync(file, 'utf-8');
		expect(text.startsWith("# the operator's note\n")).toBe(true);
		expect(text).toContain('- id: a');
	});
	it('(k) a cwd js-expr value round-trips: text carries the tag, toJS() gives { __jsExpr }', () => {
		const file = tmpFile('k');
		appendRows(readPatch(file), file, [{ id: 'c', cwd: { __jsExpr: 'process.cwd()' } }]);
		expect(readFileSync(file, 'utf-8')).toContain('!!js process.cwd()');
		expect(parsed(file)[0].insert[0].cwd).toEqual({ __jsExpr: 'process.cwd()' });
	});
	it('(l) the temp file is gone after the write', () => {
		const file = tmpFile('l');
		appendRows(readPatch(file), file, [rowA]);
		expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false);
	});
	it('(m) the file ends with exactly one newline', () => {
		const file = tmpFile('m');
		appendRows(readPatch(file), file, [rowA]);
		expect(readFileSync(file, 'utf-8').endsWith('\n')).toBe(true);
		expect(readFileSync(file, 'utf-8').endsWith('\n\n')).toBe(false);
	});
});

describe('writePatch', () => {
	it('mkdirs the parent chain and writes the document with one trailing newline', () => {
		const dir = mkdtempSync(join(tmpdir(), 'dsi-row-kit-'));
		const file = join(dir, 'nested', 'deeper', 'cordis.patch.yml');
		const doc = readPatch(tmpFile('w'));
		seqOf(doc).add(doc.createNode({ insert: [rowA] }));
		writePatch(doc, file);
		expect(existsSync(file)).toBe(true);
		expect(readFileSync(file, 'utf-8')).toBe('- insert:\n    - id: a\n      name: x\n');
	});
});
