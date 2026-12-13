/**
 * private-gate — the rule of the shared inbox (ADR-0113 D1–D7, D9).
 *
 * One WhatsApp number is both a person and a bot. Each bot has a `privateMessage` mode: `mention` (default,
 * amended ADR-0117 D6 — a private message wakes the bot only when its first word starts with the wake character
 * or a contact mention chip), `allow` (every allow-listed 1:1 chat) or `disabled` (the bot stays out of every
 * private chat). The wake word is addressing,
 * never content: it is stripped, and the rest is handled as a normal message (D4).
 * ADR-0114 D2–D5: a chip of this bot in the first word of a private message is an address in `allow` and `mention`
 * alike — the caller says whether the list names this bot (`addressed`), the gate checks the first word, and the
 * first word goes by position. Without `addressed`, every mode behaves exactly as before.
 *
 * Pure (D9): this module imports nothing — neither the socket library nor a Node built-in nor index.ts — logs nothing and sends
 * nothing. `routeUpdate` calls `privateGate` at exactly one place and owns the log line (D6).
 */

export type PrivateMessageMode = 'allow' | 'mention' | 'disabled';

/** Default private-chat mode when `privateMessage` is absent or unrecognized (ADR-0117 D6, amending ADR-0113 D1). */
export const DEFAULT_PRIVATE_MODE: PrivateMessageMode = 'mention';

/** The wake character when `whatsapp.wakeupBot` is absent or unusable (ADR-0113 D2). Write the key quoted — a bare `@` does not parse. */
export const DEFAULT_WAKEUP = '@';

export type PrivateVerdict = { verdict: 'admit'; text: string } | { verdict: 'disabled' } | { verdict: 'no-wake' };

/** What the gate needs of the bot it serves — the two fields `BotSettings` carries (structural, so this file never imports index.ts). */
export interface PrivateGateSettings {
	privateMessage?: PrivateMessageMode | undefined;
	wakeupBot?: string | undefined;
}

/** A space, tab or line break — the end of a word. Checked by code point, never by a pattern: a wake of `.` or `!` is an ordinary character here. */
function isSpace(c: string): boolean {
	return c === ' ' || c === '\t' || c === '\n' || c === '\r';
}

/* One wake word at the head of `text`: wakes when `text` starts with `wake` and a non-space character follows it; `body` is what follows that word. */
function splitOneWord(text: string, wake: string): { wakes: boolean; body: string } {
	if (wake.length === 0 || !text.startsWith(wake)) return { wakes: false, body: text };
	const after = text.slice(wake.length);
	const run = after.trimStart();
	if (run.length === 0) return { wakes: false, body: text }; // only the wake character, or whitespace after it
	let end = 0;
	while (end < run.length && !isSpace(run[end]!)) end++;
	const rest = run.slice(end).trim();
	return { wakes: true, body: rest.length > 0 ? rest : text };
}

/**
 * Does `text` address the bot? (ADR-0113 D3.) `wakes` is true when `text` starts with `wake` and at least one
 * non-space character follows it. The leading run of wake words is the address line — any name counts, because `@`
 * is only a wake word — and the WHOLE run is removed, by position (ADR-0114 D4, amendment 2026-12-11: one message
 * may name several bots, `@A @B woi`). `body` is what follows it, trimmed. When nothing follows the run, `body` is
 * the text as given: a message that is only wake words reaches the model as written (D4).
 *
 * Starts-with and slicing only — no regular expression, so a wake character that is a regex metacharacter works.
 * Never throws; an empty `wake` never wakes.
 */
export function splitWake(text: string, wake: string): { wakes: boolean; body: string } {
	if (!splitOneWord(text, wake).wakes) return { wakes: false, body: text };
	let rest = text;
	for (;;) {
		const next = splitOneWord(rest, wake);
		if (!next.wakes || next.body === rest) break; // no wake word left, or only one (it comes back as given)
		rest = next.body;
	}
	const last = splitOneWord(rest, wake);
	return { wakes: true, body: last.wakes && last.body === rest ? text : rest }; // only wake words → as written
}

/**
 * The private-chat gate (ADR-0113 §6, amended ADR-0117 D6). `disabled` → silence (D5). `mention` (also the
 * default when `privateMessage` is absent) → the wake test of D3/D7: admitted with the wake word stripped,
 * or `no-wake`. Explicit `allow` admits the text as written. The defaults are applied here as well as in
 * `botSettingsOf`: a hand-built settings object needs nothing.
 *
 * The chip rule (ADR-0114 D2–D4) has two halves, and both are needed: the list names this bot (`addressed`, the
 * caller's half, D3), AND the first word starts with `@` and has a non-space character after it (`splitWake(text, '@')`,
 * this module's half). The leading run of `@`-words is then removed by position — nothing is searched for in the text (D4) —
 * and the wake character is not consulted, because a chip always starts with `@` (D5). `disabled` is asked first, so
 * the list changes nothing there.
 */
export function privateGate(settings: PrivateGateSettings, text: string, addressed = false): PrivateVerdict {
	const mode = settings.privateMessage ?? DEFAULT_PRIVATE_MODE;
	if (mode === 'disabled') return { verdict: 'disabled' };
	if (addressed) {
		const chip = splitWake(text, '@');
		if (chip.wakes) return { verdict: 'admit', text: chip.body }; // an address by chip: the rest is a normal message
	}
	if (mode !== 'mention') return { verdict: 'admit', text };
	const wake = settings.wakeupBot !== undefined && settings.wakeupBot.trim().length > 0 ? settings.wakeupBot.trim() : DEFAULT_WAKEUP;
	const { wakes, body } = splitWake(text, wake);
	return wakes ? { verdict: 'admit', text: body } : { verdict: 'no-wake' };
}
