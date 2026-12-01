/**
 * /api/browser — the session table (Wave 1 task 1.4).
 * GET lists sessions; POST opens a new headed browser session (D2/D5) and
 * returns { id, port }. The registry owns every refusal.
 *
 * D2 of ADR 2026-11-30 (The Grammar's Third Door): GET accepts an optional
 * ?ownerSessionId= filter and answers { sessions: [<that owner's live
 * sessions>] } — the caller speaks only the key it naturally has (its own
 * session id); no owner match is a LEGAL-EMPTY list (the born ADR's
 * pattern). WITHOUT the param the answer is byte-identical to the
 * unfiltered list (existing consumers unchanged).
 */
import { json } from '@sveltejs/kit';

import { browserRegistry } from '$lib/server/browser/registry.js';

export const GET = (event?: { url?: URL | string }): Response => {
	// D2: optional owner filter — a conversation resolves its OWN glass by
	// ownership; absent param keeps the full list byte-identical.
	const owner = event?.url ? new URL(event.url).searchParams.get('ownerSessionId') : null;
	const sessions = browserRegistry.list();
	if (owner === null) return json({ sessions });
	return json({ sessions: sessions.filter((s) => s.ownerSessionId === owner) });
};

export const POST = async (event?: { request?: Request }): Promise<Response> => {
	try {
		// BUGFIX round 11 (operator: glass born desktop-scale): the opener
		// measures its BrowserContent box BEFORE this POST and passes it —
		// the glass is born at the size of the panel it will live in.
		let width: number | undefined;
		let height: number | undefined;
		let ownerSessionId: string | undefined;
		let headedOpen: boolean | undefined;
		try {
			const body = event?.request ? (await event.request.json()) as { width?: number; height?: number; ownerSessionId?: string; headedOpen?: boolean } : {};
			if (typeof body.width === 'number' && body.width >= 200) width = Math.round(body.width);
			if (typeof body.height === 'number' && body.height >= 120) height = Math.round(body.height);
			// ADR-0045 amendment 3 D7 — the panel declares WHOSE glass this is;
			// drivers match their DSH_SESSION_ID against it (never registry index).
			if (typeof body.ownerSessionId === 'string' && body.ownerSessionId) ownerSessionId = body.ownerSessionId;
			// ADR-0046 D0: the Shift+Click gesture - only an explicit true clones.
			if (body.headedOpen === true) headedOpen = true;
		} catch { /* empty body — defaults apply */ }
		const info = await browserRegistry.open({ width, height, ownerSessionId, headedOpen });
		return json(info);
	} catch (e) {
		return json({ error: 'OPEN_FAILED', message: (e as Error).message }, { status: 500 });
	}
};
