/**
 * dsi-face-door-patch unit tests — ADR-0129 The Desk Door (1.1-T).
 * The writer is importable (unlike bin/dsi.mjs), so these run the real
 * Document write on temp files: the js tag round-trips, the operator's
 * rows / comments / `insert:` block survive, parity with the shipped bundle row.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Y from 'yaml';

import { FACE_DOOR_ROW, FaceDoorPatchError, addFaceDoorRow, addFaceDoorRows, faceDoorRow, planFaceDoor, slotsPresent } from '../../bin/lib/face-door-patch.mjs';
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

describe('the Face-door row lands under the harness home of the slot (ADR-0141 D2, Task 2.1-T)', () => {
	it('addFaceDoorRows() with no target writes DSH_HOME/profiles/web/cordis.patch.yml — never <homedir>/.dsh', () => {
		const prevHome = process.env.DSH_HOME;
		const prevPatch = process.env.DSH_PATCH_PATH;
		const home = mkdtempSync(join(tmpdir(), 'dsi-face-home-'));
		try {
			delete process.env.DSH_PATCH_PATH;
			process.env.DSH_HOME = home;
			const r = addFaceDoorRows();
			expect(r.path).toBe(join(home, 'profiles', 'web', 'cordis.patch.yml'));
			expect(existsSync(r.path)).toBe(true);
			expect(composedEntries(r.path).some((row) => row.id === 'mcp-server-dsi')).toBe(true);
		} finally {
			if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
			if (prevPatch === undefined) delete process.env.DSH_PATCH_PATH; else process.env.DSH_PATCH_PATH = prevPatch;
			rmSync(home, { recursive: true, force: true });
		}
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

describe('The Multi-Door — one row per floor (ADR-0137 D1/D2/D4)', () => {
	/** the bytes the PRE-change writer (db3a6365) produced for an empty file — captured with `git show HEAD:bin/lib/face-door-patch.mjs` run on a temp file */
	const PRE_CHANGE_BARE_TEXT = [
		'- insert:',
		'    - id: mcp-server-dsi',
		'      name: "@deepseek-ai/dsh-mcp-manager/server"',
		'      config:',
		'        serverName: dsi',
		'        transport: streamable-http',
		'        toolLoading: on-demand',
		'        toolCallTimeoutMs: 300000',
		"        url: !!js (process.env.DSI_UI ?? 'http://127.0.0.1:5174') + '/api/mcp'",
		'',
	].join('\n');

	it('faceDoorRow(1) is the bare row: id, serverName and the js-expr url are the pre-change values', () => {
		expect(faceDoorRow(1)).toEqual(FACE_DOOR_ROW);
		expect(faceDoorRow(1, 'dev')).toEqual(FACE_DOOR_ROW); // the bare url reads DSI_UI — no mode
		expect(isJsExpr(FACE_DOOR_ROW.config.url)).toBe(true);
	});

	it('the bare row TEXT is byte-identical to the pre-change writer (302 bytes, ADR-0137 D2)', () => {
		const file = tmpFile('bare');
		rmSync(file, { force: true });
		expect(addFaceDoorRows(file, [1]).added).toEqual(['mcp-server-dsi']);
		const text = readFileSync(file, 'utf-8');
		expect(text).toBe(PRE_CHANGE_BARE_TEXT);
		expect(Buffer.byteLength(text)).toBe(302);
	});

	it('faceDoorRow(2, build) → mcp-server-dsi-2 / dsi-2 / a STATIC http://127.0.0.1:5274/api/mcp (no js expr)', () => {
		const row = faceDoorRow(2, 'build');
		expect(row.id).toBe('mcp-server-dsi-2');
		expect(row.config.serverName).toBe('dsi-2');
		expect(row.config.url).toBe('http://127.0.0.1:5274/api/mcp');
		expect(isJsExpr(row.config.url)).toBe(false);
		const { url: _u, serverName: _s, ...rest } = row.config;
		const { url: _b, serverName: _n, ...bare } = FACE_DOOR_ROW.config;
		expect(rest).toEqual(bare); // every config key but url and serverName is the bare row's
		expect(row.name).toBe(FACE_DOOR_ROW.name);
	});

	it('faceDoorRow(2, dev) points at the dev port 5275; slot 9 → dsi-9 / 5975', () => {
		expect(faceDoorRow(2, 'dev').config.url).toBe('http://127.0.0.1:5275/api/mcp');
		expect(faceDoorRow(9, 'dev').id).toBe('mcp-server-dsi-9');
		expect(faceDoorRow(9, 'dev').config.serverName).toBe('dsi-9');
		expect(faceDoorRow(9, 'dev').config.url).toBe('http://127.0.0.1:5975/api/mcp');
	});

	it('a slot outside 1–9 dies loud', () => {
		expect(() => faceDoorRow(0)).toThrow(FaceDoorPatchError);
		expect(() => faceDoorRow(10)).toThrow(/1–9/);
	});

	it('addFaceDoorRows([1, 2]) on a fresh file writes both rows inside ONE insert entry, in slot order', () => {
		const file = tmpFile('two');
		rmSync(file, { force: true });
		expect(addFaceDoorRows(file, [1, 2], 'dev').added).toEqual(['mcp-server-dsi', 'mcp-server-dsi-2']);
		const parsed = rows(file);
		expect(parsed).toHaveLength(1);
		expect(parsed[0].insert.map((row: { id: string }) => row.id)).toEqual(['mcp-server-dsi', 'mcp-server-dsi-2']);
		const entry = composedEntries(file).find((row) => row.id === 'mcp-server-dsi-2');
		expect(entry.config.serverName).toBe('dsi-2');
		expect(entry.config.url).toBe('http://127.0.0.1:5275/api/mcp');
		expect(isJsExpr(entry.config.url)).toBe(false);
	});

	it('addFaceDoorRows([1, 2]) when mcp-server-dsi already exists appends exactly ONE row and leaves the first untouched', () => {
		const file = tmpFile('one-exists');
		addFaceDoorRow(file);
		const first = readFileSync(file, 'utf-8');
		const result = addFaceDoorRows(file, [1, 2], 'build');
		expect(result.added).toEqual(['mcp-server-dsi-2']);
		const text = readFileSync(file, 'utf-8');
		expect(text.startsWith(first)).toBe(true); // the earlier entry is byte-identical, the new one appended
		expect(composedEntries(file).filter((row: { id: string }) => row.id === 'mcp-server-dsi-2')).toHaveLength(1);
	});

	it('a disabled operator row for floor 2 wins — never touched (ADR-0137 D4)', () => {
		const file = tmpFile('disabled-2', ['- insert:', '    - id: mcp-server-dsi-2', '      disabled: true', ''].join('\n'));
		const before = readFileSync(file, 'utf-8');
		expect(addFaceDoorRows(file, [1, 2]).added).toEqual(['mcp-server-dsi']);
		expect(composedEntries(file).filter((row: { id: string }) => row.id === 'mcp-server-dsi-2')).toHaveLength(1);
		expect(readFileSync(file, 'utf-8').startsWith(before)).toBe(true);
	});

	it('a duplicate run adds nothing and changes no byte', () => {
		const file = tmpFile('idem-2');
		addFaceDoorRows(file, [1, 2, 3], 'dev');
		const before = readFileSync(file, 'utf-8');
		expect(addFaceDoorRows(file, [1, 2, 3], 'dev')).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
	});

	it('addFaceDoorRow(target) is today\'s spelling — exactly addFaceDoorRows(target, [1])', () => {
		const a = tmpFile('a');
		const b = tmpFile('b');
		rmSync(a, { force: true });
		rmSync(b, { force: true });
		addFaceDoorRow(a);
		addFaceDoorRows(b, [1]);
		expect(readFileSync(a, 'utf-8')).toBe(readFileSync(b, 'utf-8'));
	});

	it('slotsPresent: floor 1 always; every ~/.dsi-k dir; the launcher\'s own DSI_SLOT or typed DSI_HOME', () => {
		const home = mkdtempSync(join(tmpdir(), 'dsi-slots-home-'));
		try {
			mkdirSync(join(home, '.dsi'));
			mkdirSync(join(home, '.dsi-bak'));
			mkdirSync(join(home, '.dsi-7'));
			mkdirSync(join(home, '.dsi-1')); // not a floor folder: the bare boot is ~/.dsi
			mkdirSync(join(home, '.dsi-0'));
			const withHome = { HOME: home } as Record<string, string | undefined>;
			// readdirSync(homedir()) reads $HOME — restore it around the call
			const prev = process.env.HOME;
			process.env.HOME = home;
			try {
				expect(slotsPresent(withHome)).toEqual([1, 7]);
				expect(slotsPresent({ ...withHome, DSI_SLOT: '3' })).toEqual([1, 3, 7]);
				expect(slotsPresent({ ...withHome, DSI_HOME: join(home, '.dsi-4') })).toEqual([1, 4, 7]);
				expect(slotsPresent({ ...withHome, DSI_HOME: join(home, '.dsi') })).toEqual([1, 7]); // the bare home adds nothing
				expect(slotsPresent({ ...withHome, DSI_SLOT: '0' })).toEqual([1, 7]); // a bad slot adds nothing (applySlotSugar dies loud elsewhere)
			} finally {
				process.env.HOME = prev;
			}
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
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
		expect(constantUrl).toEqual(shippedUrl); // the same js-expr object, key for key (FACE_DOOR_ROW's url is a union since faceDoorRow(1) builds it)
		expect(Object.keys(shippedConfig).sort()).toEqual(Object.keys(constantConfig).sort());
	});

	it('the module spells no js tag itself — the dialect is the only speller (D11)', () => {
		const src = readFileSync(join(repo, 'bin', 'lib', 'face-door-patch.mjs'), 'utf-8');
		expect(src).not.toContain('!!js');
	});
});
