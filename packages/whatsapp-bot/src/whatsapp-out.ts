/*
 * whatsapp-out — the WhatsApp I/O seam (ADR-0098 D4/D6 as amended by R2). `createWhatsAppOut`
 * binds a Baileys socket to one chat and returns the bot's `WhatsAppOut`. A formatted chunk goes
 * out as `{ text, contextInfo? }` — text only: Baileys 7 has no formatting-range payload (R2),
 * the markers ARE the formatting. When a send rejects (a formatting fault, or anything else),
 * the SAME chunk is resent as plain text — markers stripped, escapes removed — and ONE line is
 * logged: a formatting fault never fails a turn (D6). `sendPlain` is the command path.
 *
 * This is the ONLY module in src/ that calls sendMessage (pinned by tests/whatsapp-out.test.ts).
 * It imports the `WhatsAppChunk` TYPE and the plain-text renderer from markdown-whatsapp,
 * which never imports it.
 */
import type { WAMessageKey } from 'baileys';

import { whatsappToPlainText, type WhatsAppChunk } from './markdown-whatsapp.ts';

export interface WhatsAppSock {
	sendMessage(jid: string, content: Record<string, unknown>): Promise<unknown>;
}

/** What a reply quotes: the operator's message key, plus its content when the router has it. */
export interface Quote {
	key: WAMessageKey;
	message?: Record<string, unknown>;
}

export interface SendOptions {
	quote?: Quote;
}

export interface WhatsAppOut {
	/** A rendered chunk; on any send reject → the plain form, once, with one warn line. */
	send(chunk: WhatsAppChunk, options?: SendOptions): Promise<void>;
	/** Plain text exactly as given (command replies) — no fallback. */
	sendPlain(text: string, options?: SendOptions): Promise<void>;
}

export const LOG_PREFIX = '[whatsapp-bot]';

/** `{ stanzaId, participant, quotedMessage }` with only the defined fields — never an undefined key (exactOptionalPropertyTypes). */
export function contextInfoFor(quote: Quote | undefined): Record<string, unknown> | undefined {
	if (!quote || !quote.key.id) return undefined;
	const participant = quote.key.participant ?? quote.key.remoteJid ?? undefined;
	return {
		stanzaId: quote.key.id,
		...(participant ? { participant } : {}),
		quotedMessage: quote.message ?? {}
	};
}

function describe(err: unknown): string {
	if (err !== null && typeof err === 'object') {
		const e = err as { message?: unknown; data?: number; output?: { statusCode?: number } };
		if (typeof e.message === 'string' && e.message.length > 0) return e.message;
		const code = e.data ?? e.output?.statusCode;
		if (typeof code === 'number') return String(code);
	}
	return String(err);
}

export function createWhatsAppOut(sock: WhatsAppSock, jid: string, log: (line: string) => void = console.error): WhatsAppOut {
	const out: WhatsAppOut = {
		async sendPlain(text, options) {
			const contextInfo = contextInfoFor(options?.quote);
			await sock.sendMessage(jid, { text, ...(contextInfo ? { contextInfo } : {}) });
		},
		async send(chunk, options) {
			try {
				await out.sendPlain(chunk.text, options);
			} catch (err) {
				log(`${LOG_PREFIX} markers rejected, sent plain (${describe(err)})`);
				await out.sendPlain(whatsappToPlainText(chunk.text), options);
			}
		}
	};
	return out;
}
