/**
 * reply-stream — one Telegram message, edited while the agent runs (ADR-0090 D6);
 * the text it shows is Telegram HTML rendered from the agent's Markdown, cut on
 * block boundaries (ADR-0097 D2/D4).
 * Turn loop: GET turn (the server's long-poll decides 'turn ended'), then
 * GET events since lastSeq and take the LATEST assistant text — never
 * reasoning. Edits are throttled to one per second per message; a 429 waits
 * retry_after and retries once; a final reply over 4 096 chars splits into
 * follow-up messages. No HTTP of its own — everything goes through dsi-client.
 */
import type { DsiClient } from './dsi-client.ts';
import { renderTelegramChunks, TELEGRAM_CHUNK_VISIBLE_LIMIT } from './markdown-telegram.ts';

/** Telegram's edit budget: ~1 edit/s per message. */
export const EDIT_THROTTLE_MS = 1_000;
/** Telegram's hard message limit. */
export const TELEGRAM_MESSAGE_LIMIT = 4_096;
export const PLACEHOLDER = '…';
export const NO_REPLY = '(no reply text)';

/** The formatted payload of a reply send or edit: the Telegram HTML of the same words (ADR-0097 D1). */
export interface TelegramFormatted {
	html: string;
}

export interface TelegramOut {
	/** Without `formatted` the text goes out plain (command replies); with it, as HTML. */
	sendMessage(text: string, formatted?: TelegramFormatted): Promise<{ messageId: number }>;
	/** Rejects with a grammY-shaped error ({error_code, parameters:{retry_after}}) on 429. */
	editMessage(messageId: number, text: string, formatted?: TelegramFormatted): Promise<void>;
}

export interface StreamReplyOptions {
	client: Pick<DsiClient, 'turn' | 'events'>;
	sessionId: string;
	out: TelegramOut;
	/** Clock + timer seams for tests. */
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	throttleMs?: number;
	/** Visible characters per chunk (ADR-0097 D2). */
	limit?: number;
}

export interface StreamReplyResult {
	messageId: number;
	/** The final html as delivered: first chunk in the edited message, the rest as follow-ups; `[NO_REPLY]` when nothing. */
	chunks: string[];
}

/** Split on the limit, preferring the last newline before the cut. */
export function splitMessage(text: string, limit = TELEGRAM_MESSAGE_LIMIT): string[] {
	if (text.length <= limit) return [text];
	const chunks: string[] = [];
	let rest = text;
	while (rest.length > limit) {
		const window = rest.slice(0, limit);
		const nl = window.lastIndexOf('\n');
		const cut = nl > limit / 2 ? nl + 1 : limit;
		chunks.push(rest.slice(0, cut));
		rest = rest.slice(cut);
	}
	if (rest.length > 0) chunks.push(rest);
	return chunks;
}

/** The latest assistant-message text — reasoning is a sibling field and is never read. */
export function latestAssistantText(entries: ReadonlyArray<Record<string, unknown>>): string {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (e && e['kind'] === 'assistant-message') {
			const text = e['text'];
			return typeof text === 'string' ? text : '';
		}
	}
	return '';
}

/** grammY's GrammyError carries error_code; tolerate a few common spellings. */
export function telegramErrorCode(err: unknown): number | undefined {
	if (err === null || typeof err !== 'object') return undefined;
	const e = err as Record<string, unknown>;
	for (const key of ['error_code', 'errorCode', 'status', 'code']) {
		const v = e[key];
		if (typeof v === 'number') return v;
	}
	return undefined;
}

export function telegramRetryAfterMs(err: unknown): number {
	if (err !== null && typeof err === 'object') {
		const params = (err as { parameters?: { retry_after?: unknown } }).parameters;
		const ra = params?.retry_after;
		if (typeof ra === 'number' && ra >= 0) return ra * 1_000;
	}
	return EDIT_THROTTLE_MS;
}

export async function streamReply(opts: StreamReplyOptions): Promise<StreamReplyResult> {
	const now = opts.now ?? (() => Date.now());
	const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
	const throttleMs = opts.throttleMs ?? EDIT_THROTTLE_MS;
	const limit = opts.limit ?? TELEGRAM_CHUNK_VISIBLE_LIMIT;
	const { client, sessionId, out } = opts;

	let lastEditAt = Number.NEGATIVE_INFINITY;
	let shown = '';
	let shownHtml = '';
	let retried429 = false;

	async function edit(messageId: number, text: string, formatted?: TelegramFormatted): Promise<void> {
		try {
			await out.editMessage(messageId, text, formatted);
			lastEditAt = now();
			shown = text;
			shownHtml = formatted?.html ?? text;
			retried429 = false;
		} catch (err) {
			if (telegramErrorCode(err) === 429 && !retried429) {
				retried429 = true;
				await sleep(telegramRetryAfterMs(err));
				await edit(messageId, text, formatted); // exactly one retry
				return;
			}
			throw err;
		}
	}

	const { messageId } = await out.sendMessage(PLACEHOLDER);

	let since = -1;
	let finalText = '';
	for (;;) {
		const { running } = await client.turn(sessionId);
		const poll = await client.events(sessionId, since);
		since = poll.lastSeq;
		const durable = latestAssistantText(poll.entries);
		const live = poll.liveStream?.text ?? '';
		finalText = durable.length > 0 ? durable : live;
		if (!running) break;
		// The preview is the first chunk only — an edit cannot exceed one message.
		const preview = finalText.length > 0 ? renderTelegramChunks(finalText, limit)[0] : undefined;
		if (preview && preview.html !== shownHtml && now() - lastEditAt >= throttleMs) {
			await edit(messageId, preview.text, { html: preview.html });
		}
	}

	// The final text, chunk on Markdown block boundaries (ADR-0097 D2); nothing → the plain NO_REPLY line.
	const chunks = finalText.length > 0 ? renderTelegramChunks(finalText, limit) : [];
	// The final edit obeys the same budget: wait out the remainder of the throttle window.
	async function finalEdit(messageId: number, text: string, formatted?: TelegramFormatted): Promise<void> {
		const remaining = throttleMs - (now() - lastEditAt);
		if (lastEditAt !== Number.NEGATIVE_INFINITY && remaining > 0) await sleep(remaining);
		await edit(messageId, text, formatted);
	}
	if (chunks.length <= 1) {
		const chunk = chunks[0];
		if (!chunk) await finalEdit(messageId, NO_REPLY);
		else if (chunk.html !== shownHtml) await finalEdit(messageId, chunk.text, { html: chunk.html });
	} else {
		const [first, ...rest] = chunks as [typeof chunks[number], ...typeof chunks];
		if (first.html !== shownHtml) await finalEdit(messageId, first.text, { html: first.html });
		for (const chunk of rest) await out.sendMessage(chunk.text, { html: chunk.html });
	}
	return { messageId, chunks: chunks.length > 0 ? chunks.map((c) => c.html) : [NO_REPLY] };
}
