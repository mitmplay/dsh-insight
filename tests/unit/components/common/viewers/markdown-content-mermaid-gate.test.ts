/**
 * MarkdownContent mermaid gate (ADR-0103 D3, task 1.2-T): `hasMermaid`
 * tolerates indentation, so a diagram fenced UNDER a list item still
 * triggers the lazy runtime pass — and a reply with no fence never
 * imports mermaid. $app/environment is mocked browser:true; the runtime is
 * a vi mock that records initialize/render.
 */

import { flushSync } from 'svelte';
import { mount, unmount } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MarkdownContent from '$lib/components/common/viewers/MarkdownContent.svelte';
import { renderMarkdown } from '$lib/utils/markdown';

vi.mock('$app/environment', () => ({
	browser: true,
	dev: false,
	building: false,
	version: 'test'
}));

const mermaidRender = vi.fn(async (_id: string, _source: string) => ({ svg: '<svg data-swapped="true"></svg>' }));
const mermaidInitialize = vi.fn();

vi.mock('mermaid', () => ({
	default: {
		initialize: (...args: unknown[]) => mermaidInitialize(...args),
		render: (...args: unknown[]) => mermaidRender(...(args as [string, string]))
	}
}));

const SOURCE = 'graph TD' + '\n' + '  A-->B';
/** A reply whose ONLY mermaid fence is indented under an ordered item. */
const INDENTED = ['1. **One** — text', '2. **Two** — text', '3. **Three** — diagram:', '   ```mermaid', '   ' + SOURCE.split('\n').join('\n   '), '   ```', '4. **Four**'].join('\n');

async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) {
		flushSync();
		await new Promise((r) => setTimeout(r, 0));
		await Promise.resolve();
	}
	flushSync();
}

function mountReply(content: string): { target: HTMLElement; unmount(): void } {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const comp = mount(MarkdownContent, { target, props: { content } });
	return { target, unmount: () => unmount(comp) };
}

describe('MarkdownContent — mermaid gate tolerates an indented fence (2026-12-09, ADR-0103 D3)', () => {
	beforeEach(() => {
		mermaidRender.mockClear();
		mermaidInitialize.mockClear();
	});

	it('a fence indented under an ordered item: placeholder sits in the <li>, the runtime loads, render runs once on its source', async () => {
		// The fixture first, through the real emitter — the placeholder must
		// be inside the item for this test to mean anything.
		const html = renderMarkdown(INDENTED);
		expect(html).toMatch(/<li>[^]*?<div class="mermaid-diagram"/);

		const { target, unmount } = mountReply(INDENTED);
		await settle();
		const diagram = target.querySelector('li .mermaid-diagram');
		expect(diagram).not.toBeNull();
		expect(diagram?.getAttribute('data-processed')).toBe('true');
		expect(mermaidInitialize).toHaveBeenCalledTimes(1);
		// 2026-12-29: a failed parse must come back as a throw, never as a
		// stray error diagram left on document.body.
		expect(mermaidInitialize.mock.calls[0]?.[0]).toMatchObject({ suppressErrorRendering: true });
		expect(mermaidRender).toHaveBeenCalledTimes(1);
		expect(mermaidRender.mock.calls[0]?.[1]).toBe(SOURCE); // indent stripped
		expect(target.querySelector('svg[data-swapped="true"]')).not.toBeNull();
		unmount();
	});

	it('a reply with no fence never imports the runtime', async () => {
		const { unmount } = mountReply('## Heading' + '\n\n' + '- plain' + '\n' + '  - nested text');
		await settle();
		expect(mermaidInitialize).not.toHaveBeenCalled();
		expect(mermaidRender).not.toHaveBeenCalled();
		unmount();
	});

	it('a failed render shows the inline error box and leaves nothing on document.body', async () => {
		mermaidRender.mockRejectedValueOnce(new Error('Parse error on line 2\n  ...detail'));
		const { target, unmount } = mountReply('```mermaid\n' + SOURCE + '\n```');
		await settle();
		const diagram = target.querySelector('.mermaid-diagram');
		expect(diagram?.getAttribute('data-processed')).toBe('true');
		expect(diagram?.textContent).toContain('Mermaid render error: Error: Parse error on line 2');
		expect(diagram?.textContent).not.toContain('detail'); // first line only
		expect(document.body.querySelector('[id^="dmmd-"]')).toBeNull();
		unmount();
	});
});
