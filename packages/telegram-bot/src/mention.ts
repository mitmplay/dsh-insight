/*
 * mention — @mention routing in a shared Telegram group (ADR-0100 D5).
 *
 * The three group rules the operator stated (2026-12-06):
 *   - a message with no leading @name is for EVERY bot — each answers;
 *   - `@me …` is for me alone — the rest of the line is the prompt;
 *   - any other leading @name (another bot, a human, unknown) is for nobody here.
 */

/** Another declared bot on this floor, as Telegram knows it. */
export interface Peer {
	name: string;
	username: string;
	/** The bot's Telegram user id (getMe). */
	id?: number;
}

export type GroupRoute = { kind: 'mine'; prompt: string } | { kind: 'other' } | { kind: 'plain' };

/** A Telegram username: letters, digits, underscores; case-insensitive. */
const USERNAME = /^@([A-Za-z0-9_]{1,64})/;

/** What a group message means for THIS bot. Only a LEADING mention counts. */
export function routeGroupMessage(text: string, me: string): GroupRoute {
	const trimmed = text.trim();
	const m = USERNAME.exec(trimmed);
	if (!m) return { kind: 'plain' };
	if (m[1]!.toLowerCase() !== me.toLowerCase()) return { kind: 'other' };
	return { kind: 'mine', prompt: trimmed.slice(m[0].length).trim() };
}
