/**
 * Differential corpus — `marked` (the reference reader the Telegram door
 * uses) vs `renderMarkdown` on a block written under a list item
 * (ADR-0103 D4, task 1.3-T). This is the ONLY file that imports `marked`
 * (root devDependency, BC-6).
 *
 * Each fixture is pinned twice: (1) the reference — `marked.lexer` nests a
 * token of the expected kind INSIDE the `list_item`; (2) ours — the block
 * renders as a real block, never glued into the item text and never inside
 * a `<code>` span. Fences render inside the `<li>` (D2); a heading, quote,
 * rule or table ENDS the item and renders as its own block after the list
 * (D1 — the block-starter rule; Tasks.md 1.1-T e).
 */

import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '$lib/utils/markdown';

type Token = { type: string; tokens?: Token[]; items?: Token[] };

/** Every token in reading order — list items AND their inline tokens. */
function flatten(tokens: Token[] | undefined): Token[] {
	const out: Token[] = [];
	for (const t of tokens ?? []) {
		out.push(t);
		out.push(...flatten(t.items), ...flatten(t.tokens));
	}
	return out;
}

/** Block tokens nested inside any list_item of the reference read. */
function nestedBlockKinds(markdown: string): string[] {
	const items = flatten(marked.lexer(markdown) as Token[]).filter((t) => t.type === 'list_item');
	return items.flatMap((it) => (it.tokens ?? []).map((t) => t.type));
}

/** Text of every <li>, open to close (nesting-aware). */
function liTexts(html: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let start = -1;
	for (let i = 0; i < html.length; i++) {
		if (html.startsWith('<li>', i)) {
			if (depth === 0) start = i + 4;
			depth++;
			i += 3;
		} else if (html.startsWith('</li>', i)) {
			depth--;
			if (depth === 0) out.push(html.slice(start, i));
			i += 4;
		}
	}
	return out;
}

/** Where the item's block sits in OUR render. */
const SITE = {
	INSIDE: 'inside the <li>',
	AFTER: 'as its own block after the list'
} as const;

interface Fixture {
	kind: string; // expected reference token type
	block: string; // the block's lines, indented for a root item
	inOurs: string; // a fragment only the rendered block contains
	site: (typeof SITE)[keyof typeof SITE];
}

const FIXTURES: Fixture[] = [
	{ kind: 'code', block: '   ```js\n   const x = 1;\n   ```', inOurs: '<pre><code>const x = 1;</code></pre>', site: SITE.INSIDE },
	{ kind: 'code', block: '   ```mermaid\n   graph TD\n     A-->B\n   ```', inOurs: 'class="mermaid-diagram"', site: SITE.INSIDE },
	{ kind: 'heading', block: '   ## Head', inOurs: '<h2>Head</h2>', site: SITE.AFTER },
	{ kind: 'blockquote', block: '   > quoted', inOurs: '<blockquote><p>quoted</p></blockquote>', site: SITE.AFTER },
	// *** not ---: a rule of dashes after a text line is a setext underline in the reference.
	{ kind: 'hr', block: '   ***', inOurs: '<hr />', site: SITE.AFTER },
	{ kind: 'table', block: '   | h | i |\n   |---|---|\n   | c | d |', inOurs: '<table>', site: SITE.AFTER }
];

const HOMES: Array<[string, (block: string) => string, number]> = [
	['under an ordered item', (b) => ['1. item', b, '2. next'].join('\n'), 1],
	['under a bullet', (b) => ['- item', b, '- next'].join('\n'), 1],
	['under a two-deep bullet', (b) => ['- top', '  - inner', '    ' + b.replace(/\n   /g, '\n      '), '  - next'].join('\n'), 2]
];

describe('blocks under a list item — marked nests them, renderMarkdown keeps them blocks (2026-12-09, ADR-0103 D4)', () => {
	for (const [home, build, owner] of HOMES) {
		for (const f of FIXTURES) {
			it(`${f.kind === 'code' && f.inOurs.includes('mermaid') ? 'mermaid fence' : f.kind} ${home} — marked nests it, renderMarkdown keeps it a block`, () => {
				const md = build(f.block);
				// (1) The reference pin: the block token lives inside the OWNING list_item.
				const items = flatten(marked.lexer(md) as Token[]).filter((t) => t.type === 'list_item');
				expect(items.length, 'reference list items').toBeGreaterThanOrEqual(owner);
				expect((items[owner - 1]?.tokens ?? []).map((t) => t.type)).toContain(f.kind);

				// (2) Ours: a real block, not item text, not a code span.
				const out = renderMarkdown(md);
				const lis = liTexts(out);
				// A fence keeps the run open (list whole); a block that ends the item
				// closes the list — the trailing marker then opens a new one.
				const whole = f.site === SITE.INSIDE;
				if (whole) expect(lis.length, 'our list is not split').toBe(owner === 1 ? 2 : 1); // two-deep: one root item carrying the nested list
				const nested = owner === 1 ? [] : liTexts(lis[0] as string);
				if (owner === 2 && whole) expect(nested.length, 'the nested list is not split').toBe(2);
				const ownerLi = owner === 1 ? lis[0] as string : (nested[0] as string);
				const before = f.site === SITE.INSIDE ? ownerLi : out.slice(0, out.indexOf(f.inOurs));
				expect(out, `${f.kind} renders ${f.site}`).toContain(f.inOurs);
				if (f.site === SITE.INSIDE) expect(ownerLi).toContain(f.inOurs);
				else {
					expect(ownerLi).not.toContain(f.inOurs);
					expect(ownerLi).not.toContain(f.block.trim().split('\n')[0]); // the item text stops before the block
				}
				expect(before).not.toContain('<code>```');
				expect(out).not.toContain('<code>```');
			});
		}
	}
});
