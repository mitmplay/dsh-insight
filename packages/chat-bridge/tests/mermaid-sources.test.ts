import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { PICTURE_POINTER, isClosedFence, mermaidSources, picturePointerLabel } from '../src/mermaid-sources.ts';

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

// Moved verbatim from telegram-bot/tests/markdown-telegram.test.ts (ADR-0125 D1, task 1.1-T):
// the finder now lives here, so its cases do too.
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

// Moved verbatim from telegram-bot/tests/markdown-telegram-coverage.test.ts (the tilde-fence cases of its
// 'indented code blocks and tilde fences' test — ADR-0125 D1, task 1.1-T).
describe('mermaidSources — indented code and tilde fences (coverage)', () => {
	it('an indented block is not a fence; a closed ~~~mermaid fence is a source, an unclosed one is not', () => {
		expect(mermaidSources('    graph TD\n      A-->B')).toEqual([]);
		expect(mermaidSources('~~~mermaid\ngraph TD\n  A-->B\n~~~')).toEqual(['graph TD\n  A-->B']);
		expect(mermaidSources('~~~mermaid\ngraph TD')).toEqual([]);
	});
});

describe('picturePointerLabel (ADR-0125 D1 — the label both doors share)', () => {
	it('a reply with ONE diagram → the plain pointer constant', () => {
		expect(picturePointerLabel(['a'], 'a')).toBe(PICTURE_POINTER);
		expect(PICTURE_POINTER).toBe('📊 diagram — sent as a picture');
	});
	it('a reply with TWO diagrams → each names its position', () => {
		expect(picturePointerLabel(['a', 'b'], 'a')).toBe('📊 diagram 1 of 2 — sent as a picture');
		expect(picturePointerLabel(['a', 'b'], 'b')).toBe('📊 diagram 2 of 2 — sent as a picture');
	});
	it('the label needs no marker escaping: no `*`, `_`, `~`, `<`, `>` or backtick in it', () => {
		for (const label of [PICTURE_POINTER, picturePointerLabel(['a', 'b'], 'b')]) expect(label).not.toMatch(/[*_~<>`]/);
	});
});

describe('mermaid-sources — module purity gate (task 1.1-T)', () => {
	it('the module imports `marked` and nothing else (pure, no I/O, no platform)', () => {
		const text = readFileSync(join(import.meta.dirname, '../src/mermaid-sources.ts'), 'utf8');
		const froms = [...text.matchAll(/^import[^\n]*\bfrom\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!);
		expect(froms).toEqual(['marked']);
		expect(text).not.toMatch(/^import\s+['"]/m); // no side-effect import either
	});
});
