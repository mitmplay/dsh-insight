/**
 * api-dsh — POST /api/dsh/whatsapp/pair/retry (ADR: The Refresh That Re-Pairs, D1-D5)
 *
 * Same-origin browser POST that re-pairs a WhatsApp bot by spawning the floor
 * CLI (`dsi-whatsapp pair`) — the one-click fresh-QR path behind /pair's New QR
 * button. Guarded by origin (no dsitoken on the page); the existing bridge-token
 * pair route is untouched.
 */
import { json } from '@sveltejs/kit';
import { BOT_NAME_RE, runBotFloorCli } from '$lib/server/bots/floor-runner.js';
import { isSameOrigin } from '$lib/server/bots/pair-retry-guard.js';

import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const POST: RequestHandler = async ({ request, url, setHeaders }) => {
	setHeaders(NO_STORE);
	const origin = request.headers.get('origin');
	if (!isSameOrigin(origin, url.host)) {
		return json(
			{ ok: false, error: { code: 'cross-origin', message: 'Origin does not match the request host' } },
			{ status: 403, headers: NO_STORE }
		);
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } }, { status: 400, headers: NO_STORE });
	}
	const raw = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
	const bot = raw.bot;
	const slot = raw.slot === undefined ? 1 : raw.slot;
	if (typeof bot !== 'string' || !BOT_NAME_RE.test(bot) || typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > 9) {
		return json(
			{ ok: false, error: { code: 'bad-args', message: 'bot must match ^[a-z][a-z0-9-]{0,31}$ and slot must be an integer 1..9' } },
			{ status: 400, headers: NO_STORE }
		);
	}

	const res = await runBotFloorCli('whatsapp', { verb: 'pair', bot, slot });
	if (!res.ok) {
		return json({ ok: false, output: res.output }, { status: 502, headers: NO_STORE });
	}
	return json({ ok: true, output: res.output }, { headers: NO_STORE });
};
