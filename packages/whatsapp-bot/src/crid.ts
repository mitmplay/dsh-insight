/**
 * crid — the correlation line of ADR-0115: a prompt that came from a bot says so, with the id of the message that
 * caused it. One line, the first of the prompt: `[crid:<id>] via WhatsApp · <bot> · <group | private>`. A prompt typed
 * in the Web GUI is never built here, so it carries none.
 *
 * Pure (the rule of this package's small modules): this file imports nothing — neither the socket library nor a Node
 * built-in nor index.ts — logs nothing and sends nothing. Never throws.
 */

/** The three facts the line is built from. `id` is the message's own id (D2); `botName` is the bot the router serves (D4). */
export interface CridFacts {
	/** The message's own id, as the message key types it: a string, or null, or absent. */
	id: string | null | undefined;
	botName: string | undefined;
	group: boolean;
}

/* The id with every character outside letters and digits dropped, by code point — WhatsApp ids are alphanumeric, and a
 * stray character must not reach a prompt or a log line. */
function cleanId(id: string): string {
	let out = '';
	for (const ch of id) {
		const c = ch.codePointAt(0) ?? 0;
		const kept = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
		if (kept) out += ch;
	}
	return out;
}

/**
 * `[crid:<id>]` (ADR-0115 D1, D2) — brackets and a colon, never an `@` (the chip shape) and never a `#`. The id is the
 * message's own, cleaned to letters and digits; nothing is generated. `''` when nothing usable is left.
 */
export function cridTag(id: string | null | undefined): string {
	const clean = cleanId(id ?? '');
	return clean.length > 0 ? `[crid:${clean}]` : '';
}

/**
 * The first line of a bot prompt (ADR-0115 D1–D4). `''` when the bot has no name or the key has no usable id: a bot that
 * does not know its own name does not sign (D4), and then the prompt is sent exactly as before.
 */
export function cridLine(facts: CridFacts): string {
	const tag = cridTag(facts.id);
	const name = facts.botName?.trim() ?? '';
	if (tag.length === 0 || name.length === 0) return '';
	return `${tag} via WhatsApp · ${name} · ${facts.group ? 'group' : 'private'}`;
}

/** The line, one blank line, then the text exactly as it was (ADR-0115 D1, BC-10). With no line, the text untouched. */
export function withCridLine(text: string, line: string): string {
	return line.length > 0 ? `${line}\n\n${text}` : text;
}
