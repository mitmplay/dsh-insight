/**
 * stream-hub.svelte.ts — the ONE client hub for terminal frames
 * (ADR-0053 Wave 2, D1–D5).
 *
 * Plain terms: every terminal row on the page hands this service a
 * subscription instead of opening its own private pipe. The service holds
 * THE EventSource to /api/terminal/stream, stamps each arriving frame
 * with its sessionId, and hands it back to the row that owns the id.
 * The pipe opens when the first row needs it and closes when the last
 * one leaves — the desk's connection appetite stops scaling with the
 * terminal count (RCA 2026-11-07).
 *
* Lifecycle (the spine-feed refcount precedent, BC-7):
 * - TWO subscriber kinds count toward the refcount: terminal ROWS and
 *   session-born LISTENERS (the desk, and the page itself — ADR 2026-11-29
 *   The Desk That Opens Itself D2). The source opens when the first of
 *   EITHER arrives and closes when the last of BOTH leaves. The hub NEVER
 *   outlives its last subscriber. A births-only connection is first-class:
 *   ids=[] plus born=1 (the route legalizes that one empty-id case).
 * - Session-set changes (a row joins/leaves) cannot POST (EventSource),
 *   so the source RE-OPENS with the new ids — debounced 300 ms so a
 *   rapid tab open/close settles into ONE re-open (D3).
 * - A re-open carries a resume map built from each ROW's painted offset
 *   (the row is the offset authority — ADR-0053 state homes), so no
 *   scrollback replays twice and no bytes are lost between connections.
 * - ONE hub-level backoff ladder (1 s doubling to 8 s, D4); a successful
 *   output frame resets it. Per-session failures ride the wire as error
 *   frames, never as hub disconnects.
 *
 * Isolation (AC3): dispatch is strictly by sessionId — a row only ever
 * sees frames carrying its own id. Rows never import this module's
 * internals; they call subscribeTerminalStream and get an unsubscribe.
 */

/** `baton` (ADR-0079 D7): the write baton's holder moved for this session —
 *  holder / holderId / since, token-free — the desk badge's only feed.
 *  `session-born` (ADR 2026-11-24 D1): a wire mint ANNOUNCED itself with a
 *  desk intent — this event is the desk's adoption trigger, never routed
 *  to rows (the born session has no row yet). */
export type TerminalHubFrameKind = 'output' | 'settled' | 'exit' | 'closed' | 'baton' | 'session-born' | 'error';

/** The session-born payload the desk's adoption handler receives. */
export interface SessionBornFrame {
	sessionId: string;
	deskIntent?: 'new-tab' | 'split-down';
	baton?: { holder?: string; holderId?: string | null; since?: number };
}

export interface TerminalHubFrameData {
	sessionId: string;
	text?: string;
	nextOffset?: number;
	lossy?: boolean;
	spillPath?: string;
	reason?: string;
	outcome?: unknown;
	quiescent?: boolean;
	lingeringPids?: number[];
	error?: string;
	holder?: string;
	holderId?: string | null;
	since?: number;
	[key: string]: unknown;
}

export interface TerminalHubHandlers {
	/** The row's frame brain entry point — same shapes the per-session
	 *  endpoint delivered, PLUS the sessionId tag (extra keys are
	 *  ignored by reduceTerminalFrame — karpathy 2.5). */
	onFrame(kind: TerminalHubFrameKind, data: TerminalHubFrameData): void;
}

interface HubSubscription {
	id: string;
	/** The offset this row has ACTUALLY painted — the re-open resume
	 *  authority (karpathy 2.4: built from ROWS' offsets, not the hub's). */
	paintedOffset: number;
	handlers: TerminalHubHandlers;
}

const RESYNC_DEBOUNCE_MS = 300;
const HUB_RECONNECT_MIN_MS = 1000;
const HUB_RECONNECT_MAX_MS = 8000;

const subs = new Map<number, HubSubscription>();
/** Session-born listeners (ADR 2026-11-24 D1; first-class since ADR
 *  2026-11-29 D2) — the desk registers one on mount and the page registers
 *  one at floor mount; they count toward the hub's refcount like rows. */
const bornListeners = new Set<(frame: SessionBornFrame) => void>();
let nextSubToken = 0;

let liveEs: EventSource | null = null;
/** The id set + born flag the live source was opened with — the diff baseline. */
let liveIds: string[] | null = null;
let liveBorn: boolean | null = null;
let resyncTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelayMs = HUB_RECONNECT_MIN_MS;
/** Bumping the generation invalidates a ladder timer that fired while a
 *  deliberate close was in flight — it must never re-open the hub. */
let generation = 0;

function currentIds(): string[] {
	return [...new Set([...subs.values()].map((s) => s.id))];
}

/** The hub is wanted while ANY subscriber — row OR born listener — remains
 *  (ADR 2026-11-29 D2: the one gate every close/reconnect path consults). */
function hasSubscribers(): boolean {
	return subs.size > 0 || bornListeners.size > 0;
}

/** Resume map at re-open time: each subscriber's painted offset wins
 *  (a subscriber that painted past the snapshot dedupes by nextOffset). */
function currentResume(): Record<string, number> {
	const map: Record<string, number> = {};
	for (const s of subs.values()) {
		map[s.id] = Math.min(map[s.id] ?? Number.POSITIVE_INFINITY, s.paintedOffset);
	}
	for (const id of Object.keys(map)) {
		if (!Number.isFinite(map[id])) delete map[id];
	}
	return map;
}

function closeHub(): void {
	generation += 1;
	liveEs?.close();
	liveEs = null;
	liveIds = null;
	liveBorn = null;
	reconnectDelayMs = HUB_RECONNECT_MIN_MS;
	if (resyncTimer !== null) {
		clearTimeout(resyncTimer);
		resyncTimer = null;
	}
	if (reconnectTimer !== null) {
		clearTimeout(reconnectTimer);
		reconnectTimer = null;
	}
}

/** Set-diff at FIRE time (not schedule time): a closed id that left
 *  during the debounce never enters the re-open set (risk register). */
function resyncIfSetChanged(): void {
	resyncTimer = null;
	const desired = currentIds();
	if (!hasSubscribers()) {
		// last subscriber (row OR listener) left before the debounce fired —
		// nothing to serve
		closeHub();
		return;
	}
	const wantBorn = bornListeners.size > 0;
	const sameSet =
		liveIds !== null &&
		liveBorn === wantBorn &&
		desired.length === liveIds.length &&
		desired.every((id) => liveIds!.includes(id));
	if (sameSet) return;
	openHub(desired);
}

function openHub(ids: string[]): void {
	const gen = generation;
	liveEs?.close();
	liveEs = null;
	liveIds = null;
	liveBorn = null;
	// Non-browser env safety (mirrors roster-push-client.svelte.ts:104): a
	// unit environment without EventSource mounts the desk and the page fine —
	// the hub is a live-freshness channel, not a render dependency. The hub
	// simply holds no source until a platform provides one.
	if (typeof EventSource === 'undefined') return;
	const params = new URLSearchParams();
	params.set('ids', JSON.stringify(ids));
	const resume = currentResume();
	if (Object.keys(resume).length > 0) params.set('resume', JSON.stringify(resume));
	// ADR 2026-11-24 D1: born=1 opts the connection into session-born — the
	// desk's and the page's adoption events ride the SAME source as the rows
	// (no second connection). Iff a listener exists — a row-only connection
	// stays born-less on the wire.
	if (bornListeners.size > 0) params.set('born', '1');
	const es = new EventSource('/api/terminal/stream?' + params.toString());
	liveEs = es;
	liveIds = ids;
	liveBorn = bornListeners.size > 0;

	const dispatch = (kind: TerminalHubFrameKind, raw: string): void => {
		let data: TerminalHubFrameData;
		try {
			data = JSON.parse(raw) as TerminalHubFrameData;
		} catch {
			return; // a torn frame is dropped, never dispatched
		}
		if (kind === 'session-born') {
			// the adoption event goes to the DESK, never to rows (no row owns
			// a session that was born a moment ago)
			const born = data as unknown as SessionBornFrame;
			if (typeof born?.sessionId !== 'string' || born.sessionId.length === 0) return;
			for (const listener of bornListeners) {
				try {
					listener(born);
				} catch {
					// a throwing adopter never breaks the dispatch loop
				}
			}
			return;
		}
		const id = typeof data?.sessionId === 'string' ? data.sessionId : '';
		if (!id) return; // untagged frames have no owner — dropped (AC3)
		for (const sub of subs.values()) {
			if (sub.id !== id) continue;
			if (kind === 'output') {
				const next = Number(data.nextOffset);
				if (Number.isFinite(next)) {
					// row-side dedupe (karpathy 2.6, the re-open window): bytes
					// this row already painted are not painted twice — and a
					// successful output resets the hub ladder
					if (next <= sub.paintedOffset) continue;
					sub.paintedOffset = next;
				}
				reconnectDelayMs = HUB_RECONNECT_MIN_MS;
			}
			sub.handlers.onFrame(kind, data);
		}
	};

	for (const kind of ['output', 'settled', 'exit', 'closed', 'baton', 'session-born', 'error'] as const) {
		es.addEventListener(kind, (e) => {
			const data = 'data' in e ? (e as MessageEvent).data : '';
			dispatch(kind, String(data));
		});
	}

	es.onerror = () => {
		es.close();
		if (liveEs === es) {
			liveEs = null;
			liveIds = null;
			liveBorn = null;
		}
		if (gen !== generation || reconnectTimer !== null) return;
		// ONE hub-level ladder (D4): re-open from the rows' painted offsets
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			// a births-only hub reconnects too (ADR 2026-11-29 D2 / AC3)
			if (gen !== generation || !hasSubscribers()) return;
			openHub(currentIds());
		}, reconnectDelayMs);
		reconnectDelayMs = Math.min(reconnectDelayMs * 2, HUB_RECONNECT_MAX_MS);
	};
}

/**
 * Subscribe one row to the hub. The FIRST subscriber (row or born listener)
 * opens THE EventSource; a set change schedules a debounced re-open; the
 * LAST unsubscribe of EITHER kind closes it. @returns the unsubscribe.
 */
export function subscribeTerminalStream(id: string, fromByte: number, handlers: TerminalHubHandlers): () => void {
	const token = nextSubToken++;
	subs.set(token, { id, paintedOffset: Math.max(0, Math.floor(fromByte)), handlers });
	if (liveEs === null || liveIds?.length === 0) {
		// the first subscriber opens the hub NOW — and so does the first ROW
		// joining a births-only source: a row must never wait out the debounce
		// for its frame path (ADR 2026-11-29 D2)
		openHub(currentIds());
	} else {
		// set change: one debounced re-open regardless of join/leave bursts
		if (resyncTimer === null) resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	}
	return () => {
		subs.delete(token);
		if (!hasSubscribers()) {
			closeHub(); // BC-7: the hub never outlives its last subscriber — but a
			// remaining born listener keeps the births-only source open (AC2)
			return;
		}
		if (resyncTimer === null) resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	};
}

/** Subscribe to session-born events (ADR 2026-11-24 D1; ADR 2026-11-29 D1/D2).
 *  The listener rides THE one hub source — when rows already keep it open,
 *  born=1 joins its query after the debounce; when NO row is subscribed (no
 *  terminal panel mounted), the FIRST listener opens a births-only source
 *  (ids=[] + born=1) — still NO second connection (ADR-0053 economy). The
 *  retired premise "a mounted desk always holds ≥1 row" no longer carries the
 *  feature: the PAGE keeps this listener from floor mount, so a wire-born tab
 *  is heard by every live page whatever its panels.
 *  @returns the unsubscribe. */
export function subscribeSessionBorn(handler: (frame: SessionBornFrame) => void): () => void {
	bornListeners.add(handler);
	if (liveEs === null) {
		// births-only: the first listener with zero rows opens the hub itself
		openHub(currentIds());
	} else if (resyncTimer === null) {
		// the live source may lack born=1 (row-only) — one debounced re-open
		resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	}
	return () => {
		bornListeners.delete(handler);
		if (!hasSubscribers()) {
			closeHub(); // the last listener with zero rows closes the births-only hub
			return;
		}
		if (resyncTimer === null) resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	};
}

/** Test-only: tear everything down (file isolation). */
export function resetStreamHubForTests(): void {
	closeHub();
	subs.clear();
	bornListeners.clear();
	nextSubToken = 0;
}
