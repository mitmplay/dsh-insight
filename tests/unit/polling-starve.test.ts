/**
 * ADR-0152 D3 — task 2.2-T: the poll deadline announces STARVATION.
 *
 * Pins: a never-settling fetchFn sets `starved` at pollStarveMs with ZERO
 * setError calls and the loop re-schedules; the next answering poll clears
 * it; a real network failure still sets `error` (never `starved`); a
 * platform without AbortSignal.timeout gets no signal and no throw; the
 * resync fetch carries the same deadline; the default is 10 000 ms.
 *
 * AbortSignal.timeout is replaced by a controllable fake: each call arms an
 * AbortController the test fires by hand — no real waiting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConversationStore } from '$lib/services/conversation/store.svelte';
import { createPollingOrchestrator } from '$lib/services/conversation/polling-orchestrator.svelte';
import { DEFAULT_POLL_RUNNING_MS, DEFAULT_POLL_IDLE_MS, DEFAULT_POLL_STARVE_MS } from '$lib/config';

type FetchInit = { signal?: AbortSignal };

/** The platform's real AbortSignal, captured before any stub. */
const RealAbortSignal: typeof AbortSignal = AbortSignal;

/** The armed deadlines, newest last — `fire()` aborts them all. */
let armed: AbortController[] = [];

class FakeAbortSignal extends AbortSignal {
	static timeout(_ms: number): AbortSignal {
		const ac = new AbortController();
		armed.push(ac);
		return ac.signal;
	}
}

const fireDeadlines = (): void => {
	for (const ac of armed) ac.abort(new DOMException('signal timed out', 'TimeoutError'));
	armed = [];
};

const ok = (body: unknown) =>
	new Response(JSON.stringify({ ok: true, entries: [], lastSeq: 0, running: false, ...((body as object) ?? {}) }), {
		status: 200,
		headers: { 'content-type': 'application/json' }
	});

/** A fetch that honours its signal like the platform does — or ignores it. */
function hangingFetch(onCall?: (url: string, init?: FetchInit) => void): typeof fetch {
	return ((url: unknown, init?: FetchInit) => {
		onCall?.(String(url), init);
		return new Promise<Response>((_resolve, reject) => {
			const signal = init?.signal;
			if (!signal) return; // no deadline → never settles
			if (signal.aborted) reject(signal.reason);
			else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
		});
	}) as unknown as typeof fetch;
}

function harness(fetchFn: typeof fetch) {
	const store = createConversationStore('s' + Math.random().toString(36).slice(2, 8));
	const timers: Array<{ fn: () => void; ms: number }> = [];
	const orch = createPollingOrchestrator(store, {
		fetchFn,
		starveMs: 10_000,
		setTimer: (fn, ms) => {
			timers.push({ fn, ms });
			return timers.length;
		},
		clearTimer: () => undefined
	});
	return { store, timers, orch };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	armed = [];
	vi.stubGlobal('AbortSignal', FakeAbortSignal);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

describe('poll deadline → starved (ADR-0152 D3, 2.2-T)', () => {
	it('a never-settling poll sets starved at the deadline with 0 setError calls, and the loop re-schedules', async () => {
		const calls: Array<[string, FetchInit | undefined]> = [];
		const { store, timers, orch } = harness(hangingFetch((u, i) => calls.push([u, i])));
		const setError = vi.spyOn(store, 'setError');
		const started = orch.start();
		await flush();
		expect(calls).toHaveLength(1);
		expect(calls[0]![1]?.signal).toBeInstanceOf(RealAbortSignal); // the deadline rode the fetch
		expect(store.starved).toBe(false); // silent until the deadline
		expect(setError).not.toHaveBeenCalled();
		fireDeadlines();
		await started;
		expect(store.starved).toBe(true);
		expect(setError).toHaveBeenCalledTimes(0);
		expect(store.error).toBeNull();
		expect(timers).toHaveLength(1); // schedule() ran — the loop lives on
		expect(timers[0]!.ms).toBe(DEFAULT_POLL_IDLE_MS); // cadence untouched (idle store)
		orch.stop();
	});

	it('the next answering poll clears starved', async () => {
		let answer = false;
		const fetchFn = ((url: unknown, init?: FetchInit) => {
			if (answer) return Promise.resolve(ok({}));
			return (hangingFetch() as unknown as (u: unknown, i?: FetchInit) => Promise<Response>)(url, init);
		}) as unknown as typeof fetch;
		const { store, timers, orch } = harness(fetchFn);
		const started = orch.start();
		await flush();
		fireDeadlines();
		await started;
		expect(store.starved).toBe(true);
		answer = true;
		await timers[0]!.fn(); // the re-scheduled poll answers
		expect(store.starved).toBe(false);
		expect(store.error).toBeNull();
		orch.stop();
	});

	it('a real network failure still sets error — not starved', async () => {
		const fetchFn = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
		const { store, orch } = harness(fetchFn);
		await orch.start();
		expect(store.error?.message).toBe('fetch failed');
		expect(store.starved).toBe(false);
		orch.stop();
	});

	it('AbortSignal.timeout undefined → fetch called without a signal, no throw, a normal answer applies', async () => {
		// An old platform: AbortSignal exists, its static timeout does NOT
		// (a plain subclass would INHERIT the static — shadow it).
		class Bare extends RealAbortSignal {}
		Object.defineProperty(Bare, 'timeout', { value: undefined }); // shadow the inherited static
		vi.stubGlobal('AbortSignal', Bare);
		const seen: Array<FetchInit | undefined> = [];
		const fetchFn = ((url: unknown, init?: FetchInit) => {
			seen.push(init);
			return Promise.resolve(ok({ lastSeq: 3 }));
		}) as unknown as typeof fetch;
		const { store, orch } = harness(fetchFn);
		await orch.start();
		expect(seen[0]?.signal).toBeUndefined();
		expect(store.lastSeq).toBe(3);
		expect(store.starved).toBe(false);
		expect(store.error).toBeNull();
		orch.stop();
	});

	it('the resync fetch carries the same deadline and starves the same way', async () => {
		const { store, orch } = harness(hangingFetch());
		const p = orch.resync();
		await flush();
		fireDeadlines();
		await p;
		expect(store.starved).toBe(true);
		expect(store.error).toBeNull();
		orch.stop();
	});

	it('the default deadline is 10 000 ms beside the untouched cadences', () => {
		expect(DEFAULT_POLL_STARVE_MS).toBe(10_000);
		expect(DEFAULT_POLL_RUNNING_MS).toBe(500);
		expect(DEFAULT_POLL_IDLE_MS).toBe(2000);
	});
});
