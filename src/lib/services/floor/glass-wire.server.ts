/**
 * floor/glass-wire.server — the glass wire's SERVER side (ADR-0152 D2): one
 * SSE (/api/glass/stream) for every glass mirror in a tab. The route
 * (src/routes/api/glass/stream/+server.ts) is a thin GET over
 * openGlassSubscriptions — SvelteKit allows only request-handler exports
 * from a +server.ts (the live gate caught the first cut 500ing).
 *
 * Frames are ONE unnamed data line each — `{ channel: 'glass', data: { glassId,
 * event, ... } }` — the per-id route's events (/api/browser/[id]/stream)
 * re-tagged by glassId: `frame` (seq + jpeg base64 + metadata) and `died`.
 * A refused sub answers ONE `{ channel: '__glass__', data: { error, glassId } }`
 * frame and the stream keeps serving the rest (the floor hub's tolerance
 * idiom). Subscribe grammar is the control hub's: ?subs= is a URI-encoded
 * JSON array of { channel: 'glass', payload: { glassId, fromSeq } } — parsed
 * by parseFloorSubs (types imported, never copied).
 *
 * Why its own wire and not the control hub (ADR-0152 §4): SSE delivers in
 * order per connection and glass frames are tens-of-KB JPEGs — on the hub
 * they would delay the terminal's small frames. The control hub stays the
 * small-frame wire; this one carries only glass.
 *
 * Per sub, the per-id route's contract is kept whole:
 *  - peek refusal (NO_SESSION → 404, else 403) → the __glass__ error frame;
 *  - ?fromSeq resume: the relay's latest frame is replayed only when newer
 *    than fromSeq (a late attacher never re-paints a frame it already has);
 *  - the stream follows the ACTIVE pointer (D5 amendment 2026-10-27): a
 *    registry-side switch re-binds to the new face's relay, pushing its
 *    latest frame as the boundary;
 *  - death is ANNOUNCED (Ghost Glass Fix 2): one `died` frame, then THAT sub
 *    is removed — the other glasses on the wire keep flowing;
 *  - reaper liveness (ADR-0030 D2): noteStreamOpen per sub, noteStreamClose
 *    on its release.
 * Cancel arm + request abort drop every subscriber — a client going away
 * must never leave a relay pushing into a dead controller (crash RCA
 * 2026-09-24).
 */
import { browserRegistry, BrowserRegistryRefusal } from '$lib/server/browser/registry.js';
import type { BrowserRelay, RelayFrame } from '$lib/server/browser/relay.js';
import { parseFloorSubs, type FloorFrame, type FloorSub } from './stream-hub.server.js';

/** Copied VERBATIM from browser/[id]/stream/+server.ts (comment included):
 *  the preview server's compression middleware would gzip-buffer SSE. */
export const SSE_HEADERS: Record<string, string> = {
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

/** One parsed glass subscription. */
export interface GlassSub {
	glassId: string;
	fromSeq: number;
}

/** Read { glassId, fromSeq } off a sub payload — glassId '' marks a bad sub. */
export function parseGlassSub(payload: unknown): GlassSub {
	const p = (payload ?? {}) as { glassId?: unknown; fromSeq?: unknown };
	const glassId = typeof p.glassId === 'string' ? p.glassId : '';
	const n = typeof p.fromSeq === 'number' ? p.fromSeq : Number(p.fromSeq ?? 0);
	return { glassId, fromSeq: Number.isNaN(n) ? 0 : n };
}

type Push = (frame: FloorFrame) => void;

/**
 * Attach every sub. Returns the teardown that releases them all (the route's
 * cancel arm and request abort call it — no subscriber outlives its wire).
 * `onDrop` runs when a sub removes ITSELF (death): the route forgets it.
 */
export function openGlassSubscriptions(subs: readonly FloorSub[], push: Push, onDrop: (glassId: string) => void = () => undefined): () => void {
	// one slot per SUB (two subs may name one glass with different resume
	// seqs — each releases only itself)
	const live = new Set<() => void>();
	const attach = (sub: FloorSub): void => {
		const slot: { release: () => void } = { release: () => undefined };
		live.add(() => slot.release());
		const { glassId, fromSeq } = parseGlassSub(sub.payload);
		if (!glassId) {
			push({ channel: '__glass__', data: { error: 'bad-sub', glassId } });
			return;
		}
		try {
			browserRegistry.peek(glassId);
		} catch (err) {
			if (err instanceof BrowserRegistryRefusal) {
				push({ channel: '__glass__', data: { error: err.code, glassId } });
				return;
			}
			throw err;
		}
		browserRegistry.noteStreamOpen(glassId);
		let current: BrowserRelay | null = null;
		let off: (() => void) | null = null;
		let offActive: (() => void) | null = null;
		let offDeath: (() => void) | null = null;
		let released = false;
		const emit = (event: string, data: Record<string, unknown>): void => {
			push({ channel: 'glass', data: { ...data, glassId, event } });
		};
		const bind = (): void => {
			let relay: BrowserRelay;
			try {
				relay = browserRegistry.relay(glassId);
			} catch {
				return; // closing / no handle yet — keep the old face
			}
			if (relay === current) return;
			off?.();
			current = relay;
			const latest = relay.latestFrame();
			if (latest && latest.seq > fromSeq) emit('frame', latest as unknown as Record<string, unknown>);
			off = relay.subscribe((f: RelayFrame) => emit('frame', f as unknown as Record<string, unknown>));
		};
		const release = (): void => {
			if (released) return;
			released = true;
			off?.();
			offActive?.();
			offDeath?.();
			browserRegistry.noteStreamClose(glassId);
			// the slot removes itself: a release is idempotent, and a dead sub
			// must not be released twice by the teardown
		};
		bind();
		offActive = browserRegistry.onActiveChange(glassId, () => bind());
		offDeath = browserRegistry.onDeath(glassId, (reason) => {
			// the announcement goes out first, then the sub is removed
			emit('died', { reason });
			release();
			onDrop(glassId);
		});
		slot.release = release;
	};
	for (const sub of subs) {
		if (sub.channel !== 'glass') {
			push({ channel: '__glass__', data: { error: 'unknown-channel', channel: sub.channel } });
			continue;
		}
		attach(sub);
	}
	return () => {
		for (const release of [...live.values()]) release();
	};
}

