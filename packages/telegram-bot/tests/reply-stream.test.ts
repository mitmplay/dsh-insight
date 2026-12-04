import { describe, expect, it, vi, type Mock } from 'vitest';

import {
	EDIT_THROTTLE_MS,
	NO_REPLY,
	latestAssistantText,
	splitMessage,
	streamReply,
	type TelegramFormatted,
	type TelegramOut
} from '../src/reply-stream.ts';
import { TELEGRAM_CHUNK_VISIBLE_LIMIT, telegramHtmlToPlainText } from '../src/markdown-telegram.ts';

interface Step {
	running: boolean;
	text: string | null; // null → no assistant entry at all
	reasoning?: string;
}

/** Scripted turn+events: each loop step consumes one step; the clock advances 500 ms per events call. */
function harness(script: Step[], editImpl?: (id: number, text: string, formatted?: TelegramFormatted) => Promise<void>) {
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
		editMessage: vi.fn(async (id: number, text: string, formatted?: TelegramFormatted) => {
			editTimes.push(clock);
			await (editImpl ? editImpl(id, text, formatted) : undefined);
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
/** The html payload of every edit, in order. */
const editHtml = (out: TelegramOut) => (out.editMessage as unknown as Mock).mock.calls.map((c) => (c[2] as TelegramFormatted | undefined)?.html);
/** The payload of the nth sendMessage (0 = the placeholder). */
const sentHtml = (out: TelegramOut, n: number) => ((out.sendMessage as unknown as Mock).mock.calls[n]?.[1] as TelegramFormatted | undefined)?.html;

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

	// Rewritten for ADR-0097 D2: the pin moved from the raw 4 096 to the VISIBLE 4 000 of a rendered chunk.
	it('a 5 000-char final reply → 2 messages: a 4 000-visible-char edit + one follow-up', async () => {
		const big = 'x'.repeat(5_000);
		const h = harness([{ running: false, text: big }]);
		const r = await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(r.chunks).toHaveLength(2);
		expect(telegramHtmlToPlainText(r.chunks[0]!)).toHaveLength(TELEGRAM_CHUNK_VISIBLE_LIMIT);
		expect(telegramHtmlToPlainText(r.chunks[1]!)).toHaveLength(5_000 - TELEGRAM_CHUNK_VISIBLE_LIMIT);
		expect(h.out.editMessage).toHaveBeenCalledTimes(1);
		expect(editHtml(h.out)[0]).toHaveLength(TELEGRAM_CHUNK_VISIBLE_LIMIT);
		expect(h.out.sendMessage).toHaveBeenCalledTimes(2); // placeholder + the follow-up chunk
		expect(sentHtml(h.out, 1)).toBe(r.chunks[1]);
		expect((h.out.sendMessage as unknown as Mock).mock.calls[1]?.[0]).toHaveLength(5_000 - TELEGRAM_CHUNK_VISIBLE_LIMIT);
	});

	it('a Markdown reply idle at once → one edit carrying the rendered html (ADR-0097 D1)', async () => {
		const h = harness([{ running: false, text: '**done**' }]);
		const r = await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(h.out.editMessage).toHaveBeenCalledTimes(1);
		const call = (h.out.editMessage as unknown as Mock).mock.calls[0]!;
		expect(call[0]).toBe(1);
		expect(call[1]).toBe('done');
		expect(editHtml(h.out)).toEqual(['<b>done</b>']);
		expect(r.chunks).toEqual(['<b>done</b>']);
	});

	it('a streamed reply previews the partial text literally, then lands the closed markup (ADR-0097 D4)', async () => {
		const h = harness([{ running: true, text: '**do' }, { running: false, text: '**done**' }]);
		await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(editHtml(h.out)).toEqual(['**do', '<b>done</b>']);
		expect(h.out.sendMessage).toHaveBeenCalledTimes(1); // the placeholder only
	});

	it('a 4 500-char reply with a heading and 10 paragraphs → ≥ 2 chunks, every one within the visible limit (ADR-0097 D2)', async () => {
		const md = ['# Long answer', ...Array.from({ length: 10 }, (_, i) => (`Paragraph ${i}: `).padEnd(450, 'y'))].join('\n\n');
		expect(md.length).toBeGreaterThan(4_500);
		const h = harness([{ running: false, text: md }]);
		const r = await streamReply({ client: h.client, sessionId: 's1', out: h.out, now: h.now, sleep: h.sleep });
		expect(r.chunks.length).toBeGreaterThanOrEqual(2);
		for (const chunk of r.chunks) expect(telegramHtmlToPlainText(chunk).length).toBeLessThanOrEqual(TELEGRAM_CHUNK_VISIBLE_LIMIT);
		expect(r.chunks[0]).toContain('<b>Long answer</b>');
		expect(h.out.sendMessage).toHaveBeenCalledTimes(r.chunks.length); // placeholder + one follow-up per extra chunk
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
		expect(editHtml(h.out)).toEqual(['hello']);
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
