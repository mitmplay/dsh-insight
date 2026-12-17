// The Desk Door (ADR-0129, 2026-12-17): the ONE writer of the desk's
// `mcp-server-dsi` row — the Face MCP door config line that lets the
// operator's OWN desk session answer /dsi-telegram and /dsi-whatsapp.
//
// D1 — the door flag owns its door: `--tg` / `--wa` (on `dsi dsh --sync`)
//      and the one-shot `--blueprints` verb write the row into the ACTIVE
//      profile's Cordis patch file (~/.dsh/profiles/<profile>/cordis.patch.yml)
//      BEFORE the host boots, so it is composed on first boot. Until now the
//      row travelled only inside the bot-presets bundle, which a profile that
//      mounts a same-named bundle from elsewhere is allowed to skip (ADR-0111 D6).
// D2 — idempotent, operator row wins: an existing `id: mcp-server-dsi` entry
//      (even a `disabled: true` one) is never touched; only a MISSING row is
//      appended. Same shape as the --zai writer (zai-patch.mjs): Document
//      read, temp file, rename — never a re-print of the operator's values.
// D2a — SHAPE (RCA 2026-12-17, the desk-proven miss): a cordis.patch.yml entry
//      is a PATCH AGAINST AN EXISTING ENTRY, matched by id; only `insert:`
//      births new entries (cordis-plugin-include applyPatches: `if (!target)
//      return warn("patch: entry not found")`). A bare `- id: mcp-server-dsi`
//      therefore composes to NOTHING when no base entry carries that id — which
//      is exactly the desk case this module exists for. The row rides inside one
//      `- insert: [row]` entry, the same shape as the bundle's row and as the
//      operator's own browser-browse row.
// D11 — the file is DSH Include's dialect, not DSI's: every read/write goes
//      through cordis-dialect.mjs, the only place that spells the js tag. This
//      module never spells it; `config.url` is the dialect's js-expr object and
//      the tag is attached on stringify by JS_EXPR_TAG.identify.
// Throws FaceDoorPatchError on an unparsable / non-array patch file; the bin
// wiring turns that into exit 65.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Y from 'yaml';
import { zaiPatchPath } from './zai-patch.mjs';
import { parsePatchDocument } from './cordis-dialect.mjs';

const { YAMLSeq, YAMLMap } = Y;

export class FaceDoorPatchError extends Error {}

/** The row the bot-presets bundle ships (template/bot-presets/cordis.patch.yml);
 *  `tests/unit/dsi-face-door-patch.test.ts` pins the parity. The url is the
 *  dialect's js-expr object — never a collapsed string (ADR-0129 risk register). */
export const FACE_DOOR_ROW = {
	id: 'mcp-server-dsi',
	name: '@deepseek-ai/dsh-mcp-manager/server',
	config: {
		serverName: 'dsi',
		transport: 'streamable-http',
		toolLoading: 'on-demand',
		toolCallTimeoutMs: 300000,
		url: { __jsExpr: "(process.env.DSI_UI ?? 'http://127.0.0.1:5174') + '/api/mcp'" },
	},
};

/** Pure: should THIS invocation write the desk row? `--blueprints` always;
 *  `--sync` only when a door flag (--tg / --wa) is present (D3 — a bare
 *  `--sync` does not write it; ADR-0129 §Open). Any other verb is a wiring
 *  bug — fail loud rather than silently writing nothing.
 *  @param {{ verb: string, tg: boolean, wa: boolean }} plan
 *  @returns {boolean} */
export function planFaceDoor({ verb, tg, wa }) {
	if (verb !== 'sync' && verb !== 'blueprints') throw new FaceDoorPatchError(`planFaceDoor: unknown verb ${JSON.stringify(verb)} — expected 'sync' or 'blueprints'`);
	return verb === 'blueprints' || Boolean(tg || wa);
}

/** Append the desk `mcp-server-dsi` row to the patch file when absent.
 *  Returns { added, path } — added lists the row ids newly written.
 *  @param {string | undefined} target explicit patch path (tests); default zaiPatchPath() */
export function addFaceDoorRow(target = zaiPatchPath()) {
	let doc;
	if (existsSync(target)) {
		doc = parsePatchDocument(readFileSync(target, 'utf-8'));
		if (doc.errors.length > 0) {
			const message = /** @type {any} */ (doc.errors[0])?.message ?? doc.errors[0];
			throw new FaceDoorPatchError(`cannot parse ${target}: ${message}`);
		}
		// An empty file or one holding only comments parses to null contents: an empty sequence.
		if (doc.contents === null) doc.contents = new YAMLSeq();
		if (!(doc.contents instanceof YAMLSeq) || doc.contents.items.some((row) => !(row instanceof YAMLMap))) {
			throw new FaceDoorPatchError(`${target} is not a Cordis patch array of entries`);
		}
	} else {
		doc = parsePatchDocument('');
		doc.contents = new YAMLSeq();
	}
	const seq = /** @type {InstanceType<typeof YAMLSeq<InstanceType<typeof YAMLMap>>>} */ (doc.contents);

	// Idempotence is value-level (same as the --zai writer): the operator's
	// row — with any url, even disabled — wins and nothing is written.
	// The row may already exist as a bare `- id:` entry or inside an earlier
	// `- insert:` list — either way it wins and nothing is written.
	const present = seq.items.some((row) => {
		if (row.get('id') === FACE_DOOR_ROW.id) return true;
		const inserted = row.get('insert');
		return inserted instanceof Y.YAMLSeq && inserted.items.some((item) => item instanceof YAMLMap && item.get('id') === FACE_DOOR_ROW.id);
	});
	if (present) {
		return { added: [], path: target };
	}

	seq.add(doc.createNode({ insert: [FACE_DOOR_ROW] }));
	mkdirSync(path.dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.tmp`;
	writeFileSync(temp, doc.toString().replace(/\n*$/, '\n'), 'utf-8');
	renameSync(temp, target);
	return { added: [FACE_DOOR_ROW.id], path: target };
}
