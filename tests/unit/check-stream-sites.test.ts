/**
 * ADR-0152 D4 — Wave 1 task 1.3-T: the "no private stream" gate's self-test.
 * Pins: a planted stray is reported exactly (file:line) while an
 * allowlisted site is not; a clean tree reports nothing; the REAL src/
 * tree reports nothing (the regression pin for D4); the CLI exits 0 on
 * the tree and 1 on a planted stray; the allowlist holds the wire modules
 * (plus Wave 1's one transitional site, removed by task 2.1).
 *
 * @vitest-environment node — import.meta.url must be a file: URL for REPO
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scanStreamSites, STREAM_SITE_ALLOWLIST } from '../../scripts/check-stream-sites.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(REPO, 'scripts', 'check-stream-sites.mjs');

const WIRE = ['src/lib/services/floor/stream-hub.svelte.ts', 'src/lib/services/floor/glass-wire.svelte.ts'];

const temps: string[] = [];
function tree(): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-stream-sites-'));
	temps.push(dir);
	return dir;
}
function put(root: string, rel: string, lines: string[]): void {
	const full = join(root, rel);
	mkdirSync(full.slice(0, full.lastIndexOf('/')), { recursive: true });
	writeFileSync(full, lines.join('\n'));
}

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('check-stream-sites — the no-private-stream gate (ADR-0152 D4, 1.3-T)', () => {
	it('reports exactly the stray as file:line; an allowlisted wire site is not a finding', () => {
		const root = tree();
		put(root, WIRE[0]!, ["const es = new EventSource(url);"]);
		put(root, 'src/lib/components/panel/Panel.svelte', [
			'<script lang="ts">',
			'	// a comment mentioning new EventSource( still counts — the gate is textual',
			'	const source = new EventSource("/api/other");',
			'</script>'
		]);
		put(root, 'src/lib/components/panel/Clean.ts', ['export const x = new Other();']);
		put(root, 'src/routes/api/x/+server.ts', ['export const GET = () => new Response();']);
		put(root, 'node_modules/pkg/index.ts', ['new EventSource("ignored")']);
		put(root, 'src/lib/components/panel/README.md', ['new EventSource( not scanned']);
		// the gate is a textual grep by design (Tasks 1.3): the comment on
		// line 2 is a finding too — say "EventSource" without the paren
		expect(scanStreamSites(root, WIRE)).toEqual(['src/lib/components/panel/Panel.svelte:2', 'src/lib/components/panel/Panel.svelte:3']);
	});

	it('a clean tree reports nothing', () => {
		const root = tree();
		put(root, WIRE[0]!, ["const es = new EventSource(url);"]);
		put(root, WIRE[1]!, ["const es = new EventSource(url);"]);
		put(root, 'src/lib/a.ts', ['export const a = 1;']);
		expect(scanStreamSites(root, WIRE)).toEqual([]);
	});

	it('every stray is listed, sorted, with the right line numbers', () => {
		const root = tree();
		put(root, 'src/lib/b.ts', ['x', 'new EventSource("b")']);
		put(root, 'src/lib/a.ts', ['new EventSource("a")', 'y', 'new EventSource("a2")']);
		put(root, 'src/deep/c.svelte', ['<script>', '	const s = new EventSource("/c");', '</script>']);
		expect(scanStreamSites(root, WIRE)).toEqual(['src/deep/c.svelte:2', 'src/lib/a.ts:1', 'src/lib/a.ts:3', 'src/lib/b.ts:2']);
	});

	it('the REAL src/ tree has no EventSource outside the allowlist (D4 regression pin)', () => {
		// exactly the two wire modules, nothing else (ADR-0152 D4)
		expect(STREAM_SITE_ALLOWLIST).toEqual(WIRE);
		expect(scanStreamSites(REPO)).toEqual([]);
	});

	it('the CLI exits 0 on the tree and 1 on a planted stray', () => {
		const ok = spawnSync(process.execPath, [SCRIPT, REPO], { encoding: 'utf8' });
		expect(ok.status).toBe(0);
		expect(ok.stdout).toContain('check-stream-sites');
		const root = tree();
		put(root, 'src/lib/stray.ts', ['new EventSource("/x")']);
		const bad = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
		expect(bad.status).toBe(1);
		expect(bad.stderr).toContain('src/lib/stray.ts:1');
	});
});