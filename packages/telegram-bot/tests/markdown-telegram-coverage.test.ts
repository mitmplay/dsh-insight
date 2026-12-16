import { marked } from 'marked';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	TELEGRAM_HTML_LIMIT,
	isTelegramParseError,
	renderTelegramChunks,
	splitTelegramHtmlChunks,
	telegramHtmlToPlainText
} from '../src/markdown-telegram.ts';
import { mermaidSources } from '@deepseek-insight/chat-bridge/mermaid-sources.ts'; // import path only (ADR-0125 D1)

const htmlOf = (md: string): string => renderTelegramChunks(md).map((c) => c.html).join('\n\n');

afterEach(() => {
	vi.restoreAllMocks();
});

describe('markdown-telegram — inline tokens and links coverage', () => {
	it('renders hard line breaks (br) and escaped punctuation (escape)', () => {
		expect(htmlOf('line one  \nline two')).toBe('line one\nline two');
		expect(htmlOf('line one\\\nline two')).toBe('line one\nline two');
		expect(htmlOf('\\*not bold\\* \\[not link\\] \\<tag\\>')).toBe('*not bold* [not link] &lt;tag&gt;');
	});

	it('renders images, empty-label links falling back to href, and empty-href links collapsing to label', () => {
		expect(htmlOf('![alt text](https://example.com/a.png)')).toBe('<a href="https://example.com/a.png">alt text</a>');
		expect(htmlOf('![](https://example.com/a.png)')).toBe('<a href="https://example.com/a.png">https://example.com/a.png</a>');
		expect(htmlOf('![local](file:///tmp/x.png)')).toBe('local');
		expect(htmlOf('[](https://example.com/q?a=1&b=2)')).toBe(
			'<a href="https://example.com/q?a=1&amp;b=2">https://example.com/q?a=1&amp;b=2</a>'
		);
		expect(htmlOf('[orphan]()')).toBe('orphan');
	});

	it('falls back to escaped token text when a link token has no nested tokens', () => {
		const tokens = [
			{
				type: 'paragraph',
				raw: '[a<b](https://x.y)',
				text: '[a<b](https://x.y)',
				tokens: [{ type: 'link', raw: '[a<b](https://x.y)', href: 'https://x.y', text: 'a<b' }]
			}
		];
		vi.spyOn(marked, 'lexer').mockReturnValueOnce(tokens as unknown as ReturnType<typeof marked.lexer>);
		expect(htmlOf('stub')).toBe('<a href="https://x.y">a&lt;b</a>');
	});

	it('escapes unknown inline tokens using text when present and raw when text is absent', () => {
		const tokens = [
			{
				type: 'paragraph',
				raw: 'x',
				text: 'x',
				tokens: [
					{ type: 'custom_with_text', raw: '<raw1>', text: 'a&b' },
					{ type: 'custom_raw_only', raw: '<raw2>' }
				]
			}
		];
		vi.spyOn(marked, 'lexer').mockReturnValueOnce(tokens as unknown as ReturnType<typeof marked.lexer>);
		expect(htmlOf('stub')).toBe('a&amp;b&lt;raw2&gt;');
	});
});

describe('markdown-telegram — block tokens, lists, blockquotes, tables, fences coverage', () => {
	it('renders blockquotes including multi-paragraph, nested, and empty blockquotes', () => {
		expect(htmlOf('> first **bold**\n>\n> second')).toBe('<blockquote>first <b>bold</b>\n\nsecond</blockquote>');
		expect(htmlOf('> outer\n>> inner')).toBe('<blockquote>outer\n\n<blockquote>inner</blockquote></blockquote>');
		expect(htmlOf('>')).toBe('<blockquote></blockquote>');
	});

	it('handles empty list items and re-lexes blockTokens when tokens is empty but text is set', () => {
		expect(htmlOf('- \n- second')).toBe('• \n• second');
		const tokens = [
			{
				type: 'list',
				raw: '- **relex**',
				ordered: false,
				start: '',
				loose: false,
				items: [{ type: 'list_item', raw: '- **relex**', task: false, loose: false, text: '**relex**', tokens: [] }]
			}
		];
		vi.spyOn(marked, 'lexer').mockReturnValueOnce(tokens as unknown as ReturnType<typeof marked.lexer>);
		expect(htmlOf('stub')).toBe('• <b>relex</b>');
	});

	it('renders loose lists with blank lines in multi-paragraph items and item.loose on tight lists', () => {
		expect(htmlOf('- first\n\n  continued\n\n- second')).toBe('• first\n\n  continued\n• second');
		const tokens = [
			{
				type: 'list',
				raw: '- a',
				ordered: false,
				start: '',
				loose: false,
				items: [
					{
						type: 'list_item',
						raw: '- a',
						task: false,
						loose: true,
						text: 'a\n\nb',
						tokens: [
							{ type: 'paragraph', raw: 'a', text: 'a', tokens: [{ type: 'text', raw: 'a', text: 'a' }] },
							{ type: 'paragraph', raw: 'b', text: 'b', tokens: [{ type: 'text', raw: 'b', text: 'b' }] }
						]
					}
				]
			}
		];
		vi.spyOn(marked, 'lexer').mockReturnValueOnce(tokens as unknown as ReturnType<typeof marked.lexer>);
		expect(htmlOf('stub')).toBe('• a\n\n  b');
	});

	it('treats indented code blocks as non-fences and handles tilde fences', () => {
		const indented = htmlOf('    const x = 1;');
		expect(indented).toBe('const x = 1;');
		expect(indented).not.toContain('<pre>');
		expect(mermaidSources('    graph TD\n      A-->B')).toEqual([]);
		expect(htmlOf('~~~ts\nlet x = 1;\n~~~')).toBe('<pre><code class="language-ts">let x = 1;</code></pre>');
		expect(mermaidSources('~~~mermaid\ngraph TD\n  A-->B\n~~~')).toEqual(['graph TD\n  A-->B']);
		expect(mermaidSources('~~~mermaid\ngraph TD')).toEqual([]);
	});

	it('escapes default block tokens (block HTML, def) and omits horizontal rules', () => {
		expect(htmlOf('<div>hello & world</div>')).toBe('&lt;div&gt;hello &amp; world&lt;/div&gt;');
		expect(htmlOf('[ref]: https://example.com')).toBe('[ref]: https://example.com');
		expect(renderTelegramChunks('---')).toEqual([]);
		expect(htmlOf('above\n\n---\n\nbelow')).toBe('above\n\nbelow');
	});

	it('handles empty table cells, tokenless cells, and short table rows', () => {
		const emptyCells = renderTelegramChunks('| a |  |\n|---|---|\n| 1 |  |');
		expect(emptyCells).toHaveLength(1);
		expect(emptyCells[0]!.text).toBe('a | \n--- | ---\n1 | ');

		const tokens = [
			{
				type: 'table',
				raw: '',
				header: [
					{ text: 'col1', tokens: [] },
					{ text: 'col2', tokens: [] }
				],
				rows: [[{ text: 'v<1', tokens: [] }]]
			}
		];
		vi.spyOn(marked, 'lexer').mockReturnValueOnce(tokens as unknown as ReturnType<typeof marked.lexer>);
		const chunks = renderTelegramChunks('stub');
		expect(chunks).toHaveLength(1);
		expect(chunks[0]!.text).toBe('col1 | col2\n---- | ----\nv<1 ');
	});

	it('joins consecutive top-level text blocks with a single newline', () => {
		const tokens = [
			{ type: 'text', raw: 'first', text: 'first', tokens: [{ type: 'text', raw: 'first', text: 'first' }] },
			{ type: 'text', raw: 'second', text: 'second', tokens: [{ type: 'text', raw: 'second', text: 'second' }] }
		];
		vi.spyOn(marked, 'lexer').mockReturnValueOnce(tokens as unknown as ReturnType<typeof marked.lexer>);
		const chunks = renderTelegramChunks('stub');
		expect(chunks).toEqual([{ html: 'first\nsecond', text: 'first\nsecond' }]);
	});
});

describe('markdown-telegram — isTelegramParseError and entity decoding edge cases', () => {
	it('returns false for non-objects and objects without string description or message', () => {
		expect(isTelegramParseError(undefined)).toBe(false);
		expect(isTelegramParseError('parse entities')).toBe(false);
		expect(isTelegramParseError({})).toBe(false);
		expect(isTelegramParseError({ description: 400, message: null })).toBe(false);
		expect(isTelegramParseError({ description: "Bad Request: can't find end of the entity starting at byte offset 5" })).toBe(true);
		expect(isTelegramParseError({ message: 'failed to parse entities' })).toBe(true);
	});

	it('decodes link href entities when converting to plain text', () => {
		expect(telegramHtmlToPlainText('<a href="https://a.b?x=1&amp;y=2"><b>go</b></a>')).toBe('go (https://a.b?x=1&y=2)');
	});
});

describe('markdown-telegram — splitTelegramHtmlChunks edge cases', () => {
	it('returns the input unchanged when both html and visible lengths fit', () => {
		expect(splitTelegramHtmlChunks('<b>short</b>')).toEqual(['<b>short</b>']);
		expect(splitTelegramHtmlChunks('<b>short</b>', 5)).toEqual(['<b>short</b>']);
	});

	it('closes tags from opened and flushes when visibleRoom hits zero with non-empty body', () => {
		const chunks = splitTelegramHtmlChunks('<b>hello</b><b>world</b>', 5);
		expect(chunks).toEqual(['<b>hello</b><b></b>', '<b>world</b>']);
		expect(chunks.map(telegramHtmlToPlainText).join('')).toBe('helloworld');

		const nested = splitTelegramHtmlChunks('<b><i>hi</i></b><b>ok</b>', 2);
		expect(nested.length).toBeGreaterThanOrEqual(2);
		expect(nested.map(telegramHtmlToPlainText).join('')).toBe('hiok');

		const acrossChunks = splitTelegramHtmlChunks('<b>hello world</b>', 5);
		expect(acrossChunks.length).toBeGreaterThanOrEqual(2);
		expect(acrossChunks.map(telegramHtmlToPlainText).join('')).toBe('hello world');

		const mismatched = splitTelegramHtmlChunks('<b>hi</i></b><b>ok</b>', 2);
		expect(mismatched.map(telegramHtmlToPlainText).join('')).toBe('hiok');
	});

	it('flushes body when htmlRoom <= 0, drops oversized prefix re-open, and skips its orphan closer', () => {
		const longOpen = `<a href="https://example.com/${'x'.repeat(4063)}">`;
		expect(longOpen.length).toBe(4094);
		const chunks = splitTelegramHtmlChunks(`${longOpen}ab</a>`);
		expect(chunks).toEqual([`${longOpen}</a>`, 'ab']);
		expect(chunks[1]).not.toContain('</a>');
	});

	it('forces single-unit progress on degenerate limit 0 and when htmlRoom cannot fit one entity', () => {
		expect(splitTelegramHtmlChunks('&amp;b', 0)).toEqual(['&amp;', 'b']);

		const nearFull = `<a href="https://example.com/${'x'.repeat(4060)}">`;
		expect(nearFull.length).toBe(4091);
		const entityChunks = splitTelegramHtmlChunks(`${nearFull}&amp;</a>`);
		expect(entityChunks.length).toBe(1);
		expect(entityChunks[0]).toContain('&amp;');
		expect(entityChunks[0]).not.toMatch(/&[^;]*$/);
	});

	it('flushes current body before adding an opening tag that would exceed TELEGRAM_HTML_LIMIT', () => {
		const prefix = '&amp;'.repeat(818);
		expect(prefix.length).toBe(4090);
		const chunks = splitTelegramHtmlChunks(`${prefix}<b>hi</b>`);
		expect(chunks).toEqual([prefix, '<b>hi</b>']);
		for (const c of chunks) expect(c.length).toBeLessThanOrEqual(TELEGRAM_HTML_LIMIT);
	});

	it('returns original html when all tokens are dropped leaving empty body and empty parts', () => {
		const orphan = `</${'a'.repeat(4096)}>`;
		expect(orphan.length).toBeGreaterThan(TELEGRAM_HTML_LIMIT);
		expect(splitTelegramHtmlChunks(orphan)).toEqual([orphan]);
	});

	it('prefers a newline in the second half of the window and ignores one in the first half', () => {
		expect(splitTelegramHtmlChunks('123456\n7890', 8)).toEqual(['123456\n', '7890']);
		expect(splitTelegramHtmlChunks('12\n34567890', 8)).toEqual(['12\n34567', '890']);
	});
});
