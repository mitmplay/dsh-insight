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
 *
 * The topic is the reply's return address (ADR-0100 D5-R, amendment 2026-12-11):
 *   D5-R1 — sends and photos name the chat's topic; an edit never does (that call has no such field).
 *   D5-R2 — the topic is ASKED FOR at every send through the `current` reader, never fixed here.
 *   D5-R5 — a send that named a topic and was rejected (400) is sent once more with no topic,
 *           after ONE log line. Any other error, and a second rejection, propagates as before.
 *
 * It imports the `TelegramOut` TYPE from reply-stream; reply-stream never imports it.
 */
import { InputFile } from 'grammy';
import type { TopicRef } from './topic.ts';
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

/** D5-R5 — Telegram refused a send that named a topic (grammY's error carries `error_code`). */
function isRejectedSend(err: unknown): boolean {
	return err !== null && typeof err === 'object' && (err as { error_code?: unknown }).error_code === 400;
}

/**
 * `current` (D5-R2): the chat's remembered topic, read at each send. Absent, or returning
 * undefined → every call is exactly what it was, with no options object at all.
 * `onDeadTopic` (D5-R5): told once when a send that named a topic was rejected, so the
 * memory drops the note and the chat's later sends go to General without a failed attempt.
 */
export function createTelegramOut(
	api: TelegramOutApi,
	chatId: number,
	log: (line: string) => void = console.error,
	current?: () => TopicRef | undefined,
	onDeadTopic?: () => void
): TelegramOutFormatted {
	const option = (topic: TopicRef | undefined): Record<string, unknown> =>
		topic === undefined ? {} : { message_thread_id: topic.threadId };
	const send = (text: string, html: string | undefined, topic: TopicRef | undefined): Promise<unknown> =>
		html === undefined
			? api.sendMessage(chatId, text, ...(topic === undefined ? [] : [option(topic)]))
			: api.sendMessage(chatId, html, { ...HTML_OPTIONS, ...option(topic) });
	const sendPicture = (bytes: Uint8Array, topic: TopicRef | undefined): Promise<unknown> =>
		api.sendPhoto(chatId, new InputFile(bytes), ...(topic === undefined ? [] : [option(topic)]));

	/** D5-R1/R2/R5 — run with the chat's topic; when Telegram refuses that, run once with a chat id only. */
	async function withTopic(run: (topic: TopicRef | undefined) => Promise<unknown>): Promise<unknown> {
		const topic = current === undefined ? undefined : current();
		if (topic === undefined) return run(undefined);
		try {
			return await run(topic);
		} catch (err) {
			if (!isRejectedSend(err)) throw err;
			log(`[telegram-bot] topic rejected, sent without one (${describeError(err)})`);
			onDeadTopic?.();
			return run(undefined);
		}
	}

	return {
		async sendMessage(text: string, formatted?: TelegramFormatted): Promise<{ messageId: number }> {
			const m = (await withTopic((topic) =>
				formatted
					? withPlainFallback(() => send(text, formatted.html, topic), () => send(text, undefined, topic), log)
					: send(text, undefined, topic)
			)) as { message_id: number };
			return { messageId: m.message_id };
		},
		async editMessage(messageId: number, text: string, formatted?: TelegramFormatted): Promise<void> {
			if (!formatted) {
				await api.editMessageText(chatId, messageId, text); // D5-R1 — an edit never names a topic
				return;
			}
			await withPlainFallback(
				() => api.editMessageText(chatId, messageId, formatted.html, { ...HTML_OPTIONS }),
				() => api.editMessageText(chatId, messageId, text),
				log
			);
		},
		async sendPhoto(photo: Uint8Array): Promise<{ messageId: number }> {
			const m = (await withTopic((topic) => sendPicture(photo, topic))) as { message_id: number };
			return { messageId: m.message_id };
		}
	};
}
