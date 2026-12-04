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
 *   Since ADR-0088 the FLOOR hub owns the one EventSource and its reconnect
 *   ladder; this hub hands it a payload GETTER, so the floor re-resolves the
 *   resume map at every re-open (ladder step OR set-change swap) and each
 *   re-open re-resumes from the painted offsets, not the mount-time value
 *   (amendment 2026-12-03).
 * - ONE hub-level backoff ladder (1 s doubling to 8 s, D4); a successful
 *   output frame resets it. Per-session failures ride the wire as error
 *   frames, never as hub disconnects.
 *
 * Isolation (AC3): dispatch is strictly by sessionId — a row only ever
 * sees frames carrying its own id. Rows never import this module's
 * internals; they call subscribeTerminalStream and get an unsubscribe.
 */

import { subscribeFloorChannel } from '$lib/services/floor/stream-hub.svelte';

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

const subs = new Map<number, HubSubscription>();
/** Session-born listeners (ADR 2026-11-24 D1; first-class since ADR
 *  2026-11-29 D2) — the desk registers one on mount and the page registers
 *  one at floor mount; they count toward the hub's refcount like rows. */
const bornListeners = new Set<(frame: SessionBornFrame) => void>();
let nextSubToken = 0;


interface TerminalPayload {
	ids: string[];
	resume: Record<string, number>;
	born: boolean;
}

let offFloor: (() => void) | null = null;
/** The payload the live attach was opened with — the swap baseline. */
let livePayload: TerminalPayload | null = null;
let resyncTimer: ReturnType<typeof setTimeout> | null = null;
/** Bumping the generation invalidates frames from a wire the hub just
 *  released — a released attach's late frame never dispatches. */
let generation = 0;

function currentIds(): string[] {
	return [...new Set([...subs.values()].map((s) => s.id))];
}

/** The hub is wanted while ANY subscriber — row OR born listener —
 *  remains (ADR 2026-11-29 D2: the one gate every close path consults). */
function hasSubscribers(): boolean {
	return subs.size > 0 || bornListeners.size > 0;
}

/** Resume map at swap time: each subscriber's painted offset wins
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

function desiredPayload(): TerminalPayload {
	return { ids: currentIds(), resume: currentResume(), born: bornListeners.size > 0 };
}

function samePayload(a: TerminalPayload | null, b: TerminalPayload): boolean {
	if (a === null) return false;
	return (
		a.born === b.born &&
		a.ids.length === b.ids.length &&
		a.ids.every((id) => b.ids.includes(id)) &&
		JSON.stringify(a.resume) === JSON.stringify(b.resume)
	);
}

function clearTimers(): void {
	if (resyncTimer !== null) {
		clearTimeout(resyncTimer);
		resyncTimer = null;
	}
}

/** Release the floor attach (the hub holds no socket of its own — the
 *  floor client hub's refcount decides whether THE wire stays open). */
function closeFloor(): void {
	generation += 1;
	clearTimers();
	offFloor?.();
	offFloor = null;
	livePayload = null;
}

/** Set-diff at FIRE time (not schedule time): a closed id that left
 *  during the debounce never enters the swap set (risk register). */
function resyncIfSetChanged(): void {
	resyncTimer = null;
	if (!hasSubscribers()) {
		// last subscriber (row OR listener) left before the debounce fired —
		// nothing to serve
		closeFloor();
		return;
	}
	const want = desiredPayload();
	if (samePayload(livePayload, want)) return;
	attachFloor(want);
}

function attachFloor(payload: TerminalPayload): void {
	const gen = generation;
	// the swap baseline is a SNAPSHOT; the floor gets a GETTER so every
	// re-open of the ladder re-resolves resume from the painted offsets
	livePayload = payload;
	// order: JOIN first, then release — the wire never drops the terminal
	// channel between the two attaches (one deferred re-open serves both).
	offFloor?.();
	offFloor = subscribeFloorChannel('terminal', () => desiredPayload(), (data) => routeFrame(gen, data));
}

interface FloorTerminalFrame {
	event?: unknown;
	sessionId?: unknown;
	nextOffset?: unknown;
	[key: string]: unknown;
}

/** Route one demultiplexed floor frame: born frames to the listeners,
 *  tagged frames to the owning row. A torn/untagged frame is dropped,
 *  never dispatched (AC3 guard); one throwing handler never breaks the
 *  dispatch loop. */
function routeFrame(gen: number, raw: unknown): void {
	if (gen !== generation) return; // a released attach's late frame
	const data = raw as FloorTerminalFrame | null;
	if (data === null || typeof data !== 'object') return;
	const kind = typeof data.event === 'string' ? data.event : '';
	if (!kind) return;
	if (kind === 'session-born') {
		// the adoption event goes to the DESK, never to rows (no row owns
		// a session that was born a moment ago)
		const born = data as unknown as SessionBornFrame;
		if (typeof born?.sessionId !== 'string' || born.sessionId.length === 0) return;
		// the wire's event tag is transport metadata — the listener receives
		// the SessionBornFrame shape it received before the transport swap
		const bornFrame: SessionBornFrame = { sessionId: born.sessionId };
		if (born.deskIntent !== undefined) bornFrame.deskIntent = born.deskIntent;
		if (born.baton !== undefined) bornFrame.baton = born.baton;
		for (const listener of bornListeners) {
			try {
				listener(bornFrame);
			} catch {
				// a throwing adopter never breaks the dispatch loop
			}
		}
		return;
	}
	const id = typeof data.sessionId === 'string' ? data.sessionId : '';
	if (!id) return; // untagged frames have no owner — dropped (AC3)
	for (const sub of subs.values()) {
		if (sub.id !== id) continue;
		if (kind === 'output') {
			const next = Number(data.nextOffset);
			if (Number.isFinite(next)) {
				// row-side dedupe (karpathy 2.6, the re-open window): bytes
				// this row already painted are not painted twice
				if (next <= sub.paintedOffset) continue;
				sub.paintedOffset = next;
			}
		}
		sub.handlers.onFrame(kind as TerminalHubFrameKind, data as TerminalHubFrameData);
	}
}

/**
 * Subscribe one row to the hub. The FIRST subscriber (row or born listener)
 * attaches the terminal channel to THE floor wire; a set change schedules a
 * debounced payload swap; the LAST unsubscribe of EITHER kind releases the
 * attach. @returns the unsubscribe.
 */
export function subscribeTerminalStream(id: string, fromByte: number, handlers: TerminalHubHandlers): () => void {
	const token = nextSubToken++;
	subs.set(token, { id, paintedOffset: Math.max(0, Math.floor(fromByte)), handlers });
	if (offFloor === null) {
		// the first subscriber attaches NOW — and so does the first ROW
		// joining a births-only attach: a row must never wait out the debounce
		// for its frame path (ADR 2026-11-29 D2)
		attachFloor(desiredPayload());
	} else {
		// set change: one debounced swap regardless of join/leave bursts
		if (resyncTimer === null) resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	}
	return () => {
		subs.delete(token);
		if (!hasSubscribers()) {
			closeFloor(); // BC-7: the hub never outlives its last subscriber — but
			// a remaining born listener keeps the births-only attach alive (AC2)
			return;
		}
		if (resyncTimer === null) resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	};
}

/** Subscribe to session-born events (ADR 2026-11-24 D1; ADR 2026-11-29 D1/D2).
 *  The listener rides THE floor wire — when rows already keep the attach
 *  open, born joins the payload after the debounce; when NO row is
 *  subscribed, the FIRST listener attaches births-only (ids=[] + born).
 *  @returns the unsubscribe. */
export function subscribeSessionBorn(handler: (frame: SessionBornFrame) => void): () => void {
	bornListeners.add(handler);
	if (offFloor === null) {
		// births-only: the first listener with zero rows attaches itself
		attachFloor(desiredPayload());
	} else if (resyncTimer === null) {
		// the live payload may lack born — one debounced swap
		resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	}
	return () => {
		bornListeners.delete(handler);
		if (!hasSubscribers()) {
			closeFloor(); // the last listener with zero rows releases the attach
			return;
		}
		if (resyncTimer === null) resyncTimer = setTimeout(resyncIfSetChanged, RESYNC_DEBOUNCE_MS);
	};
}

/** Test-only: tear everything down (file isolation). */
export function resetStreamHubForTests(): void {
	closeFloor();
	subs.clear();
	bornListeners.clear();
	nextSubToken = 0;
}
