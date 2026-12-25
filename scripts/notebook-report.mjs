#!/usr/bin/env node
/**
 * notebook-report — read one or more notebook logs (`~/.dsi/notebook/<bot>/<chatId>.jsonl`,
 * ADR-0133 D6) and print a Markdown table + one summary line (the Observe phase, ADR-0133
 * §3.6 / Tasks.md 3.4). Pure stdout; a file that does not exist or a line that is not JSON
 * is skipped and counted, never fatal.
 *
 *   node scripts/notebook-report.mjs <log.jsonl> [<log.jsonl> …] [--md]
 *
 * `--md` wraps the table in a fenced block for pasting; default prints bare Markdown rows.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

/** @typedef {{ time: string, sessionId: string, tokens: number, window?: number, percent?: number, action: 'rotate'|'skip'|'forced'|'failed'|'beat'|'beat-skip', reason: string }} Entry */

/**
 * @param {string[]} paths
 * @returns {{ entries: Array<Entry & { file: string }>, skipped: number, files: string[] }}
 */
export function readLogs(paths) {
	const entries = [];
	const files = [];
	let skipped = 0;
	for (const p of paths) {
		let text;
		try {
			text = readFileSync(p, 'utf8');
		} catch {
			skipped += 1;
			continue;
		}
		const name = basename(p);
		files.push(name);
		for (const line of text.split('\n')) {
			if (line.trim().length === 0) continue;
			try {
				const e = JSON.parse(line);
				if (typeof e.time === 'string' && typeof e.sessionId === 'string' && typeof e.tokens === 'number' && typeof e.action === 'string') entries.push({ ...e, file: name });
				else skipped += 1;
			} catch {
				skipped += 1;
			}
		}
	}
	entries.sort((a, b) => a.time.localeCompare(b.time));
	return { entries, skipped, files };
}

/** @param {string} iso */
const hhmm = (iso) => iso.slice(11, 16);

/**
 * The Markdown report: one row per decision in time order, then the summary line.
 * @param {ReturnType<typeof readLogs>} logs
 * @param {boolean} md
 */
export function renderReport(logs, md = false) {
	const rows = [
		'| time | action | percent | tokens | window | session | reason |',
		'|---|---|---|---|---|---|---|',
		...logs.entries.map((e) => `| ${e.time} | ${e.action} | ${e.percent === undefined ? '—' : e.percent + '%'} | ${e.tokens} | ${e.window ?? '—'} | ${hhmm(e.time)} ${e.sessionId.slice(0, 12)}… | ${e.reason} |`)
	];
	const rotations = logs.entries.filter((e) => e.action === 'rotate' || e.action === 'forced').length;
	const skips = logs.entries.filter((e) => e.action === 'skip').length;
	// ADR-0133 Amendment 1: the bot-owned beat — sent vs skipped per log, then the total.
	/** @param {string} file */
	const beatsSent = (file) => logs.entries.filter((e) => e.file === file && e.action === 'beat').length;
	/** @param {string} file */
	const beatsSkipped = (file) => logs.entries.filter((e) => e.file === file && e.action === 'beat-skip').length;
	const beatRows = logs.files.map((f) => `| ${f} | ${beatsSent(f)} | ${beatsSkipped(f)} |`);
	const beats = logs.entries.filter((e) => e.action === 'beat').length;
	const beatSkips = logs.entries.filter((e) => e.action === 'beat-skip').length;
	const failures = logs.entries.filter((e) => e.action === 'failed').length;
	const percents = logs.entries.map((e) => e.percent).filter(/** @param {unknown} p */ (p) => typeof p === 'number');
	const max = percents.length === 0 ? '—' : Math.max(...percents) + '%';
	const summary = `rotations ${rotations} · skips ${skips} · failed ${failures} · beats ${beats} (skipped ${beatSkips}) · max percent ${max} · lines ${logs.entries.length}${logs.skipped ? ` · skipped ${logs.skipped}` : ''} · files ${logs.files.join(', ') || 'none'}`;
	// The beats column (ADR-0133 Amendment 1): one row per log, after the decisions table.
	const beatTable = ['| log | beats sent | beats skipped |', '|---|---|---|', ...beatRows];
	return md ? ['```markdown', ...rows, '', ...beatTable, '', summary, '```'].join('\n') + '\n' : [...rows, '', ...beatTable, '', summary].join('\n') + '\n';
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
	const args = process.argv.slice(2);
	const md = args.includes('--md');
	const paths = args.filter((a) => !a.startsWith('--'));
	if (paths.length === 0) {
		console.error('usage: node scripts/notebook-report.mjs <log.jsonl> […] [--md]');
		process.exit(2);
	}
	process.stdout.write(renderReport(readLogs(paths), md));
}
