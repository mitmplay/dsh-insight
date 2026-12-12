import { createHash, timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';

import { readTelegramConfig } from './telegram-config.js';

export const BRIDGE_UNAUTHORIZED_BODY = {
	ok: false,
	error: { code: 'unauthorized', message: 'bridge token missing or invalid' }
} as const;

/**
 * Timing-safe equality without leaking length via early return: both sides
 * are hashed to a fixed 32-byte digest before timingSafeEqual.
 */
function tokensMatch(presented: string, expected: string): boolean {
	const a = createHash('sha256').update(presented, 'utf-8').digest();
	const b = createHash('sha256').update(expected, 'utf-8').digest();
	return timingSafeEqual(a, b);
}

/**
 * ADR-0090 D3 (amended ADR-0116 D1) — the guard shared by the two bridge
 * routes (POST session/:id/file, GET session/:id/turn), authenticating
 * against top-level `dsitoken` (uncached). Fail CLOSED: a missing header, a
 * non-Bearer scheme, a mismatch, or an EMPTY configured `dsitoken` all answer
 * 401 {ok:false,error:{code:'unauthorized'}}. Returns null when the caller
 * may proceed.
 */
export function requireBridgeToken(request: Request, configPath?: string): Response | null {
	const header = request.headers.get('authorization');
	const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
	const expected = readTelegramConfig(configPath).token;
	if (expected.length === 0 || presented.length === 0 || !tokensMatch(presented, expected)) {
		return json(BRIDGE_UNAUTHORIZED_BODY, { status: 401 });
	}
	return null;
}
