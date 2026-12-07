/**
 * turn-watcher — the bridge streams EVERY turn on its mapped sessions, whoever
 * started it (ADR-0101 D7). Until this module a bridge posted only the turns
 * it prompted itself (promptAndStream → streamReply); a turn the harness
 * started — a dispatch steer, a report-back — was invisible in the chat.
 *
 * Face-neutral (ADR-0098 D1): no grammY, no Telegram, no posting. The watcher
 * only POLLS (one `turn` call per un-owned session per interval, R4) and hands
 * the session id to a strategy; the face decides what "stream" means. It never
 * prompts. Ownership is the caller's: a session the local prompt path owns for
 * the duration of its own turn is skipped (one streamer per turn — R3).
 *
 * The poll loop is the design: the bridge is a UI-class client of DSI, not an
 * agent (ADR-0100 D3 retired AGENT polling, not this).
 */
import type { ChatMap } from './chat-map.ts';
import type { DsiClient } from './dsi-client.ts';

/** One mapped session the bridge watches, with the question "is the local prompt path driving it now?". */
export interface WatchedSession {
	sessionId: string;
	/** True while promptAndStream owns the session's current turn. */
	owned: () => boolean;
}

/** Default poll interval: one `turn` call per idle mapped session every 2 s (risk R4). */
export const WATCHER_INTERVAL_MS = 2_000;

export interface TurnWatcherOptions {
	client: Pick<DsiClient, 'turn'>;
	/** The sessions to watch, re-read every tick (the chat map changes with /new and first touch). */
	sessions: () => ReadonlyArray<WatchedSession>;
	/** "a turn I do not own is running on <session>" — fired exactly once per turn per session. */
	onForeignTurn: (sessionId: string) => Promise<void> | void;
	/** Poll interval seam (R4); default WATCHER_INTERVAL_MS. */
	intervalMs?: number;
	/** Timer seam for tests; default setTimeout. */
	sleep?: (ms: number) => Promise<void>;
	/** One line per swallowed strategy failure; default console.error. */
	log?: (line: string) => void;
}

export interface TurnWatcher {
	/** Begin polling. Idempotent. */
	start(): void;
	/** Stop polling and wait for the current tick; strategies already streaming are left to finish. */
	stop(): Promise<void>;
	/** Sessions with a foreign turn announced and not yet finished streaming. */
	streaming(): ReadonlySet<string>;
}

/** The chat ids mapped to one session — a session may be mapped by several chats (V1 accepts; post to each). */
export function reverseLookup(map: ChatMap, sessionId: string): number[] {
	const out: number[] = [];
	for (const [key, rec] of Object.entries(map)) {
		if (rec.sessionId === sessionId) {
			const id = Number(key);
			if (Number.isInteger(id)) out.push(id);
		}
	}
	return out;
}

export function createTurnWatcher(opts: TurnWatcherOptions): TurnWatcher {
	const intervalMs = opts.intervalMs ?? WATCHER_INTERVAL_MS;
	const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
	const log = opts.log ?? console.error;
	const announced = new Set<string>();
	let running = false;
	let tick: Promise<void> | null = null;
	let releaseSleep: (() => void) | null = null;

	async function tickOnce(): Promise<void> {
		for (const s of opts.sessions()) {
			if (!running) return;
			if (s.owned() || announced.has(s.sessionId)) continue;
			let running2 = false;
			try {
				running2 = (await opts.client.turn(s.sessionId)).running;
			} catch {
				continue; // a session DSI will not name right now is not a turn to stream
			}
			if (!running2 || !running) continue;
			announced.add(s.sessionId);
			// Not awaited: streaming a turn takes as long as the turn; the loop must keep watching the other sessions.
			void Promise.resolve(opts.onForeignTurn(s.sessionId))
				.catch((err: unknown) => log(`[turn-watcher] streaming ${s.sessionId} failed: ${err instanceof Error ? err.message : String(err)}`))
				.finally(() => announced.delete(s.sessionId));
		}
	}

	function loop(): Promise<void> {
		const p = (async () => {
			while (running) {
				await tickOnce();
				if (!running) break;
				// stop() releases the sleep at once instead of waiting out the interval.
				await new Promise<void>((resolve) => {
					releaseSleep = resolve;
					void sleep(intervalMs).then(resolve);
				});
				releaseSleep = null;
			}
		})();
		tick = p;
		return p;
	}

	return {
		start() {
			if (running) return;
			running = true;
			void loop();
		},
		async stop() {
			running = false;
			releaseSleep?.();
			await (tick ?? Promise.resolve());
		},
		streaming() {
			return announced;
		}
	};
}
