import { describe, expect, it } from 'vitest';

import {
	TELEGRAM_CHUNK_VISIBLE_LIMIT,
	isTelegramParseError,
	mermaidSources,
	renderTelegramChunks,
	telegramHtmlToPlainText
} from '../src/markdown-telegram.ts';

const htmlOf = (md: string): string => renderTelegramChunks(md).map((c) => c.html).join('\n\n');

/** The RCA fixture (ledger seq 435): two mermaid fences indented under step 3. */
const RCA = [
	'## Steps taken',
	'1. **Inventory** — 3,026 files',
	'2. **Manifests** — README',
	'3. **Layout & architecture** — diagrams in the brief:',
	'   ```mermaid',
	'   flowchart LR',
	'     U[User] -->|task| G[React UI]',
	'   ```',
	'   ```mermaid',
	'   sequenceDiagram',
	'     U->>G: task',
	'   ```',
	'4. **Git state** — `main` @ `83dc779b`',
	'5. **Verify** — 263 passed',
	'6. **Re-read → write** — every number traced'
].join('\n');

describe('mermaidSources (ADR-0103 D5 — detection, 2026-12-09)', () => {
	it('(a) the RCA text: two indented fences under step 3 → two sources, in document order', () => {
		const sources = mermaidSources(RCA);
		expect(sources).toHaveLength(2);
		expect(sources[0]).toBe('flowchart LR\n  U[User] -->|task| G[React UI]');
		expect(sources[1]).toMatch(/^sequenceDiagram/);
	});
	it('(b) a top-level fence is reported', () => {
		expect(mermaidSources('intro\n\n```mermaid\ngraph TD\n  A-->B\n```')).toEqual(['graph TD\n  A-->B']);
	});
	it('(c) a duplicate diagram appears once', () => {
		expect(mermaidSources('```mermaid\ngraph TD\n  A-->B\n```\n\n```mermaid\ngraph TD\n  A-->B\n```')).toHaveLength(1);
	});
	it('(d) an unterminated fence (mid-stream) is not reported', () => {
		expect(mermaidSources('text\n\n```mermaid\ngraph TD\n  A-->B')).toEqual([]);
	});
	it('(e) `mermaid ` with a trailing space and `MERMAID` uppercase are reported', () => {
		expect(mermaidSources('```mermaid \ngraph TD\n  A-->B\n```')).toHaveLength(1);
		expect(mermaidSources('```MERMAID\ngraph TD\n  A-->B\n```')).toHaveLength(1);
	});
	it('(f) a `js` fence is not a diagram', () => {
		expect(mermaidSources('```js\nconst x = 1;\n```')).toEqual([]);
	});
	it('(g) empty input → no diagrams', () => {
		expect(mermaidSources('')).toEqual([]);
	});
	it('(h) a mermaid fence quoted inside another fence is carved out — never reported', () => {
		const quoted = '````text\n```mermaid\ngraph TD\n  A-->B\n```\n````';
		expect(mermaidSources(quoted)).toEqual([]);
	});
});

describe('markdown-telegram (ADR-0097 D1/D2)', () => {
	it('(a) heading + bold + italic + strike + inline code + link render to exactly those tags and no others', () => {
		const html = htmlOf('# Title\n\n**bold** _it_ ~~st~~ `c` [l](https://a.b)');
		expect(html).toBe('<b>Title</b>\n\n<b>bold</b> <i>it</i> <s>st</s> <code>c</code> <a href="https://a.b">l</a>');
		expect([...html.matchAll(/<\/?([a-z]+)/g)].map((m) => m[1])).toEqual(['b', 'b', 'b', 'b', 'i', 'i', 's', 's', 'code', 'code', 'a', 'a']);
	});

	it('(b) a fenced code block: language class only when named, code text escaped', () => {
		expect(htmlOf('```ts\nlet a = `<b>`\n```')).toBe('<pre><code class="language-ts">let a = `&lt;b&gt;`</code></pre>');
		expect(htmlOf('```\n<a>\n```')).toBe('<pre><code>&lt;a&gt;</code></pre>');
		expect(htmlOf('```\n[a](x)\n```')).toBe('<pre><code>[a](x)</code></pre>'); // no linkify inside code
	});

	it('(c) the agent\'s raw HTML in prose is escaped, never promoted', () => {
		expect(htmlOf('use <b> here and <script>x</script> & <a href="y">z</a>')).toBe('use &lt;b&gt; here and &lt;script&gt;x&lt;/script&gt; &amp; &lt;a href="y"&gt;z&lt;/a&gt;');
	});

	it('(d) link schemes: https → anchor, file:// → label only, #anchor → anchor', () => {
		expect(htmlOf('[a](https://x.y) [f](file:///x) [h](#anchor) [j](javascript:alert(1))')).toBe(
			'<a href="https://x.y">a</a> f <a href="#anchor">h</a> j'
		);
		expect(htmlOf('[m](mailto:a@b.c) [t](tg://user?id=1) [p](tel:+123)')).toBe('<a href="mailto:a@b.c">m</a> <a href="tg://user?id=1">t</a> <a href="tel:+123">p</a>');
	});

	it('(e) lists: bullets, ordered from start: 3, two-space nesting, task prefixes', () => {
		expect(htmlOf('- a\n- b')).toBe('• a\n• b');
		expect(htmlOf('3. a\n4. b')).toBe('3. a\n4. b');
		expect(htmlOf('- a\n  - n\n- b')).toBe('• a\n  • n\n• b');
		expect(htmlOf('- [x] t\n- [ ] u')).toBe('• [x] t\n• [ ] u');
		expect(htmlOf('1. b\n   1. n')).toBe('1. b\n  1. n'); // two spaces per nesting depth, whatever the parent
	});

	it('(f) a table becomes one <pre><code> grid with | separators, a divider and aligned columns', () => {
		const chunks = renderTelegramChunks('| a | bb |\n|---|---|\n| 1 | 2 |');
		expect(chunks).toHaveLength(1);
		expect(chunks[0]!.html).toMatch(/^<pre><code>[\s\S]*<\/code><\/pre>$/);
		expect(chunks[0]!.text).toBe('a | bb\n--- | ---\n1 | 2 '); // the grid keeps its right padding inside <pre>
	});

	it('(g) grouping: 30 paragraphs of 300 chars → every chunk within both limits, tags balanced per chunk', () => {
		const md = Array.from({ length: 30 }, (_, i) => (`p${i} **b** `).padEnd(300, 'x')).join('\n\n');
		const chunks = renderTelegramChunks(md);
		expect(chunks.length).toBeGreaterThan(1);
		for (const c of chunks) {
			expect(telegramHtmlToPlainText(c.html).length).toBeLessThanOrEqual(TELEGRAM_CHUNK_VISIBLE_LIMIT);
			expect(c.html.length).toBeLessThanOrEqual(4_096);
			const openers = c.html.match(/<(b|i|s|code|pre|blockquote|a)[ >]/g)?.length ?? 0;
			const closers = c.html.match(/<\/(b|i|s|code|pre|blockquote|a)>/g)?.length ?? 0;
			expect(openers, c.html.slice(0, 80)).toBe(closers);
		}
		const visible = chunks.map((c) => c.text).join('\n');
		expect(visible.replace(/\s/g, '').length).toBeGreaterThanOrEqual(md.replace(/\s|\*\*/g, '').length);
	});

	it('(h) one 6 000-char fence → ≥ 2 well-formed <pre><code> chunks whose payloads concatenate to the original', () => {
		const code = Array.from({ length: 400 }, (_, i) => `const value${i} = compute(${i}); // line ${i}`).join('\n');
		expect(code.length).toBeGreaterThan(6_000);
		const chunks = renderTelegramChunks('```ts\n' + code + '\n```');
		expect(chunks.length).toBeGreaterThanOrEqual(2);
		const payloads: string[] = [];
		for (const c of chunks) {
			expect(c.html.startsWith('<pre><code class="language-ts">')).toBe(true);
			expect(c.html.endsWith('</code></pre>')).toBe(true);
			expect(c.html.length).toBeLessThanOrEqual(4_096);
			expect(telegramHtmlToPlainText(c.html).length).toBeLessThanOrEqual(TELEGRAM_CHUNK_VISIBLE_LIMIT);
			payloads.push(c.html.slice('<pre><code class="language-ts">'.length, -'</code></pre>'.length));
		}
		expect(payloads.join('')).toBe(code);
	});

	it('(i) a 6 000-char paragraph full of & → no chunk ends with a partial entity', () => {
		const md = 'a & b '.repeat(1_000);
		const chunks = renderTelegramChunks(md);
		expect(chunks.length).toBeGreaterThanOrEqual(2);
		for (const c of chunks) {
			expect(c.html).not.toMatch(/&[^;]*$/);
			expect(c.text).not.toContain('&amp;');
		}
		expect(chunks.map((c) => c.text).join('')).toBe(md);
	});

	it('(j) partial input: an unclosed ** stays literal, an unclosed fence is not a code block', () => {
		expect(htmlOf('Hello **wor')).toBe('Hello **wor');
		expect(htmlOf('a\n```ts\nlet a')).not.toContain('<pre>');
		expect(htmlOf('a\n```ts\nlet a')).toContain('```ts');
	});

	it('(k) telegramHtmlToPlainText: tags stripped, entities decoded, links as label (url)', () => {
		expect(telegramHtmlToPlainText('<b>x</b> &amp; <a href="https://u">l</a>')).toBe('x & l (https://u)');
		expect(telegramHtmlToPlainText('<a href="https://u">https://u</a>')).toBe('https://u');
		expect(telegramHtmlToPlainText('<a href="https://u"></a>')).toBe('https://u');
		expect(telegramHtmlToPlainText('&lt;b&gt; &quot;q&quot; &#32;&#65;&#x42;')).toBe('<b> "q"  AB');
	});

	it('(l) isTelegramParseError: a parse rejection is true, a 429 is false', () => {
		expect(isTelegramParseError({ error_code: 400, description: "Bad Request: can't parse entities: Character '*' is reserved" })).toBe(true);
		expect(isTelegramParseError({ description: 'Bad Request: message text is empty' })).toBe(true);
		expect(isTelegramParseError({ message: 'Bad Request: TEXT must be non-empty' })).toBe(true);
		expect(isTelegramParseError({ message: 'Too Many Requests', error_code: 429 })).toBe(false);
		expect(isTelegramParseError(new Error('boom'))).toBe(false);
		expect(isTelegramParseError(null)).toBe(false);
	});
});

describe('renderTelegramChunks — picture pointers (ADR-0103 D5, 2026-12-09)', () => {
	// Two diagrams: one top-level, one under a list item (the RCA shape).
	const TWO = ['Intro line', '', '```mermaid', 'graph TD', '  A-->B', '```', '', '1. **Step** — diagram:', '   ```mermaid', '   sequenceDiagram', '     A->>B: hi', '   ```', '2. **Done**'].join('\n');
	it('(a) picturePointers: true replaces each closed mermaid block by its pointer line, numbered N of M', () => {
		const chunks = renderTelegramChunks(TWO, 4_000, { picturePointers: true });
		expect(chunks).toHaveLength(1);
		expect(chunks[0]!.html).toContain('📊 diagram 1 of 2 — sent as a picture');
		expect(chunks[0]!.html).toContain('📊 diagram 2 of 2 — sent as a picture');
		expect(chunks[0]!.text).toContain('1. Step — diagram:\n  📊 diagram 2 of 2 — sent as a picture');
		expect(chunks[0]!.html).not.toContain('language-mermaid');
		expect(chunks[0]!.html).not.toContain('graph TD');
	});
	it('(b) picturePointers: false (and the default) leaves the source in a <pre> — today\'s behaviour', () => {
		const off = renderTelegramChunks(TWO, 4_000, { picturePointers: false });
		const dflt = renderTelegramChunks(TWO);
		expect(off).toEqual(dflt);
		expect(off[0]!.html).toContain('<pre><code class="language-mermaid">graph TD');
		expect(off[0]!.html).not.toContain('📊');
	});
	it('(c) one diagram → the pointer carries no counter; the list around it stays intact', () => {
		const one = '1. **Step** — diagram:\n   ```mermaid\n   graph TD\n     A-->B\n   ```\n2. **Done**';
		const chunks = renderTelegramChunks(one, 4_000, { picturePointers: true });
		expect(chunks[0]!.html).toContain('📊 diagram — sent as a picture');
		expect(chunks[0]!.text).toContain('1. Step — diagram:\n  📊 diagram — sent as a picture\n2. Done');
	});
	it('(d) an unterminated fence is never replaced — it stays literal', () => {
		const open = 'text\n\n```mermaid\ngraph TD\n  A-->B';
		expect(renderTelegramChunks(open, 4_000, { picturePointers: true })[0]!.html).toContain('graph TD');
	});
});
