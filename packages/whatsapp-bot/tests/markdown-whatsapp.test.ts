import { describe, expect, it } from 'vitest';

import { WHATSAPP_CHUNK_LIMIT, escapeMarkers, renderWhatsAppChunks, splitWhatsAppText, whatsappToPlainText } from '../src/markdown-whatsapp.ts';

const one = (md: string): string => {
	const chunks = renderWhatsAppChunks(md);
	expect(chunks).toHaveLength(1);
	return chunks[0]!.text;
};

describe('markdown-whatsapp — each token → its marker pair (W2 3.1-T)', () => {
	it('strong → *text*, em → _text_, del → ~text~', () => {
		expect(one('**bold** and *it* and ~~gone~~')).toBe('*bold* and _it_ and ~gone~');
	});
	it('codespan → `code`, its content verbatim even when it holds markers', () => {
		expect(one('run `a*b_c` now')).toBe('run `a*b_c` now');
	});
	it('a closed fence → ``` block, body verbatim, lang dropped, markers inside NOT escaped', () => {
		expect(one('```ts\nconst x = a * b; // _not_ ~styled~\n```')).toBe('```\nconst x = a * b; // _not_ ~styled~\n```');
	});
	it('an unclosed fence stays literal (mid-stream) — its backticks escaped like any text leaf', () => {
		const out = one('```ts\nconst partial = 1;');
		expect(out).toBe('\\`\\`\\`ts\nconst partial = 1;');
	});
	it('headings render bold on their own line, any level', () => {
		expect(one('# One')).toBe('*One*');
		expect(one('### Three')).toBe('*Three*');
	});
	it('unordered lists → • bullets; ordered → N. from the list start; nested items indent two spaces', () => {
		expect(one('- a\n- b')).toBe('• a\n• b');
		expect(one('3. x\n4. y')).toBe('3. x\n4. y');
		expect(one('- top\n  - nested')).toBe('• top\n  • nested');
	});
	it('task list items keep their checkbox text', () => {
		expect(one('- [x] done\n- [ ] todo')).toBe('• [x] done\n• [ ] todo');
	});
	it('blockquote → a │ gutter on every line', () => {
		expect(one('> line one\n> line *two*')).toBe('│ line one\n│ line _two_');
	});
	it('a table → a padded monospace grid inside a fence', () => {
		expect(one('| a | bb |\n|---|---|\n| 1 | 22 |')).toBe('```\na | bb\n--- | ---\n1 | 22\n```');
	});
	it('a web link → its label, then the bare URL on its own line when they differ; the URL alone when they are the same', () => {
		expect(one('[label](https://x.y/z)')).toBe('label\nhttps://x.y/z');
		expect(one('<https://x.y/z>')).toBe('https://x.y/z');
		expect(one('[https://x.y/z](https://x.y/z)')).toBe('https://x.y/z');
	});
	it('a non-web link collapses to its label (mailto, ftp, javascript)', () => {
		expect(one('[mail](mailto:a@b.c) [ftp](ftp://h/x)')).toBe('mail ftp');
	});
	it('hard breaks are newlines; hr and lone whitespace blocks are nothing', () => {
		expect(one('a  \nb')).toBe('a\nb');
		expect(one('a\n\n---\n\nb')).toBe('a\n\nb');
	});
	it('blocks are joined with a blank line; loose list items with a blank line too', () => {
		expect(one('para\n\n> q')).toBe('para\n\n│ q');
	});
});

describe('BC-6 — escaping is the net: marker characters in text leaves reach the phone literally (W2 3.1-T)', () => {
	it('node_modules, a*b, file~name, snake_case in prose come out escaped, with no marker pair around them', () => {
		expect(one('a*b')).toBe('a\\*b');
		expect(one('node_modules')).toBe('node\\_modules');
		expect(one('file~name')).toBe('file\\~name');
		expect(one('snake_case')).toBe('snake\\_case');
	});
	it('a stray backtick run in prose is escaped; it never opens a codespan', () => {
		expect(one('a ` b')).toBe('a \\` b');
		expect(one('x `` y')).toBe('x \\`\\` y');
	});
	it('an escaped marker in the source (\\*) stays escaped once — never double, never bare', () => {
		expect(one('\\*literal\\*')).toBe('\\*literal\\*');
	});
	it('text INSIDE a style is escaped too — the marker pair is the only bare * in the output', () => {
		expect(one('**a*b and c_d**')).toBe('*a\\*b and c\\_d*');
	});
	it('raw HTML in the agent prose is shown literally (never promoted, markers inside still escaped)', () => {
		expect(one('<b>x</b> and <i>*</i>')).toBe('<b>x</b> and <i>\\*</i>');
	});
	it('list item text, headings and quoted text escape their leaves', () => {
		expect(one('- a_b\n- c*d')).toBe('• a\\_b\n• c\\*d');
		expect(one('# a_b')).toBe('*a\\_b*');
		expect(one('> a~b')).toBe('│ a\\~b');
	});
	it('a code block containing * _ ~ ` is NOT escaped (code is verbatim)', () => {
		expect(one('```\n*_*~`\n```')).toBe('```\n*_*~`\n```');
	});
	it('escapeMarkers is the one function behind all of it', () => {
		expect(escapeMarkers('a*b_c~d`e')).toBe('a\\*b\\_c\\~d\\`e');
		expect(escapeMarkers('plain')).toBe('plain');
	});
});

describe('chunking — block boundaries first, marker-aware second, markers counted (W2 3.1-T)', () => {
	it('a 4 500-char paragraph splits into chunks each ≤ 4 000 with markers counted, and nothing is lost', () => {
		const para = ('word '.repeat(900)).trim(); // 4 499 chars
		const chunks = renderWhatsAppChunks(para);
		expect(chunks.length).toBeGreaterThan(1);
		for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(WHATSAPP_CHUNK_LIMIT);
		expect(chunks.map((c) => c.text).join('')).toBe(para); // a plain paragraph has no markers to add or drop
	});
	it('two 3 000-char paragraphs split on the BLOCK boundary — one chunk each, never a mid-word cut', () => {
		const a = 'a'.repeat(3_000);
		const b = 'b'.repeat(3_000);
		const chunks = renderWhatsAppChunks(a + '\n\n' + b);
		expect(chunks.map((c) => c.text)).toEqual([a, b]);
	});
	it('a bold span crossing a chunk boundary is closed at the end of chunk 1 and re-opened at the start of chunk 2', () => {
		const inner = 'x'.repeat(4_500);
		const chunks = renderWhatsAppChunks('**' + inner + '**');
		expect(chunks.length).toBe(2);
		expect(chunks[0]!.text.startsWith('*x')).toBe(true);
		expect(chunks[0]!.text.endsWith('*')).toBe(true);
		expect(chunks[1]!.text.startsWith('*')).toBe(true);
		expect(chunks[1]!.text.endsWith('*')).toBe(true);
		for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(WHATSAPP_CHUNK_LIMIT);
		// re-assembling the style: strip the re-open/close pair and the words are intact
		expect(whatsappToPlainText(chunks[0]!.text + chunks[1]!.text)).toBe(inner);
	});
	it('a fence crossing a chunk boundary closes with ``` and re-opens with ```; markers inside stay literal', () => {
		const body = ('y *not bold* ~no~\n').repeat(300); // ~ 5 100 chars
		const chunks = renderWhatsAppChunks('```\n' + body.trimEnd() + '\n```');
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks[0]!.text.startsWith('```\n')).toBe(true);
		for (const c of chunks.slice(0, -1)) expect(c.text.endsWith('```')).toBe(true);
		for (const c of chunks.slice(1)) expect(c.text.startsWith('```')).toBe(true);
		for (const c of chunks) expect(c.text).toContain('*not bold*'); // never treated as a marker, never escaped
	});
	it('a cut never lands inside a backslash escape — no chunk ends with a lone backslash', () => {
		const para = ('a\\*b '.repeat(1_000)).trim();
		for (const c of renderWhatsAppChunks(para)) {
			expect(c.text.endsWith('\\')).toBe(false);
			expect(c.text.length).toBeLessThanOrEqual(WHATSAPP_CHUNK_LIMIT);
		}
	});
	it('a cut prefers a newline in the last half of the window', () => {
		const lines = Array.from({ length: 400 }, (_, i) => 'line' + i + ' ' + 'z'.repeat(40)).join('\n'); // ~ 18 k
		const chunks = splitWhatsAppText(lines, 4_000);
		for (const c of chunks.slice(0, -1)) expect(c.endsWith('\n')).toBe(true); // every cut but the last is after a newline
	});
	it('emoji in a bold span survive a boundary intact — no chunk holds a lone surrogate half', () => {
		const inner = '👍🏽 '.repeat(1_200); // 4 800 code units, 2 code points per unit
		const chunks = renderWhatsAppChunks('**' + inner.trim() + '**');
		expect(chunks.length).toBeGreaterThan(1);
		const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
		for (const c of chunks) {
			expect(c.text).not.toMatch(lone);
			expect(c.text.length).toBeLessThanOrEqual(WHATSAPP_CHUNK_LIMIT);
		}
	});
	it('nested styles crossing a boundary re-open in order (outer first) and close in reverse', () => {
		// marked nests ***x*** as em OUTSIDE strong: one('***x***') = _*x*_ — read the order, never type it
		const nested = one('***x***');
		const openers = nested.slice(0, 2);
		const chunks = renderWhatsAppChunks('***' + 'q'.repeat(4_200) + '***');
		expect(chunks[0]!.text.startsWith(openers)).toBe(true);
		expect(chunks[0]!.text.endsWith([...openers].reverse().join(''))).toBe(true); // inner closed before outer
		expect(chunks[1]!.text.startsWith(openers)).toBe(true); // outer re-opened before inner
	});
	it('the limit is a parameter', () => {
		expect(renderWhatsAppChunks('abcdef ghij', 5).map((c) => c.text).join('')).toBe('abcdef ghij');
		const chunks = splitWhatsAppText('abcdefghij', 4);
		expect(chunks).toEqual(['abcd', 'efgh', 'ij']);
	});
	it('a limit so small the re-open leaves no room drops the re-open for that chunk instead of overflowing', () => {
		const chunks = splitWhatsAppText('**' + 'k'.repeat(20) + '**', 4);
		expect(chunks.length).toBeGreaterThan(0);
		for (const c of chunks) expect(c.length).toBeLessThanOrEqual(4);
	});
});

describe('whatsappToPlainText — the fallback (W2 3.1-T)', () => {
	it('strips markers, removes escapes, keeps the words', () => {
		expect(whatsappToPlainText('*Title*\n\nSome *bold* _it_ ~gone~ a\\*b node\\_modules')).toBe('Title\n\nSome bold it gone a*b node_modules');
	});
	it('codespan markers go; the code words stay', () => {
		expect(whatsappToPlainText('run `a*b_c` now')).toBe('run a*b_c now');
	});
	it('a fence loses its ``` lines and keeps its body verbatim — including its own * and ~', () => {
		expect(whatsappToPlainText('```\n*not* ~styled~ `x`\n```')).toBe('*not* ~styled~ `x`');
	});
	it('URLs are inline: a rendered link is already label + URL lines, nothing to unwrap', () => {
		expect(whatsappToPlainText('label\nhttps://x.y/z')).toBe('label\nhttps://x.y/z');
	});
	it('plain input is unchanged (a bare * in PLAIN text is a marker by contract — the emitter never writes one)', () => {
		expect(whatsappToPlainText('just words')).toBe('just words');
	});
});

// ADR-0125 D4 (task 2.2-T): the picturePointers option — the pointer rule Telegram has had since ADR-0103 D5.
describe('renderWhatsAppChunks — picturePointers (ADR-0125 D4)', () => {
	const ONE = 'Intro\n\n```mermaid\ngraph TD\n  A-->B\n```\n\nOutro';
	const TWO = '```mermaid\ngraph TD\n  A-->B\n```\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```';
	it('(1) one mermaid block, NO option → the fenced source is in the chunk (today\'s behaviour)', () => {
		const text = one(ONE);
		expect(text).toContain('```\ngraph TD\n  A-->B\n```');
		expect(text).not.toContain('sent as a picture');
	});
	it('(2) same input with { picturePointers: true } → the source is GONE, the shared pointer line is there', () => {
		const chunks = renderWhatsAppChunks(ONE, undefined, { picturePointers: true });
		expect(chunks).toHaveLength(1);
		expect(chunks[0]!.text).toBe('Intro\n\n📊 diagram — sent as a picture\n\nOutro');
		expect(chunks[0]!.text).not.toContain('graph TD');
	});
	it('(3) two blocks → “1 of 2” then “2 of 2”, in document order', () => {
		const text = one(TWO); // sanity: without the option both sources are present
		expect(text.match(/graph TD|sequenceDiagram/g)).toHaveLength(2);
		const pointed = renderWhatsAppChunks(TWO, undefined, { picturePointers: true }).map((c) => c.text).join('\n');
		expect(pointed).toContain('📊 diagram 1 of 2 — sent as a picture\n\n📊 diagram 2 of 2 — sent as a picture');
		expect(pointed).not.toContain('graph TD');
	});
	it('(4) an unterminated fence with the option on → still literal source, and no pointer', () => {
		const text = renderWhatsAppChunks('text\n\n```mermaid\ngraph TD\n  A-->B', undefined, { picturePointers: true })[0]!.text;
		// a literal fence is PLAIN TEXT here, so its backticks are marker-escaped (BC-6) — the fence is still shown verbatim to the eye
		expect(text).toContain('\\`\\`\\`mermaid\ngraph TD\n  A-->B');
		expect(text).not.toContain('sent as a picture');
	});
	it('(5) a non-mermaid fence with the option on → unchanged', () => {
		const md = 'x\n\n```js\nconst x = 1;\n```';
		expect(one(md)).toBe(one(md));
		expect(renderWhatsAppChunks(md, undefined, { picturePointers: true })[0]!.text).toBe('x\n\n```\nconst x = 1;\n```');
	});
	it('(6) the two-argument form still works — the limit is honoured and the option defaults off', () => {
		const md = ['a'.repeat(300), 'b'.repeat(300)].join('\n\n');
		expect(renderWhatsAppChunks(md, 500)).toHaveLength(2);
		expect(renderWhatsAppChunks(md, 500)[0]!.text).toHaveLength(300);
		expect(renderWhatsAppChunks(md, 500)[0]!.text).toBe('a'.repeat(300));
	});
});
