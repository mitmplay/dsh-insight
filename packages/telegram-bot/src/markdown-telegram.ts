/*
 * markdown-telegram — the translator (ADR-0097 D1/D2/D3). Pure: Markdown in,
 * Telegram HTML chunks out. `marked.lexer` only (never the HTML parser, so there
 * is no HTML output to sanitise); the emitter below writes seven tag kinds and
 * nothing else — b i s code pre blockquote a. Every text leaf is HTML-escaped, so
 * the agent's raw HTML is shown literally, never promoted. No Telegram, no DSI,
 * no I/O: the only consumer is reply-stream (a pure call) and its tests.
 *
 * Chunking (D2): Markdown block boundaries first; one oversized block goes through
 * the tag-aware splitter, which closes its open tags at every chunk end, re-opens
 * them at the next chunk start, and never cuts inside an `&…;` entity.
 */
import { marked } from 'marked';

/** Visible characters (tags stripped, entities decoded) a chunk may carry. */
export const TELEGRAM_CHUNK_VISIBLE_LIMIT = 4_000;
/** Telegram's hard limit on the bytes it receives — the html ceiling of a chunk. */
export const TELEGRAM_HTML_LIMIT = 4_096;

export interface TelegramChunk {
	html: string;
	/** The same words as plain text — the fallback a parse rejection resends. */
	text: string;
}

/** A lexer token, read structurally: marked's own types are wider than we need. */
interface Tok {
	type: string;
	raw: string;
	[key: string]: unknown;
}

const arr = (v: unknown): { [key: string]: unknown }[] => (Array.isArray(v) ? (v as { [key: string]: unknown }[]) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
	return escapeHtml(s).replace(/"/g, '&quot;');
}

/** D1: only these schemes become anchors; anything else collapses to its label. */
const ALLOWED_HREF = /^(?:https?:|tg:|mailto:|tel:|#)/;

// ── inline ────────────────────────────────────────────────────────────────────

function renderInline(tokens: unknown): string {
	return arr(tokens)
		.map((t) => renderInlineToken(t as Tok))
		.join('');
}

function renderInlineToken(t: Tok): string {
	switch (t.type) {
		case 'strong':
			return `<b>${renderInline(t.tokens)}</b>`;
		case 'em':
			return `<i>${renderInline(t.tokens)}</i>`;
		case 'del':
			return `<s>${renderInline(t.tokens)}</s>`;
		case 'codespan':
			return `<code>${escapeHtml(str(t.text))}</code>`;
		case 'br':
			return '\n';
		case 'link':
		case 'image':
			return renderLink(t);
		case 'escape':
		case 'html':
		case 'text':
			return escapeHtml(str(t.text));
		default:
			return escapeHtml(str(t.text) || t.raw);
	}
}

function renderLink(t: Tok): string {
	const href = str(t.href);
	const label = t.tokens ? renderInline(t.tokens) : escapeHtml(str(t.text));
	if (!href || !ALLOWED_HREF.test(href)) return label;
	return `<a href="${escapeAttr(href)}">${label || escapeHtml(href)}</a>`;
}

// ── blocks ────────────────────────────────────────────────────────────────────

/** List items carry no block tokens from the lexer — re-lex the item's own text. */
function blockTokens(t: { tokens?: unknown; text?: unknown; type?: unknown }): Tok[] {
	const own = arr(t.tokens) as Tok[];
	if (own.length > 0) return own;
	const text = str(t.text);
	return text ? (marked.lexer(text) as unknown as Tok[]) : [];
}

/** An unclosed fence (mid-stream) lexes as `code`; it stays literal until it closes. */
function isClosedFence(raw: string): boolean {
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

function renderBlocks(tokens: unknown, sep: string, depth: number): string {
	return arr(tokens)
		.map((t) => renderBlock(t as Tok, depth))
		.filter((s) => s.length > 0)
		.join(sep);
}

function renderList(t: Tok, depth: number): string {
	const ordered = t.ordered === true;
	const start = typeof t.start === 'number' ? t.start : 1;
	const loose = t.loose === true;
	const indent = '  '.repeat(depth + 1);
	const lines: string[] = [];
	arr(t.items).forEach((item, index) => {
		let bullet = ordered ? `${start + index}. ` : '• ';
		if (item.task === true) bullet += item.checked === true ? '[x] ' : '[ ] ';
		const body = renderBlocks(blockTokens(item), loose || item.loose === true ? '\n\n' : '\n', depth + 1);
		const [first, ...rest] = body.split('\n');
		lines.push(bullet + (first ?? ''));
		for (const line of rest) lines.push(line.length > 0 ? indent + line : '');
	});
	return lines.join('\n');
}

function renderTable(t: Tok): string {
	const cellPlain = (cell: { [key: string]: unknown }): string =>
		telegramHtmlToPlainText(renderInline(cell.tokens) || escapeHtml(str(cell.text))).replace(/\n/g, ' ');
	const header = arr(t.header).map(cellPlain);
	const rows = arr(t.rows).map((row) => arr(row).map(cellPlain));
	const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
	const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i]!)).join(' | ');
	const divider = widths.map((w) => '-'.repeat(Math.max(3, w))).join(' | ');
	const grid = [line(header), divider, ...rows.map(line)].join('\n');
	return `<pre><code>${escapeHtml(grid)}</code></pre>`;
}

/**
 * Pointer mode (ADR-0103 D5): while renderTelegramChunks renders with
 * `picturePointers`, a CLOSED mermaid block becomes one line naming the picture
 * that follows the text. Set and cleared by renderTelegramChunks itself (it is
 * synchronous end to end, so one module-level slot is safe).
 */
let pointerMode: { sources: string[] } | null = null;

/** The line that replaces a mermaid block whose picture is sent after the text. */
export const PICTURE_POINTER = '📊 diagram — sent as a picture';

function pointerLine(text: string): string {
	const m = pointerMode?.sources.length ?? 0;
	const n = (pointerMode?.sources.indexOf(text) ?? -1) + 1;
	const label = m > 1 ? `📊 diagram ${n} of ${m} — sent as a picture` : PICTURE_POINTER;
	return escapeHtml(label);
}

function renderBlock(t: Tok, depth: number): string {
	switch (t.type) {
		case 'heading':
			return `<b>${renderInline(t.tokens)}</b>`;
		case 'paragraph':
		case 'text':
			return renderInline(t.tokens);
		case 'code': {
			if (!isClosedFence(t.raw)) return escapeHtml(t.raw); // literal until the fence closes
			if (pointerMode && str(t.lang).trim().toLowerCase() === 'mermaid') return pointerLine(str(t.text));
			const lang = escapeAttr(str(t.lang).trim());
			return `<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtml(str(t.text))}</code></pre>`;
		}
		case 'blockquote':
			return `<blockquote>${renderBlocks(blockTokens(t), '\n\n', depth)}</blockquote>`;
		case 'list':
			return renderList(t, depth);
		case 'table':
			return renderTable(t);
		case 'checkbox': // the task prefix is drawn by the list renderer
		case 'hr':
		case 'space':
			return '';
		default:
			return escapeHtml(t.raw);
	}
}

// ── plain text (D3) ───────────────────────────────────────────────────────────

function decodeEntities(s: string): string {
	return s.replace(
		/&(?:amp|lt|gt|quot|#32|#\d+|#x[0-9a-fA-F]+);/g,
		(ent: string) => {
			switch (ent) {
				case '&amp;':
					return '&';
				case '&lt;':
					return '<';
				case '&gt;':
					return '>';
				case '&quot;':
					return '"';
				default: {
					const num = ent.slice(2, -1); // between '&#' and ';'
					const hex = num[0] === 'x' || num[0] === 'X';
					const code = Number.parseInt(hex ? num.slice(1) : num, hex ? 16 : 10);
					return Number.isNaN(code) ? ent : String.fromCodePoint(code);
				}
			}
		}
	);
}

const stripTags = (s: string): string => decodeEntities(s.replace(/<[^>]+>/g, ''));

/** Tags stripped, entities decoded; `<a href="u">label</a>` → `label (u)`, or `u` alone when the label is empty or equals it. */
export function telegramHtmlToPlainText(html: string): string {
	const withoutLinks = html.replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/g, (_m, href: string, inner: string) => {
		const url = decodeEntities(href);
		const label = stripTags(inner);
		return !label || label === url ? url : `${label} (${url})`;
	});
	return stripTags(withoutLinks);
}

/** D3: the one rule that decides a plain-text fallback — a Telegram parse or empty-text rejection, nothing else. */
export function isTelegramParseError(err: unknown): boolean {
	if (err === null || typeof err !== 'object') return false;
	const e = err as { description?: unknown; message?: unknown };
	const text = typeof e.description === 'string' ? e.description : typeof e.message === 'string' ? e.message : '';
	return /can't parse entities|parse entities|find end of the entity|message text is empty|text must be non-empty/i.test(text);
}

// ── tag-aware splitter (D2) ───────────────────────────────────────────────────

const TAG = /<\/?([a-zA-Z][a-zA-Z0-9]*)[^>]*>/g;
const UNIT = /&(?:[a-zA-Z]+|#\d+|#[xX][0-9a-fA-F]+);|[\s\S]/y;

/**
 * Split one block's html on a limit that binds both measures (visible ≤ limit,
 * html ≤ 4 096). Open tags are closed at the chunk end and re-opened, raw, at
 * the next chunk start; a cut never lands inside an entity and prefers a newline
 * in the last half of the window; when the re-opened tags leave no room, the
 * chunk drops them (and their closers) instead of overflowing.
 */
export function splitTelegramHtmlChunks(html: string, limit = TELEGRAM_CHUNK_VISIBLE_LIMIT): string[] {
	if (html.length <= TELEGRAM_HTML_LIMIT && telegramHtmlToPlainText(html).length <= limit) return [html];
	type Tag = { raw: string; name: string };
	const parts: string[] = [];
	const closers = (tags: Tag[]): string => [...tags].reverse().map((t) => `</${t.name}>`).join('');
	const cost = (tags: Tag[]): number => tags.reduce((n, t) => n + t.name.length + 3, 0);
	const rawLen = (tags: Tag[]): number => tags.reduce((n, t) => n + t.raw.length, 0);
	let prefix: Tag[] = []; // tags re-opened at the chunk start (opened in an earlier chunk)
	let opened: Tag[] = []; // tags opened inside the current body and not yet closed
	let startPrefix: Tag[] = []; // the prefix as it was when this body began (closers may empty `prefix` before the flush)
	let body = '';
	let visible = 0;
	const add = (s: string): void => {
		if (body.length === 0) startPrefix = [...prefix];
		body += s;
	};

	const flush = (): void => {
		if (body.length === 0) return;
		parts.push(startPrefix.map((t) => t.raw).join('') + body + closers([...prefix, ...opened])); // prefix minus what the body closed
		prefix = [...prefix, ...opened];
		opened = [];
		body = '';
		visible = 0;
	};

	const appendText = (seg: string): void => {
		let i = 0;
		while (i < seg.length) {
			const htmlRoom = TELEGRAM_HTML_LIMIT - rawLen(prefix) - body.length - cost([...prefix, ...opened]);
			const visibleRoom = limit - visible;
			if (htmlRoom <= 0 || visibleRoom <= 0) {
				if (body.length > 0) {
					flush();
					continue;
				}
				if (prefix.length > 0) {
					prefix = []; // overhead leaves no room: drop the re-open for this chunk
					continue;
				}
			}
			// take whole units (a char or one entity) while both budgets hold
			let j = i;
			let takenHtml = 0;
			let takenVisible = 0;
			while (j < seg.length) {
				UNIT.lastIndex = j;
				const m = UNIT.exec(seg);
				const unit = m ? m[0] : seg[j]!;
				if (takenVisible + 1 > visibleRoom || takenHtml + unit.length > htmlRoom) break;
				j += unit.length;
				takenHtml += unit.length;
				takenVisible += 1;
			}
			if (j === i) {
				// a single unit fits nowhere (degenerate limit): force progress
				UNIT.lastIndex = i;
				j = i + (UNIT.exec(seg)?.[0] ?? seg[i]!).length;
			}
			if (j < seg.length) {
				const nl = seg.slice(i, j).lastIndexOf('\n');
				if (nl >= 0 && nl >= (j - i) / 2) j = i + nl + 1;
			}
			const piece = seg.slice(i, j);
			add(piece);
			visible += telegramHtmlToPlainText(piece).length;
			i = j;
			if (i < seg.length) flush();
		}
	};

	let last = 0;
	for (const m of html.matchAll(TAG)) {
		appendText(html.slice(last, m.index));
		const raw = m[0];
		const name = m[1]!.toLowerCase();
		if (raw[1] === '/') {
			const o = opened.findLastIndex((t) => t.name === name);
			if (o >= 0) {
				opened.splice(o, 1);
				add(raw);
			} else {
				const p = prefix.findLastIndex((t) => t.name === name);
				if (p < 0) {
					last = m.index + raw.length; // closer of a dropped tag: not emitted
					continue;
				}
				prefix.splice(p, 1);
				add(raw); // written in place; the chunk's suffix no longer carries it
			}
		} else {
			const tag = { raw, name };
			if (body.length > 0 && rawLen(prefix) + body.length + cost([...prefix, ...opened, tag]) + raw.length > TELEGRAM_HTML_LIMIT) flush();
			opened.push(tag);
			add(raw);
		}
		last = m.index + raw.length;
	}
	appendText(html.slice(last));
	flush();
	return parts.length > 0 ? parts : [html];
}
export interface RenderTelegramOptions {
	/**
	 * ADR-0103 D5: replace each closed mermaid block by a one-line pointer — ONLY
	 * when the platform has rendered every diagram of this text to a picture it
	 * will send after the text (all-or-nothing, so no pointer can dangle).
	 */
	picturePointers?: boolean;
}

/** Group whole top-level blocks while both limits hold; an oversized block alone is split. */
export function renderTelegramChunks(
	markdown: string,
	limit = TELEGRAM_CHUNK_VISIBLE_LIMIT,
	options: RenderTelegramOptions = {}
): TelegramChunk[] {
	pointerMode = options.picturePointers === true ? { sources: mermaidSources(markdown) } : null;
	try {
		return renderChunks(markdown, limit);
	} finally {
		pointerMode = null;
	}
}

function renderChunks(markdown: string, limit: number): TelegramChunk[] {
	const tokens = arr(marked.lexer(markdown)) as Tok[];
	const parts: string[] = [];
	let acc: { html: string; text: boolean }[] = [];
	const joined = (blocks: { html: string; text: boolean }[]): string => {
		let out = '';
		for (const b of blocks) {
			if (out.length > 0) out += b.text ? '\n' : '\n\n';
			out += b.html;
		}
		return out.trim();
	};
	const fits = (blocks: { html: string; text: boolean }[]): boolean => {
		const html = joined(blocks);
		return html.length <= TELEGRAM_HTML_LIMIT && telegramHtmlToPlainText(html).length <= limit;
	};
	const flush = (): void => {
		const html = joined(acc);
		if (html.length > 0) parts.push(html);
		acc = [];
	};
	for (const t of tokens) {
		const html = renderBlock(t, 0);
		if (html.length === 0) continue;
		const block = { html, text: t.type === 'text' };
		if (fits([...acc, block])) {
			acc.push(block);
			continue;
		}
		flush();
		if (fits([block])) acc = [block];
		else parts.push(...splitTelegramHtmlChunks(html, limit));
	}
	flush();
	return parts.map((html) => ({ html, text: telegramHtmlToPlainText(html) }));
}
