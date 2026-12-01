/**
 * born-hub — the glass-births ear (The Glass That Announces Itself,
 * ADR 2026-11-30 D2; transport amended by ADR-0088 D1). The glass-born
 * channel rides THE page's ONE floor EventSource (/api/floor/stream):
 * the FIRST subscriber joins the wire, the LAST unsubscribe releases the
 * channel attach (the floor hub owns the connection, its refcount across
 * ALL channels, and the reconnect ladder — this module holds no private
 * socket and imports nothing from another domain's services).
 *
 * Module state is pinned on globalThis so vitest/vite HMR cannot strand
 * the wire attach (the same home the server registry gives birthListeners).
 */

/** One `glass-born` SSE frame (the registry's onBirth payload). */
export interface GlassBornFrame {
	/** The browser-session registry id. */
	id: string;
	/** The owning conversation's session id; undefined = ownerless/headless-birth.
	 *  The page's open rule ignores ownerless frames (ADR D5). */
	ownerSessionId?: string;
	/** ADR-0087 D1 — the harness owner id translated to the live conversation
	 *  session id (server-side, at birth). The D5 liveness check and the D4
	 *  dedup key match on this value when present, falling back to
	 *  ownerSessionId for pre-amendment births. */
	conversationId?: string;
	/** True = disposable headless profile (still fully drivable). */
	headless: boolean;
}

/** The floor panel facts shouldOpenGlassPanel reads — structural, so tests
 *  and the page can pass their own panel rows without a registry import. */
export interface GlassPanelFact {
	kind: string;
	openedBy?: string;
}

// The floor wire (ADR-0088 D1): glass births ride THE page EventSource —
// this module holds no private socket anymore. The floor client hub owns
// the connection, the refcount, and the reconnect ladder; this module
// owns only its listener fan-out and the frame shape check.
import { subscribeFloorChannel, resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';

/** HMR-safe module state (globalThis pin — registry.ts birthListeners rule). */
interface BornHubState {
	listeners: Set<(frame: GlassBornFrame) => void>;
	/** The floor-wire unsubscribe; null while no subscriber remains. */
	offFloor: (() => void) | null;
}
function state(): BornHubState {
	const g = globalThis as { __DSI_GLASS_BORN_HUB__?: BornHubState };
	return (g.__DSI_GLASS_BORN_HUB__ ??= { listeners: new Set(), offFloor: null });
}

/** The hub is wanted while ANY subscriber remains. */
function hasSubscribers(): boolean {
	return state().listeners.size > 0;
}

/** One demultiplexed floor frame on the glass-born channel: validate the
 *  GlassBornFrame shape and fan it out; a malformed frame is dropped,
 *  never thrown into the wire (a listener bomb must not break the hub —
 *  the registry broadcast's tolerance rule). */
function onFloorBornFrame(data: unknown): void {
	let frame: GlassBornFrame;
	try {
		frame = data as GlassBornFrame;
	} catch {
		return;
	}
	if (frame === null || typeof frame !== 'object') return;
	if (typeof frame?.id !== 'string' || typeof frame.headless !== 'boolean') return;
	for (const cb of [...state().listeners]) {
		try {
			cb(frame);
		} catch {
			// a listener bomb never breaks the hub
		}
	}
}

/**
 * Subscribe to glass births (ADR-0088 D1): the first subscriber joins the
 * floor wire's glass-born channel; the last unsubscribe releases it.
 * @returns the unsubscribe.
 */
export function subscribeGlassBorn(handler: (frame: GlassBornFrame) => void): () => void {
	const st = state();
	st.listeners.add(handler);
	if (st.offFloor === null) {
		// ADR-0088 D1: the births channel rides THE floor wire — the first
		// subscriber JOINS the page's one EventSource (or opens it if this is
		// the page's first floor consumer).
		st.offFloor = subscribeFloorChannel<GlassBornFrame>('glass-born', undefined, onFloorBornFrame);
	}
	return () => {
		st.listeners.delete(handler);
		if (!hasSubscribers()) {
			// the last unsubscribe releases the channel attach — the floor hub
			// keeps the connection alive iff OTHER channels still hold it (its
			// own refcount decides; this module owns no socket to close)
			state().offFloor?.();
			state().offFloor = null;
		}
	};
}

/**
 * The ADR D3 open rule, pure (karpathy weakest-point extraction):
 *  - no ownerSessionId → false (headless/invisible birth, D5);
 *  - a browser panel with openedBy === ownerSessionId already on the floor
 *    → false (D4 dedup — keyed by openedBy, NOT "any browser panel");
 *  - the owner conversation not live on this floor → false (D5);
 *  - else true — the caller opens the panel with openedBy = ownerSessionId.
 */
export function shouldOpenGlassPanel(
	frame: GlassBornFrame,
	liveOwnerIds: ReadonlySet<string> | readonly string[],
	panels: readonly GlassPanelFact[]
): boolean {
	const liveHas =
		liveOwnerIds instanceof Set
			? (id: string) => (liveOwnerIds as ReadonlySet<string>).has(id)
			: (id: string) => (liveOwnerIds as readonly string[]).includes(id);
	if (frame.ownerSessionId === undefined) return false;
	// ADR-0087 D1: the match key is the conversation translation when the
	// birth carries one, else the raw owner id (exact-match only — no fuzzy).
	const matchKey = frame.conversationId ?? frame.ownerSessionId;
	if (panels.some((p) => p.kind === 'browser' && p.openedBy === matchKey)) return false;
	if (!liveHas(matchKey)) return false;
	return true;
}

/** Test-only: tear everything down (file isolation). */
export function resetGlassBornHubForTests(): void {
	state().offFloor?.();
	state().offFloor = null;
	state().listeners.clear();
	resetFloorStreamHubForTests();
}