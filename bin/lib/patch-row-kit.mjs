// The patch-row kit (ADR-0150 D7, 2026-12-25): the ONE place that knows how a
// Cordis patch file is read, how a row's presence is judged, and how a file
// is written — so every row writer (the Face door, browser-browse, the glass
// client) is a pure "which row?" and none re-spells the mechanics. Rejected
// alternative: copy the kit into each writer — three copies of a shipped
// writer inside one wave, drifting the first time one is fixed (D7).
//
// D2a — SHAPE (RCA 2026-12-17, the desk-proven miss this kit carries): a
// cordis.patch.yml entry is a PATCH AGAINST AN EXISTING ENTRY, matched by id;
// only `insert:` births new entries (cordis-plugin-include applyPatches:
// `if (!target) return warn("patch: entry not found")`). A bare `- id: x` row
// composes to NOTHING when no base entry carries that id. Every appended row
// therefore rides inside ONE `- insert: [rows]` entry; this kit is the only
// place that wrapper is spelled (appendRows), and it never writes a bare row.
// D2 — operator row wins, per id, value-level: a row is "present" whether it
// was born bare or inside an earlier `insert:` list, enabled or disabled; a
// present row is never edited, never removed — only a MISSING row is appended.
// D11 — the file is DSH Include's dialect, not DSI's: every read/write goes
// through cordis-dialect.mjs, the only place that spells the js tag. Callers
// build `{ __jsExpr: 'src' }` values and the tag is attached on stringify by
// JS_EXPR_TAG.identify; this kit never spells the tag either.
// Throws PatchRowError on an unparsable / non-array patch file; the bin
// wiring turns that into exit 65.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Y from 'yaml';
import { parsePatchDocument } from './cordis-dialect.mjs';

const { YAMLSeq, YAMLMap } = Y;

export class PatchRowError extends Error {}

/** Read the patch file as a yaml Document whose contents is a sequence.
 *  An absent file (or an empty / comment-only one) is an empty sequence; an
 *  unparsable file or a non-array document throws PatchRowError naming it.
 *  @param {string} target
 *  @returns {Y.Document} */
export function readPatch(target) {
	let doc;
	if (existsSync(target)) {
		doc = parsePatchDocument(readFileSync(target, 'utf-8'));
		if (doc.errors.length > 0) {
			const message = /** @type {any} */ (doc.errors[0])?.message ?? doc.errors[0];
			throw new PatchRowError(`cannot parse ${target}: ${message}`);
		}
		// An empty file or one holding only comments parses to null contents: an empty sequence.
		if (doc.contents === null) doc.contents = new YAMLSeq();
		if (!(doc.contents instanceof YAMLSeq) || doc.contents.items.some((row) => !(row instanceof YAMLMap))) {
			throw new PatchRowError(`${target} is not a Cordis patch array of entries`);
		}
	} else {
		doc = parsePatchDocument('');
		doc.contents = new YAMLSeq();
	}
	return doc;
}

/** Is a row with this id already in the sequence? True for a bare `id:` row
 *  AND for an item inside an earlier `- insert:` list — presence is per id,
 *  whatever shape the operator (or an earlier writer) gave it.
 *  @param {Y.YAMLSeq<Y.YAMLMap>} seq
 *  @param {string} id
 *  @returns {boolean} */
export function idPresent(seq, id) {
	return seq.items.some((row) => {
		if (row.get('id') === id) return true;
		const inserted = row.get('insert');
		return inserted instanceof Y.YAMLSeq && inserted.items.some((item) => item instanceof YAMLMap && item.get('id') === id);
	});
}

/** Write the document onto the target: mkdir the parent, write a
 *  `<target>.<pid>.tmp` beside it, rename onto the target — never a partial
 *  file under the real name. Adds no content itself; exactly one trailing
 *  newline. The temp file is gone once this returns.
 *  @param {Y.Document} doc
 *  @param {string} target */
export function writePatch(doc, target) {
	mkdirSync(path.dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.tmp`;
	writeFileSync(temp, doc.toString().replace(/\n*$/, '\n'), 'utf-8');
	renameSync(temp, target);
}

/** Append every row in `rows` whose id is not yet present, inside ONE
 *  `- insert: [...]` entry, then write. A fully-present list writes nothing
 *  at all — not one byte changes. Returns { added, path }: the ids newly
 *  written, in the order given.
 *  @param {Y.Document} doc the sequence document (readPatch)
 *  @param {string} target
 *  @param {ReadonlyArray<{ id: string, [field: string]: unknown }>} rows
 *  @returns {{ added: string[], path: string }} */
export function appendRows(doc, target, rows) {
	const seq = /** @type {InstanceType<typeof YAMLSeq<InstanceType<typeof YAMLMap>>>} */ (doc.contents);
	const missing = rows.filter((row) => !idPresent(seq, row.id));
	if (missing.length === 0) {
		return { added: [], path: target };
	}
	seq.add(doc.createNode({ insert: missing }));
	writePatch(doc, target);
	return { added: missing.map((row) => row.id), path: target };
}
