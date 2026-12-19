/**
 * refusal-line — the ONE sentence a door prints when a request was refused
 * (ADR-0132 D2). The host's own cause, minus the addresses: a chat bubble
 * never carries an absolute path, a home directory or a token-shaped string,
 * and never more than 200 characters of cause. The log line is NOT this —
 * the log keeps the verbatim error (that is where the full message lives).
 *
 * Pure: no I/O, no clock, no env. Reads only `DsiClientError` from
 * ./dsi-client.ts. Shared by both doors (the bubble) and by the floor plan's
 * probe (the host's `broken` text).
 */
import { DsiClientError } from './dsi-client.ts';

/** The cap on the cause — a bubble is a sentence, not a log. */
export const CAUSE_MAX = 200;

/** Absolute paths and home-relative paths: a `/` or `~` that does not continue a word, a `:` (a URL scheme) or another `/` (a URL's `//`). */
const PATH_RE = /(?<![\w:/])[~\/]\S+/g;

/** Token-shaped runs: ids, hashes, keys — 24+ chars of [A-Za-z0-9_-]. */
const TOKEN_RE = /[A-Za-z0-9_-]{24,}/g;

/** The DSI/DSH prefix chain, each link optional: `DSI <status> <code>: ` then `DSH RPC <code>: `. */
const PREFIX_RE = /^(?:DSI \d{3} [^:]+: )?(?:DSH RPC [^:]+: )?/;

const lastSegment = (p: string): string => p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('~')) + 1);

/**
 * Steps 4–6 of PRD §3: paths → last segment, token-shaped runs → `…`, whitespace
 * collapsed, capped at 200 characters with a trailing `…`. The identity on a
 * clean sentence.
 */
export function stripForChat(text: string): string {
	const stripped = text.replace(PATH_RE, lastSegment).replace(TOKEN_RE, '…').replace(/\s+/g, ' ').trim();
	return stripped.length > CAUSE_MAX ? `${stripped.slice(0, CAUSE_MAX - 1)}…` : stripped;
}

export interface RefusalLine {
	/** The host's own first sentence, stripped — `unknown error` for anything that is not a DSI error. */
	cause: string;
	/** The probe hint for a DSI error; null otherwise or when the caller gave none. */
	hint: string | null;
}

/**
 * PRD §3 exact rules 1–7. `err` is whatever a turn rejected with; `hint` is the
 * door's probe line (`dsi-telegram --probe` / `dsi-whatsapp --probe`).
 */
export function refusalLine(err: unknown, hint: string | null): RefusalLine {
	if (!(err instanceof DsiClientError)) return { cause: 'unknown error', hint: null };
	const first = err.message.split('\n')[0] ?? '';
	return { cause: stripForChat(first.replace(PREFIX_RE, '')) || 'unknown error', hint };
}
