import { describe, expect, it, vi, type Mock } from 'vitest';

import {
	EDIT_THROTTLE_MS,
	NO_REPLY,
	TELEGRAM_MESSAGE_LIMIT,
	latestAssistantText,
	splitMessage,
	streamReply,
	type TelegramOut
} from '../src/reply-stream.ts';

interface Step {
	running: boolean;
	text: string | null; // null → no assistant entry at all
	reasoning?: string;
}

/** Scripted turn+events: each loop step consumes one step; the clock advances 500 ms per events call. */
function harness(script: Step[], editImpl?: TelegramOut['editMessage']) {
	let clock = 0;
	let i = 0;
	const editTimes: number[] = [];
	const client = {
		turn: vi.fn(async () => ({ ok: true, running: script[Math.min(i, script.length - 1)]!.running })),
		events: vi.fn(async () => {
			clock += 500;
			const s = script[Math.min(i, script.length - 1)]!;
			i++;
			return {
				ok: true as const,
				entries: s.text === null ? [] : [{ kind: 'assistant-message', text: s.text, reasoning: s.reasoning ?? '', streaming: s.running }],
				lastSeq: i,
				running: s.running,
				liveStream: null,
				pendingAnswers: []
			};
		})
	};
	const out: TelegramOut = {
		sendMessage: vi.fn(async () => ({ messageId: 1 })),
		editMessage: vi.fn(async (id: number, text: string) => {
			editTimes.push(clock);
			await (editImpl ? editImpl(id, text) : undefined);
		})
	};
	// A faithful fake: time passes while sleeping (the final edit waits out the throttle window).
	const sleep = vi.fn(async (ms: number) => {
		clock += ms;
	});
	const h = { client, out, sleep, now: () => clock, editTimes } as unknown as { client: never; out: typeof out; sleep: typeof sleep; now: () => number; editTimes: number[] };
	return h;
}

const texts = (out: TelegramOut) => (out.editMessage as unknown as Mock).mock.calls.map((c) => String(c[1]));

describe('streamReply (ADR-0090 D6)', () => {
	it('edits at most once per 1 000 ms per message — streamed AND final edits', async () => {
		const script: Step[] = [
			{ running: true, text: 'a' },
			{ running: true, text: 'ab' },
			{ running: true, text: 'abc' },
			{ running: true, text: 'abcd' },
			{ running: true, text: 'abcde' },
			{ running: false, text: 'abcdef' }
		];
		const h = harness(script);
		await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(h.editTimes.length).toBeGreaterThanOrEqual(2);
		for (let k = 1; k < h.editTimes.length; k++) {
			expect(h.editTimes[k]! - h.editTimes[k - 1]!).toBeGreaterThanOrEqual(EDIT_THROTTLE_MS);
		}
		expect(texts(h.out).at(-1)).toBe('abcdef'); // the final edit lands the last text
	});

	it('a 5 000-char final reply → 2 messages: 4 096-char edit + one follow-up', async () => {
		const big = 'x'.repeat(5_000);
		const h = harness([{ running: false, text: big }]);
		const r = await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(r.chunks).toHaveLength(2);
		expect(r.chunks[0]).toHaveLength(TELEGRAM_MESSAGE_LIMIT);
		expect(r.chunks[1]).toHaveLength(5_000 - TELEGRAM_MESSAGE_LIMIT);
		expect(h.out.editMessage).toHaveBeenCalledTimes(1);
		expect((h.out.editMessage as unknown as Mock).mock.calls[0]?.[1]).toHaveLength(TELEGRAM_MESSAGE_LIMIT);
		expect(h.out.sendMessage).toHaveBeenCalledTimes(2); // placeholder + the follow-up chunk
		expect((h.out.sendMessage as unknown as Mock).mock.calls[1]?.[0]).toHaveLength(5_000 - TELEGRAM_MESSAGE_LIMIT);
	});

	it('reasoning-only entries are never rendered', async () => {
		const h = harness([{ running: true, text: '', reasoning: 'thinking hard about it' }, { running: false, text: '', reasoning: 'still thinking' }]);
		await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		for (const t of texts(h.out)) expect(t).not.toContain('thinking');
		expect(texts(h.out).at(-1)).toBe(NO_REPLY);
		expect(latestAssistantText([{ kind: 'assistant-message', text: 'a', reasoning: 'secret' }, { kind: 'tool-call' }])).toBe('a');
		expect(latestAssistantText([{ kind: 'tool-call' }])).toBe('');
	});

	it('429 → waits retry_after and retries exactly once', async () => {
		let attempts = 0;
		const h = harness([{ running: false, text: 'done' }], async () => {
			attempts++;
			if (attempts === 1) throw Object.assign(new Error('Too Many Requests'), { error_code: 429, parameters: { retry_after: 2 } });
		});
		await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(h.sleep).toHaveBeenCalledWith(2_000);
		expect(attempts).toBe(2);
		expect(texts(h.out).at(-1)).toBe('done'); // the retry delivered the text
	});

	it('a second consecutive 429 is surfaced (no infinite retry)', async () => {
		const h = harness([{ running: false, text: 'done' }], async () => {
			throw Object.assign(new Error('Too Many Requests'), { error_code: 429, parameters: { retry_after: 1 } });
		});
		await expect(
			streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep })
		).rejects.toThrow(/Too Many Requests/);
		expect(h.sleep).toHaveBeenCalledTimes(1);
	});

	it('idle at once with text → a single edit, no sleeps', async () => {
		const h = harness([{ running: false, text: 'hello' }]);
		await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(h.out.sendMessage).toHaveBeenCalledTimes(1);
		expect(texts(h.out)).toEqual(['hello']);
		expect(h.sleep).not.toHaveBeenCalled();
	});

	it('splitMessage prefers a newline near the cut and never exceeds the limit', () => {
		const text = ('y'.repeat(4_000) + '\n' + 'z'.repeat(300));
		const chunks = splitMessage(text);
		expect(chunks).toHaveLength(2);
		expect(chunks[0]).toHaveLength(4_001);
		expect(chunks.join('')).toBe(text);
		expect(splitMessage('short')).toEqual(['short']);
	});
});
