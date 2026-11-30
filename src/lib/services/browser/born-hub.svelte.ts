/**
 * born-hub — the glass-births SSE ear (The Glass That Announces Itself,
 * ADR 2026-11-30 D2). A refcounted EventSource to /api/browser/events?born=1:
 * the FIRST subscriber opens the connection, the LAST unsubscribe closes it
	 * (zero subscribers → zero EventSource connections — the same born-refcount
	 * contract the desk hub carries, mirrored in STRUCTURE only: this module
	 * imports nothing from the other domain's services; ADR-0053 economy is
	 * per-purpose-per-domain).
 *
 * Module state is pinned on globalThis so vitest/vite HMR cannot strand the
 * EventSource (the same home the server registry gives birthListeners).
 */

/** One `glass-born` SSE frame (the registry's onBirth payload). */
export interface GlassBornFrame {
	/** The browser-session registry id. */
	id: string;
	/** The owning conversation's session id; undefined = ownerless/headless-birth.
	 *  The page's open rule ignores ownerless frames (ADR D5). */
	ownerSessionId?: string;
	/** True = disposable headless profile (still fully drivable). */
	headless: boolean;
}

/** The floor panel facts shouldOpenGlassPanel reads — structural, so tests
 *  and the page can pass their own panel rows without a registry import. */
export interface GlassPanelFact {
	kind: string;
	openedBy?: string;
}

/** HMR-safe module state (globalThis pin — registry.ts birthListeners rule). */
interface BornHubState {
	listeners: Set<(frame: GlassBornFrame) => void>;
	es: EventSource | null;
}
function state(): BornHubState {
	const g = globalThis as { __DSI_GLASS_BORN_HUB__?: BornHubState };
	return (g.__DSI_GLASS_BORN_HUB__ ??= { listeners: new Set(), es: null });
}

/** The hub is wanted while ANY subscriber remains. */
function hasSubscribers(): boolean {
	return state().listeners.size > 0;
}

function closeHub(): void {
	const st = state();
	if (st.es !== null) {
		st.es.close();
		st.es = null;
	}
}

/** Parse one `glass-born` SSE frame and fan it out; a malformed frame is
	* dropped, never thrown into the EventSource (a listener bomb must not
	* break the hub — the registry broadcast's tolerance rule). */
function onGlassBornEvent(ev: MessageEvent): void {
	let frame: GlassBornFrame;
	try {
		frame = JSON.parse(ev.data as string) as GlassBornFrame;
	} catch {
		return;
	}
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
 * Subscribe to glass births (ADR 2026-11-30 D2). First subscriber opens the
 * births-only EventSource; the last unsubscribe closes it.
 * @returns the unsubscribe.
 */
export function subscribeGlassBorn(handler: (frame: GlassBornFrame) => void): () => void {
	const st = state();
	st.listeners.add(handler);
	if (st.es === null) {
		st.es = new EventSource('/api/browser/events?born=1');
		st.es.addEventListener('glass-born', onGlassBornEvent as EventListener);
	}
	return () => {
		st.listeners.delete(handler);
		if (!hasSubscribers()) closeHub();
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
	if (panels.some((p) => p.kind === 'browser' && p.openedBy === frame.ownerSessionId)) return false;
	if (!liveHas(frame.ownerSessionId)) return false;
	return true;
}

/** Test-only: tear everything down (file isolation). */
export function resetGlassBornHubForTests(): void {
	closeHub();
	state().listeners.clear();
}
