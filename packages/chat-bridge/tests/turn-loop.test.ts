import { describe, expect, it, vi, type Mock } from 'vitest';

import { latestAssistantText, NO_REPLY, runTurn, type TurnStrategy } from '../src/turn-loop.ts';

interface Step {
	running: boolean;
	text: string | null; // null → no assistant entry at all
	reasoning?: string;
	live?: string;
}

/** Scripted turn+events: each loop step consumes one step, in the wire order turn → events. */
function harness(script: Step[]) {
	const calls: string[] = [];
	let i = 0;
	const client = {
		turn: vi.fn(async () => {
			calls.push('turn');
			return { ok: true, running: script[Math.min(i, script.length - 1)]!.running };
		}),
		events: vi.fn(async () => {
			calls.push('events');
			const s = script[Math.min(i, script.length - 1)]!;
			i++;
			return {
				ok: true as const,
				entries: s.text === null ? [] : [{ kind: 'assistant-message', text: s.text, reasoning: s.reasoning ?? '', streaming: s.running }],
				lastSeq: i,
				running: s.running,
				liveStream: s.live === undefined ? null : { id: 'l1', turn: 1, step: 1, seq: i, time: 0, text: s.live, reasoning: '' },
				pendingAnswers: []
			};
		})
	};
	return { client, calls };
}

/** Records every strategy callback in order. */
function recorder(): { strategy: TurnStrategy; log: string[] } {
	const log: string[] = [];
	return {
		log,
		strategy: {
			onStart: async () => {
				log.push('start');
			},
			onText: async (t) => {
				log.push(`text:${t}`);
			},
			onFinal: async (t) => {
				log.push(`final:${t}`);
			}
		}
	};
}

describe('runTurn — GET turn → GET events → latest assistant text (ADR-0090 D6, ADR-0098 D1)', () => {
	it('idle at once → onStart, one turn + one events call, onFinal with the text, no onText', async () => {
		const h = harness([{ running: false, text: '**done**' }]);
		const r = recorder();
		await runTurn({ client: h.client, sessionId: 's1', strategy: r.strategy });
		expect(r.log).toEqual(['start', 'final:**done**']);
		expect(h.calls).toEqual(['turn', 'events']);
		expect(h.client.events).toHaveBeenCalledWith('s1', -1);
	});

	it('running:true → re-polls turn → events with the new lastSeq until the server says idle', async () => {
		const h = harness([
			{ running: true, text: 'a' },
			{ running: true, text: 'ab' },
			{ running: false, text: 'abc' }
		]);
		const r = recorder();
		await runTurn({ client: h.client, sessionId: 's1', strategy: r.strategy });
		expect(h.calls).toEqual(['turn', 'events', 'turn', 'events', 'turn', 'events']);
		expect((h.client.events as unknown as Mock).mock.calls.map((c) => c[1])).toEqual([-1, 1, 2]);
		expect(r.log).toEqual(['start', 'text:a', 'text:ab', 'final:abc']);
	});

	it('onFinal gets the LATEST assistant text and never reasoning; onText gets nothing for a reasoning-only turn', async () => {
		const h = harness([
			{ running: true, text: 'first', reasoning: 'thinking hard about it' },
			{ running: true, text: '', reasoning: 'still thinking' },
			{ running: false, text: 'the answer', reasoning: 'secret' }
		]);
		const r = recorder();
		await runTurn({ client: h.client, sessionId: 's1', strategy: r.strategy });
		expect(r.log).toEqual(['start', 'text:first', 'final:the answer']);
	});

	it('no assistant text at all → onFinal with an empty string (the face decides what NO_REPLY looks like)', async () => {
		const h = harness([{ running: false, text: null, reasoning: 'x' }]);
		const r = recorder();
		await runTurn({ client: h.client, sessionId: 's1', strategy: r.strategy });
		expect(r.log).toEqual(['start', 'final:']);
		expect(NO_REPLY).toBe('(no reply text)');
	});

	it('onText is optional; the same partial is handed over again on the next poll (the face paces its edits)', async () => {
		const h = harness([
			{ running: true, text: 'ab' },
			{ running: true, text: 'ab' },
			{ running: false, text: 'ab' }
		]);
		const finals: string[] = [];
		await runTurn({ client: h.client, sessionId: 's1', strategy: {
				onStart: async () => {},
				onFinal: async (t) => {
					finals.push(t);
				}
			} });
		expect(finals).toEqual(['ab']);
		const h2 = harness([
			{ running: true, text: 'ab' },
			{ running: true, text: 'ab' },
			{ running: false, text: 'ab' }
		]);
		const r = recorder();
		await runTurn({ client: h2.client, sessionId: 's1', strategy: r.strategy });
		expect(r.log).toEqual(['start', 'text:ab', 'text:ab', 'final:ab']);
	});

	it('while nothing is durable the live stream tail is the text; a durable assistant message wins over it', async () => {
		const h = harness([
			{ running: true, text: '', live: 'streaming…' },
			{ running: false, text: 'durable', live: 'streaming…' }
		]);
		const r = recorder();
		await runTurn({ client: h.client, sessionId: 's1', strategy: r.strategy });
		expect(r.log).toEqual(['start', 'text:streaming…', 'final:durable']);
	});

	it('onStart runs before the first poll — a failing send never reaches DSI', async () => {
		const h = harness([{ running: false, text: 'x' }]);
		await expect(
			runTurn({
				client: h.client,
				sessionId: 's1',
				strategy: {
					onStart: async () => {
						throw new Error('send failed');
					},
					onFinal: async () => {}
				}
			})
		).rejects.toThrow('send failed');
		expect(h.calls).toEqual([]);
	});

	it('latestAssistantText — the last assistant-message entry wins; reasoning is a sibling field and is never read', () => {
		expect(latestAssistantText([{ kind: 'assistant-message', text: 'a', reasoning: 'secret' }, { kind: 'tool-call' }])).toBe('a');
		expect(latestAssistantText([{ kind: 'assistant-message', text: 'old' }, { kind: 'assistant-message', text: 'new' }])).toBe('new');
		expect(latestAssistantText([{ kind: 'tool-call' }])).toBe('');
		expect(latestAssistantText([{ kind: 'assistant-message', text: 5 }])).toBe('');
		expect(latestAssistantText([])).toBe('');
	});
});
