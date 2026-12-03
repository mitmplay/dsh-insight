/**
 * dsi-cordis-dialect unit tests — the one YAML options module for
 * cordis.patch.yml (ADR: The Packaged Insight 2026-09-11, amendment
 * 2026-12-03, D11). Pins: the !!js tag parses without a warning, re-emits
 * verbatim, an UNKNOWN tag also survives a document round-trip (DSI does not
 * throw on warnings — Include does), and the tag prints on stringify.
 *
 * The fixture is the operator's real browse block (captured 2026-12-03 as a
 * literal from ~/.dsh/profiles/web/cordis.patch.yml:50-56 — never read from
 * disk at test time; the real file is off-limits to probes).
 */
import { describe, it, expect } from 'vitest';
import Y from 'yaml';

import { CORDIS_YAML_OPTIONS, isJsExpr, parsePatchDocument } from '../../bin/lib/cordis-dialect.mjs';

describe('cordis-dialect (D11) — Include\'s !!js dialect, mirrored once', () => {
	it('(a) parses cwd: !!js process.cwd() with zero warnings and a { __jsExpr } value', () => {
		const doc = parsePatchDocument('- insert:\n    id: browser-browse\n    config:\n      cwd: !!js process.cwd()\n');
		expect(doc.errors).toHaveLength(0);
		expect(doc.warnings).toHaveLength(0);
		const entry = (doc.toJS() as { insert: { config: { cwd: unknown } } }[])[0];
		expect(entry.insert.config.cwd).toEqual({ __jsExpr: 'process.cwd()' });
	});

	it('(b) doc.toString() re-emits the !!js line verbatim', () => {
		const text = '- insert:\n    id: browser-browse\n    config:\n      cwd: !!js process.cwd()\n';
		const out = parsePatchDocument(text).toString();
		expect(out).toContain('cwd: !!js process.cwd()');
		// the document API keeps the source's own text; the final newline is the
		// document's chomp, so compare line-wise.
		expect(out.trimEnd()).toBe(text.trimEnd());
	});

	it('(c) a foreign !!weird tag survives doc.toString() byte-for-byte — one warning, DSI does not throw', () => {
		const text = '- id: weird\n  config:\n    knob: !!weird foo\n';
		const doc = parsePatchDocument(text);
		expect(doc.errors).toHaveLength(0);
		expect(doc.warnings).toHaveLength(1);
		expect(doc.warnings[0].code).toBe('TAG_RESOLVE_FAILED');
		expect(doc.toString()).toBe(text);
	});

	it('(d) stringify prints { __jsExpr } as a: !!js x', () => {
		expect(Y.stringify({ a: { __jsExpr: 'x' } }, CORDIS_YAML_OPTIONS)).toBe('a: !!js x\n');
	});

	it('(e) no process warning fires for !!js (emitWarning is deferred — await setImmediate)', async () => {
		const seen: { code?: string; message: string }[] = [];
		const handler = (w: { code?: string; message: string }) => { seen.push(w); };
		process.on('warning', handler);
		try {
			parsePatchDocument('- insert:\n    id: browser-browse\n    config:\n      cwd: !!js process.cwd()\n').toString();
			await new Promise<void>((r) => setImmediate(r));
		} finally {
			process.off('warning', handler);
		}
		expect(seen.filter((w) => w.code === 'TAG_RESOLVE_FAILED' && w.message.includes('2002:js'))).toHaveLength(0);
	});

	it('isJsExpr recognises only { __jsExpr: string }', () => {
		expect(isJsExpr({ __jsExpr: 'x' })).toBe(true);
		expect(isJsExpr({ __jsExpr: 1 })).toBe(false);
		expect(isJsExpr('x')).toBe(false);
		expect(isJsExpr(null)).toBe(false);
	});
});
