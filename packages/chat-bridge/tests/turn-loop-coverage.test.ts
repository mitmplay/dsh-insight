import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DsiEventsResult } from '../src/dsi-client.ts';
import {
	ARM_POLL_MS,
	ARM_TIMEOUT_MS,
	LEDGER_HEAD,
	runTurn,
	type TurnStrategy
} from '../src/turn-loop.ts';

function makeEvents(overrides: Partial<DsiEventsResult> = {}): DsiEventsResult {
	return {
		ok: true,
		entries: [],
		lastSeq: 0,
		running: false,
		liveStream: null,
		pendingAnswers: [],
		...overrides
	};
}

function makeRecorder(): { strategy: TurnStrategy; log: string[] } {
	const log: string[] = [];
	return {
		log,
		strategy: {
			onStart: async () => {
				log.push('start');
			},
			onText: async (text) => {
				log.push(`text:${text}`);
			},
			onFinal: async (text) => {
				log.push(`final:${text}`);
			}
		}
	};
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('runTurn — defaultSleep timer path (turn-loop.ts:74)', () => {
	it('uses defaultSleep (setTimeout) during arming when sleep is omitted, then answers once the turn begins', async () => {
		vi.useFakeTimers();
		const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
		let poll = 0;
		const client = {
			turn: vi.fn(async () => ({ ok: true as const, running: false })),
			events: vi.fn(async () => {
				poll += 1;
				if (poll === 1) return makeEvents({ lastSeq: 0 });
				return makeEvents({
					entries: [
						{ seq: 1, kind: 'turn-lifecycle', phase: 'start' },
						{ seq: 2, kind: 'assistant-message', text: 'woke up' },
						{ seq: 3, kind: 'turn-lifecycle', phase: 'end' }
					],
					lastSeq: 3
				});
			})
		};
		const rec = makeRecorder();

		const pending = runTurn({ client, sessionId: 's-default-sleep', strategy: rec.strategy, since: 0 });

		// Flush microtasks so the first idle poll schedules defaultSleep(ARM_POLL_MS).
		await vi.advanceTimersByTimeAsync(0);
		expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
		expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), ARM_POLL_MS);

		await vi.advanceTimersByTimeAsync(ARM_POLL_MS);
		const result = await pending;

		expect(result).toEqual({ outcome: 'answered' });
		expect(rec.log).toEqual(['start', 'final:woke up']);
		expect(client.turn).toHaveBeenCalledTimes(2);
		expect(client.events).toHaveBeenCalledTimes(2);
	});

	it('times out as never-started through defaultSleep when both sleep and since are omitted', async () => {
		vi.useFakeTimers();
		const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
		const client = {
			turn: vi.fn(async () => ({ ok: true as const, running: false })),
			events: vi.fn(async () => makeEvents({ lastSeq: 10 }))
		};
		const rec = makeRecorder();

		const pending = runTurn({ client, sessionId: 's-timeout', strategy: rec.strategy });
		await vi.advanceTimersByTimeAsync(ARM_TIMEOUT_MS);
		const result = await pending;

		expect(result).toEqual({ outcome: 'never-started' });
		expect(rec.log).toEqual(['start', 'final:']);
		expect(setTimeoutSpy).toHaveBeenCalledTimes(ARM_TIMEOUT_MS / ARM_POLL_MS);
		for (const call of setTimeoutSpy.mock.calls) {
			expect(call[1]).toBe(ARM_POLL_MS);
		}
		expect(client.events.mock.calls[0]).toEqual(['s-timeout', LEDGER_HEAD]);
		expect(client.events.mock.calls[1]).toEqual(['s-timeout', 10]);
	});

	it('arms on liveStream after multiple defaultSleep pauses without calling onText while unarmed', async () => {
		vi.useFakeTimers();
		let poll = 0;
		const client = {
			turn: vi.fn(async () => ({ ok: true as const, running: poll === 2 })),
			events: vi.fn(async () => {
				poll += 1;
				if (poll <= 2) return makeEvents({ lastSeq: 0 });
				if (poll === 3) {
					return makeEvents({
						lastSeq: 0,
						running: true,
						liveStream: {
							id: 'ls-1',
							turn: 1,
							step: 1,
							seq: 0,
							time: 1000,
							text: 'streaming...',
							reasoning: ''
						}
					});
				}
				return makeEvents({
					entries: [
						{ seq: 1, kind: 'assistant-message', text: 'final answer' },
						{ seq: 2, kind: 'turn-lifecycle', phase: 'end' }
					],
					lastSeq: 2
				});
			})
		};
		const rec = makeRecorder();

		const pending = runTurn({ client, sessionId: 's-live', strategy: rec.strategy, since: 0 });
		await vi.advanceTimersByTimeAsync(ARM_POLL_MS * 2);
		const result = await pending;

		expect(result).toEqual({ outcome: 'answered' });
		expect(rec.log).toEqual(['start', 'text:streaming...', 'final:final answer']);
	});
});
