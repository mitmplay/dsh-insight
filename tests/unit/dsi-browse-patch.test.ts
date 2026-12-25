/**
 * browse-patch unit tests — ADR-0150 D1–D3 (Task 1.2-T, cases a–h).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Y from 'yaml';

import { BrowsePatchError, addBrowseRow, browseRow, planBrowseDoor, resolveBrowseCommand } from '../../bin/lib/browse-patch.mjs';
import { CORDIS_YAML_OPTIONS, parsePatchDocument } from '../../bin/lib/cordis-dialect.mjs';

function tmpFile(name: string, content?: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-browse-'));
	const file = join(dir, name);
	if (content !== undefined) writeFileSync(file, content);
	return file;
}

function parsed(file: string): any[] {
	const doc = parsePatchDocument(readFileSync(file, 'utf-8'));
	expect(doc.errors).toEqual([]);
	return /** @type {any[]} */ (doc.toJS());
}
function composed(file: string): any[] {
	return parsed(file).flatMap((row) => (Array.isArray(row?.insert) ? row.insert : [row]));
}

describe('browseRow (a–b)', () => {
	const row = browseRow('/usr/local/bin/browse');
	it('(a) is the skill\'s row — id, name, serverName, transport, args, env; cwd is the js-expr object', () => {
		expect(row).toEqual({
			id: 'browser-browse',
			name: '@deepseek-ai/dsh-mcp-client',
			config: { serverName: 'browse', transport: 'stdio', command: '/usr/local/bin/browse', args: ['mcp'], env: {}, cwd: { __jsExpr: 'process.cwd()' } },
		});
	});
	it('(a-parity) the skill\'s YAML block (pre-ADR-0150 SKILL.md:81-90) matches every field but command', () => {
		// ADR-0150 D8 removed the hand-written block from the LIVE skill (Wave 2), so
		// parity is pinned against the last commit that still carried it — a stable
		// source, independent of ~/.agents on this machine.
		const PIN = '091c1b3eb';
		const lines = execFileSync('git', ['show', PIN + ':.agents/skills/dsi-browse-setup/SKILL.md'], { encoding: 'utf-8', cwd: join(import.meta.dirname, '..', '..') }).split('\n');
		// the block is lines 81-90 (1-based): the `- insert:` wrapper holds the row
		const block = lines.slice(80, 90).join('\n');
		const entries = Y.parse(block, CORDIS_YAML_OPTIONS) as { insert: any[] }[];
		const shipped = entries[0].insert.find((r: { id: string }) => r.id === 'browser-browse');
		expect(shipped).toBeDefined();
		const { command: skillCommand, ...skillRest } = shipped.config;
		const { command: rowCommand, ...rowRest } = row.config;
		expect(row.id).toBe(shipped.id);
		expect(row.name).toBe(shipped.name);
		expect(rowRest).toEqual(skillRest);
		// the ONE field that differs by design (D3): the skill hardcodes the operator\'s path
		expect(skillCommand).toBe('/Users/wharsojo/.local/bin/browse');
		expect(rowCommand).not.toBe(skillCommand);
	});
	it('(b) an empty or undefined command throws', () => {
		expect(() => browseRow('')).toThrow(BrowsePatchError);
		expect(() => browseRow(undefined as unknown as string)).toThrow(BrowsePatchError);
	});
});

describe('planBrowseDoor (c) — cli-absent before gate-1', () => {
	it('writes on both verbs when the CLI is on PATH', () => {
		expect(planBrowseDoor({ verb: 'sync', onPath: true, playwrightMcp: false })).toEqual({ write: true });
		expect(planBrowseDoor({ verb: 'blueprints', onPath: true, playwrightMcp: false })).toEqual({ write: true });
	});
	it('cli-absent', () => {
		expect(planBrowseDoor({ verb: 'sync', onPath: false, playwrightMcp: false })).toEqual({ write: false, reason: 'cli-absent' });
	});
	it('gate-1', () => {
		expect(planBrowseDoor({ verb: 'sync', onPath: true, playwrightMcp: true })).toEqual({ write: false, reason: 'gate-1' });
	});
	it('cli-absent wins over gate-1 (the cure line is more actionable)', () => {
		expect(planBrowseDoor({ verb: 'sync', onPath: false, playwrightMcp: true })).toEqual({ write: false, reason: 'cli-absent' });
	});
	it('throws on an unknown verb', () => {
		expect(() => planBrowseDoor({ verb: 'web', onPath: true, playwrightMcp: false })).toThrow(BrowsePatchError);
		expect(() => planBrowseDoor({ verb: 'web', onPath: true, playwrightMcp: false })).toThrow(/unknown verb .* — expected 'sync' or 'blueprints'/);
	});
});

describe('resolveBrowseCommand (d)', () => {
	it('status 0 → the trimmed absolute path', () => {
		const spawn = (() => ({ status: 0, stdout: '/opt/x/browse\n' })) as any;
		expect(resolveBrowseCommand(spawn)).toBe('/opt/x/browse');
	});
	it('status 1 → null', () => {
		expect(resolveBrowseCommand((() => ({ status: 1 })) as any)).toBeNull();
	});
	it('a throwing spawn → null', () => {
		expect(resolveBrowseCommand((() => { throw new Error('ENOENT'); }) as any)).toBeNull();
	});
	it('status 0 with a relative answer → null', () => {
		expect(resolveBrowseCommand((() => ({ status: 0, stdout: 'browse' })) as any)).toBeNull();
	});
});

describe('addBrowseRow (e–h)', () => {
	it('(e) a fresh file → { added: [browser-browse] }; command verbatim; cwd tagged', () => {
		const file = tmpFile('e');
		rmSync(file, { force: true });
		expect(addBrowseRow(file, '/opt/x/browse')).toEqual({ added: ['browser-browse'], path: file });
		const text = readFileSync(file, 'utf-8');
		expect(text).toContain('command: /opt/x/browse');
		expect(text).toContain('cwd: !!js process.cwd()');
		expect(parsed(file)).toHaveLength(1);
	});
	it('(f) a second call adds nothing and changes no byte', () => {
		const file = tmpFile('f');
		addBrowseRow(file, '/opt/x/browse');
		const before = readFileSync(file, 'utf-8');
		expect(addBrowseRow(file, '/opt/x/browse')).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
	});
	it('(g) operator-wins: a disabled browser-browse inside an insert list → { added: [] }, untouched', () => {
		const file = tmpFile('g', ['# the operator\'s own browse bridge', '- insert:', '  - id: browser-browse', "    name: '@deepseek-ai/dsh-mcp-client'", '    disabled: true', ''].join('\n'));
		const before = readFileSync(file, 'utf-8');
		expect(addBrowseRow(file, '/opt/x/browse')).toEqual({ added: [], path: file });
		expect(readFileSync(file, 'utf-8')).toBe(before);
		expect(composed(file).filter((r) => r.id === 'browser-browse')).toHaveLength(1);
	});
	it('(h) a neighbouring llm-pi-ai row and its comments are not disturbed', () => {
		const file = tmpFile('h', ['# the model row', '- id: llm-pi-ai', '  disabled: false', ''].join('\n'));
		const before = parsed(file);
		expect(addBrowseRow(file, '/opt/x/browse').added).toEqual(['browser-browse']);
		const text = readFileSync(file, 'utf-8');
		expect(text).toContain('# the model row');
		expect(parsed(file).slice(0, 1)).toEqual(before);
		expect(composed(file).filter((r) => r.id === 'llm-pi-ai')).toHaveLength(1);
	});
});
