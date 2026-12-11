/**
 * private-gate — the rule of the shared inbox (ADR-0113 D1–D7, D9).
 *
 * One WhatsApp number is both a person and a bot. Each bot has a `privateMessage` mode: `allow` (today's
 * behaviour, and the default), `mention` (a private message wakes the bot only when its first word starts with
 * the wake character) or `disabled` (the bot stays out of every private chat). The wake word is addressing,
 * never content: it is stripped, and the rest is handled as a normal message (D4).
 *
 * Pure (D9): this module imports nothing — neither the socket library nor a Node built-in nor index.ts — logs nothing and sends
 * nothing. `routeUpdate` calls `privateGate` at exactly one place and owns the log line (D6).
 */

export type PrivateMessageMode = 'allow' | 'mention' | 'disabled';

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

/**
 * Does `text` address the bot? (ADR-0113 D3.) `wakes` is true when `text` starts with `wake` and at least one
 * non-space character follows it. The first non-space run after the wake character is the wake word — any name
 * counts, because `@` is only a wake word; `body` is what follows it, trimmed. When nothing follows the wake word,
 * `body` is the text as given: a lone wake word reaches the model as written (D4).
 *
 * Starts-with and slicing only — no regular expression, so a wake character that is a regex metacharacter works.
 * Never throws; an empty `wake` never wakes.
 */
export function splitWake(text: string, wake: string): { wakes: boolean; body: string } {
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
 * The private-chat gate (ADR-0113 §6). `disabled` → silence (D5). `mention` → the wake test of D3/D7: admitted
 * with the wake word stripped, or `no-wake`. Every other mode — `allow`, an absent mode, an absent or blank wake
 * character — admits the text exactly as written, so a bot with no `privateMessage` key behaves as it always
 * did (D1, BC-4). The defaults are applied here as well as in `botSettingsOf`: a hand-built settings object
 * needs nothing.
 */
export function privateGate(settings: PrivateGateSettings, text: string): PrivateVerdict {
	if (settings.privateMessage === 'disabled') return { verdict: 'disabled' };
	if (settings.privateMessage !== 'mention') return { verdict: 'admit', text };
	const wake = settings.wakeupBot !== undefined && settings.wakeupBot.trim().length > 0 ? settings.wakeupBot.trim() : DEFAULT_WAKEUP;
	const { wakes, body } = splitWake(text, wake);
	return wakes ? { verdict: 'admit', text: body } : { verdict: 'no-wake' };
}
