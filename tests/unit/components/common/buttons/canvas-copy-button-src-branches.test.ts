/**
 * CanvasCopyButton — the residual branch arms of the SOURCE file
 * (packages/container-base/src/components/CanvasCopyButton.svelte).
 *
 * Why this file imports the src component directly: the sibling suites in
 * this folder import the built package (`@deepseek-insight/container-base`
 * → dist/*.svelte), so v8 attributes their execution to dist/, never to
 * src/ where the gate measures. The arms pinned here, none of which the
 * package-local suites (canvas-copy-button.test.ts / .degraded.test.ts)
 * reach:
 *   - compensateNestedScrollers: a scrolled-but-NOT-clipping box (the
 *     `!clipsY && !clipsX` continue) and a non-HTMLElement child (continue);
 *   - getMaxCanvasSide: the probe's "context refused" arm (binary search
 *     steps hi DOWN) and the createElement catch → the 16384 fallback;
 *   - renderElementInner: a tall element whose composite canvas has no 2D
 *     context → throw → the loud catch → idle;
 *   - renderVisible: a zero-scroll scroller is skipped, an SVG-only scroller's
 *     children loop is skipped, and a non-static position is left alone;
 *   - the `class` prop's compiler nullish fallback (`className ?? ''`).
 *
 * html-to-image is mocked at the module seam; happy-dom computes no cascade,
 * so computed-style answers are overlaid per element (the sibling pattern).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import CanvasCopyButton from '../../../../../packages/container-base/src/components/CanvasCopyButton.svelte';

const toBlobMock = vi.fn();
const toCanvasMock = vi.fn();
vi.mock('html-to-image', () => ({
	toBlob: (...args: unknown[]) => toBlobMock(...args),
	toCanvas: (...args: unknown[]) => toCanvasMock(...args)
}));

const PNG = () => new Blob([new Uint8Array([9, 9, 9])], { type: 'image/png' });
const clipboardWrite = vi.fn().mockResolvedValue(undefined);
const mounted: { instance: ReturnType<typeof mount> }[] = [];

beforeAll(() => {
	Object.defineProperty(navigator, 'clipboard', {
		value: { write: clipboardWrite },
		configurable: true
	});
	vi.stubGlobal(
		'ClipboardItem',
		class {
			items: Record<string, Blob>;
			constructor(items: Record<string, Blob>) {
				this.items = items;
			}
		}
	);
});

afterEach(() => {
	toBlobMock.mockReset();
	toCanvasMock.mockReset();
	clipboardWrite.mockClear();
	for (const m of mounted) unmount(m.instance);
	mounted.length = 0;
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

function mountButton(
	container: HTMLElement | null,
	props: Record<string, unknown> = {}
): HTMLElement {
	const target = document.createElement('div');
	document.body.appendChild(target);
	mounted.push({ instance: mount(CanvasCopyButton, { target, props: { container, ...props } }) });
	flushSync();
	return target;
}

function click(target: HTMLElement): void {
	target
		.querySelector<HTMLButtonElement>('[data-testid="canvas-copy-button"]')!
		.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function pinGeometry(
	el: HTMLElement,
	geo: {
		scrollHeight?: number;
		clientHeight?: number;
		scrollTop?: number;
		scrollLeft?: number;
		offsetWidth?: number;
		offsetHeight?: number;
	}
): void {
	for (const key of [
		'scrollHeight',
		'clientHeight',
		'scrollTop',
		'scrollLeft',
		'offsetWidth',
		'offsetHeight'
	] as const) {
		if (geo[key] !== undefined)
			Object.defineProperty(el, key, { value: geo[key], configurable: true });
	}
}

/** happy-dom resolves no computed cascade — overlay per-element answers. */
const computedOverlay = new WeakMap<Element, Record<string, string>>();
function spyComputedStyle() {
	const real = window.getComputedStyle.bind(window);
	return vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
		const cs = real(el);
		const over = computedOverlay.get(el);
		if (!over) return cs;
		return new Proxy(cs, {
			get(t, prop) {
				if (prop in over) return over[prop as string];
				return Reflect.get(t, prop);
			}
		});
	});
}

const svg = () => document.createElementNS('http://www.w3.org/2000/svg', 'svg');
const fakeCtx = () => ({ fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() });

describe('CanvasCopyButton src — nested-scroll compensation: skip arms', () => {
	it('a scrolled but NOT-clipping box is skipped; a non-HTMLElement child of a clipped box is skipped', async () => {
		const container = document.createElement('div');
		const pane = document.createElement('div'); // clipped + scrolled
		const row = document.createElement('div');
		const inlineSvg = svg(); // non-HTMLElement child of the clipped pane
		const loose = document.createElement('div'); // scrolled but NOT clipping
		const looseChild = document.createElement('div');
		pane.append(row, inlineSvg);
		loose.appendChild(looseChild);
		container.append(pane, loose);
		pinGeometry(pane, { scrollHeight: 600, clientHeight: 200, scrollTop: 120 });
		pinGeometry(loose, { scrollHeight: 600, clientHeight: 200, scrollTop: 120 });
		pinGeometry(container, { scrollHeight: 100, clientHeight: 100 });
		computedOverlay.set(pane, { overflowY: 'auto', overflowX: '' });
		computedOverlay.set(loose, { overflowY: 'visible', overflowX: 'visible' });

		const restore = spyComputedStyle();
		const target = mountButton(container);
		let during: { row: string; svg: string; loose: string } | null = null;
		toBlobMock.mockImplementation(async () => {
			during = {
				row: row.style.transform,
				svg: (inlineSvg as unknown as { style: CSSStyleDeclaration }).style.transform,
				loose: looseChild.style.transform
			};
			return PNG();
		});
		click(target);
		await vi.waitFor(() => {
			expect(during).not.toBeNull();
		});
		await vi.waitFor(() => {
			expect(clipboardWrite).toHaveBeenCalledTimes(1);
		});
		// the clipped pane's HTMLElement child moved; its SVG child did not;
		// the non-clipping scroller's child never moved either
		expect(during!.row).toBe('translate(0px, -120px)');
		expect(during!.svg).toBe('');
		expect(during!.loose).toBe('');
		expect(row.style.transform).toBe('');
		restore.mockRestore();
	});
});

describe('CanvasCopyButton src — max-canvas probe arms', () => {
	it('a refused context above the limit steps hi DOWN (binary-search else arm)', async () => {
		const LIMIT = 20000;
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
			this: HTMLCanvasElement
		) {
			return this.width > LIMIT ? null : (fakeCtx() as unknown as CanvasRenderingContext2D);
		});
		const container = document.createElement('div');
		pinGeometry(container, { offsetWidth: 30000, offsetHeight: 100 });
		toBlobMock.mockResolvedValue(PNG());
		const target = mountButton(container);
		click(target);
		await vi.waitFor(() => {
			expect(clipboardWrite).toHaveBeenCalledTimes(1);
		});
		// probed max side = LIMIT → ratio = min(2, 20000/30000, 20000/100)
		const opts = toBlobMock.mock.calls[0][1] as { pixelRatio: number };
		expect(opts.pixelRatio).toBeCloseTo(LIMIT / 30000, 5);
	});

	it('a crashing createElement falls into the catch → the 16384 constant sizes the ratio', async () => {
		const origCreate = document.createElement.bind(document);
		const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
			if (tag === 'canvas') throw new Error('canvas unavailable');
			return origCreate(tag);
		});
		const container = document.createElement('div');
		pinGeometry(container, { offsetWidth: 30000, offsetHeight: 100 });
		toBlobMock.mockResolvedValue(PNG());
		const target = mountButton(container);
		click(target);
		await vi.waitFor(() => {
			expect(clipboardWrite).toHaveBeenCalledTimes(1);
		});
		const opts = toBlobMock.mock.calls[0][1] as { pixelRatio: number };
		expect(opts.pixelRatio).toBeCloseTo(16384 / 30000, 5);
		createSpy.mockRestore();
	});
});

describe('CanvasCopyButton src — tall element (tiling path)', () => {
	it('tiles render through toCanvas and the composite toBlob RESOLVES → copied once', async () => {
		const ctx = fakeCtx();
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
			ctx as unknown as CanvasRenderingContext2D
		);
		vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
			this: HTMLCanvasElement,
			cb: BlobCallback
		) {
			// the composite canvas encodes → the ternary's resolve arm
			expect(this.width).toBeGreaterThan(0);
			cb(PNG());
		});
		const tile = document.createElement('canvas');
		toCanvasMock.mockResolvedValue(tile);
		const container = document.createElement('div');
		pinGeometry(container, { offsetWidth: 300, offsetHeight: 9000 }); // 2 tiles
		const target = mountButton(container);
		click(target);
		await vi.waitFor(() => {
			expect(clipboardWrite).toHaveBeenCalledTimes(1);
		});
		// one toCanvas per tile, each drawn onto the composite
		expect(toCanvasMock).toHaveBeenCalledTimes(2);
		expect(ctx.drawImage).toHaveBeenCalledTimes(2);
		expect(toBlobMock).not.toHaveBeenCalled(); // tiles never go through toBlob
		await vi.waitFor(() => {
			expect(target.querySelector('svg[stroke="var(--color-status-pass)"]')).not.toBeNull();
		});
	});

	it('throws "Canvas 2D context unavailable" into the loud catch → idle, nothing copied', async () => {
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const container = document.createElement('div');
		// > TILE_HEIGHT (7900) → the tiling path builds a composite canvas
		pinGeometry(container, { offsetWidth: 300, offsetHeight: 9000 });
		const target = mountButton(container);
		click(target);
		await vi.waitFor(() => {
			expect(error).toHaveBeenCalledTimes(1);
		});
		expect(String(error.mock.calls[0][0])).toContain('capture failed');
		expect(String((error.mock.calls[0][1] as Error).message)).toBe('Canvas 2D context unavailable');
		// back to the idle camera, no spinner left
		await vi.waitFor(() => {
			expect(target.querySelector('.ccb-spin')).toBeNull();
		});
		expect(toBlobMock).not.toHaveBeenCalled();
		expect(clipboardWrite).not.toHaveBeenCalled();
	});
});

describe('CanvasCopyButton src — visible mode: skip arms', () => {
	function visibleTree() {
		const container = document.createElement('div');
		container.style.overflowY = 'auto';
		const idle = document.createElement('div'); // clipping, scrollTop 0 → skipped
		const idleChild = document.createElement('div');
		const svgOnly = document.createElement('div'); // clipping + scrolled, position: relative, SVG child only
		const inlineSvg = svg();
		const live = document.createElement('div'); // clipping + scrolled, static, HTMLElement child
		const row = document.createElement('div');
		idle.appendChild(idleChild);
		svgOnly.appendChild(inlineSvg);
		live.appendChild(row);
		container.append(idle, svgOnly, live);
		pinGeometry(container, { offsetWidth: 300, offsetHeight: 200, scrollHeight: 300, clientHeight: 100 });
		pinGeometry(idle, { scrollHeight: 300, clientHeight: 100, scrollTop: 0 });
		pinGeometry(svgOnly, { scrollHeight: 300, clientHeight: 100, scrollTop: 40 });
		pinGeometry(live, { scrollHeight: 300, clientHeight: 100, scrollTop: 80 });
		const base = { overflowY: 'auto', paddingRight: '0px' };
		computedOverlay.set(container, base);
		computedOverlay.set(idle, { ...base, position: 'static' });
		computedOverlay.set(svgOnly, { ...base, position: 'relative' });
		computedOverlay.set(live, { ...base, position: 'static' });
		return { container, idle, idleChild, svgOnly, inlineSvg, live, row };
	}

	it('zero-scroll scroller untouched; SVG-only scroller gets a track but no forced position; live scroller shifts its child', async () => {
		const { container, idle, idleChild, svgOnly, inlineSvg, live, row } = visibleTree();
		const restore = spyComputedStyle();
		const target = mountButton(container, { mode: 'visible' });
		let during: Record<string, unknown> | null = null;
		toBlobMock.mockImplementation(async () => {
			during = {
				containerOverflow: container.style.overflowY,
				idleOverflow: idle.style.overflowY,
				idleChildren: idle.children.length,
				svgPos: svgOnly.style.position,
				svgChildren: svgOnly.children.length,
				livePos: live.style.position,
				liveOverflow: live.style.overflowY,
				row: row.style.transform
			};
			return PNG();
		});
		click(target);
		await vi.waitFor(() => {
			expect(during).not.toBeNull();
		});
		await vi.waitFor(() => {
			expect(clipboardWrite).toHaveBeenCalledTimes(1);
		});
		// the container (scrollTop 0, inline overflowY 'auto' left as found)
		// and the idle scroller were both skipped — never pinned to 'hidden'
		expect(during!.containerOverflow).toBe('auto');
		expect(during!.idleOverflow).toBe('');
		expect(during!.idleChildren).toBe(1); // its own child only — no fake track appended
		// the SVG-only scroller IS pinned (hidden bar + fake track) — the SVG
		// child loop is skipped, and position: relative is left as found
		expect(during!.svgChildren).toBe(2); // the svg + ONE fake track (its thumb is inside)
		expect(during!.svgPos).toBe('');
		expect((inlineSvg as unknown as { style: CSSStyleDeclaration }).style.transform).toBe('');
		// the static scroller got the relative pin and the child shift
		expect(during!.livePos).toBe('relative');
		expect(during!.liveOverflow).toBe('hidden');
		expect(during!.row).toBe('translateY(-80px)');
		// everything restored in finally
		expect(row.style.transform).toBe('');
		expect(idleChild.style.transform).toBe('');
		expect(live.style.position).toBe('');
		expect(live.style.overflowY).toBe('');
		expect(svgOnly.style.overflowY).toBe('');
		expect(svgOnly.querySelectorAll('div')).toHaveLength(0);
		restore.mockRestore();
	});
});

describe('CanvasCopyButton src — class prop fallback', () => {
	it('a null class prop takes the compiler nullish fallback: the bare root class, no "null" text', () => {
		const target = mountButton(document.createElement('div'), { class: null });
		const btn = target.querySelector<HTMLButtonElement>('[data-testid="canvas-copy-button"]')!;
		expect(btn.classList.contains('ccb-root')).toBe(true);
		expect(btn.className).not.toMatch(/null|undefined/);
	});
});
