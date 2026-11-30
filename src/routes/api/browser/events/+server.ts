/**
 * /api/browser/events — the births-only SSE downstream (The Glass That
 * Announces Itself, ADR 2026-11-30 D2). A birth is the one moment no
 * client knows the id, so this route is registry-LEVEL: no id params, no
 * 400 arms — an empty stream is legal. Each successful open enqueues one
 * 'glass-born' frame carrying { id, ownerSessionId, headless }; the
 * cancel arm drops the onBirth listener (the stream route's cancel rule,
 * crash RCA 2026-09-24 lesson).
 */
import { browserRegistry } from '$lib/server/browser/registry.js';

// Copied VERBATIM from [id]/stream/+server.ts:13-23 — content-encoding:
// identity is NOT optional (the preview server's compression middleware
// gzip-BUFFERS text/event-stream and EventSource starves).
const SSE_HEADERS: Record<string, string> = {
	'content-type': 'text/event-stream',
	'cache-control': 'no-store',
	connection: 'keep-alive',
	'x-accel-buffering': 'no',
	// the preview server's compression middleware gzip-BUFFERS text/event-stream
	// when the client sends Accept-Encoding: gzip — EventSource starves (frames
	// sat in the zlib buffer for seconds). Declaring identity claims the
	// encoding slot first and the middleware passes the stream through.
	'content-encoding': 'identity'
};

// Same frame shape as stream/+server.ts:25-27.
function sse(event: string, data: unknown): string {
	return 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
}

export const GET = (ctx: { url: URL }): Response => {
	// ?born=1 is accepted and ignored — the query names intent, the stream
	// itself is already births-only. A malformed/absent query still streams.
	void ctx.url.searchParams.get('born');

	const encoder = new TextEncoder();
	const state = { closed: false };
	let off: (() => void) | null = null;

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const push = (chunk: string) => {
				if (state.closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					// controller died (client gone) — behave like cancel
					state.closed = true;
					off?.();
					off = null;
				}
			};
			// Registry-level subscription (D1) — NOT per-session; one frame
			// per glass birth, ownerSessionId undefined is still delivered
			// (the page filters ownerless births per D5).
			off = browserRegistry.onBirth((birth) => push(sse('glass-born', birth)));
		},
		cancel() {
			state.closed = true;
			off?.();
			off = null;
		}
	});
	return new Response(stream, { headers: SSE_HEADERS });
};
