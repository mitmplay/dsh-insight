import { describe, expect, it } from 'vitest';

import { DsiClientError } from '../src/dsi-client.ts';
import { CAUSE_MAX, refusalLine, stripForChat } from '../src/refusal-line.ts';

// 1.2-T(a) — the RCA's own refusal (bot log line 240, 2026-12-18), verbatim head. This is the ONE
// place a machine path is allowed: it is the leaked path the stripper exists to remove.
const RCA =
	'DSI 502 gateway/internal: DSH RPC gateway/internal: resume failed for session "session-3fc0d2e0-85c2-4bb8-927d-30225478dd5b": RemoteError: tool-dispatch (@local/dsh-tool-dispatch): tool-dispatch: could not load @deepseek-ai/dsh-tools, @deepseek-ai/dsh-brand, @deepseek-ai/dsh-llm from the harness — anchors tried: /Users/wharsojo/.local/share/fnm/node-versions/v26.15.0/installation/bin/dsh (Cannot find module \'@deepseek-ai/dsh-tools\') — fix: set \'hostAnchor\' in the preset row';

describe('refusalLine — the bubble sentence (ADR-0132 D2)', () => {
	it('(a) the RCA refusal: cause is the host\'s sentence, no path, no version, no session id, ≤200 chars ending …', () => {
		const { cause, hint } = refusalLine(new DsiClientError(502, 'gateway/internal', RCA.slice('DSI 502 gateway/internal: '.length)), 'dsi-telegram --probe');
		expect(cause.startsWith('resume failed for session "…": RemoteError: tool-dispatch (@local/dsh-tool-dispatch): tool-dispatch: could not load')).toBe(true);
		expect(cause).not.toContain('/Users/');
		expect(cause).not.toContain('v26.15.0');
		expect(cause).not.toContain('session-3fc0');
		expect(cause.length).toBeLessThanOrEqual(CAUSE_MAX);
		expect(cause.endsWith('…')).toBe(true);
		expect(hint).toBe('dsi-telegram --probe');
	});

	it('(b) a non-DsiClientError → unknown error, no hint — whatever it is', () => {
		expect(refusalLine(new Error('DSI 502 x: secret /a/b.js'), 'dsi-telegram --probe')).toEqual({ cause: 'unknown error', hint: null });
		expect(refusalLine('raw-failure', 'dsi-whatsapp --probe')).toEqual({ cause: 'unknown error', hint: null });
		expect(refusalLine(undefined, 'x')).toEqual({ cause: 'unknown error', hint: null });
	});

	it('(c) a token-shaped run is masked; a 23-char id is left alone (the boundary)', () => {
		const err = new DsiClientError(502, 'bad_gateway', 'token abcdefghijklmnopqrstuvwx rejected');
		expect(refusalLine(err, null)).toEqual({ cause: 'token … rejected', hint: null });
		expect(stripForChat('id abcdefghijklmnopqrstuvw stays')).toBe('id abcdefghijklmnopqrstuvw stays');
	});

	it('(d) a clean sentence is the identity', () => {
		expect(stripForChat('this model cannot read images (reason code in details)')).toBe('this model cannot read images (reason code in details)');
		// By the same rule (step 5) a 24+ char UPPER_SNAKE reason code is token-shaped and is masked — pinned, not hidden.
		expect(stripForChat('MODEL_DOES_NOT_SUPPORT_IMAGES: no images')).toBe('…: no images');
	});

	it('(e) a multi-line message keeps the first line only; the DSI and DSH prefixes come off; the bundle names survive the token mask', () => {
		const err = new DsiClientError(502, 'bad_gateway', 'DSH RPC bad_gateway: could not load @local/dsh-tool-dispatch\n    at /repo/src/x.ts:1:1');
		expect(refusalLine(err, 'dsi-whatsapp --probe')).toEqual({ cause: 'could not load @local/dsh-tool-dispatch', hint: 'dsi-whatsapp --probe' });
		expect(refusalLine(new DsiClientError(503, 'host/offline', 'plain'), 'h')).toEqual({ cause: 'plain', hint: 'h' });
	});

	it('paths lose their directories; a URL is not a path; a home-relative path is stripped too; the cap ends with …', () => {
		expect(stripForChat('cannot read /Users/x/y/z.js')).toBe('cannot read z.js');
		expect(stripForChat('cannot read ~/secrets/creds.json')).toBe('cannot read creds.json');
		expect(stripForChat('POST http://127.0.0.1:5175/api/dsh/prompt failed')).toBe('POST http://127.0.0.1:5175/api/dsh/prompt failed');
		const long = stripForChat('word '.repeat(120));
		expect(long).toHaveLength(CAUSE_MAX);
		expect(long.endsWith('…')).toBe(true);
	});
});
