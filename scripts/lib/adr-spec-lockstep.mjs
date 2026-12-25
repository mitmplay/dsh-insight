/**
 * adr-spec-lockstep — the planning-chain lockstep core (ADR-0147 D6).
 *
 * An ADR that cites a companion spec must cite one that actually holds a
 * gate-valid `checklist.md`, and the ADR's own file map must name that
 * checklist. Enforced from ADR-0147 on (or any number in BACKLOG_PROMOTED);
 * everything older is a census — reported, never failed. Pure: the only I/O
 * is the fs reads auditAdr/auditTree need. The checklist header is the ONE
 * constant from agents-md-contract.mjs — imported, never copied.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CHECKLIST_DEFINITION } from './agents-md-contract.mjs';

/** @typedef {'enforced' | 'census' | 'none'} AdrSet */
/** @typedef {{ path: string, exists: boolean, checklist: boolean, fileMap: boolean }} SpecRow */
/** @typedef {{ number: number | null, set: AdrSet, paths: string[], rows: SpecRow[], failures: string[] }} Audited */
/** @typedef {{ enforced: Audited[], census: Audited[], none: Audited[], failures: string[], noSpec: number }} TreeResult */

/** Two-file-edit knobs: raise ENFORCED_FROM or promote backlog numbers deliberately, in this file. */
export const ENFORCED_FROM = 147;
/** @type {readonly number[]} */
export const BACKLOG_PROMOTED = Object.freeze([]);

/** `2026-12-25 - ADR-0147 — X.md` → 147; a file without an ADR number → null.
 * @param {string} filename @returns {number | null} */
export function parseAdrNumber(filename) {
	const m = /ADR-(\d{4})/.exec(filename);
	return m ? Number(m[1]) : null;
}

/**
 * Every companion spec folder an ADR cites, as the WHOLE backtick-wrapped
 * `dev/specs/…` token — spaces and em-dashes survive, a token inside a code
 * fence counts, a mention without backticks does not. Tokens are normalised
 * to the spec folder (the first two segments below dev/specs/): an ADR may
 * cite a FILE inside its spec (`…/design.md`, `…/checklist.md`). Three token
 * shapes are prose, not citations, and are skipped: the bare root or a month
 * folder (fewer than two segments); a placeholder containing `…`
 * ("backtick-wrapped `dev/specs/…/` paths" — ADR-0147 cites its own rule that
 * way, L50/L115); and a `{` in either FOLDER segment — a pattern, not a
 * citation (`dev/specs/{spec}/Tasks.md`, `dev/specs/2026-10/{TODAY} - {File} …/`;
 * ADR-0148 D4). A `{` only in the FILE part stays a citation and normalises
 * to the folder (ADR-0079 L230's `…/evidence/baton-live-{1-agent-holds,…}.png`).
 * Trailing slashes are trimmed; duplicates collapse.
 * @param {string} adrText @returns {string[]}
 */
export function extractSpecPaths(adrText) {
	/** @type {string[]} */
	const out = [];
	const seen = new Set();
	for (const m of adrText.matchAll(/`(dev\/specs\/[^`]+)`/g)) {
		const token = m[1].replace(/\/+$/, '');
		if (token.includes('…')) continue;
		const parts = token.slice('dev/specs/'.length).split('/');
		if (parts.length < 2 || parts[0] === '' || parts[1] === '') continue;
		// a `{` in a FOLDER segment is a placeholder (ADR-0148 D4); in the file part it is a name
		if (parts[0].includes('{') || parts[1].includes('{')) continue;
		const folder = 'dev/specs/' + parts[0] + '/' + parts[1];
		if (!seen.has(folder)) {
			seen.add(folder);
			out.push(folder);
		}
	}
	return out;
}

/** The file map section: from the `## 8` / `File map` heading to the next `## `. Empty string when absent.
 * @param {string} adrText @returns {string} */
export function fileMapSection(adrText) {
	const lines = adrText.split(/\r?\n/);
	const start = lines.findIndex((l) => /^##\s/.test(l) && /(^|\s)(8\.?|File map)\b/i.test(l));
	if (start === -1) return '';
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (/^##\s/.test(lines[i])) {
			end = i;
			break;
		}
	}
	return lines.slice(start, end).join('\n');
}

/** The first non-blank line of a file, or null when the file is absent.
 * @param {string} file @returns {string | null} */
export function firstNonBlankLine(file) {
	if (!existsSync(file)) return null;
	const line = readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.trim() !== '');
	return line === undefined ? null : line;
}

/**
 * Audit one ADR. set: 'enforced' (number ≥ enforcedFrom, or promoted) | 'census'
 * (older, or unnumbered) | 'none' (cites no spec). Only an enforced ADR produces
 * failures, each naming the ADR file and the clause.
 * @param {{ filename: string, text: string, specRoot: string, enforcedFrom?: number, promoted?: readonly number[], header?: string }} args
 * @returns {Audited}
 */
export function auditAdr({ filename, text, specRoot, enforcedFrom = ENFORCED_FROM, promoted = BACKLOG_PROMOTED, header = CHECKLIST_DEFINITION.header }) {
	const number = parseAdrNumber(filename);
	const paths = extractSpecPaths(text);
	/** @type {AdrSet} */
	const set = paths.length === 0 ? 'none' : number !== null && (number >= enforcedFrom || promoted.includes(number)) ? 'enforced' : 'census';
	const fileMap = fileMapSection(text);
	/** @type {SpecRow[]} */
	const rows = paths.map((path) => {
		const dir = join(specRoot, path.slice('dev/specs/'.length));
		const exists = existsSync(dir);
		const first = firstNonBlankLine(join(dir, 'checklist.md'));
		const checklist = first !== null && first.startsWith(header);
		const fileMapOk = fileMap.split('\n').some((l) => l.includes(path) && l.includes('checklist.md'));
		return { path, exists, checklist, fileMap: fileMapOk };
	});
	/** @type {string[]} */
	const failures = [];
	if (set === 'enforced') {
		for (const r of rows) {
			if (!r.exists) failures.push(`${filename}: spec folder missing — ${r.path}`);
			else if (!r.checklist) failures.push(`${filename}: checklist.md missing or header mismatch — ${r.path}`);
			else if (!r.fileMap) failures.push(`${filename}: file map does not name checklist.md — ${r.path}`);
		}
	}
	return { number, set, paths, rows, failures };
}

/**
 * Walk an ADR tree (recursively, .md only) and audit every file.
 * @param {{ adrRoot: string, specRoot: string, enforcedFrom?: number, promoted?: readonly number[], header?: string }} args
 * @returns {TreeResult}
 */
export function auditTree({ adrRoot, specRoot, enforcedFrom = ENFORCED_FROM, promoted = BACKLOG_PROMOTED, header = CHECKLIST_DEFINITION.header }) {
	/** @type {string[]} */
	const files = [];
	/** @param {string} dir */
	const visit = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.isDirectory()) visit(join(dir, entry.name));
			else if (entry.name.endsWith('.md')) files.push(join(dir, entry.name));
		}
	};
	visit(adrRoot);
	/** @type {TreeResult} */
	const result = { enforced: [], census: [], none: [], failures: [], noSpec: 0 };
	for (const file of files) {
		const audited = auditAdr({ filename: file, text: readFileSync(file, 'utf8'), specRoot, enforcedFrom, promoted, header });
		result[audited.set].push(audited);
		if (audited.set === 'none') result.noSpec += 1;
		result.failures.push(...audited.failures);
	}
	return result;
}

/** One entry's rows as the operator reads them. @param {Audited} entry @returns {string} */
export function formatRow(entry) {
	return entry.rows.map((r) => `ADR-${String(entry.number ?? 0).padStart(4, '0')} | ${entry.set} | ${r.path} | folder ${r.exists ? '✓' : '✗'} | checklist ${r.checklist ? '✓' : '✗'} | file map ${r.fileMap ? '✓' : '✗'}`).join('\n');
}
