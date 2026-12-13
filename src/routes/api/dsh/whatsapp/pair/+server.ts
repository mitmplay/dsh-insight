/**
 * api-dsh — POST & GET /api/dsh/whatsapp/pair (ADR-0117 D1)
 *
 * POST: guarded by requireBridgeToken (fail-closed 401 without valid dsitoken);
 *       accepts WhatsApp pairing transitions from whatsapp-bot.
 * GET:  loopback read-only snapshot (Cache-Control: no-store) for /pair UI & floor-cli.
 */
import { json } from '@sveltejs/kit';
import { requireBridgeToken } from '$lib/server/bridge-guard.js';
import { getWhatsAppPairRegistry, isValidBotName } from '$lib/server/whatsapp-pair-registry.js';

import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const POST: RequestHandler = async ({ request, setHeaders }) => {
	setHeaders(NO_STORE);
	const denied = requireBridgeToken(request);
	if (denied) return denied;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } }, { status: 400, headers: NO_STORE });
	}

	const res = getWhatsAppPairRegistry().upsert(body);
	if (!res.ok) {
		return json({ ok: false, error: { code: 'bad-payload', message: res.message } }, { status: 400, headers: NO_STORE });
	}
	return json({ ok: true, record: res.record }, { headers: NO_STORE });
};

export const GET: RequestHandler = async ({ url, setHeaders }) => {
	setHeaders(NO_STORE);
	const bot = url.searchParams.get('bot');
	const registry = getWhatsAppPairRegistry();
	if (bot !== null) {
		if (!isValidBotName(bot)) {
			return json({ ok: false, error: { code: 'bad-bot', message: 'invalid bot name' } }, { status: 400, headers: NO_STORE });
		}
		return json({ ok: true, record: registry.get(bot) }, { headers: NO_STORE });
	}
	return json({ ok: true, records: registry.list() }, { headers: NO_STORE });
};
