/**
 * floor/stream-hub.svelte — THE page-side one EventSource (ADR-0088 D1).
 *
 * Plain terms: every floor live consumer (glass births, terminal hub, jobs
 * roster, job follows, cold replies) hands this service a channel
 * subscription instead of opening its own private EventSource. The service
 * holds THE EventSource to /api/floor/stream, demuxes arriving frames by
 * their channel tag, and hands each to the subscriber that asked for it.
 * The connection opens when the first subscription of ANY channel arrives
 * and closes when the last unsubscribe of ALL channels leaves — the page's
 * permanent-socket appetite stops scaling with its consumers (the freeze
 * fix, ADR-0088 D1).
 *
 * Structure (generalized from born-hub's refcount precedent):
 * - refcount per (channel, payload) key: equal subscriptions SHARE one
 *   attach (per-row job follows of the same job share it too); different
 *   payloads are different attaches (the route serves per-payload tails).
 * - ONE hub-level reconnect ladder (1 s doubling to 8 s) — a reconnect
 *   re-subscribes every live key, so subscriptions survive (2.1-T pin).
 * - listener-bomb tolerance: a malformed frame is dropped; one handler's
 *   throw never breaks its neighbours nor the stream (born-hub idiom).
 * - globalThis pin: vitest/vite HMR cannot strand the EventSource.
 * - EventSource-missing platform safety (roster-push idiom): subscribe
 *   registers, opens nothing; a platform that later provides EventSource
 *   gets the connection on the next subscribe.
 *
 * Pulses (ADR-0152 D1): the Index Pulse panels subscribe git-pulse /
 * file-pulse here instead of private EventSources — the tab's permanent
 * connections stop growing with its panels. Pulse frames carry their
 * root, and a frame reaches only the attaches whose payload root agrees
 * (two pulses on different roots share the wire, never each other's rings).
 *
 * Wire: frames are ONE unnamed SSE data line each,
 *   { channel, data } — the ack frames ({ ack: true }) and __floor__
 *   error frames are consumed here, never dispatched to consumers.
 *   A payload may be a zero-arg getter, re-resolved on every (re-)open:
 *   the terminal hub's resume map must carry painted offsets after a
 *   reconnect (ADR-0088 regression fixed 2026-12-03).
 */

/** One demultiplexed floor frame (the server's FloorFrame, structural). */
export interface FloorClientFrame {
	channel: string;
	data: unknown;
}

/** A git-pulse / file-pulse frame's data leg (the server's attach shape):
 *  the connect baseline and each ring are { generation, root }; a closed
 *  git gate or a refused root is { enabled: false, root } as the FIRST
 *  frame — the panel's manual-Refresh world. */
export interface FloorPulseFrame {
	generation?: number;
	enabled?: boolean;
	root?: string;
}

/** A wire payload is a plain value or a zero-arg getter resolved at every
 *  (re-)open — a getter lets a subscriber advance its payload (the terminal
 *  hub's resume map) without re-attaching. */
export type FloorPayloadSource = unknown | (() => unknown);

/** Resolve a payload source NOW. A throwing getter is tolerated — the
 *  attach rides as payload null — because wireSubs() runs inside the
 *  reconnect-ladder timer, where a throw would kill the page's ONE wire. */
function resolvePayload(source: FloorPayloadSource): unknown {
	if (typeof source !== 'function') return source;
	try {
		return (source as () => unknown)();
	} catch {
		return null;
	}
}

/** One floor wire attach: a channel plus its per-channel payload. Equal
 *  (channel, payload) pairs share one attach; consumers only ever see the
 *  data leg of frames on their channel. */
export interface FloorSub {
	channel: string;
	payload?: unknown;
}

interface FloorAttach {
	channel: string;
	payload: FloorPayloadSource;
	listeners: Set<(data: unknown) => void>;
}

interface FloorHubState {
	attach: Map<string, FloorAttach>;
	es: EventSource | null;
	generation: number;
	reconnectTimer: ReturnType<typeof setTimeout> | null;
	reconnectDelayMs: number;
	/** The deferred wire-refresh (a subscribe/unsubscribe set change that
	 *  happens while a connection is live): one timer, so a synchronous
	 *  burst settles into ONE re-open. */
	wireTimer: ReturnType<typeof setTimeout> | null;
	/** Callers waiting for the wire to (re)open — the cold request must
	 *  POST only after the server has registered its sink. */
	openWaiters: Array<() => void>;
}

const FLOOR_STREAM_URL = '/api/floor/stream';
const HUB_RECONNECT_MIN_MS = 1000;
const HUB_RECONNECT_MAX_MS = 8000;

/** HMR-safe module state (globalThis pin — born-hub's rule). */
function state(): FloorHubState {
	const g = globalThis as { __DSI_FLOOR_STREAM_HUB__?: FloorHubState };
	return (g.__DSI_FLOOR_STREAM_HUB__ ??= {
		attach: new Map(),
		es: null,
		generation: 0,
		reconnectTimer: null,
		reconnectDelayMs: HUB_RECONNECT_MIN_MS,
		wireTimer: null,
		openWaiters: []
	});
}

function subKey(channel: string, payload: unknown): string {
	return channel + '\u0000' + JSON.stringify(payload ?? null);
}

/** The wire subs body: every live attach, one { channel, payload } each,
 *  getter payloads resolved NOW so every (re-)open carries a fresh value. */
function wireSubs(): FloorSub[] {
	const st = state();
	return [...st.attach.values()].map((a) => ({ channel: a.channel, payload: resolvePayload(a.payload) }));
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

/** Close THE EventSource (a deliberate close resets the ladder). */
function closeHub(): void {
	const st = state();
	st.generation += 1;
	clearTimers();
	if (st.es !== null) {
		st.es.close();
		st.es = null;
	}
	st.reconnectDelayMs = HUB_RECONNECT_MIN_MS;
}

/** Open (or re-open) THE EventSource from the live attach set. A unit
 *  environment without EventSource holds no source — the subscribe is
 *  still registered (roster-push-client.svelte.ts:104 idiom). */
function openHub(): void {
	const st = state();
	st.generation += 1;
	clearTimers();
	if (st.es !== null) {
		st.es.close();
		st.es = null;
	}
	if (typeof EventSource === 'undefined') return;
	const url = FLOOR_STREAM_URL + '?subs=' + encodeURIComponent(JSON.stringify(wireSubs()));
	const es = new EventSource(url);
	st.es = es;
	const gen = st.generation;
	// the wire is UP (server registered every live attach in start()) —
	// release the whenFloorWireOpen waiters (the cold request's gate)
	es.onopen = () => {
		const cur = state();
		for (const wake of [...cur.openWaiters]) wake();
		cur.openWaiters.length = 0;
	};

// per-channel router: a frame goes to the attaches of its channel whose
	// payload agrees with the frame's own identity leg (jobs-follow frames
	// carry jobId — a follow attach never hears a foreign job); channels
	// without per-payload identity (glass-born, terminal's single attach,
	// cold-reply's requestId filtering) dispatch to their attach set.
	function routeFrame(frame: FloorClientFrame): void {
		for (const attach of st.attach.values()) {
			if (attach.channel !== frame.channel) continue;
			const payload = attach.payload as { jobId?: unknown; root?: unknown } | undefined;
			const data = frame.data as { jobId?: unknown; root?: unknown } | null;
			const payloadIsObject = payload !== undefined && payload !== null && typeof payload === 'object';
			const dataIsObject = data !== null && typeof data === 'object';
			if (
				payloadIsObject && typeof payload.jobId === 'string' &&
				dataIsObject && typeof data.jobId === 'string' && data.jobId !== payload.jobId
			) {
				continue; // a foreign job's frame — never delivered to this attach
			}
			if (
				payloadIsObject && typeof payload.root === 'string' &&
				dataIsObject && typeof data.root === 'string' && data.root !== payload.root
			) {
				continue; // a pulse for another root (ADR-0152 D1) — never delivered to this attach
			}
			for (const listener of [...attach.listeners]) {
				try {
					listener(frame.data);
				} catch {
					// one consumer's throw must not break the others or the stream
				}
			}
		}
	}

	es.onmessage = (m: MessageEvent<string>) => {
		let frame: FloorClientFrame;
		try {
			frame = JSON.parse(m.data) as FloorClientFrame;
		} catch {
			return; // a torn frame is dropped, never dispatched
		}
		if (frame === null || typeof frame !== 'object' || typeof frame.channel !== 'string') return;
		if (frame.channel === '__floor__') return; // server-level error frames stay at the hub
		routeFrame(frame);
	};

	es.onerror = () => {
		es.close();
		if (st.es === es) st.es = null;
		if (gen !== st.generation || st.reconnectTimer !== null) return;
		if (st.attach.size === 0) return; // a deliberate close owns this socket
		// ONE hub-level ladder: every live attach re-subscribes (the wire
		// carries resume maps per attach — nothing is lost between connections)
		st.reconnectTimer = setTimeout(() => {
			const cur = state();
			cur.reconnectTimer = null;
			if (gen !== cur.generation || cur.attach.size === 0) return;
			openHub();
		}, st.reconnectDelayMs);
		st.reconnectDelayMs = Math.min(st.reconnectDelayMs * 2, HUB_RECONNECT_MAX_MS);
	};
}

/**
 * Subscribe one consumer to a floor channel. The FIRST subscription of
 * ANY channel opens THE EventSource; equal (channel, payload) subscribes
 * share one attach (keyed on the INITIAL resolved payload — a getter's
 * later values ride the same attach); the LAST unsubscribe of ALL channels
 * closes it.
 * A set change on a LIVE wire is ONE deferred re-open (a synchronous
 * burst settles into a single body change — the page holds exactly one
 * live connection whatever the burst).
 * @returns the unsubscribe.
 */
export function subscribeFloorChannel<T = unknown>(
	channel: string,
	payload: FloorPayloadSource,
	onData: (data: T) => void
): () => void {
	const st = state();
	const key = subKey(channel, resolvePayload(payload));
	// one detach rule for BOTH the attach's first subscriber and the ones
	// that joined it: drop this listener; when the LAST listener of an
	// attach leaves, the attach leaves the wire (the server releases its
	// watcher/registry subscription with the subs body) — the last attach
	// of ALL channels closes THE socket. (Before ADR-0152 a joining
	// subscriber's unsubscribe only dropped its listener, so a shared
	// attach outlived every listener — a wire, and a server-side watcher,
	// with nobody on it; found by the 1.1-T shared git-pulse pin.)
	const detach = (): void => {
		const cur = state();
		const a = cur.attach.get(key);
		if (a === undefined) return;
		a.listeners.delete(onData as (data: unknown) => void);
		if (a.listeners.size === 0) {
			cur.attach.delete(key);
			if (cur.attach.size === 0) {
				closeHub(); // the last unsubscribe of ALL channels closes THE socket
			} else {
				scheduleWireRefresh();
			}
		}
	};
	const attach = st.attach.get(key);
	if (attach !== undefined) {
		// already on the wire — just join the attach
		attach.listeners.add(onData as (data: unknown) => void);
		return detach;
	}
	st.attach.set(key, { channel, payload, listeners: new Set([onData as (data: unknown) => void]) });
	if (st.es === null && st.wireTimer === null) {
		openHub(); // the first attach rides THE wire — one connection, now
	} else {
		scheduleWireRefresh(); // live wire: the subs body changed — one deferred re-open
	}
	return detach;
}

/**
 * Resolve when THE floor wire is (re)opened — the server registers every
 * live attach in start(), so frames published after this resolve reach
 * the page. The caller owns any timeout.
 */
export function whenFloorWireOpen(timeoutMs = 3000): Promise<void> {
	const st = state();
	const want = JSON.stringify(wireSubs());
	const settled = () =>
		st.es !== null &&
		st.es.readyState === 1 &&
		// the CONNECTION's body must carry every live attach — an open wire
		// with a stale body means the deferred refresh has not landed yet
		st.es.url.includes(encodeURIComponent(want));
	if (settled()) return Promise.resolve();
	return new Promise((resolve) => {
		const poll = setInterval(() => {
			if (settled()) {
				clearInterval(poll);
				resolve();
			}
		}, 50);
		setTimeout(() => {
			clearInterval(poll);
			resolve();
		}, timeoutMs);
	});
}

/** Schedule ONE deferred re-open so a synchronous burst of subscribes
 *  (or unsubscribes) settles into a single wire body change. */
function scheduleWireRefresh(): void {
	const st = state();
	if (st.wireTimer !== null) return;
	st.wireTimer = setTimeout(() => {
		const cur = state();
		cur.wireTimer = null;
		if (cur.attach.size > 0) openHub();
	}, 0);
}

/** Test isolation only: tear everything down (file isolation). */
export function resetFloorStreamHubForTests(): void {
	closeHub();
	state().attach.clear();
}