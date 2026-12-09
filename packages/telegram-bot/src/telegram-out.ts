/*
 * telegram-out — the Telegram I/O seam (ADR-0097 D3/D4). `createTelegramOut` binds
 * grammY's api to one chat and returns the bot's `TelegramOut`. Without a
 * `formatted` payload every call is exactly what it was: plain text, no options.
 * With one, the html goes out as `parse_mode: 'HTML'` with link previews off (D4),
 * and a Telegram parse rejection resends the SAME chunk as plain text and logs ONE
 * line (D3) — a formatting fault never fails a turn. Any other error (429, network)
 * propagates unchanged: the 429 one-retry rule lives in reply-stream.
 *
 * This is the ONLY module in src/ that names `parse_mode` or a media call
 * (tests/boot.test.ts gate): `sendPhoto` (ADR-0103 D8) sends PNG bytes with NO
 * parse_mode and NO caption, and has no plain twin — any error propagates.
 * It imports the `TelegramOut` TYPE from reply-stream; reply-stream never imports it.
 */
import { InputFile } from 'grammy';
import type { TelegramOut } from './reply-stream.ts';
import { isTelegramParseError } from './markdown-telegram.ts';

export interface TelegramOutApi {
	sendMessage(chatId: number, text: string, other?: Record<string, unknown>): Promise<{ message_id: number }>;
	editMessageText(chatId: number, messageId: number, text: string, other?: Record<string, unknown>): Promise<unknown>;
	sendPhoto(chatId: number, photo: InputFile, other?: Record<string, unknown>): Promise<{ message_id: number }>;
}

/** The optional payload reply-stream attaches to a reply send or edit. */
export interface TelegramFormatted {
	html: string;
}

/** `TelegramOut` plus the formatted overloads (Wave 1 shape; reply-stream's interface gains them in 2.1). */
export type TelegramOutFormatted = TelegramOut & {
	sendMessage(text: string, formatted?: TelegramFormatted): Promise<{ messageId: number }>;
	editMessage(messageId: number, text: string, formatted?: TelegramFormatted): Promise<void>;
};

const HTML_OPTIONS = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } } as const;

/** One line for a log: Telegram's own description when it has one, else the message. */
export function describeError(err: unknown): string {
	if (err !== null && typeof err === 'object') {
		const e = err as { description?: unknown; message?: unknown };
		if (typeof e.description === 'string' && e.description.length > 0) return e.description;
		if (typeof e.message === 'string' && e.message.length > 0) return e.message;
	}
	return String(err);
}

/** Run `html`; on a parse rejection log one line and run the plain fallback once. */
async function withPlainFallback(
	html: () => Promise<unknown>,
	plain: () => Promise<unknown>,
	log: (line: string) => void
): Promise<unknown> {
	try {
		return await html();
	} catch (err) {
		if (!isTelegramParseError(err)) throw err;
		log(`[telegram-bot] html rejected, sent plain (${describeError(err)})`);
		return plain();
	}
}

export function createTelegramOut(
	api: TelegramOutApi,
	chatId: number,
	log: (line: string) => void = console.error
): TelegramOutFormatted {
	return {
		async sendMessage(text: string, formatted?: TelegramFormatted): Promise<{ messageId: number }> {
			if (!formatted) {
				const m = await api.sendMessage(chatId, text);
				return { messageId: m.message_id };
			}
			const m = (await withPlainFallback(
				() => api.sendMessage(chatId, formatted.html, { ...HTML_OPTIONS }),
				() => api.sendMessage(chatId, text),
				log
			)) as { message_id: number };
			return { messageId: m.message_id };
		},
		async editMessage(messageId: number, text: string, formatted?: TelegramFormatted): Promise<void> {
			if (!formatted) {
				await api.editMessageText(chatId, messageId, text);
				return;
			}
			await withPlainFallback(
				() => api.editMessageText(chatId, messageId, formatted.html, { ...HTML_OPTIONS }),
				() => api.editMessageText(chatId, messageId, text),
				log
			);
		},
		async sendPhoto(photo: Uint8Array): Promise<{ messageId: number }> {
			const m = await api.sendPhoto(chatId, new InputFile(photo));
			return { messageId: m.message_id };
		}
	};
}
