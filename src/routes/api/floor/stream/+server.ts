/**
 * /api/floor/stream — THE ONE multiplexed floor SSE stream (ADR-0088 D1).
 *
 * Plain terms: instead of four permanent EventSources (glass births,
 * terminal hub, jobs roster, jobs follow) filling Chrome's 6-per-host
 * HTTP/1.1 budget and starving the floor's own request traffic, every
 * floor live channel rides this ONE connection, each frame tagged with
 * its channel; the page-side hub demuxes by tag.
 *
 * GET  ?subs=<uri-encoded JSON array of { channel, payload? }> — the
 *      subscriptions. An accepted sub answers one ack frame on its
 *      channel; an unknown channel answers one __floor__ error frame;
 *      malformed/absent subs is an empty (legal) stream.
 * POST { requestId, sessionId } — a cold-request (D2): the session tail
 *      resolves through the EXTRACTED route logic and the reply rides
 *      the wire as a cold-reply frame (the body never takes an HTTP
 *      response leg). Requester matches by requestId.
 *
 * Cancel arm (crash RCA 2026-09-24 rule): the ReadableStream cancel and
 * the request abort BOTH drop every channel attach — no live listener
 * enqueues into a dead controller.
 */
import { json } from '@sveltejs/kit';

import { openFloorSubscriptions, parseFloorSubs, answerColdRequest } from '$lib/services/floor/stream-hub.server.js';

// Copied VERBATIM from the births route — content-encoding: identity is
// NOT optional (the preview server's compression middleware gzip-BUFFERS
// text/event-stream and EventSource starves).
const SSE_HEADERS: Record<string, string> = {
	'content-type': 'text/event-stream',
	'cache-control': 'no-store',
	connection: 'keep-alive',
	'x-accel-buffering': 'no',
	'content-encoding': 'identity'
};

export const GET = (ctx: { url: URL; request?: Request }): Response => {
	const subs = parseFloorSubs(ctx.url.searchParams.get('subs'));

	const encoder = new TextEncoder();
	const state = { closed: false };
	let off: (() => void) | null = null;

	const release = () => {
		state.closed = true;
		off?.();
		off = null;
	};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const enqueue = (chunk: string) => {
				if (state.closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					// controller died (client gone) — behave like cancel
					release();
				}
			};
			// One attach set for the whole connection — every channel listener
			// dies with it (cancel arm).
			off = openFloorSubscriptions(subs, (frame) => enqueue('data: ' + JSON.stringify(frame) + '\n\n'));
			// The client goes away and the platform aborts the request —
			// release the listeners and close the body (the roster route's rule).
			ctx.request?.signal.addEventListener('abort', () => {
				release();
				try {
					controller.close();
				} catch {
					// already cancelled or closed — nothing left to hand the reader
				}
			});
		},
		cancel() {
			release();
		}
	});
	return new Response(stream, { headers: SSE_HEADERS });
};

interface ColdRequestBody {
	requestId?: unknown;
	sessionId?: unknown;
}

export const POST = async ({ request }: { request: Request }): Promise<Response> => {
	let body: ColdRequestBody;
	try {
		body = (await request.json()) as ColdRequestBody;
	} catch {
		return json({ ok: false, error: { code: 'bad-body', message: 'a JSON body is required' } }, { status: 400 });
	}
	const requestId = typeof body.requestId === 'string' && body.requestId.length > 0 ? body.requestId : '';
	const sessionId = typeof body.sessionId === 'string' && body.sessionId.length > 0 ? body.sessionId : '';
	if (!requestId || !sessionId) {
		return json({ ok: false, error: { code: 'bad-cold-request', message: 'requestId and sessionId are required' } }, { status: 400 });
	}
	// Fire — the reply rides the wire (cold-reply channel); a failing tail
	// answers load:null there (the dead-card path), never a hung loader.
	await answerColdRequest(requestId, sessionId);
	return json({ ok: true });
};