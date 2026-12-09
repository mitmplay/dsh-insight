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
