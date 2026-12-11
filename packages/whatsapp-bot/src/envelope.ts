/**
 * envelope — the reader: the one place that knows the boxes a WhatsApp message can arrive in (ADR-0114 D1).
 *
 * `text` is what it always was: the text box's own words (`conversation` or `extendedTextMessage.text`). A caption is
 * never the text — it reaches the prompt once, through the media path, and is never classified (D1).
 * `mentions` is the list of addressed contacts (`contextInfo.mentionedJid`), read from EVERY box that carries one,
 * because a chip under a photo lives in the photo's own box (RCA 2026-12-11, The Chip the Router Never Read).
 *
 * Pure (ADR-0113 D9, kept): this module imports nothing — neither the socket library nor a Node built-in nor
 * index.ts — logs nothing and sends nothing. Never throws: whatever can be read is read, and the rest is absent.
 */

/** The boxes that can carry a list, in the fixed order the reader visits them: text, image, document, audio, video (ADR-0114 D1). */
export const ENVELOPE_KEYS = ['extendedTextMessage', 'imageMessage', 'documentMessage', 'audioMessage', 'videoMessage'] as const;

export interface Envelope {
	/** The text box's words — `conversation` or `extendedTextMessage.text`; never a caption. */
	text: string;
	/** The addressed contacts from every box, first occurrence kept, in the order of `ENVELOPE_KEYS`. */
	mentions: string[];
}

const asRecord = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * Open one message content (ADR-0114 D1). The text comes from the text box only. The list is the union over
 * `ENVELOPE_KEYS` of `contextInfo.mentionedJid`: string entries only, a duplicate named once, in that fixed order.
 * A `null`, a non-object, a missing or non-array list or non-string entries give what can be read and nothing else.
 */
export function readEnvelope(content: unknown): Envelope {
	const box = asRecord(content);
	const textBox = asRecord(box['extendedTextMessage']);
	const conversation = box['conversation'];
	const extended = textBox['text'];
	const text = typeof conversation === 'string' ? conversation : typeof extended === 'string' ? extended : '';
	const mentions: string[] = [];
	for (const key of ENVELOPE_KEYS) {
		const list = asRecord(asRecord(box[key])['contextInfo'])['mentionedJid'];
		if (!Array.isArray(list)) continue;
		for (const entry of list) {
			if (typeof entry === 'string' && !mentions.includes(entry)) mentions.push(entry);
		}
	}
	return { text, mentions };
}
