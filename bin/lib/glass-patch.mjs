// The glass client row writer (ADR-0150 D4, 2026-12-25): the row that gives
// the desk session its `mcp__glass-browser__*` hands, written by the
// bootstrap so a Browser panel the operator opens is drivable from the
// session without a preset mount.
//
// The shape is the preset's own — plugins/dsh-app-dev-preset/cordis.patch.yml
// :226-235 (`preset-app-dev-glass-browser-mcp` / streamable-http /
// serverName glass-browser / the GLASS_BRAIN_URL url). Rejected alternative
// (D4): MOUNT dsh-app-dev-preset to inherit the row. The preset is a whole
// app-dev bundle — mounting it for one row changes the blast radius of every
// other entry it carries and of every future edit to it, and a profile that
// mounts a same-named bundle from elsewhere is allowed to skip it
// (ADR-0111 D6) — the row would still not be guaranteed. So the preset is
// NOT mounted; the bootstrap writes the one row the operator needs. The
// preset's own comments above the row are the preset's — this writer emits
// the row, not the comments.
// The url is the dialect's js-expr object (`process.env.GLASS_BRAIN_URL ??
// 'http://127.0.0.1:8115/sse'` — The Stamped Floor, ADR 2026-11-05 D2: the
// floor stamps its brain URL at spawn, a bare boot keeps 8115), never a
// collapsed string (D11); the tag is attached on stringify by the kit's write.
// The read / present / write mechanics are the kit's (patch-row-kit.mjs, D7):
// this module never spells the js tag nor the `insert:` wrapper, and never
// writes a bare `- id:` row. Operator row wins (kit D2). A kit PatchRowError
// on an unparsable file is the launcher's exit 65.

import { appendRows, readPatch } from './patch-row-kit.mjs';

/** The preset's glass client row, verbatim in id, name and config. */
export const GLASS_ROW = {
	id: 'preset-app-dev-glass-browser-mcp',
	name: '@deepseek-ai/dsh-mcp-client',
	config: {
		transport: 'streamable-http',
		serverName: 'glass-browser',
		url: { __jsExpr: "process.env.GLASS_BRAIN_URL ?? 'http://127.0.0.1:8115/sse'" },
	},
};

/** Append the glass row unless it is already present (bare or inside an
 *  earlier `- insert:` list — operator row wins). Returns { added, path }.
 *  @param {string} target explicit patch path
 *  @returns {{ added: string[], path: string }} */
export function addGlassRow(target) {
	return appendRows(readPatch(target), target, [GLASS_ROW]);
}
