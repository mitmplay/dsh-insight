import { describe, expect, it, vi } from 'vitest';

import type { ChatMap } from '../src/chat-map.ts';
import { runTurn, type TurnStrategy } from '../src/turn-loop.ts';
import { createTurnWatcher, reverseLookup, WATCHER_INTERVAL_MS } from '../src/turn-watcher.ts';

/** A fake sleep the test drives by hand: every call resolves when the test says so, in order. */
function manualSleep() {
	const waiters: Array<() => void> = [];
	const sleep = vi.fn((ms: number) => {
		calls.push(ms);
		return new Promise<void>((resolve) => waiters.push(resolve));
	});
	const calls: number[] = [];
	return {
		sleep,
		calls,
		/** Let the loop finish one interval (the loop is then inside tickOnce → after it, it sleeps again). */
		async next() {
			const w = waiters.shift();
			if (w) w();
			await flush();
		},
		pending: () => waiters.length
	};
}

/** Let every pending microtask (and one macrotask hop) settle. */
async function flush(): Promise<void> {
	for (let i = 0; i < 5; i++) await Promise.resolve();
	await new Promise<void>((r) => setTimeout(r, 0));
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

function session(sessionId: string, owned = false) {
	return { sessionId, owned: () => owned };
}

const idle = vi.fn(async () => ({ ok: true, running: false }));

describe('createTurnWatcher — a turn the local prompt path does not own (ADR-0101 D7)', () => {
	it('an un-owned running session → onForeignTurn exactly ONCE per turn: not again while the stream runs, nor after it ends idle', async () => {
		const sl = manualSleep();
		// The turn runs while the strategy streams it — as in production, where the strategy IS runTurn.
		let streaming = false;
		const turn = vi.fn(async () => ({ ok: true, running: streaming }));
		const onForeignTurn = vi.fn(async () => {
			streaming = true;
			await flush();
			streaming = false; // the streamed turn ends with the stream
		});
		const w = createTurnWatcher({ client: { turn }, sessions: () => [session('s1')], onForeignTurn, sleep: sl.sleep });
		// The watcher's first poll must see the turn running.
		turn.mockImplementationOnce(async () => ({ ok: true, running: true }));
		w.start();
		await flush();
		expect(onForeignTurn).toHaveBeenCalledTimes(1);
		expect(onForeignTurn).toHaveBeenCalledWith('s1');
		for (let i = 0; i < 3; i++) await sl.next(); // three more intervals: skipped while streaming, then polled idle
		expect(turn.mock.calls.length).toBeGreaterThanOrEqual(3);
		expect(onForeignTurn).toHaveBeenCalledTimes(1); // once per turn
		await w.stop();
	});

	it('an OWNED session → never announced, never even polled (R3: one streamer per turn)', async () => {
		const sl = manualSleep();
		const turn = vi.fn(async () => ({ ok: true, running: true }));
		const onForeignTurn = vi.fn();
		const w = createTurnWatcher({ client: { turn }, sessions: () => [session('s1', true)], onForeignTurn, sleep: sl.sleep });
		w.start();
		await flush();
		await sl.next();
		await sl.next();
		expect(turn).not.toHaveBeenCalled();
		expect(onForeignTurn).not.toHaveBeenCalled();
		await w.stop();
	});

	it('an idle session → nothing', async () => {
		const sl = manualSleep();
		const onForeignTurn = vi.fn();
		const w = createTurnWatcher({ client: { turn: idle }, sessions: () => [session('s1')], onForeignTurn, sleep: sl.sleep });
		w.start();
		await flush();
		expect(onForeignTurn).not.toHaveBeenCalled();
		await w.stop();
	});

	it('two sessions are independent — the running one is streamed, the idle one is not; both are polled', async () => {
		const sl = manualSleep();
		const turn = vi.fn(async (id: string) => ({ ok: true, running: id === 's2' }));
		const onForeignTurn = vi.fn(async () => {});
		const w = createTurnWatcher({ client: { turn }, sessions: () => [session('s1'), session('s2')], onForeignTurn, sleep: sl.sleep });
		w.start();
		await flush();
		expect(onForeignTurn).toHaveBeenCalledTimes(1);
		expect(onForeignTurn).toHaveBeenCalledWith('s2');
		expect(turn.mock.calls.map((c) => c[0]).sort()).toEqual(['s1', 's2']);
		await w.stop();
	});

	it('a session DSI will not name right now is skipped, never announced, never thrown', async () => {
		const sl = manualSleep();
		const turn = vi.fn(async () => {
			throw new Error('404 session/not-found');
		});
		const onForeignTurn = vi.fn();
		const w = createTurnWatcher({ client: { turn }, sessions: () => [session('gone')], onForeignTurn, sleep: sl.sleep });
		w.start();
		await flush();
		expect(onForeignTurn).not.toHaveBeenCalled();
		await w.stop();
	});

	it('a strategy that throws is logged once and the session becomes streamable again', async () => {
		const sl = manualSleep();
		const turn = vi.fn(async () => ({ ok: true, running: true }));
		const log = vi.fn();
		const onForeignTurn = vi.fn(async () => {
			throw new Error('telegram down');
		});
		const w = createTurnWatcher({ client: { turn }, sessions: () => [session('s1')], onForeignTurn, sleep: sl.sleep, log });
		w.start();
		await flush();
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]?.[0])).toMatch(/^\[turn-watcher\] streaming s1 failed: telegram down$/);
		expect(w.streaming().size).toBe(0);
		await w.stop();
	});

	it('streaming a turn does NOT block the loop: while one strategy runs, the other session is still polled', async () => {
		const sl = manualSleep();
		let release!: () => void;
		const onForeignTurn = vi.fn(async (id: string) => {
			// both streams stay open until released — like two real runTurn streams
			await new Promise<void>((r) => (release = r));
		});
		let s2Running = false;
		const turn = vi.fn(async (id: string) => ({ ok: true, running: id === 's1' || s2Running }));
		const w = createTurnWatcher({ client: { turn }, sessions: () => [session('s1'), session('s2')], onForeignTurn, sleep: sl.sleep });
		w.start();
		await flush();
		expect(onForeignTurn).toHaveBeenCalledTimes(1);
		s2Running = true;
		await sl.next();
		expect(onForeignTurn).toHaveBeenCalledTimes(2);
		expect(w.streaming()).toEqual(new Set(['s1', 's2']));
		release();
		await flush();
		expect(w.streaming()).toEqual(new Set(['s1'])); // releasing freed the last-held stream (s2); s1's own resolver was overwritten — fine
		await w.stop();
	});

	it('stop() halts the loop at once (the pending sleep is released) and start() is idempotent', async () => {
		const sl = manualSleep();
		const turn = vi.fn(async () => ({ ok: true, running: false }));
		const onForeignTurn = vi.fn();
		const w = createTurnWatcher({ client: { turn }, sessions: () => [session('s1')], onForeignTurn, sleep: sl.sleep });
		w.start();
		w.start();
		await flush();
		expect(turn).toHaveBeenCalledTimes(1); // one loop, not two
		const stopped = w.stop();
		await stopped;
		const n = turn.mock.calls.length;
		await sl.next();
		expect(turn).toHaveBeenCalledTimes(n); // nothing after stop
		expect(sl.calls[0]).toBe(WATCHER_INTERVAL_MS);
	});
});

describe('the watcher + runTurn — a turn that ended before the strategy attached (edge case)', () => {
	it('the final text is delivered exactly once by the strategy, via runTurn\'s first poll (the ledger read above its baseline)', async () => {
		const sl = manualSleep();
		// The watcher's own poll SAW the turn running; by the time the strategy's runTurn polls, it is over.
		let polls = 0;
		const turn = vi.fn(async () => ({ ok: true, running: ++polls === 1 }));
		const events = vi.fn(async () => ({ ok: true as const, entries: [{ kind: 'assistant-message', text: '4', reasoning: 'secret' }], lastSeq: 1, running: false, liveStream: null, pendingAnswers: [] }));
		const finals: string[] = [];
		const strategy: TurnStrategy = {
			onStart: async () => {},
			onFinal: async (t) => {
				finals.push(t);
			}
		};
		const w = createTurnWatcher({
			client: { turn },
			sessions: () => [session('s1')],
			// runTurn returns its outcome (ADR-0106); the watcher's seam only awaits the delivery.
			onForeignTurn: async (id) => {
				await runTurn({ client: { turn, events }, sessionId: id, strategy, sleep: async () => {} });
			},
			sleep: sl.sleep
		});
		w.start();
		await flush(); // the watcher polled: running → announced; the strategy's runTurn reads the ended turn
		await sl.next();
		expect(finals).toEqual(['4']); // once, and only the text — never the reasoning
		await w.stop();
	});
});

describe('reverseLookup — which chat(s) a session is mapped to', () => {
	const map: ChatMap = {
		'-1001': { sessionId: 's-group', cwd: '/' },
		'734': { sessionId: 's-priv', cwd: '/' },
		'-1002': { sessionId: 's-group', cwd: '/' },
		'99': { sessionId: null, cwd: '/' },
		bogus: { sessionId: 's-x', cwd: '/' }
	};
	it('returns every integer chat id mapped to the session; two chats → both; none → []', () => {
		expect(reverseLookup(map, 's-group').sort((a, b) => a - b)).toEqual([-1002, -1001]);
		expect(reverseLookup(map, 's-priv')).toEqual([734]);
		expect(reverseLookup(map, 'nope')).toEqual([]);
		expect(reverseLookup(map, 's-x')).toEqual([]); // a non-numeric key is not a chat
	});
});
