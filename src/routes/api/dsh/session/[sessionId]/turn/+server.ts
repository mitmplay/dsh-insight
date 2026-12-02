/**
 * api-dsh — GET /api/dsh/session/[sessionId]/turn  (ADR-0090 D2, NEW)
 *
 * Long-poll on the host's own `running` flag (the same flag the page's
 * running chip reads): idle → {ok:true, running:false} at once; busy →
 * held open, re-checked every 250 ms, up to 25 s → {ok:true, running:false}
 * when the turn ends or {ok:true, running:true} on timeout so the client
 * re-polls. One server-side definition of 'turn ended' (ADR-0090 D2).
 * Guarded (requireBridgeToken, fail closed).
 */

import { json } from '@sveltejs/kit';
import { getDshConnection } from '$lib/server/dsh-connection';
import { requireBridgeToken } from '$lib/server/bridge-guard.js';

import type { RequestHandler } from './$types';

// +server.ts may export ONLY handlers (SvelteKit validates every other name at
// request time — observed live 2026-12-02). Tests pin the timing through behaviour.
const TURN_POLL_MS = 250;
const TURN_TIMEOUT_MS = 25_000;

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

export const GET: RequestHandler = async ({ params, request, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });
	const denied = requireBridgeToken(request);
	if (denied) return denied;

	const sessionId = params.sessionId;
	const conn = getDshConnection();
	conn.ensureDownlinks();
	conn.subscribe(sessionId);

	const idle = (): Response => json({ ok: true, running: false });
	if (!conn.isRunning(sessionId)) return idle();

	const deadline = Date.now() + TURN_TIMEOUT_MS;
	while (Date.now() < deadline) {
		await sleep(TURN_POLL_MS);
		if (!conn.isRunning(sessionId)) return idle();
	}
	return json({ ok: true, running: true });
};
