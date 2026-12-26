/**
 * floor/glass-wire.svelte — the tab's ONE glass EventSource (ADR-0152 D2).
 *
 * Plain terms: every glass mirror used to open its own stream to
 * /api/browser/[id]/stream; a tab with N glasses held N permanent
 * connections out of Chrome's six per site. Now each mirror hands this
 * module a subscription instead — the module holds THE EventSource to
 * /api/glass/stream, every glass rides it, and each frame is handed to the
 * subscribers of its glassId. Glass frames are big (JPEG base64) and SSE
 * is ordered per connection, so this wire is deliberately SEPARATE from
 * the control hub (stream-hub.svelte.ts): the terminal's small frames must
 * never queue behind a screenshot. (ADR-0152 D2; scripts/check-stream-sites
 * .mjs allowlists exactly these two wire modules.)
 *
 * Structure — the control hub's rules, applied to glass:
 * - refcount per glassId: equal subscriptions share one attach; the first
 *   opens THE wire, the last unsubscribe of ALL glasses closes it;
 * - a set change on a LIVE wire is ONE deferred re-open (a synchronous
 *   burst settles into a single subs body);
 * - ONE reconnect ladder (1 s doubling to 8 s): a reconnect re-subscribes
 *   every live glass resuming from the newest seq it has seen, so no frame
 *   the page already painted is replayed;
 * - listener-bomb tolerance: a malformed frame is dropped, one listener's
 *   throw never breaks its neighbours nor the stream;
 * - globalThis pin: vitest/vite HMR cannot strand the EventSource;
 * - EventSource-missing platform safety: subscribe registers, opens nothing.
 *
 * Wire: frames are ONE unnamed SSE data line each, { channel, data }.
 *   channel 'glass'   — data { glassId, event: 'frame' | 'died', ... }
 *   channel '__glass__' — a refused glass (NO_SESSION / 403 / bad sub):
 *                      delivered to that glass's listeners as event 'error'
 *                      with the code; the wire itself stays up.
 * A connection error reaches every listener as event 'error' (no code) —
 * the session's lamp goes 'failed', exactly the old onerror arm.
 */

/** One glass frame as the wire delivers it (the per-id route's event, tagged). */
export interface GlassFrame {
	glassId: string;
	event: 'frame' | 'died' | 'error';
	seq?: number;
	jpeg?: string;
	metadata?: Record<string, unknown>;
	reason?: string;
	code?: string;
	[key: string]: unknown;
}

export interface GlassWireSub {
	glassId: string;
	/** Resume: the server replays its latest frame only when newer than this. */
	fromSeq: number;
}

/** A sub may be a zero-arg getter, re-resolved on every (re-)open (the
 *  control hub's payload rule) — the newest seq rides the reconnect. */
export type GlassWireSubSource = GlassWireSub | (() => GlassWireSub);

interface GlassAttach {
	glassId: string;
	sub: GlassWireSubSource;
	/** Newest frame seq this attach has SEEN — the reconnect's resume floor. */
	lastSeq: number;
	listeners: Set<(frame: GlassFrame) => void>;
}

interface GlassWireState {
	attach: Map<string, GlassAttach>;
	es: EventSource | null;
	generation: number;
	reconnectTimer: ReturnType<typeof setTimeout> | null;
	reconnectDelayMs: number;
	wireTimer: ReturnType<typeof setTimeout> | null;
	/** The API base every wire URL is prefixed with (the glass panel's
	 *  proxy-aware base) — set by the first subscribe of a wire's life. */
	apiBase: string;
}

const GLASS_STREAM_PATH = '/api/glass/stream';
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 8000;

/** HMR-safe module state (globalThis pin — the control hub's rule). */
function state(): GlassWireState {
	const g = globalThis as { __DSI_GLASS_WIRE__?: GlassWireState };
	return (g.__DSI_GLASS_WIRE__ ??= {
		attach: new Map(),
		es: null,
		generation: 0,
		reconnectTimer: null,
		reconnectDelayMs: RECONNECT_MIN_MS,
		wireTimer: null,
		apiBase: ''
	});
}

function resolveSub(source: GlassWireSubSource): GlassWireSub {
	if (typeof source !== 'function') return source;
	try {
		return source();
	} catch {
		return { glassId: '', fromSeq: 0 };
	}
}

/** The wire subs body: every live attach, resuming from the newest seq seen. */
function wireSubs(): Array<{ channel: 'glass'; payload: GlassWireSub }> {
	return [...state().attach.values()].map((a) => ({
		channel: 'glass',
		payload: { glassId: a.glassId, fromSeq: Math.max(resolveSub(a.sub).fromSeq, a.lastSeq) }
	}));
}

function clearTimers(): void {
	const st = state();
	if (st.reconnectTimer !== null) {
		clearTimeout(st.reconnectTimer);
		st.reconnectTimer = null;
	}
	if (st.wireTimer !== null) {
		clearTimeout(st.wireTimer);
		st.wireTimer = null;
	}
}

function notify(glassId: string, frame: GlassFrame): void {
	const st = state();
	const a = st.attach.get(glassId);
	if (a === undefined) return;
	for (const listener of [...a.listeners]) {
		try {
			listener(frame);
		} catch {
			// one consumer's throw must not break the others or the stream
		}
	}
}

/** Tell every live glass its wire hiccupped (the old per-id onerror arm). */
function notifyError(): void {
	for (const glassId of [...state().attach.keys()]) {
		notify(glassId, { glassId, event: 'error' });
	}
}

/** Close THE EventSource (a deliberate close resets the ladder). */
function closeWire(): void {
	const st = state();
	st.generation += 1;
	clearTimers();
	if (st.es !== null) {
		st.es.close();
		st.es = null;
	}
	st.reconnectDelayMs = RECONNECT_MIN_MS;
}

/** Open (or re-open) THE EventSource from the live attach set. */
function openWire(): void {
	const st = state();
	st.generation += 1;
	clearTimers();
	if (st.es !== null) {
		st.es.close();
		st.es = null;
	}
	if (typeof EventSource === 'undefined') return;
	const subs = wireSubs();
	const url = st.apiBase + GLASS_STREAM_PATH + '?subs=' + encodeURIComponent(JSON.stringify(subs));
	const es = new EventSource(url);
	st.es = es;
	const gen = st.generation;

	es.onmessage = (m: MessageEvent<string>) => {
		let frame: { channel?: unknown; data?: unknown };
		try {
			frame = JSON.parse(m.data) as typeof frame;
		} catch {
			return; // a torn frame is dropped, never dispatched
		}
		if (frame === null || typeof frame !== 'object' || typeof frame.data !== 'object' || frame.data === null) return;
		const data = frame.data as { glassId?: unknown; seq?: unknown };
		if (typeof data.glassId !== 'string') return;
		if (frame.channel === '__glass__') {
			notify(data.glassId, { ...(data as GlassFrame), glassId: data.glassId, event: 'error' });
			return;
		}
		if (frame.channel !== 'glass') return;
		const a = st.attach.get(data.glassId);
		if (a !== undefined && typeof data.seq === 'number' && data.seq > a.lastSeq) a.lastSeq = data.seq;
		notify(data.glassId, data as GlassFrame);
	};

	es.onerror = () => {
		es.close();
		if (st.es === es) st.es = null;
		notifyError();
		if (gen !== st.generation || st.reconnectTimer !== null) return;
		if (st.attach.size === 0) return; // a deliberate close owns this socket
		// ONE ladder: every live glass re-subscribes resuming from its newest seq
		st.reconnectTimer = setTimeout(() => {
			const cur = state();
			cur.reconnectTimer = null;
			if (gen !== cur.generation || cur.attach.size === 0) return;
			openWire();
		}, st.reconnectDelayMs);
		st.reconnectDelayMs = Math.min(st.reconnectDelayMs * 2, RECONNECT_MAX_MS);
	};
}

function scheduleWireRefresh(): void {
	const st = state();
	if (st.wireTimer !== null) return;
	st.wireTimer = setTimeout(() => {
		const cur = state();
		cur.wireTimer = null;
		if (cur.attach.size > 0) openWire();
	}, 0);
}

/**
 * Subscribe one consumer to a glass's frames over THE wire. Equal glassIds
 * share one attach (the first subscribe's fromSeq is the attach's; a later
 * joiner is expected to carry its own resume needs through its listener —
 * a mirror re-attaches by unsubscribing and subscribing again). The first
 * subscription of ANY glass opens THE wire; the last unsubscribe of ALL
 * glasses closes it.
 * @param sub the glass and its resume seq (or a getter re-resolved per open)
 * @param listener receives frame / died / error frames for that glass
 * @param apiBase the glass panel's API base (proxy-aware); read at the
 *  wire's first open
 * @returns the unsubscribe.
 */
export function subscribeGlassWire(
	sub: GlassWireSubSource,
	listener: (frame: GlassFrame) => void,
	apiBase = ''
): () => void {
	const st = state();
	if (st.apiBase === '') st.apiBase = apiBase;
	const first = resolveSub(sub);
	const glassId = first.glassId;
	let attach = st.attach.get(glassId);
	if (attach === undefined) {
		attach = { glassId, sub, lastSeq: first.fromSeq, listeners: new Set() };
		st.attach.set(glassId, attach);
	}
	attach.listeners.add(listener);
	const detach = (): void => {
		const cur = state();
		const a = cur.attach.get(glassId);
		if (a === undefined) return;
		a.listeners.delete(listener);
		if (a.listeners.size === 0) {
			cur.attach.delete(glassId);
			if (cur.attach.size === 0) {
				closeWire(); // the last glass closes THE socket
			} else {
				scheduleWireRefresh();
			}
		}
	};
	if (st.es === null && st.wireTimer === null && st.reconnectTimer === null) {
		openWire(); // the first attach rides THE wire — one connection, now
	} else if (st.es === null) {
		// the ladder is mid-backoff: the re-open carries this attach already
	} else {
		scheduleWireRefresh(); // live wire: the subs body changed — one deferred re-open
	}
	return detach;
}

/** Test isolation only: tear everything down. */
export function resetGlassWireForTests(): void {
	closeWire();
	state().attach.clear();
	state().apiBase = '';
}
