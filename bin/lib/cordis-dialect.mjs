// The one YAML dialect module for ~/.dsh/profiles/<profile>/cordis.patch.yml
// (ADR: The Packaged Insight 2026-09-11, amendment 2026-12-03, D11).
//
// That file is DSH's, not DSI's: its owner is DSH Include
// (@deepseek-ai/cordis-plugin-include, lib/index.js:398-409 at 1.2.0-alpha.2),
// which reads it as YAML 1.2 core schema plus ONE private tag, `!!js`, marking
// a JavaScript expression Include evaluates at boot (the browse bridge's
// `cwd: !!js process.cwd()`). A reader that does not know the tag warns on every
// launch AND collapses the value to a bare string a later write would persist.
//
// RULE (D11): every reader and writer of cordis.patch.yml in DSI imports these
// options from here; none inlines them. Muting the warning was rejected — it
// leaves the value collapsed. This file is the ONLY place under bin/ that may
// spell the tag.
//
// yaml 2.9 at the root is CommonJS and resolves from ESM as the default export;
// named imports are unreliable, so every class is taken from `Y`.

import Y from 'yaml';

const { parseDocument } = Y;

/** The JS-expression marker Include's loader tests for (`isJsExpr`).
 *  @param {unknown} value @returns {value is { __jsExpr: string }} */
export function isJsExpr(value) {
	return typeof value === 'object' && value !== null && typeof (/** @type {{ __jsExpr?: unknown }} */ (value)).__jsExpr === 'string';
}

/** Mirrors Include's `customTags` entry. On yaml 2.9.0 the public `stringify`
 *  prints the tag itself (`v: !!js <body>`) and asks the tag only for the
 *  scalar's BODY — so the callback returns the expression source verbatim.
 *  Include's `stringifyString(...)` call is its own build's way to produce
 *  the same bytes; that helper is not on 2.9.0's default export and the
 *  internal engine is not exported (`ERR_PACKAGE_PATH_NOT_EXPORTED`).
 *  @type {import('yaml').ScalarTag} */
export const JS_EXPR_TAG = {
	tag: 'tag:yaml.org,2002:js',
	identify: isJsExpr,
	resolve: (source) => ({ __jsExpr: source }),
	stringify: (item) => /** @type {{ __jsExpr: string }} */ (item.value).__jsExpr,
};

/** The YAML options for cordis.patch.yml — a mirror of Include's `yamlOptions`.
 *  @type {import('yaml').ParseOptions & import('yaml').DocumentOptions & import('yaml').SchemaOptions} */
export const CORDIS_YAML_OPTIONS = { schema: 'core', customTags: [JS_EXPR_TAG] };

/** Parse patch text as a Document in Include's dialect. Returns the Document;
 *  the caller decides what to do with `.errors` / `.warnings` — unlike Include,
 *  DSI does NOT throw on warnings: an unknown tag is the file owner's business
 *  and survives a document-level write untouched.
 *  @param {string} text @returns {ReturnType<typeof parseDocument>} */
export function parsePatchDocument(text) {
	return parseDocument(text, CORDIS_YAML_OPTIONS);
}
