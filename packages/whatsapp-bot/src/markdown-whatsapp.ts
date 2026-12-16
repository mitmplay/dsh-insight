/*
 * markdown-whatsapp — the translator (ADR-0098 D6 as amended by R2). Pure: Markdown in,
 * WhatsApp-native text chunks out. A port of ADR-0097's three layers with the emitter swapped:
 * `marked.lexer` only (never the HTML parser); the emitter below writes WhatsApp's own
 * markers — *bold* _italic_ ~strike~ `code` and ``` fences — and nothing else.
 *
 * Baileys 7 carries no formatting ranges (R2, verified twice), so markers are the whole
 * contract and ESCAPING is the net (BC-6): every text leaf outside code has *, _, ~ and
 * backticks backslash-escaped, so `a*b`, `node_modules` and `file~name` reach the phone
 * literally. Code (fences, codespans) is sent verbatim. No I/O of any kind (BC-4): the imports
 * are marked and chat-bridge's PURE mermaid-sources module (the block finder + pointer label,
 * ADR-0125 D4 — itself I/O-free); the only consumers are whatsapp-out and its tests.
 *
 * Picture pointers (ADR-0125 D4): with `{ picturePointers: true }` a CLOSED mermaid block
 * becomes the one-line pointer both doors share — the rule Telegram has had since ADR-0103 D5.
 * The pointer context is THREADED through the block renderers as a parameter (no module-level slot).
 *
 * Chunking: Markdown block boundaries first; one oversized block goes through the
 * marker-aware splitter, which closes its open markers at every chunk end, re-opens them
 * at the next chunk start, and never cuts inside a backslash escape. Markers count toward
 * the limit (they are characters WhatsApp receives).
 */
import { marked } from 'marked';

import { isClosedFence, mermaidSources, picturePointerLabel } from '@deepseek-insight/chat-bridge/mermaid-sources.ts';

/** Characters a chunk may carry, markers included (ADR-0098 D4; the reference's textChunkLimit). */
export const WHATSAPP_CHUNK_LIMIT = 4_000;

export interface WhatsAppChunk {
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

const FENCE = '```';

/** BC-6 — the net: every marker character in a plain-text leaf gets a backslash in front. */
export function escapeMarkers(s: string): string {
	return s.replace(/[*_~`]/g, '\\$&');
}

/** D6: only web links become visible URLs; anything else collapses to its label. */
const ALLOWED_HREF = /^https?:/i;

// ── inline ────────────────────────────────────────────────────────────────────

function renderInline(tokens: unknown): string {
	return arr(tokens)
		.map((t) => renderInlineToken(t as Tok))
		.join('');
}

function renderInlineToken(t: Tok): string {
	switch (t.type) {
		case 'strong':
			return '*' + renderInline(t.tokens) + '*';
		case 'em':
			return '_' + renderInline(t.tokens) + '_';
		case 'del':
			return '~' + renderInline(t.tokens) + '~';
		case 'codespan':
			return '`' + str(t.text) + '`'; // code: verbatim, never escaped
		case 'br':
			return '\n';
		case 'link':
		case 'image':
			return renderLink(t);
		case 'escape':
		case 'html':
		case 'text':
			return escapeMarkers(str(t.text));
		default:
			return escapeMarkers(str(t.text) || t.raw);
	}
}

/** The label; then the bare URL on its own line when it differs (http(s) only — D6). */
function renderLink(t: Tok): string {
	const href = str(t.href);
	const label = t.tokens ? renderInline(t.tokens) : escapeMarkers(str(t.text));
	if (!href || !ALLOWED_HREF.test(href)) return label;
	if (!label || label === href) return href;
	return label + '\n' + href;
}

// ── blocks ────────────────────────────────────────────────────────────────────

/** List items carry no block tokens from the lexer — re-lex the item's own text. */
function blockTokens(t: { tokens?: unknown; text?: unknown; [key: string]: unknown }): Tok[] {
	const own = arr(t.tokens) as Tok[];
	if (own.length > 0) return own;
	const text = str(t.text);
	return text ? (marked.lexer(text) as unknown as Tok[]) : [];
}

/** Pointer mode (ADR-0125 D4): the reply's mermaid sources while pointers replace their blocks; null = verbatim. */
type PointerMode = { sources: string[] } | null;

function renderBlocks(tokens: unknown, sep: string, depth: number, pointer: PointerMode): string {
	return arr(tokens)
		.map((t) => renderBlock(t as Tok, depth, pointer))
		.filter((s) => s.length > 0)
		.join(sep);
}

function renderList(t: Tok, depth: number, pointer: PointerMode): string {
	const ordered = t.ordered === true;
	const start = typeof t.start === 'number' ? t.start : 1;
	const loose = t.loose === true;
	const indent = '  '.repeat(depth + 1);
	const lines: string[] = [];
	arr(t.items).forEach((item, index) => {
		let bullet = ordered ? `${start + index}. ` : '• ';
		if (item.task === true) bullet += item.checked === true ? '[x] ' : '[ ] ';
		const body = renderBlocks(blockTokens(item), loose || item.loose === true ? '\n\n' : '\n', depth + 1, pointer);
		const [first, ...rest] = body.split('\n');
		lines.push(bullet + (first ?? ''));
		for (const line of rest) lines.push(line.length > 0 ? indent + line : '');
	});
	return lines.join('\n');
}

/** A monospace grid: plain cell text, padded, inside a fence — the only monospace WhatsApp has. */
function renderTable(t: Tok): string {
	const cellPlain = (cell: { [key: string]: unknown }): string =>
		whatsappToPlainText(renderInline(cell.tokens) || escapeMarkers(str(cell.text))).replace(/\n/g, ' ');
	const header = arr(t.header).map(cellPlain);
	const rows = arr(t.rows).map((row) => arr(row).map(cellPlain));
	const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
	const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i]!)).join(' | ');
	const divider = widths.map((w) => '-'.repeat(Math.max(3, w))).join(' | ');
	const grid = [line(header), divider, ...rows.map(line)].join('\n');
	return `${FENCE}\n${grid}\n${FENCE}`;
}

function renderBlock(t: Tok, depth: number, pointer: PointerMode): string {
	switch (t.type) {
		case 'heading':
			return '*' + renderInline(t.tokens) + '*'; // headings render bold on their own line
		case 'paragraph':
		case 'text':
			return renderInline(t.tokens);
		case 'code': {
			if (!isClosedFence(t.raw)) return escapeMarkers(t.raw); // literal until the fence closes
			if (pointer && str(t.lang).trim().toLowerCase() === 'mermaid') return picturePointerLabel(pointer.sources, str(t.text));
			return `${FENCE}\n${str(t.text)}\n${FENCE}`;
		}
		case 'blockquote': {
			return renderBlocks(blockTokens(t), '\n\n', depth, pointer)
				.split('\n')
				.map((l) => '│ ' + l)
				.join('\n');
		}
		case 'list':
			return renderList(t, depth, pointer);
		case 'table':
			return renderTable(t);
		case 'checkbox': // the task prefix is drawn by the list renderer
		case 'hr':
		case 'space':
			return '';
		default:
			return escapeMarkers(t.raw);
	}
}

// ── plain text (the fallback) ─────────────────────────────────────────────────

/**
 * Markers stripped, escapes removed, fence lines dropped — the same words as plain text.
 * Outside a fence: `\*` → `*`, an unescaped `*` disappears, backtick runs disappear.
 * Inside a fence the body is kept verbatim (it never carried markers).
 */
export function whatsappToPlainText(text: string): string {
	const out: string[] = [];
	let fence = false;
	for (const line of text.split('\n')) {
		if (/^\s*```/.test(line)) {
			fence = !fence;
			continue;
		}
		out.push(fence ? line : line.replace(/(`+)([^`]*)\1|\\([*_~`])|[*_~]|`+/g, (_m: string, _tick: string | undefined, code: string | undefined, esc: string | undefined) => code ?? esc ?? ''));
	}
	return out.join('\n');
}

// ── marker-aware splitter ─────────────────────────────────────────────────────

/** One unit: a backslash escape pair, a backtick run, or one code POINT (the `u` flag keeps an emoji's surrogate pair whole). A cut never lands inside a unit. */
const UNIT = /\\[\s\S]|`+|[\s\S]/uy;
const FENCE_RUN = /^`{3,}$/;

interface Snap {
	open: string[];
	opened: string[];
	closedInPlace: number[];
	bodyLen: number;
	fence: boolean;
	/** The index of the unit that follows the newline — a rollback re-scans from here, so no unit is lost. */
	i: number;
}

/**
 * Split one block's text on a limit that counts every character, markers included.
 * Open markers are closed at the chunk end and re-opened, raw, at the next chunk start
 * (a fence re-opens as a bare ```); a cut never lands inside a `\*` escape, prefers a
 * newline in the last half of the window, and inside a fence nothing is a marker.
 */
export function splitWhatsAppText(text: string, limit = WHATSAPP_CHUNK_LIMIT): string[] {
	if (text.length <= limit) return [text];
	const parts: string[] = [];
	let open: string[] = []; // markers opened in earlier chunks — re-opened at the next chunk start
	let opened: string[] = []; // markers opened inside the current body and not yet closed
	let closedInPlace: number[] = []; // indices into `open` this body closed: the opener is still re-stated, its closer is not added
	let dropUnit = false; // a closer that arrived with an empty body: the previous chunk already closed it — write nothing
	let body = '';
	let fence = false;
	let atLineStart = true;
	let snap: Snap | undefined;
	const lens = (ms: string[]): number => ms.reduce((n, m) => n + m.length, 0);
	const unclosed = (): string[] => [...open.filter((_, idx) => !closedInPlace.includes(idx)), ...opened];
	const overhead = (): number => lens(open) + lens(unclosed()); // the re-opened prefix + this chunk's closers
	const flush = (): void => {
		if (body.length > 0) parts.push(open.join('') + body + unclosed().reverse().join(''));
		open = unclosed();
		closedInPlace = [];
		opened = [];
		body = '';
		snap = undefined;
	};
	/** Close `unit` if it matches the innermost still-open marker (this body's, else an earlier chunk's); `true` when it closed. */
	const closeMarker = (unit: string, minLen = 1): boolean => {
		if ((opened[opened.length - 1] ?? '').length >= minLen && opened[opened.length - 1]?.endsWith(unit)) {
			opened.pop();
			return true;
		}
		for (let p = open.length - 1; p >= 0; p--) {
			if (closedInPlace.includes(p) || open[p]!.length < minLen || !open[p]!.endsWith(unit)) continue;
			if (body.length === 0) dropUnit = true;
			else closedInPlace.push(p); // closed in place: its opener stays in the prefix
			return true;
		}
		return false;
	};
	const toggle = (unit: string, minLen = 1): void => {
		if (!closeMarker(unit, minLen)) opened.push(unit);
	};

	let i = 0;
	while (i < text.length) {
		UNIT.lastIndex = i;
		const unit = UNIT.exec(text)?.[0] ?? text[i]!;
		const isEscape = unit.length === 2 && unit[0] === '\\';
		if (!isEscape) {
			if (unit[0] === '`') {
				if (fence) {
					if (atLineStart && FENCE_RUN.test(unit)) {
						fence = false;
						closeMarker(unit, 3);
					}
				} else if (atLineStart && FENCE_RUN.test(unit)) {
					fence = true;
					opened.push(unit);
				} else toggle(unit);
			} else if (!fence && (unit === '*' || unit === '_' || unit === '~')) toggle(unit);
		}

		if (dropUnit) {
			dropUnit = false;
			open.pop();
			atLineStart = unit === '\n';
			i += unit.length;
			continue;
		}

		if (overhead() + body.length + unit.length > limit) {
			if (body.length === 0) {
				if (overhead() + unit.length <= limit) {
					open = []; // the re-open leaves no room: drop it for this chunk
					continue;
				}
			} else {
				const s = snap;
				if (s !== undefined && s.bodyLen >= body.length / 2) {
					// back to the last newline in the window's second half; its successor is re-scanned
					body = body.slice(0, s.bodyLen);
					open = [...s.open];
					opened = [...s.opened];
					closedInPlace = [...s.closedInPlace];
					fence = s.fence;
					i = s.i; // the units after the newline are re-scanned, none is lost
					atLineStart = true;
					flush();
				continue;
				}
				flush();
				atLineStart = true;
				continue; // this unit is re-classified against the fresh body
			}
		}

		body += unit;
		if (unit === '\n') {
			snap = { open: [...open], opened: [...opened], closedInPlace: [...closedInPlace], bodyLen: body.length, fence, i: i + 1 };
			atLineStart = true;
		} else atLineStart = false;
		i += unit.length;
	}
	flush();
	return parts.length > 0 ? parts : [text];
}

export interface RenderWhatsAppOptions {
	/**
	 * ADR-0125 D4: replace each closed mermaid block by the shared one-line pointer — ONLY when the
	 * door has rendered every diagram of this text to a picture it will send after the text
	 * (all-or-nothing, decided by diagramPictures.beforeFinal, so no pointer can dangle).
	 */
	picturePointers?: boolean;
}

/** Group whole top-level blocks while the limit holds; an oversized block alone is split. */
export function renderWhatsAppChunks(markdown: string, limit = WHATSAPP_CHUNK_LIMIT, options: RenderWhatsAppOptions = {}): WhatsAppChunk[] {
	const tokens = arr(marked.lexer(markdown)) as Tok[];
	const pointer: PointerMode = options.picturePointers === true ? { sources: mermaidSources(markdown) } : null;
	const parts: string[] = [];
	let acc: { text: string; soft: boolean }[] = [];
	const joined = (blocks: { text: string; soft: boolean }[]): string => {
		let out = '';
		for (const b of blocks) {
			if (out.length > 0) out += b.soft ? '\n' : '\n\n';
			out += b.text;
		}
		return out.trim();
	};
	const flush = (): void => {
		const text = joined(acc);
		if (text.length > 0) parts.push(text);
		acc = [];
	};
	for (const t of tokens) {
		const text = renderBlock(t, 0, pointer);
		if (text.length === 0) continue;
		const block = { text, soft: t.type === 'text' };
		if (joined([...acc, block]).length <= limit) {
			acc.push(block);
			continue;
		}
		flush();
		if (text.length <= limit) acc = [block];
		else parts.push(...splitWhatsAppText(text, limit));
	}
	flush();
	return parts.map((text) => ({ text }));
}
