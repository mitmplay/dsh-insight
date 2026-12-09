/**
 * ADR-0041 D3 — seed-after-resize. A viewport POST on a SILENT page must
 * end with a FRESH painted ring: the screencast speaks only on page
 * change, so without the seed a static page keeps the old-aspect frame
 * letterboxed on the panel forever (the operator's black bands). Real
 * (headless-default) chromium, spawnMcp off — the brain is not under
 * test (the browser-registry-tabs.test.ts pattern).
 */
import { afterAll, describe, expect, it } from 'vitest';

import { browserRegistry } from '$lib/server/browser/registry.js';
import { state } from '$lib/server/browser/entry-state.js';

const opened: string[] = [];

afterAll(async () => {
	// Teardown is not the subject: closeEntry's context.close() has no
	// ceiling and was observed wedging on a headless glass after a resize
	// (2026-12-09: the 10s default hook budget expired and failed the FILE
	// on top of the real assertion). Bound every close; vitest's exit handlers
	// reap whatever browser is left behind.
	for (const id of opened) {
		const t0 = Date.now();
		const pid = state().entries.get(id)?.pid ?? null;
		const closed = await Promise.race([
			browserRegistry.close(id).then(() => true, () => false),
			new Promise<false>((res) => setTimeout(() => res(false), 8_000))
		]);
		console.log('[teardown] close', id.slice(0, 8), closed ? 'ok' : 'WEDGED (pid killed)', (Date.now() - t0) + 'ms');
		if (!closed && pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
	}
}, 120_000);

describe('browser registry — seed after resize (ADR-0041 D3)', () => {
	it('a viewport POST on a silent static page repaints the ring (fresh frame or resize seed)', async () => {
		const info = await browserRegistry.open({ spawnMcp: false, port: 9498 + opened.length * 3, url: 'data:text/html,<title>still</title>static' });
		opened.push(info.id);
		// the first-frame contract guarantees a birth frame; record its seq
		const before = browserRegistry.relay(info.id).latestFrame();
		expect(before).not.toBeNull();
		// a STATIC data: page never screencasts again — the resize must not
		// rely on a natural frame arriving
		await browserRegistry.setViewport(info.id, 500, 400);
		const after = browserRegistry.relay(info.id).latestFrame();
		expect(after).not.toBeNull();
		expect(after!.jpeg.length).toBeGreaterThan(0);
		// fresh = the ring moved past the old frame, OR the deterministic
		// seed fired (metadata marks it) — either way the mirror repaints
		const fresh = after!.seq !== before!.seq || (after!.metadata as { seeded?: boolean })?.seeded === true;
		expect(fresh).toBe(true);
	}, 120_000);

	it('setViewport keeps the wire contract: still ONE active tab, session alive', async () => {
		const info = await browserRegistry.open({ spawnMcp: false, port: 9498 + opened.length * 3, url: 'data:text/html,<title>t</title>x' });
		opened.push(info.id);
		await browserRegistry.setViewport(info.id, 600, 450);
		const tabs = await browserRegistry.listTabs(info.id);
		expect(tabs.filter((t2) => t2.active)).toHaveLength(1); // the seed never moves the pointer
	}, 120_000);

	describe('browser registry — the surface-lag repair (BUG 2026-10-26)', () => {
		function jpegSize(b64: string): { w: number; h: number } | null {
			const b = Buffer.from(b64, 'base64');
			let i = 2;
			while (i < b.length - 9) {
				if (b[i] !== 0xff) { i += 1; continue; }
				const marker = b[i + 1];
				if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
					return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
				}
				const len = b.readUInt16BE(i + 2);
				i += Math.max(2, len);
			}
			return null;
		}

		/** The active tab's page — the registry's own handle, read-only. */
		function activePage(id: string): { evaluate: (e: string) => Promise<unknown> } {
			const e = state().entries.get(id);
			const h = e?.tabs.get(e.activeTargetId ?? '');
			if (!h?.page) throw new Error('no active page handle for ' + id);
			return h.page;
		}

		/** Frame size in CSS px. captureScreenshot answers in DEVICE pixels
		 *  (2x on a Retina display, 1x on a 1080p one — whichever display macOS
		 *  parks the window on decides), while the layout viewport is CSS px.
		 *  Normalising by the page's own devicePixelRatio keeps the assertion
		 *  about the REQUESTED size instead of about the display under the
		 *  window (observed 2026-12-09: 1300x1600 received for a 650x800
		 *  request — a correct surface, at 2x). */
		async function frameCssSize(id: string, jpeg: string): Promise<{ w: number; h: number } | null> {
			const dims = jpegSize(jpeg);
			if (!dims) return null;
			const dpr = Number(await activePage(id).evaluate('devicePixelRatio'));
			const s = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
			return { w: Math.round(dims.w / s), h: Math.round(dims.h / s) };
		}

		/** The page's real layout viewport (CSS px) — the size the resize was
		 *  supposed to hand the renderer. */
		async function innerSize(id: string): Promise<{ w: number; h: number }> {
			const v = (await activePage(id).evaluate('JSON.stringify([innerWidth, innerHeight])')) as string;
			const [w, h] = JSON.parse(v) as [number, number];
			return { w, h };
		}

		it('a HEADED height-GROW resize repaints at the REQUESTED size — the compositor surface must not stay stale', async () => {
			// The off-screen window takes the new RENDERER size but macOS never
			// reallocates the compositor surface: every screencast frame (even
			// captureScreenshot) kept arriving at the OLD height — the operator's
			// top/bottom bands. The registry must detect the lag and bounce the
			// window state so the surface follows the renderer.
			const info = await browserRegistry.open({ spawnMcp: false, headless: false, port: 9489, url: 'data:text/html,<title>lag</title>body' });
			opened.push(info.id);
			await browserRegistry.setViewport(info.id, 500, 400);
			await browserRegistry.setViewport(info.id, 500, 700); // height GROW
			const f = browserRegistry.relay(info.id).latestFrame();
			expect(f).not.toBeNull();
			// CSS px (device px / devicePixelRatio) — see frameCssSize
			const dims = await frameCssSize(info.id, f!.jpeg);
			// Layout-scale zoom (ADR-0041 amendment): the frame is the LAYOUT
			// viewport — box/zoom = 625x875 at the config scale 0.8 — and the
			// mirror's contain-fit renders it at the panel's 500x700. The
			// ladder's match gate speaks these units too (BUG 2026-11-02b:
			// comparing box-sized wants against lv-sized frames made the
			// repair impossible under zoom != 1).
			expect(dims).toEqual({ w: 625, h: 875 });
			// the RENDERER took the requested size too — a frame is only truthful
			// when the page behind it was really resized (not letterboxed)
			expect(await innerSize(info.id)).toEqual({ w: 625, h: 875 });
		}, 180_000);

		it('a HEADED birth renders at the REQUESTED size - no chrome guess (BUG 2026-10-26c)', async () => {
			// The glass was born banded: launch used --window-size = box + 6/+70
			// (a hardcoded chrome guess); the real macOS chrome costs more, so the
			// birth frame is shorter than the panel. Birth must measure and
			// chrome-compensate exactly like the resize path.
			const info = await browserRegistry.open({ spawnMcp: false, headless: false, port: 9487, width: 520, height: 640, url: 'data:text/html,<title>birth</title>x' });
			opened.push(info.id);
			const f = browserRegistry.relay(info.id).latestFrame();
			expect(f).not.toBeNull();
			// CSS px (device px / devicePixelRatio) — see frameCssSize
			const dims = await frameCssSize(info.id, f!.jpeg);
			// Layout-scale zoom (ADR-0041 amendment): the birth frame is the
			// LAYOUT viewport — box/zoom = 650x800 at the config scale 0.8 —
			// and the mirror's contain-fit renders it at the panel's 520x640.
			expect(dims).toEqual({ w: 650, h: 800 });
			// and the renderer agrees: the birth page itself is 520/0.8 x 640/0.8
			expect(await innerSize(info.id)).toEqual({ w: 650, h: 800 });
		}, 180_000);
	});
});
