/**
 * Layout-scale zoom (ADR-0041 amendment, 2026-10-31): the zoom knob stops
 * being documentElement CSS zoom — which broke YouTube's own seek-preview
 * math by exactly the zoom factor (54:58 vs 1:08:44 at zoom 0.8) — and
 * becomes LAYOUT SCALE: the emulated viewport is box/zoom, the mirror's
 * contain-fit does the visual shrinking, and page-side geometry stays in
 * ONE consistent coordinate space. CSS zoom is retired from the registry.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { browserRegistry, clampZoom, layoutViewport } from '$lib/server/browser/registry.js';
import { readdirSync, readFileSync } from 'node:fs';

const opened: string[] = [];
afterAll(async () => {
	for (const id of opened) await browserRegistry.close(id);
});

describe('layoutViewport (pure: box/zoom, clamped)', () => {
	it('divides the panel box by the zoom', () => {
		expect(layoutViewport(773, 859, 0.8)).toEqual({ width: 966, height: 1074 });
		expect(layoutViewport(800, 600, 0.5)).toEqual({ width: 1600, height: 1200 });
	});

	it('is the identity at zoom 1 (disabled knob)', () => {
		expect(layoutViewport(773, 859, 1)).toEqual({ width: 773, height: 859 });
	});

	it('keeps the wire clamps (200/120 min, 8192 max)', () => {
		expect(layoutViewport(100, 100, 0.5)).toEqual({ width: 200, height: 200 });
		expect(layoutViewport(8000, 8000, 0.5)).toEqual({ width: 8192, height: 8192 });
	});
});

describe('CSS zoom retirement (source pins)', () => {
	// ADR-0095 1.3-T/1.4-T: the registry is now a folder of modules. The
	// retirement is pinned on all of them; the two positive blocks follow their
	// owners — setZoom is a page verb, applyPanelViewport lives in viewport.ts.
	const dir = 'src/lib/server/browser/';
	const all = readdirSync(dir).sort().map((f) => readFileSync(dir + f, 'utf8')).join('\n');
	const src = readFileSync(dir + 'page-verbs.ts', 'utf8');
	const vp = readFileSync(dir + 'viewport.ts', 'utf8');
	it('the registry no longer injects documentElement CSS zoom', () => {
		expect(all).not.toContain('document.documentElement.style.zoom');
		expect(all).not.toContain('DOMContentLoaded');
		expect(all).not.toContain('contentZoomScript');
		expect(all).not.toContain('applyZoomToAttached');
	});
	it('setZoom re-applies the panel viewport (the layout scale rides the resize)', () => {
		const i = src.indexOf('async function setZoom');
		const block = src.slice(i, src.indexOf('\n}', i) + 2);
		expect(block).toContain('applyPanelViewport');
	});
	it('applyPanelViewport applies the LAYOUT viewport, not the raw box', () => {
		const i = vp.indexOf('async function applyPanelViewport');
		const block = vp.slice(i, vp.indexOf('\n}', i) + 2);
		expect(block).toContain('layoutViewport(');
	});
});

describe('setZoom live behavior (real headless session)', () => {
	it('zoom 0.8 lays the page out at box/0.8 with NO CSS zoom on the page', { timeout: 120_000 }, async () => {
		const port = 9531;
		const info = await browserRegistry.open({ spawnMcp: false, port, headless: true });
		opened.push(info.id);
		await browserRegistry.setViewport(info.id, 800, 600);
		await browserRegistry.setZoom(info.id, 0.8);
		const e = (browserRegistry as unknown as { peek(id: string): { tabs: Map<string, { page?: { evaluate: (s: string) => Promise<unknown> } }> } }).peek(info.id);
		const page = [...e.tabs.values()][0]?.page;
		expect(page).toBeTruthy();
		const inner = (await page!.evaluate('window.innerWidth')) as number;
		expect(inner).toBe(1000); // 800 / 0.8
		const zoomStyle = (await page!.evaluate('document.documentElement.style.zoom')) as string;
		expect(zoomStyle).toBe('');
	});
});

describe('clampZoom keeps the wire bounds', () => {
	it('accepts 0.5..1.25, rejects the rest', () => {
		expect(clampZoom(0.8)).toBe(0.8);
		expect(clampZoom(1.26)).toBeNull();
	});
});
