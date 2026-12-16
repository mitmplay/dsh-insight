/**
 * reply-stream — one Telegram message, edited while the agent runs (ADR-0090 D6);
 * the text it shows is Telegram HTML rendered from the agent's Markdown, cut on
 * block boundaries (ADR-0097 D2/D4).
 * The turn loop itself is chat-bridge's runTurn (ADR-0098 D1); this module is the
 * Telegram STRATEGY around it: placeholder → throttled edits (one per second per
 * message; a 429 waits retry_after and retries once) → final chunks (a final reply
 * over the visible limit splits into follow-up messages). No HTTP of its own —
 * everything goes through dsi-client.
 */
import { ARM_TIMEOUT_MS, latestAssistantText, NO_REPLY, runTurn } from '@deepseek-insight/chat-bridge/turn-loop.ts';
import type { DsiClient } from '@deepseek-insight/chat-bridge/dsi-client.ts';

import { mermaidSources } from '@deepseek-insight/chat-bridge/mermaid-sources.ts';

import { renderTelegramChunks, TELEGRAM_CHUNK_VISIBLE_LIMIT } from './markdown-telegram.ts';

/** Telegram's edit budget: ~1 edit/s per message. */
export const EDIT_THROTTLE_MS = 1_000;
/** Telegram's hard message limit. */
export const TELEGRAM_MESSAGE_LIMIT = 4_096;
export const PLACEHOLDER = '…';
export { NO_REPLY, latestAssistantText };

/** The formatted payload of a reply send or edit: the Telegram HTML of the same words (ADR-0097 D1). */
export interface TelegramFormatted {
	html: string;
}

export interface TelegramOut {
	/** Without `formatted` the text goes out plain (command replies); with it, as HTML. */
	sendMessage(text: string, formatted?: TelegramFormatted): Promise<{ messageId: number }>;
	/** Rejects with a grammY-shaped error ({error_code, parameters:{retry_after}}) on 429. */
	editMessage(messageId: number, text: string, formatted?: TelegramFormatted): Promise<void>;
	/**
	 * A picture for this chat (ADR-0103 D8). The seam (`telegram-out.ts`) owns the
	 * media call; reply-stream itself never sends one.
	 */
	sendPhoto(photo: Uint8Array): Promise<{ messageId: number }>;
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
	/**
	 * ADR-0106 D1: the ledger's `lastSeq` read BEFORE the prompt, so the loop reads only this turn's
	 * delta. Absent → runTurn reads its baseline at entry (the weaker fallback).
	 */
	since?: number;
	/** One line when the turn never started (ADR-0106 D2); defaults to console.log. */
	log?: (line: string) => void;
	/**
	 * Platform-neutral hook (ADR-0103 D5), awaited ONCE with the final text right
	 * before the final chunks are built — never during the throttled edits. The
	 * platform renders the reply's diagrams here and says whether the text may
	 * point at pictures it will send after this call resolves. A function, not an
	 * import: this file stays free of any platform's renderer.
	 */
	beforeFinal?: (finalText: string) => Promise<{ picturePointers: boolean }>;
}

export interface StreamReplyResult {
	messageId: number;
	/** The final html as delivered: first chunk in the edited message, the rest as follow-ups; `[NO_REPLY]` when nothing. */
	chunks: string[];
	/** Mermaid sources in the final text, document order, deduplicated — the platform decides what to do with them. */
	diagrams: string[];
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

	let messageId = -1;
	let result: StreamReplyResult | undefined;
	// The final text, chunk on Markdown block boundaries (ADR-0097 D2); nothing → the plain NO_REPLY line.
	// The final edit obeys the same budget: wait out the remainder of the throttle window.
	async function finalEdit(text: string, formatted?: TelegramFormatted): Promise<void> {
		const remaining = throttleMs - (now() - lastEditAt);
		if (lastEditAt !== Number.NEGATIVE_INFINITY && remaining > 0) await sleep(remaining);
		await edit(messageId, text, formatted);
	}

	const turn = await runTurn({
		client,
		sessionId,
		...(opts.since === undefined ? {} : { since: opts.since }),
		now,
		sleep,
		strategy: {
			onStart: async () => {
				messageId = (await out.sendMessage(PLACEHOLDER)).messageId;
			},
			onText: async (finalText) => {
				// The preview is the first chunk only — an edit cannot exceed one message.
				const preview = finalText.length > 0 ? renderTelegramChunks(finalText, limit)[0] : undefined;
				if (preview && preview.html !== shownHtml && now() - lastEditAt >= throttleMs) {
					await edit(messageId, preview.text, { html: preview.html });
				}
			},
			onFinal: async (finalText) => {
				const picturePointers =
					finalText.length > 0 && opts.beforeFinal ? (await opts.beforeFinal(finalText)).picturePointers : false;
				const chunks = finalText.length > 0 ? renderTelegramChunks(finalText, limit, { picturePointers }) : [];
				if (chunks.length <= 1) {
					const chunk = chunks[0];
					if (!chunk) await finalEdit(NO_REPLY);
					else if (chunk.html !== shownHtml) await finalEdit(chunk.text, { html: chunk.html });
				} else {
					const [first, ...rest] = chunks as [typeof chunks[number], ...typeof chunks];
					if (first.html !== shownHtml) await finalEdit(first.text, { html: first.html });
					for (const chunk of rest) await out.sendMessage(chunk.text, { html: chunk.html });
				}
				result = {
				messageId,
				chunks: chunks.length > 0 ? chunks.map((c) => c.html) : [NO_REPLY],
				diagrams: finalText.length > 0 ? mermaidSources(finalText) : []
			};
			}
		}
	});
	if (turn.outcome === 'never-started') {
		// ADR-0106 D2: the turn never began — said plainly. The placeholder above already shows NO_REPLY
		// (the ADR's known give-up: this door's onFinal('') edits it).
		(opts.log ?? console.log)(`[telegram-bot] the agent did not start within ${ARM_TIMEOUT_MS / 1000} s — the phone shows ${NO_REPLY} from ${sessionId}`);
	}
	if (!result) throw new Error('runTurn ended without a final text');
	return result;
}
