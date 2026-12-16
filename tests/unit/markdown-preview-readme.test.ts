
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderPreviewMarkdown, renderMarkdown } from '$lib/utils/markdown';

// Pins the REAL repo README (2026-11-09 details→HTML conversion; tables and
// command reference reworked 2026-12-15/16 in 1bad9952 / 26285c61) through the
// preview path — the file that motivated the wider formatting sweep. Literal
// pins name what the README carries today; the shape pins (no escaped tags,
// strict path inert) are the ones that guard the renderer.
const readme = readFileSync('README.md', 'utf8');

describe('renderPreviewMarkdown — real README.md (wider sweep pin)', () => {
	it('renders details tables as markup, not literal tags', () => {
		const html = renderPreviewMarkdown(readme);
		expect(html).toContain('<table>');
		expect(html).toContain('<th>Command / Flag</th>');
		expect(html).toContain('<th>Variable</th>');
		expect(html).toContain('<summary><strong>Commands &amp;amp; flags reference</strong></summary>'); // source `&amp;` is text, so it is escaped once more
		// no escaped block tags anywhere
		expect(html).not.toContain('&lt;table');
		expect(html).not.toContain('&lt;details');
	});

	it('renders details lists and command blocks as markup', () => {
		const html = renderPreviewMarkdown(readme);
		expect(html).toContain('<ul><li><code>/dsi-prompts</code>');
		expect(html).toContain('<pre><code>npx -y @deepseek-insight/dsi@latest dsh --sync');
		expect(html).not.toContain('&lt;pre&gt;');
	});

	it('mermaid fences stay source placeholders, never revived markup', () => {
		const html = renderPreviewMarkdown(readme);
		expect(html).toContain('mermaid-diagram');
	});

	it('strict chat path keeps the README HTML inert (chat parity)', () => {
		const html = renderMarkdown(readme);
		// every <details>/<summary> wrapper is escaped as text on the chat path
		expect(html).toContain('&lt;details&gt;');
		expect(html).toContain('&lt;summary&gt;&lt;strong&gt;Commands &amp;amp; flags reference');
		expect(html).not.toMatch(/<details/);
		expect(html).not.toMatch(/<summary/);
		// the README carries no literal <table> any more — its tables are markdown, so they
		// render on both paths; the inert pins are the literal <details>/<summary> wrappers
		expect(readme).not.toContain('<table>');
		expect(html).toContain('<table>'); // markdown tables still render in chat
	});
});
