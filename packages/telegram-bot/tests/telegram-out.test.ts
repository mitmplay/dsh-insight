import { describe, expect, it, vi } from 'vitest';

import { createTelegramOut } from '../src/telegram-out.ts';

const OTHER = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };

function fakeApi() {
	return {
		sendMessage: vi.fn(async () => ({ message_id: 77 })),
		editMessageText: vi.fn(async () => true),
		sendPhoto: vi.fn(async (_chatId: number, _photo: unknown, ..._other: unknown[]) => ({ message_id: 78 }))
	};
}

describe('createTelegramOut — sendPhoto seam (ADR-0103 D8, 2026-12-09)', () => {
	const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

	it('(a) calls api.sendPhoto(chatId, InputFile) once — NO other argument, no parse_mode, no caption — and returns message_id', async () => {
		const api = fakeApi();
		const out = createTelegramOut(api, 42);
		await expect(out.sendPhoto(PNG)).resolves.toEqual({ messageId: 78 });
		expect(api.sendPhoto).toHaveBeenCalledTimes(1);
		const call = api.sendPhoto.mock.calls[0]!;
		expect(call[0]).toBe(42);
		expect(call).toHaveLength(2); // no options object at all
		const file = call[1] as unknown as { constructor: { name: string } };
		expect(file.constructor.name).toBe('InputFile');
	});

	it('(b) a thrown non-parse error propagates — a photo has no text twin, no fallback, no log', async () => {
		const log = vi.fn();
		const api = { ...fakeApi(), sendPhoto: vi.fn(async () => { throw new Error('network down'); }) };
		const out = createTelegramOut(api, 42, log);
		await expect(out.sendPhoto(PNG)).rejects.toThrow('network down');
		expect(api.sendPhoto).toHaveBeenCalledTimes(1);
		expect(api.sendMessage).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
	});
});

describe('createTelegramOut (ADR-0097 D3/D4)', () => {
	it('(a) plain path — sendMessage/editMessageText with NO third argument, messageId from message_id', async () => {
		const api = fakeApi();
		const out = createTelegramOut(api, 42);
		await expect(out.sendMessage('hi')).resolves.toEqual({ messageId: 77 });
		await out.editMessage(9, 'hi');
		expect(api.sendMessage).toHaveBeenCalledTimes(1);
		expect(api.sendMessage.mock.calls[0]).toEqual([42, 'hi']);
		expect(api.sendMessage.mock.calls[0]).toHaveLength(2);
		expect(api.editMessageText.mock.calls[0]).toEqual([42, 9, 'hi']);
		expect(api.editMessageText.mock.calls[0]).toHaveLength(3);
	});

	it('(b) a formatted send carries exactly { parse_mode: HTML, link_preview_options: { is_disabled: true } }', async () => {
		const api = fakeApi();
		const out = createTelegramOut(api, 42);
		await out.sendMessage('x', { html: '<b>x</b>' });
		expect(api.sendMessage).toHaveBeenCalledTimes(1);
		expect(api.sendMessage.mock.calls[0]).toEqual([42, '<b>x</b>', OTHER]);
	});

	it('(c) a formatted edit carries the same other object', async () => {
		const api = fakeApi();
		const out = createTelegramOut(api, 42);
		await out.editMessage(9, 'x', { html: '<b>x</b>' });
		expect(api.editMessageText.mock.calls[0]).toEqual([42, 9, '<b>x</b>', OTHER]);
	});

	it('(d) a parse rejection → the same chunk resent plain with NO other, exactly ONE log line, and it resolves', async () => {
		const api = fakeApi();
		let attempts = 0;
		api.sendMessage.mockImplementation(async () => {
			attempts++;
			if (attempts === 1) throw Object.assign(new Error('Bad Request'), { error_code: 400, description: "Bad Request: can't parse entities: Character '*' is reserved" });
			return { message_id: 5 };
		});
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log);
		await expect(out.sendMessage('x', { html: '<b>x</b>' })).resolves.toEqual({ messageId: 5 });
		expect(api.sendMessage).toHaveBeenCalledTimes(2);
		expect(api.sendMessage.mock.calls[1]).toEqual([42, 'x']);
		expect(api.sendMessage.mock.calls[1]).toHaveLength(2);
		expect(log).toHaveBeenCalledTimes(1);
		expect(log.mock.calls[0]).toHaveLength(1);
		expect(log.mock.calls[0]![0]).toMatch(/^\[telegram-bot\] html rejected, sent plain \(Bad Request: can't parse entities/);
	});

	it('(d) a parse rejection on an edit falls back the same way', async () => {
		const api = fakeApi();
		api.editMessageText.mockRejectedValueOnce(Object.assign(new Error('Bad Request'), { error_code: 400, description: 'Bad Request: message text is empty' }));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log);
		await out.editMessage(9, '', { html: '<b></b>' });
		expect(api.editMessageText.mock.calls).toEqual([[42, 9, '<b></b>', OTHER], [42, 9, '']]);
		expect(log).toHaveBeenCalledTimes(1);
		expect(log.mock.calls[0]![0]).toMatch(/html rejected, sent plain \(Bad Request: message text is empty\)$/);
	});

	it('(e) a 429 on a formatted edit → rethrown, exactly one api call, log never called', async () => {
		const api = fakeApi();
		api.editMessageText.mockRejectedValueOnce(Object.assign(new Error('Too Many Requests'), { error_code: 429, parameters: { retry_after: 2 } }));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log);
		await expect(out.editMessage(9, 'x', { html: '<b>x</b>' })).rejects.toMatchObject({ error_code: 429 });
		expect(api.editMessageText).toHaveBeenCalledTimes(1);
		expect(log).not.toHaveBeenCalled();
	});

	it('(f) a plain send that rejects → rethrown, no retry', async () => {
		const api = fakeApi();
		api.sendMessage.mockRejectedValueOnce(new Error('network down'));
		const out = createTelegramOut(api, 42, vi.fn());
		await expect(out.sendMessage('hi')).rejects.toThrow('network down');
		expect(api.sendMessage).toHaveBeenCalledTimes(1);
	});
});

// ADR-0100 D5-R, amendment 2026-12-11 — the topic is the reply's return address.
describe('createTelegramOut — the topic is the return address (ADR-0100 D5-R1/R2/R5)', () => {
	const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
	const TOPIC = { threadId: 46 };
	const THREAD = { message_thread_id: 46 };
	const htmlOther = { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, message_thread_id: 46 };
	const rejected = (description: string) => Object.assign(new Error('Bad Request'), { error_code: 400, description });
	const calls = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls;

	it('AC1 — a plain send with a remembered topic carries message_thread_id; the reader is asked at send time', async () => {
		const api = fakeApi();
		const current = vi.fn(() => TOPIC);
		const out = createTelegramOut(api, 42, vi.fn(), current);
		await expect(out.sendMessage('hi')).resolves.toEqual({ messageId: 77 });
		expect(api.sendMessage.mock.calls).toEqual([[42, 'hi', THREAD]]);
		expect(current).toHaveBeenCalledTimes(1);
	});

	it('AC2 — an HTML send: the attempt AND its plain fallback both carry message_thread_id', async () => {
		const api = fakeApi();
		api.sendMessage.mockRejectedValueOnce(rejected("Bad Request: can't parse entities: Character '*' is reserved"));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log, () => TOPIC);
		await expect(out.sendMessage('x', { html: '<b>x</b>' })).resolves.toEqual({ messageId: 77 });
		expect(calls(api.sendMessage)).toEqual([[42, '<b>x</b>', htmlOther], [42, 'x', THREAD]]);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]![0])).toMatch(/^\[telegram-bot\] html rejected, sent plain \(/);
	});

	it('AC3 — sendPhoto with a remembered topic carries message_thread_id and nothing else', async () => {
		const api = fakeApi();
		const out = createTelegramOut(api, 42, vi.fn(), () => TOPIC);
		await out.sendPhoto(PNG);
		const call = api.sendPhoto.mock.calls[0]!;
		expect(call[0]).toBe(42);
		expect(call[2]).toEqual(THREAD);
		expect(call).toHaveLength(3); // no parse_mode, no caption
	});

	it('AC4 — editMessage never carries message_thread_id, formatted or not; the reader is not asked', async () => {
		const api = fakeApi();
		const current = vi.fn(() => TOPIC);
		const out = createTelegramOut(api, 42, vi.fn(), current);
		await out.editMessage(9, 'x');
		await out.editMessage(9, 'x', { html: '<b>x</b>' });
		expect(calls(api.editMessageText)).toEqual([[42, 9, 'x'], [42, 9, '<b>x</b>', OTHER]]);
		expect(current).not.toHaveBeenCalled();
	});

	it('AC5 — no reader, or a reader returning undefined: every call is byte for byte today\'s (no options at all)', async () => {
		const none = fakeApi();
		const outNone = createTelegramOut(none, 42, vi.fn());
		const empty = fakeApi();
		const outEmpty = createTelegramOut(empty, 42, vi.fn(), () => undefined);
		for (const out of [outNone, outEmpty]) {
			await out.sendMessage('hi');
			await out.sendPhoto(PNG);
			await out.editMessage(9, 'hi');
		}
		expect(calls(none.sendMessage)).toEqual([[42, 'hi']]);
		expect(none.sendMessage.mock.calls[0]).toHaveLength(2);
		expect(none.sendPhoto.mock.calls[0]).toHaveLength(2);
		expect(none.editMessageText.mock.calls[0]).toEqual([42, 9, 'hi']);
		expect(calls(empty.sendMessage)).toEqual([[42, 'hi']]);
		expect(empty.sendPhoto.mock.calls[0]).toHaveLength(2);
		expect(empty.editMessageText.mock.calls[0]).toEqual([42, 9, 'hi']);
		await outNone.sendMessage('x', { html: '<b>x</b>' });
		await outEmpty.sendMessage('x', { html: '<b>x</b>' });
		expect(calls(none.sendMessage)[1]).toEqual([42, '<b>x</b>', OTHER]);
		expect(calls(empty.sendMessage)[1]).toEqual([42, '<b>x</b>', OTHER]);
	});

	it('AC6 — a send with a thread rejected with error_code 400: ONE log line, a second send with no thread, it resolves; exactly two api calls', async () => {
		const api = fakeApi();
		api.sendMessage.mockRejectedValueOnce(rejected('Bad Request: message thread not found'));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log, () => TOPIC);
		await expect(out.sendMessage('hi')).resolves.toEqual({ messageId: 77 });
		expect(calls(api.sendMessage)).toEqual([[42, 'hi', THREAD], [42, 'hi']]);
		expect(api.sendMessage.mock.calls[1]).toHaveLength(2);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]![0])).toBe('[telegram-bot] topic rejected, sent without one (Bad Request: message thread not found)');
	});

	it('AC6b — the dead topic is reported to onDeadTopic exactly once, and only when a thread was sent', async () => {
		const api = fakeApi();
		api.sendMessage.mockRejectedValueOnce(rejected('Bad Request: message thread not found'));
		api.sendPhoto.mockRejectedValueOnce(rejected('Bad Request: message thread not found'));
		const onDeadTopic = vi.fn();
		let topic: { threadId: number } | undefined = TOPIC;
		const out = createTelegramOut(api, 42, vi.fn(), () => topic, onDeadTopic);
		await out.sendMessage('hi');
		await out.sendPhoto(PNG);
		expect(onDeadTopic).toHaveBeenCalledTimes(2);
		topic = undefined;
		api.sendMessage.mockRejectedValueOnce(rejected('Bad Request: chat not found')); // no thread sent → not this rule
		await expect(out.sendMessage('hi')).rejects.toMatchObject({ error_code: 400 });
		expect(onDeadTopic).toHaveBeenCalledTimes(2);
	});

	it('AC7 — a send with a thread rejected with a 429 propagates: one api call, no second send, no log line from this rule', async () => {
		const api = fakeApi();
		api.sendMessage.mockRejectedValueOnce(Object.assign(new Error('Too Many Requests'), { error_code: 429, parameters: { retry_after: 2 } }));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log, () => TOPIC);
		await expect(out.sendMessage('hi')).rejects.toMatchObject({ error_code: 429 });
		expect(api.sendMessage).toHaveBeenCalledTimes(1);
		expect(log).not.toHaveBeenCalled();
	});

	it('AC7b — a 429 on a photo with a thread propagates the same way', async () => {
		const api = fakeApi();
		api.sendPhoto.mockRejectedValueOnce(Object.assign(new Error('Too Many Requests'), { error_code: 429 }));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log, () => TOPIC);
		await expect(out.sendPhoto(PNG)).rejects.toMatchObject({ error_code: 429 });
		expect(api.sendPhoto).toHaveBeenCalledTimes(1);
		expect(log).not.toHaveBeenCalled();
	});

	it('AC8 — a send with a thread rejected 400 twice: the second error propagates, no loop, one log line', async () => {
		const api = fakeApi();
		api.sendMessage.mockRejectedValueOnce(rejected('Bad Request: message thread not found'));
		api.sendMessage.mockRejectedValueOnce(rejected('Bad Request: chat not found'));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log, () => TOPIC);
		await expect(out.sendMessage('hi')).rejects.toMatchObject({ error_code: 400, description: 'Bad Request: chat not found' });
		expect(api.sendMessage).toHaveBeenCalledTimes(2);
		expect(log).toHaveBeenCalledTimes(1);
	});

	it('a formatted send whose topic is dead (a 400 that is not a parse fault) is resent as the SAME html with no thread', async () => {
		const api = fakeApi();
		api.sendMessage.mockRejectedValueOnce(rejected('Bad Request: message thread not found'));
		const log = vi.fn();
		const out = createTelegramOut(api, 42, log, () => TOPIC);
		await expect(out.sendMessage('x', { html: '<b>x</b>' })).resolves.toEqual({ messageId: 77 });
		expect(calls(api.sendMessage)).toEqual([[42, '<b>x</b>', htmlOther], [42, '<b>x</b>', OTHER]]);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]![0])).toMatch(/^\[telegram-bot\] topic rejected/);
	});

	it('D5-R2 — the topic is read at every send: a reader that changes its answer moves the next send', async () => {
		const api = fakeApi();
		let threadId = 46;
		const out = createTelegramOut(api, 42, vi.fn(), () => ({ threadId }));
		await out.sendMessage('one');
		threadId = 90;
		await out.sendMessage('two');
		expect(calls(api.sendMessage)).toEqual([[42, 'one', { message_thread_id: 46 }], [42, 'two', { message_thread_id: 90 }]]);
	});
});
