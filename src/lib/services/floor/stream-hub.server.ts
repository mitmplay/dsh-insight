/**
 * floor/stream-hub.server — THE ONE multiplexed floor stream's server
 * side (ADR-0088 D1/D2). One SSE endpoint (/api/floor/stream) carries
 * every floor live channel down one connection, each frame tagged with
 * its channel; the page-side hub demuxes by tag. Channels:
 *
 *   glass-born   — registry.onBirth payload verbatim (the events route's frame)
 *   terminal     — the terminal stream hub's frames, tagged { event, ... }
 *   jobs-roster  — relay.onJobRoster frames, { sessionId, jobs }
 *   jobs-follow  — relay.subscribeJobFollow events (one sub per job)
 *   cold-reply   — request/reply: POSTs resolve, replies ride the wire (D2)
 *   git-pulse    — the Index Pulse (git-watch) per { sessionId, root, repos }
 *                  (ADR-0152 D1): ack, then the gate answer as the FIRST
 *                  frame ({ enabled:false } closed / { generation } open),
 *                  then one { generation } per debounced ring
 *   file-pulse   — the explorer root-freshness ring per { root } (the
 *                  file-events route's shallow watch, ADR-0152 D1)
 *
 * Subscribe grammar (EventSource cannot POST — ADR-0053 constraint
 * carried over): the ?subs= query param is a URI-encoded JSON array of
 * { channel, payload? } — payload carries the per-channel facts (terminal
 * ids/resume/born, follow jobId/owner). Each accepted sub answers ONE ack
 * frame on its channel; an unknown channel answers one error frame on
 * __floor__ and the stream keeps serving the rest (born-hub tolerance
 * idiom — a malformed sub never kills the stream).
 *
 * Server modules publish through publishFloorFrame / answerColdRequest;
 * the glass-born attach subscribes the registry directly (zero lines
 * changed in registry.ts — 'at most one' held).
 */
import { browserRegistry } from '$lib/server/browser/registry.js';
import { terminalRegistry, TerminalRegistryRefusal } from '$lib/server/terminal/registry.js';
import type { TerminalSessionEvent } from '$lib/server/terminal/types.js';
import { getDshConnection } from '$lib/server/dsh-connection.js';
import { buildColdTail, probeColdHasMore } from '$lib/server/dsh-cold-tail.js';
import { DshRpcError } from '$lib/server/dsh-rpc.js';
import { acquireWatch, getGeneration, onGeneration, type WatchLease } from '$lib/server/git-watch.js';
import { gitGateEnabled, isInsideRoot } from '$lib/server/git-probe.js';
import { statSync, watch } from 'node:fs';
import {
	failureFromHostCode,
	tailFailed,
	wireLost,
	type ColdFailure
} from '$lib/services/conversation/cold-failure.js';

export type FloorChannelName =
	| 'glass-born'
	| 'terminal'
	| 'jobs-roster'
	| 'jobs-follow'
	| 'cold-reply'
	| 'git-pulse'
	| 'file-pulse';

export const FLOOR_CHANNELS: readonly FloorChannelName[] = [
	'glass-born',
	'terminal',
	'jobs-roster',
	'jobs-follow',
	'cold-reply',
	'git-pulse',
	'file-pulse'
];

export function isFloorChannel(value: unknown): value is FloorChannelName {
	return typeof value === 'string' && (FLOOR_CHANNELS as readonly string[]).includes(value);
}

/** One wire frame: a channel tag + the channel's own payload. One SSE
 *  data: line each — unnamed events, the browser's onmessage reads them
 *  (the roster route's framing rule). */
export interface FloorFrame {
	channel: string;
	data: unknown;
}

export type FloorPush = (frame: FloorFrame) => void;

/** One parsed subscription from the ?subs= query param. */
export interface FloorSub {
	channel: string;
	payload?: unknown;
}

/**
 * Parse the ?subs= query param — a URI-encoded JSON array of
 * { channel, payload? }. A malformed/absent param yields [] (an empty
 * floor stream is legal — the births route's empty-stream rule). Exact
 * duplicates (same channel + payload) collapse; same channel with
 * different payloads coexist (per-row job follows).
 */
export function parseFloorSubs(raw: string | null): FloorSub[] {
	if (!raw) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const out: FloorSub[] = [];
	const seen = new Set<string>();
	for (const item of parsed) {
		if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
		const channel = (item as { channel?: unknown }).channel;
		if (typeof channel !== 'string' || channel.length === 0) continue;
		const payload = (item as { payload?: unknown }).payload;
		const key = channel + '\u0000' + JSON.stringify(payload ?? null);
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ channel, payload });
	}
	return out;
}

// ── per-channel attach ───────────────────────────────────────────────

interface TerminalSubPayload {
	ids?: unknown;
	resume?: unknown;
	born?: unknown;
}

function parseIds(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return [...new Set(raw.filter((v): v is string => typeof v === 'string' && v.length > 0))];
}

function parseResume(raw: unknown): Record<string, number> {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const out: Record<string, number> = {};
	for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[id] = value;
	}
	return out;
}

/** Port of /api/terminal/stream's attach (ADR-0053 W1 semantics, frames
 *  re-tagged onto the floor wire): tail replay then live deltas per id,
 *  births when born=1, one error frame per dead id — the hub survives.
 *  The route itself stays untouched (compat). */
function attachTerminal(payload: unknown, push: FloorPush): () => void {
	const sub = (payload ?? {}) as TerminalSubPayload;
	const ids = parseIds(sub.ids);
	const resume = parseResume(sub.resume);
	const bornEnabled = sub.born === true;
	const detachFns: Array<() => void> = [];
	const detach = new Map<string, () => void>();

	const onEvent = (id: string) => (event: TerminalSessionEvent) => {
		if (event.type === 'output') {
			push({ channel: 'terminal', data: { event: 'output', sessionId: id, text: event.bytes, nextOffset: event.nextOffset, lossy: false } });
			return;
		}
		if (event.type === 'settled') {
			push({ channel: 'terminal', data: { event: 'settled', sessionId: id, reason: event.reason } });
			return;
		}
		if (event.type === 'baton') {
			push({ channel: 'terminal', data: { event: 'baton', sessionId: id, holder: event.holder, holderId: event.holderId, since: event.since } });
			return;
		}
		if (event.type === 'exit') {
			push({ channel: 'terminal', data: { event: 'exit', sessionId: id, outcome: event.outcome } });
			return;
		}
		if (event.type === 'closed') {
			push({ channel: 'terminal', data: { event: 'closed', sessionId: id, quiescent: event.quiescent, lingeringPids: event.lingeringPids } });
			// this session ended — drop ONLY its listener; the rest keep serving
			const off = detach.get(id);
			if (off) off();
		}
	};

	// Registry-level birth signal (ADR 2026-11-24 D1): born=1 hears every
	// intent-carrying birth even with zero rows.
	if (bornEnabled) {
		const offBorn = terminalRegistry.onSessionBorn((event) => {
			push({ channel: 'terminal', data: { event: 'session-born', sessionId: event.sessionId, deskIntent: event.deskIntent, baton: event.baton } });
		});
		detachFns.push(offBorn);
	}

	for (const id of ids) {
		try {
			terminalRegistry.peek(id);
		} catch (err) {
			if (err instanceof TerminalRegistryRefusal) {
				push({ channel: 'terminal', data: { event: 'error', sessionId: id, error: err.code } });
				continue;
			}
			throw err;
		}
		const session = terminalRegistry.events(id);
		if (!session) {
			push({ channel: 'terminal', data: { event: 'error', sessionId: id, error: 'NO_SESSION' } });
			continue;
		}
		// Tail first, then live deltas — one attach per id, no gap.
		const fromByte = resume[id] ?? 0;
		const read = terminalRegistry.readFrom(id, fromByte);
		push({ channel: 'terminal', data: { event: 'output', sessionId: id, text: read.text, nextOffset: read.nextOffset, lossy: read.lossy, spillPath: read.spillPath } });

		const handler = onEvent(id);
		session.on('event', handler);
		const off = () => {
			session.off('event', handler);
			detach.delete(id);
			const idx = detachFns.indexOf(off);
			if (idx >= 0) detachFns.splice(idx, 1);
		};
		detach.set(id, off);
		detachFns.push(off);

		if (session.isExited() && terminalRegistry.exitOutcome(id) !== null && !terminalRegistry.list().some((s) => s.id === id)) {
			// session vanished between peek and subscribe — one honest error frame
			push({ channel: 'terminal', data: { event: 'error', sessionId: id, error: 'NO_SESSION' } });
			off();
		}
	}

	return () => {
		for (const off of [...detachFns]) off();
		detachFns.length = 0;
	};
}

// ── cold-reply request/reply (D2) ────────────────────────────────────

/** The wire cold load — exactly fetchColdFromWire's build (the route's
 *  dual fetch shape), carried on ONE frame. */
export interface FloorColdLoad {
	title: null;
	workspace: null;
	agentPreset: null;
	entries: unknown[];
	lastSeq: number;
	running: boolean;
	hasMore: boolean;
	pendingAnswers: unknown[];
	settledAnswers: unknown[];
	permission: unknown;
	imageLimits: unknown;
	knobEvents: unknown[];
	deliverables: unknown[];
}

/** The cold-reply frame's data: requestId echo for client-side match
 *  (a stale/mismatched reply is dropped by the requester); a failed
 *  tail answers load:null PLUS the classified failure (ADR-0145 D3) —
 *  exactly one of load/failure is non-null, never a hung loader. */
export interface FloorColdReply {
	requestId: string;
	sessionId: string;
	load: FloorColdLoad | null;
	/** Why the load is null — null exactly when the load succeeded. */
	failure: ColdFailure | null;
}

/** cold-reply subscribers (this process's floor connections). A request
 *  is answered by fanning the reply frame to every sink; each page
 *  matches on requestId — a mismatched frame is ignored client-side
 *  (pinned by the cold-from-wire tests). Single-process dev floor:
 *  one or two tabs, fan-out cost is the frame itself. */
const coldReplySinks = new Set<FloorPush>();

/**
 * Typed-first catch classifier (ADR-0145 D3): the host's refusal code
 * survives as its kind; a transport throw (the `dsh-connection:
 * transport failure` prefix, dsh-connection.ts:462) means the wire
 * died — never "reaped"; anything else is an honest tail failure
 * carrying its message.
 */
function classifyColdError(err: unknown): ColdFailure {
	if (err instanceof DshRpcError) return failureFromHostCode(err.code, err.message);
	if (err instanceof TypeError && err.message === 'fetch failed') {
		// LIVE-VERIFY gate (a) finding, 2026-12-25: a DEAD PORT never
		// reaches dsh-connection.ts:462's HTTP-status prefix — Node's
		// fetch (undici) rejects the connection itself with
		// TypeError('fetch failed'). That IS the wire dying; ADR-0145's
		// assumption (a) held only for a host that ANSWERS non-ok.
		return wireLost(err.cause ? `fetch failed (${String(err.cause)})` : err.message);
	}
	if (err instanceof Error && err.message.startsWith('dsh-connection: transport failure')) {
		return wireLost(err.message);
	}
	return tailFailed(err instanceof Error ? err.message : String(err));
}

/**
 * Resolve a cold request: the session tail through buildColdTail (the
 * EXTRACTED route logic — the HTTP compat route serves the same body)
 * plus the hasMore probe, pushed as one cold-reply frame. Unknown or
 * failing session answers load:null plus the failure's kind (ADR-0145
 * D3) — never a throw into the wire, never a bare null.
 */
export async function answerColdRequest(requestId: string, sessionId: string): Promise<void> {
	let load: FloorColdLoad | null = null;
	let failure: ColdFailure | null = null;
	try {
		const tail = await buildColdTail(sessionId);
		const hasMore = await probeColdHasMore(sessionId, tail.lastSeq + 1);
		load = {
			title: null,
			workspace: null,
			// The wire frame carries no session row — the panel's agent chip
			// falls back to the spine summaries (the dual fetch's semantics).
			agentPreset: null,
			entries: tail.entries,
			lastSeq: tail.lastSeq,
			running: tail.running,
			hasMore,
			pendingAnswers: tail.pendingAnswers,
			settledAnswers: tail.settledAnswers,
			permission: tail.permission,
			imageLimits: tail.imageLimits,
			knobEvents: tail.knobEvents,
			deliverables: tail.deliverables
		};
	} catch (err) {
		load = null; // unknown session / failed tail — the dead-card path
		failure = classifyColdError(err);
	}
	const frame: FloorFrame = {
		channel: 'cold-reply',
		data: { requestId, sessionId, load, failure } satisfies FloorColdReply
	};
	for (const sink of [...coldReplySinks]) {
		try {
			sink(frame);
		} catch {
			// a dying sink never breaks the reply fan-out
		}
	}
}

// ── git-pulse / file-pulse (ADR-0152 D1) ────────────────────────────

/**
 * git-pulse attach — the git-events route's stream, re-tagged onto the
 * hub. The route answered a closed gate as plain JSON BEFORE any stream;
 * on the hub that answer is the channel's FIRST frame after the ack
 * ({ enabled:false }), so the panel keeps its manual-Refresh world. An
 * open gate answers the generation as of connect (the panel's baseline),
 * then one { generation } per debounced ring; a gate that dies mid-stream
 * answers { enabled:false } and releases the watches (the route closed
 * its stream — here only THIS sub ends, the wire keeps serving).
 * Payload { sessionId, root, repos } — the gate is the owning session's
 * sandbox mode (git-probe gitGateEnabled), so the session id rides along.
 * Frames carry the root so the client demuxes two pulses on one wire.
 */
function attachGitPulse(payload: unknown, channel: FloorChannelName, push: FloorPush): () => void {
	const p = (payload ?? {}) as { sessionId?: unknown; root?: unknown; repos?: unknown };
	const sessionId = typeof p.sessionId === 'string' ? p.sessionId : '';
	const root = typeof p.root === 'string' ? p.root : '';
	const repos = parseIds(p.repos);
	if (!sessionId || !root || repos.length === 0) {
		push({ channel: '__floor__', data: { error: 'bad-pulse', channel } });
		return () => undefined;
	}
	let alive = true;
	let released = false;
	const leases: WatchLease[] = [];
	let unsubscribe: (() => void) | null = null;
	const release = (): void => {
		if (released) return;
		released = true;
		unsubscribe?.();
		unsubscribe = null;
		for (const lease of leases) void lease.release();
		leases.length = 0;
	};
	void (async () => {
		let enabled: boolean;
		try {
			enabled = await gitGateEnabled(sessionId);
		} catch {
			enabled = false; // an unreachable gate is a closed gate
		}
		if (!alive) return;
		if (!enabled) {
			push({ channel, data: { enabled: false, root } });
			release();
			return;
		}
		for (const repo of repos) {
			if (!(await isInsideRoot(root, repo))) {
				if (!alive) return;
				push({ channel: '__floor__', data: { error: 'outside-workspace', channel, repo } });
				release();
				return;
			}
		}
		if (!alive) return;
		const workspaceKey = root;
		for (const repo of repos) {
			leases.push(acquireWatch({
				workspaceKey,
				repo,
				gateCheck: () => gitGateEnabled(sessionId),
				onGateClosed: () => {
					if (!alive) return;
					push({ channel, data: { enabled: false, root } });
					release();
				}
			}));
		}
		// the listener lands BEFORE the baseline so no bump is lost between
		// the two frames (tail-then-live, the terminal attach's rule)
		unsubscribe = onGeneration(workspaceKey, (generation) => {
			if (alive) push({ channel, data: { generation, root } });
		});
		push({ channel, data: { generation: getGeneration(workspaceKey), root } });
	})();
	return () => {
		alive = false;
		release();
	};
}

/** The file-events route's debounce (its D2/N2 ring coalescing). */
const FILE_PULSE_DEBOUNCE_MS = 300;

/** Monotonic ring counter per root — module-level so a hub reconnect's
 *  baseline is never BELOW what the panel already saw (a reset-to-zero
 *  baseline would read as a ring and refetch the root once, needlessly). */
const filePulseGenerations = new Map<string, number>();

/**
 * file-pulse attach — the file-events route's watcher, verbatim in shape
 * (a SHALLOW fs.watch(root), a 300 ms trailing debounce, gate-INDEPENDENT
 * — ADR "The Silent Root" D3): the route has no acquire/release API, so
 * the watch lives here and the returned teardown closes it. The route's
 * plain-JSON refusals (bad root, fs.watch refused) arrive as the FIRST
 * frame { enabled:false } — the panel's sticky-refusal manual world.
 * Every pulse frame carries its root: the page-side hub routes by channel,
 * and two pulses on different roots in one tab must not hear each other.
 */
function attachFilePulse(payload: unknown, channel: FloorChannelName, push: FloorPush): () => void {
	const p = (payload ?? {}) as { root?: unknown };
	const root = typeof p.root === 'string' ? p.root : '';
	if (!root) {
		push({ channel: '__floor__', data: { error: 'bad-pulse', channel } });
		return () => undefined;
	}
	const refuse = (): (() => void) => {
		push({ channel, data: { enabled: false, root } });
		return () => undefined;
	};
	try {
		if (!statSync(root).isDirectory()) return refuse();
	} catch {
		return refuse();
	}
	let alive = true;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let watcher: ReturnType<typeof watch> | null = null;
	try {
		watcher = watch(root, { persistent: false }, () => {
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				const next = (filePulseGenerations.get(root) ?? 0) + 1;
				filePulseGenerations.set(root, next);
				if (alive) push({ channel, data: { generation: next, root } });
			}, FILE_PULSE_DEBOUNCE_MS);
		});
	} catch {
		return refuse(); // fs.watch refused (unsupported mount)
	}
	// First event after connect: the BASELINE — the panel ignores it.
	push({ channel, data: { generation: filePulseGenerations.get(root) ?? 0, root } });
	return () => {
		alive = false;
		if (timer !== null) clearTimeout(timer);
		timer = null;
		watcher?.close();
		watcher = null;
	};
}

// ── the subscription attach ─────────────────────────────────────────

/**
 * Open a floor connection's subscriptions. Every accepted sub answers
 * ONE ack frame first; an unknown channel answers one __floor__ error
 * frame and is skipped (the stream survives). Returns the teardown that
 * drops every attach (the route's cancel arm calls it — no listener
 * outlives its connection).
 */
export function openFloorSubscriptions(subs: readonly FloorSub[], push: FloorPush): () => void {
	const offs: Array<() => void> = [];
	for (const sub of subs) {
		if (!isFloorChannel(sub.channel)) {
			push({ channel: '__floor__', data: { error: 'unknown-channel', channel: sub.channel } });
			continue;
		}
		const channel = sub.channel;
		// the subscribe ack — the client's reconnect ladder reads it
		push({ channel, data: { ack: true } });

		if (channel === 'glass-born') {
			// Registry-level, NOT per-session — one frame per glass birth,
			// ownerSessionId undefined is still delivered (the page filters
			// ownerless births per ADR-0087 D5).
			const off = browserRegistry.onBirth((birth) => {
				push({ channel, data: birth });
			});
			offs.push(off);
		} else if (channel === 'jobs-roster') {
			const off = getDshConnection().relay.onJobRoster((sessionId, jobs) => {
				push({ channel, data: { sessionId, jobs } });
			});
			offs.push(off);
		} else if (channel === 'jobs-follow') {
			const payload = (sub.payload ?? {}) as { jobId?: unknown; owner?: unknown };
			const jobId = typeof payload.jobId === 'string' ? payload.jobId : '';
			const owner = typeof payload.owner === 'string' ? payload.owner : '';
			if (!jobId) {
				push({ channel: '__floor__', data: { error: 'bad-follow', channel } });
				continue;
			}
			const off = getDshConnection().relay.subscribeJobFollow(owner, jobId, (event) => {
				push({ channel, data: event });
			});
			offs.push(off);
		} else if (channel === 'terminal') {
			offs.push(attachTerminal(sub.payload, (frame) => push(frame)));
		} else if (channel === 'cold-reply') {
			// request/reply: no attach — this connection joins the reply sinks
			const sink: FloorPush = (frame) => push(frame);
			coldReplySinks.add(sink);
			offs.push(() => {
				coldReplySinks.delete(sink);
			});
		} else if (channel === 'git-pulse') {
			offs.push(attachGitPulse(sub.payload, channel, push));
		} else if (channel === 'file-pulse') {
			offs.push(attachFilePulse(sub.payload, channel, push));
		}
	}
	return () => {
		for (const off of [...offs]) off();
		offs.length = 0;
	};
}
