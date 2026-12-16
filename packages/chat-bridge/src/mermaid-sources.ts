/*
 * mermaid-sources — the block finder + the pointer label (ADR-0103 D5, lifted
 * into chat-bridge by ADR-0125 D1). One implementation for both doors: which
 * mermaid blocks a reply carries, and the one line that replaces a block whose
 * picture follows the text.
 *
 * PURE: Markdown in, data out — the only import is `marked`. No platform, no
 * renderer, no I/O: a door decides what to do with the sources (Telegram and
 * WhatsApp both render them through diagram-pictures).
 */
import { marked } from 'marked';

/** A lexer token, read structurally: marked's own types are wider than we need. */
interface Tok {
	type: string;
	raw: string;
	[key: string]: unknown;
}

const arr = (v: unknown): { [key: string]: unknown }[] => (Array.isArray(v) ? (v as { [key: string]: unknown }[]) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** An unclosed fence (mid-stream) lexes as `code`; it stays literal until it closes. */
export function isClosedFence(raw: string): boolean {
	const open = raw.match(/^(`{3,}|~{3,})[^\n]*\n/);
	if (!open) return false;
	const close = new RegExp(`^\\s*${open[1]![0]!}{${open[1]!.length},}\\s*$`);
	return raw.slice(open[0].length).split('\n').some((line) => close.test(line));
}

/**
 * The mermaid sources a reply carries (ADR-0103 D5): every CLOSED ```mermaid
 * fence in document order — under list items too — duplicates removed by exact
 * match. A fence quoted inside another fence is that fence's text, never a
 * diagram. Pure: the platform decides what to do with them.
 */
export function mermaidSources(markdown: string): string[] {
	const out: string[] = [];
	const walk = (tokens: unknown): void => {
		for (const t of arr(tokens) as Tok[]) {
			if (t.type === 'code' && str(t.lang).trim().toLowerCase() === 'mermaid' && isClosedFence(t.raw)) {
				const text = str(t.text);
				if (!out.includes(text)) out.push(text);
			}
			walk(t.items);
			walk(t.tokens);
		}
	};
	walk(marked.lexer(markdown));
	return out;
}

/** The line that replaces a mermaid block whose picture is sent after the text. */
export const PICTURE_POINTER = '📊 diagram — sent as a picture';

/**
 * The pointer label for ONE source of a reply: the plain pointer when the reply
 * carries a single diagram, else its position (`📊 diagram N of M — sent as a
 * picture`). Carries no `*_~` or `<>` characters, so no door has to escape it.
 * A source the reply does not carry gets position 0 — callers only pass found sources.
 */
export function picturePointerLabel(sources: readonly string[], source: string): string {
	if (sources.length <= 1) return PICTURE_POINTER;
	return `📊 diagram ${sources.indexOf(source) + 1} of ${sources.length} — sent as a picture`;
}
