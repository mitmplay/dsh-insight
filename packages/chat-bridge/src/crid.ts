/**
 * crid — the CRID base (ADR-0154 D1–D3; the rule itself is ADR-0115): a prompt that came from a bot says so,
 * with an id that is unique where it is read — the id of the message that caused it. One line, the first of the
 * prompt: `[crid:<id>] via <channel> · <bot> · <group | private>`. Both doors build it here (D1): WhatsApp passes
 * its message id, Telegram passes `<chatId>/<messageId>` (D3). A prompt typed in the Web GUI is never built here,
 * so it carries none.
 *
 * Pure (the rule of this package's small modules): this file imports nothing — neither a Node built-in nor the chat
 * map (the direction is the other way: the map module re-exports `cleanCrid` from here, D1) — logs nothing and
 * sends nothing. Never throws.
 */

/** The door the message came through (ADR-0154 D3). */
export type CridChannel = 'WhatsApp' | 'Telegram';

/** Whether the message came from a group chat or a private one. */
export type CridScope = 'group' | 'private';

/** The four facts the line is built from: `id` is the message's own id as the door reads it (D2, D3); `botName` is the bot the router serves (D4). */
export interface CridFacts {
	/** The message's own id: a string, null, or absent. Cleaned to letters and digits on the WhatsApp door; a Telegram id is formatted, never cleaned (D3). */
	id: string | null | undefined;
	channel: CridChannel;
	botName: string | undefined;
	scope: CridScope;
}

/**
 * The ONE cleaner (ADR-0154 D1): ASCII letters and digits kept, every other code point dropped; empty, missing or
 * nothing-usable → null. The chat map's `crid` audit key (ADR-0123 D1) and the tag below both go through it.
 */
export function cleanCrid(id: string | null | undefined): string | null {
	if (typeof id !== 'string' || id.length === 0) return null;
	let out = '';
	for (const ch of id) {
		const c = ch.codePointAt(0) ?? 0;
		const kept = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
		if (kept) out += ch;
	}
	return out.length > 0 ? out : null;
}

/**
 * `[crid:<id>]` (ADR-0115 D1, D2) — brackets and a colon, never an `@` (the chip shape) and never a `#`. The id is
 * the message's own, cleaned to letters and digits; nothing is generated. `''` when nothing usable is left.
 */
export function cridTag(id: string | null | undefined): string {
	const clean = cleanCrid(id) ?? '';
	return clean.length > 0 ? `[crid:${clean}]` : '';
}

/** A Telegram id as `telegramCridId` formats it: an optional `-`, digits, a `/`, digits — and nothing else. */
const TELEGRAM_CRID_RE = /^-?\d+\/\d+$/;

/**
 * The tag for the door — the `[crid:<id>]` a prompt's line and the bot's per-update log line both carry, built from the
 * same facts so the two strings are equal (ADR-0154 D3, D6; the live gate of 2026-12-29 read two different tags
 * because the log line went through `cridTag`). WhatsApp ids are cleaned through `cridTag`; a Telegram id is the two
 * numbers on the update and is NEVER cleaned (the `-` and the `/` must survive), only checked to be exactly that.
 * `''` otherwise. A log line for a Telegram update MUST use this, never `cridTag`.
 */
export function cridTagFor(facts: Pick<CridFacts, 'id' | 'channel'>): string {
	if (facts.channel !== 'Telegram') return cridTag(facts.id);
	const id = facts.id;
	return typeof id === 'string' && TELEGRAM_CRID_RE.test(id) ? `[crid:${id}]` : '';
}

/**
 * The first line of a bot prompt (ADR-0115 D1–D4; ADR-0154 D2–D3). `''` when the bot has no name or the id has no
 * usable tag: a bot that does not know its own name does not sign (D4), and then the prompt is sent exactly as before.
 */
export function cridLine(facts: CridFacts): string {
	const tag = cridTagFor(facts);
	const name = facts.botName?.trim() ?? '';
	if (tag.length === 0 || name.length === 0) return '';
	return `${tag} via ${facts.channel} · ${name} · ${facts.scope}`;
}

/** The line, one blank line, then the text exactly as it was (ADR-0115 D1, BC-10). With no line, the text untouched. */
export function withCridLine(text: string, line: string): string {
	return line.length > 0 ? `${line}\n\n${text}` : text;
}

/**
 * The Telegram id (ADR-0154 D3): `<chatId>/<messageId>` from the two numbers on the update — nothing generated,
 * nothing hashed, and NOT passed through `cleanCrid` (the `-` of a group id and the `/` must survive). A Telegram
 * message id is a per-chat counter, so the chat id is what makes it unique. `undefined` when the update carries no
 * message id — and then the prompt carries no line.
 */
export function telegramCridId(chatId: number, messageId: number | undefined): string | undefined {
	return messageId === undefined ? undefined : `${chatId}/${messageId}`;
}
