/**
 * /api/glass/stream — ONE SSE per tab for every glass mirror (ADR-0152 D2).
 * A thin GET over floor/glass-wire.server's openGlassSubscriptions: the
 * framing, per-sub contract (refusal, fromSeq resume, active re-bind, the
 * died announcement, reaper liveness) and the cancel/abort arms are
 * documented there. Glass frames never ride the control hub.
 */
import { parseFloorSubs } from '$lib/services/floor/stream-hub.server.js';
import { openGlassSubscriptions, SSE_HEADERS } from '$lib/services/floor/glass-wire.server.js';

export const GET = ({ url, request }: { url: URL; request: Request }): Response => {
	const subs = parseFloorSubs(url.searchParams.get('subs') ?? null);
	const encoder = new TextEncoder();
	const state = { closed: false };
	let teardown: () => void = () => undefined;

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const push = (frame: { channel: string; data: unknown }): void => {
				if (state.closed) return;
				try {
					controller.enqueue(encoder.encode('data: ' + JSON.stringify(frame) + '\n\n'));
				} catch {
					state.closed = true; // the client went away — release every subscriber
					teardown();
				}
			};
			teardown = openGlassSubscriptions(subs, push);
			request.signal.addEventListener('abort', teardown);
		},
		cancel() {
			state.closed = true;
			teardown();
		}
	});
	return new Response(stream, { headers: SSE_HEADERS });
};
