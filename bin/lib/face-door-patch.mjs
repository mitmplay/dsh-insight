// The Desk Door (ADR-0129, 2026-12-17): the ONE writer of the desk's
// `mcp-server-dsi` row — the Face MCP door config line that lets the
// operator's OWN desk session answer /dsi-telegram and /dsi-whatsapp.
// The Multi-Door (ADR-0137, 2026-12-22): one Harness, nine desks — the same
// writer now emits ONE ROW PER FLOOR the operator has a home for:
// `mcp-server-dsi-<k>` / `serverName: dsi-<k>` / a STATIC loopback URL,
// because one Harness carries exactly one `DSI_UI` (D1). Floor 1's row — id,
// name and the js-expr url — is byte-identical to before (D2).
//
// D1 — the door flag owns its door: `--tg` / `--wa` (on `dsi dsh --sync`)
//      and the one-shot `--blueprints` verb write the row(s) into the ACTIVE
//      profile's Cordis patch file (~/.dsh/profiles/<profile>/cordis.patch.yml)
//      BEFORE the host boots, so it is composed on first boot. Until now the
//      row travelled only inside the bot-presets bundle, which a profile that
//      mounts a same-named bundle from elsewhere is allowed to skip (ADR-0111 D6).
// D2 — idempotent, operator row wins: an existing `id: mcp-server-dsi` entry
//      (even a `disabled: true` one) is never touched; only a MISSING row is
//      appended. ADR-0137 D4 applies the same rule per id. Same shape as the
//      --zai writer (zai-patch.mjs): Document read, temp file, rename — never
//      a re-print of the operator's values.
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

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import Y from 'yaml';
import { zaiPatchPath } from './zai-patch.mjs';
import { parseSlot, slotPorts } from './slot-sugar.mjs';
import { parsePatchDocument } from './cordis-dialect.mjs';

const { YAMLSeq, YAMLMap } = Y;

export class FaceDoorPatchError extends Error {}

const MANAGER = '@deepseek-ai/dsh-mcp-manager/server';

const BARE_ROW = {
	id: 'mcp-server-dsi',
	name: MANAGER,
	config: {
		serverName: 'dsi',
		transport: 'streamable-http',
		toolLoading: 'on-demand',
		toolCallTimeoutMs: 300000,
		url: { __jsExpr: "(process.env.DSI_UI ?? 'http://127.0.0.1:5174') + '/api/mcp'" },
	},
};

/** @param {number | null} k */
function validSlot(k) {
	return k !== null && Number.isInteger(k) && k >= 1 && k <= 9;
}

/** The row of floor k's door (ADR-0137 D1/D2).
 *  k === 1 → the bare row verbatim (id `mcp-server-dsi`, `serverName: dsi`,
 *  the js-expr url over DSI_UI — byte-identical to the bundle's row).
 *  k ≥ 2 → `mcp-server-dsi-<k>` / `dsi-<k>` / the STATIC url of the slot
 *  table's UI port for the launcher's mode (`5k74` build, `5k75` dev —
 *  slot-sugar.mjs arithmetic, never a second spelling).
 *  @param {number} k
 *  @param {'build' | 'dev'} [mode] */
export function faceDoorRow(k, mode = 'build') {
	if (!validSlot(k)) throw new FaceDoorPatchError(`faceDoorRow: slot must be an integer 1–9 (got ${JSON.stringify(k)})`);
	if (k === 1) return { ...BARE_ROW, config: { ...BARE_ROW.config } };
	const port = slotPorts(k)[mode === 'build' ? 'uiBuild' : 'uiDev'];
	return {
		id: `mcp-server-dsi-${k}`,
		name: MANAGER,
		config: {
			serverName: `dsi-${k}`,
			transport: 'streamable-http',
			toolLoading: 'on-demand',
			toolCallTimeoutMs: 300000,
			url: `http://127.0.0.1:${port}/api/mcp`,
		},
	};
}

/** The row the bot-presets bundle ships (template/bot-presets/cordis.patch.yml);
 *  `tests/unit/dsi-face-door-patch.test.ts` pins the parity. The url is the
 *  dialect's js-expr object — never a collapsed string (ADR-0129 risk register). */
export const FACE_DOOR_ROW = faceDoorRow(1);

/** The floors that get a door (ADR-0137 D1): floor 1 always; every `~/.dsi-k`
 *  home present on this machine (ADR-0136 D1 — the digit names the folder);
 *  plus the launcher's own floor (`DSI_SLOT`, or a typed `DSI_HOME` ending in
 *  `.dsi-k`) so a floor's FIRST start writes its own row before its home exists.
 *  Returns sorted integers 1–9.
 *  @param {Record<string, string | undefined>} [env] */
export function slotsPresent(env = process.env) {
	const slots = new Set([1]);
	/** @type {string[]} */
	let names = [];
	try {
		names = readdirSync(homedir());
	} catch {
		// an unreadable home leaves floor 1 alone — the writer still runs
	}
	for (const name of names) {
		const m = /^\.dsi-([2-9])$/.exec(name);
		if (m) slots.add(Number(m[1]));
	}
	const own = parseSlot(env.DSI_SLOT);
	if (own !== null && validSlot(own)) slots.add(own);
	const typedHome = env.DSI_HOME?.trim();
	if (typedHome) {
		const m = /^\.dsi-([2-9])$/.exec(path.basename(typedHome.replace(/[\\/]+$/, '')));
		if (m) slots.add(Number(m[1]));
	}
	return [...slots].sort((a, b) => a - b);
}

/** Pure: should THIS invocation write the desk rows? `--blueprints` always;
 *  `--sync` only when a door flag (--tg / --wa) is present (D3 — a bare
 *  `--sync` does not write it; ADR-0129 §Open). Any other verb is a wiring
 *  bug — fail loud rather than silently writing nothing.
 *  @param {{ verb: string, tg: boolean, wa: boolean }} plan
 *  @returns {boolean} */
export function planFaceDoor({ verb, tg, wa }) {
	if (verb !== 'sync' && verb !== 'blueprints') throw new FaceDoorPatchError(`planFaceDoor: unknown verb ${JSON.stringify(verb)} — expected 'sync' or 'blueprints'`);
	return verb === 'blueprints' || Boolean(tg || wa);
}

/** @param {string} target */
function readPatch(target) {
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
	return doc;
}

/** Append the door rows of every floor in `slots` that is still missing.
 *  Returns { added, path } — added lists the row ids newly written, in slot order.
 *  Idempotence is per id and value-level (same as the --zai writer): the
 *  operator's row — with any url, even disabled, bare or inside an earlier
 *  `- insert:` list — wins and nothing is written (ADR-0137 D4).
 *  @param {string | undefined} target explicit patch path (tests); default zaiPatchPath()
 *  @param {ReadonlyArray<number | string>} slots the floors to ensure, default [1]
 *  @param {'build' | 'dev'} [mode] which UI port a k ≥ 2 row points at */
export function addFaceDoorRows(target = zaiPatchPath(), slots = [1], mode = 'build') {
	const doc = readPatch(target);
	const seq = /** @type {InstanceType<typeof YAMLSeq<InstanceType<typeof YAMLMap>>>} */ (doc.contents);
	/** @param {string} id */
	const idPresent = (id) =>
		seq.items.some((row) => {
			if (row.get('id') === id) return true;
			const inserted = row.get('insert');
			return inserted instanceof Y.YAMLSeq && inserted.items.some((item) => item instanceof YAMLMap && item.get('id') === id);
		});

	const wanted = [...new Set(slots.map(Number))].filter(validSlot).sort((a, b) => a - b);
	const missing = wanted.map((k) => faceDoorRow(k, mode)).filter((row) => !idPresent(row.id));
	if (missing.length === 0) {
		return { added: [], path: target };
	}

	seq.add(doc.createNode({ insert: missing }));
	mkdirSync(path.dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.tmp`;
	writeFileSync(temp, doc.toString().replace(/\n*$/, '\n'), 'utf-8');
	renameSync(temp, target);
	return { added: missing.map((row) => row.id), path: target };
}

/** Today's one-row spelling — `addFaceDoorRows(target, [1])`. Kept for the
 *  caller that only knows the bare floor (ADR-0137 D2: floor 1's row is unchanged). */
export function addFaceDoorRow(target = zaiPatchPath()) {
	return addFaceDoorRows(target, [1], 'build');
}
