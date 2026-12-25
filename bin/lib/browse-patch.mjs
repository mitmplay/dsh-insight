// The browser-browse row writer (ADR-0150 D1–D3, 2026-12-25): the `browse`
// CLI's MCP row, written by the bootstrap so a newcomer's ONE command gives
// the desk session its `mcp__browse__*` hands (README: "Nothing to configure
// to start" — now true for browsers, and across a home rebuild).
//
// This mirrors ~/.agents/skills/dsi-browse-setup/SKILL.md:80-91 (the Gate 3
// Cordis patch block the skill used to hand-write) — every field is kept;
// only `command` differs: the skill's L87 hardcodes /Users/wharsojo/.local/
// bin/browse, which is true on ONE machine. Rejected alternative: tell the
// operator to edit the patch by hand (the skill's old advice) — a README
// reader on a fresh slot has no such block, and a hand-written row is the
// one thing a bootstrap exists to retire (D8).
// D1 — written by `dsi dsh --sync` AND `dsi dsh --blueprints`, every slot,
//      whenever the `browse` CLI is on PATH. Rejected: bootstrap auto-install
//      of the npm package — a global install is the operator's act, not a
//      side effect of a launcher (D1). The absent case prints the cure line.
// D2 — the row is the skill's row, id for id: `browser-browse` /
//      @deepseek-ai/dsh-mcp-client / stdio / args [mcp] / cwd follows the
//      desk (a js-expr `process.cwd()` via the dialect's js-expr object).
// D3 — `command` is the ABSOLUTE path resolved NOW (`which browse`), never a
//      boot-time js-expr PATH walk: the row must say what it loads, and a js
//      expr in `command` would make the patch depend on the shell that
//      composed it. Rejected: a bare `browse` — the stdio spawn does not
//      inherit a login shell's PATH.
// Gate 1 (KB Q4, unchanged): a `--playwright-mcp` floor runs the in-process
//      glass brain and cannot hold both — that floor gets NO browse row, and
//      the launcher says so.
// The read / present / write mechanics are the kit's (patch-row-kit.mjs, D7):
// this module never spells the js tag nor the `insert:` wrapper, and never
// writes a bare `- id:` row. Operator row wins (kit D2). Throws
// BrowsePatchError on a bad argument / unknown verb; a kit PatchRowError on an
// unparsable file (the launcher turns both into exit 65).

import { appendRows, readPatch } from './patch-row-kit.mjs';

export class BrowsePatchError extends Error {}

/** The row exactly as the skill spells it, with `command` the resolved
 *  absolute path. `cwd` is the dialect's js-expr object — never a collapsed
 *  string (D11); the tag is attached on stringify by the kit's write.
 *  @param {string} command absolute path of the `browse` CLI
 *  @returns {{ id: string, name: string, config: Record<string, unknown> }} */
export function browseRow(command) {
	if (typeof command !== 'string' || command.trim() === '') {
		throw new BrowsePatchError(`browseRow: command must be a non-empty string (got ${JSON.stringify(command)})`);
	}
	return {
		id: 'browser-browse',
		name: '@deepseek-ai/dsh-mcp-client',
		config: {
			serverName: 'browse',
			transport: 'stdio',
			command,
			args: ['mcp'],
			env: {},
			cwd: { __jsExpr: 'process.cwd()' },
		},
	};
}

/** Pure: should THIS invocation write the browse row? Both verbs write when
 *  the CLI is on PATH; a `--playwright-mcp` floor (Gate 1) never does. The
 *  CLI-absent verdict is reported FIRST — its cure line is the actionable
 *  one, and a playwright floor without the CLI still owes the operator the
 *  install hint. Any other verb is a wiring bug — fail loud.
 *  @param {{ verb: string, onPath: boolean, playwrightMcp: boolean }} plan
 *  @returns {{ write: true } | { write: false, reason: 'cli-absent' | 'gate-1' }} */
export function planBrowseDoor({ verb, onPath, playwrightMcp }) {
	if (verb !== 'sync' && verb !== 'blueprints') throw new BrowsePatchError(`planBrowseDoor: unknown verb ${JSON.stringify(verb)} — expected 'sync' or 'blueprints'`);
	if (!onPath) return { write: false, reason: 'cli-absent' };
	if (playwrightMcp) return { write: false, reason: 'gate-1' };
	return { write: true };
}

/** Where is the `browse` CLI? `which browse` — the absolute path from its
 *  stdout when exit status is 0 and the answer starts with `/`; otherwise
 *  null (not installed, or a relative answer that is not a spawnable
 *  command). A spawn that throws is `null` too — a missing CLI is never a
 *  crash. Both the spawn and the platform are injected so the test needs no
 *  real PATH (`which` is POSIX; `platform` is read by the caller's tests).
 *  @param {typeof import('node:child_process').spawnSync} spawnSync
 *  @param {NodeJS.Platform} [platform]
 *  @returns {string | null} */
export function resolveBrowseCommand(spawnSync, platform = process.platform) {
	let out;
	try {
		out = spawnSync('which', ['browse'], { stdio: 'pipe' });
	} catch {
		return null;
	}
	if (!out || out.status !== 0 || !out.stdout) return null;
	const command = String(out.stdout).trim();
	return command.startsWith('/') ? command : null;
}

/** Append the browse row unless `browser-browse` is already present (bare or
 *  inside an earlier `- insert:` list — operator row wins). Returns
 *  { added, path } via the kit.
 *  @param {string} target explicit patch path
 *  @param {string} command absolute path of the `browse` CLI
 *  @returns {{ added: string[], path: string }} */
export function addBrowseRow(target, command) {
	return appendRows(readPatch(target), target, [browseRow(command)]);
}
