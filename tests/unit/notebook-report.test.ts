import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { readLogs, renderReport } from '../../scripts/notebook-report.mjs';

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'notebook-report.mjs');

function fixture(): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-notebook-report-'));
	const p = join(dir, '4242.jsonl');
	writeFileSync(
		p,
		[
			JSON.stringify({ time: '2026-12-19T07:31:00.000Z', sessionId: 'session-old-0001', tokens: 430_000, window: 1_000_000, percent: 43, action: 'rotate', reason: 'at or above 40%' }),
			JSON.stringify({ time: '2026-12-19T06:31:00.000Z', sessionId: 'session-old-0001', tokens: 200_000, window: 1_000_000, percent: 20, action: 'skip', reason: 'below 40%' }),
			JSON.stringify({ time: '2026-12-19T06:00:00.000Z', sessionId: 'session-old-0001', tokens: 200_000, action: 'beat', reason: 'sent' }),
			JSON.stringify({ time: '2026-12-19T07:00:00.000Z', sessionId: 'session-old-0001', tokens: 0, action: 'beat-skip', reason: 'busy' }),
			'not json',
			''
		].join('\n'),
		'utf-8'
	);
	return p;
}

describe('scripts/notebook-report.mjs (ADR-0133 — the Observe phase)', () => {
	it('readLogs: parses lines, sorts by time, skips junk and missing files without dying', () => {
		const logs = readLogs([fixture(), join(tmpdir(), 'does-not-exist.jsonl')]);
		expect(logs.entries.map((e) => e.action)).toEqual(['beat', 'skip', 'beat-skip', 'rotate']);
		expect(logs.skipped).toBe(2);
		expect(logs.files).toEqual(['4242.jsonl']);
	});

	it('renderReport: one row per line in time order, a dash for absent fields, and the summary line', () => {
		const out = renderReport(readLogs([fixture()]));
		const lines = out.trimEnd().split('\n');
		expect(lines[0]).toBe('| time | action | percent | tokens | window | session | reason |');
		// decisions in time order: 06:00 beat · 06:31 skip · 07:00 beat-skip · 07:31 rotate
		expect(lines[2]).toContain('| beat | — | 200000 |');
		expect(lines[3]).toContain('| skip | 20% | 200000 | 1000000 |');
		expect(lines[4]).toContain('| beat-skip | — | 0 |');
		expect(lines[5]).toContain('| rotate | 43% | 430000 | 1000000 |');
		expect(lines.at(-1)).toBe('rotations 1 · skips 1 · failed 0 · beats 1 (skipped 1) · max percent 43% · lines 4 · skipped 1 · files 4242.jsonl');
		// ADR-0133 Amendment 1: the beats table — one row per log, sent · skipped
		const bt = lines.findIndex((l) => l.startsWith('| log | beats sent |'));
		expect(lines.slice(bt, bt + 3)).toEqual(['| log | beats sent | beats skipped |', '|---|---|---|', '| 4242.jsonl | 1 | 1 |']);
		expect(renderReport(readLogs([fixture()]), true).startsWith('```markdown\n')).toBe(true);
	});

	it('the CLI prints the report; no path → usage and exit 2', () => {
		const r = spawnSync(process.execPath, [SCRIPT, fixture()], { encoding: 'utf-8' });
		expect(r.status).toBe(0);
		expect(r.stdout).toContain('| rotate | 43% |');
		expect(r.stdout).toContain('beats 1 (skipped 1)');
		const u = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf-8' });
		expect(u.status).toBe(2);
		expect(u.stderr).toContain('usage:');
	});
});
