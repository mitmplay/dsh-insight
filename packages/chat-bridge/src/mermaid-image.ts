/*
 * mermaid-image — the picture maker (ADR-0103 D6/D7/D9, lifted into chat-bridge
 * by ADR-0125 D3). One mermaid source in, PNG bytes out, rendered by the Chrome
 * on THE MACHINE THE DOOR RUNS ON through playwright-core. Nothing leaves the
 * machine; no browser is ever downloaded. One implementation for both doors.
 *
 * Discovery order (D9, ADR-0125 D3): DSI_MERMAID_CHROME_PATH → (legacy, one
 * release) TELEGRAM_MERMAID_CHROME_PATH → playwright-core's channel 'chrome'
 * (the installed Chrome) → a classified failure. Every way it
 * can fail is a MermaidImageError with a reason the orchestrator can log in one
 * line while the reply falls back to the source as text (D7) — this module never
 * throws anything else at a caller that awaits it, and never fails a turn itself.
 *
 * The ONLY module in chat-bridge (and so in either door's compiled dist) that
 * imports playwright-core or names the mermaid package. The launcher is injectable so the default
 * test run never starts Chrome.
 */
import { readFileSync } from 'node:fs';

import { chromium } from 'playwright-core';

/** Overall budget for launch + render + screenshot, per diagram. */
export const MERMAID_RENDER_BUDGET_MS = 10_000;
/** CSS width cap of the picture (D9): diagrams scale down to this before the shot. */
export const MERMAID_MAX_CSS_WIDTH = 1_600;
/** deviceScaleFactor of the shot (D9, fixed). */
export const MERMAID_SCALE = 2;
/** Platform-neutral names (ADR-0125 D3): a photo's byte cap; the width+height CSS-px cap before scale. */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_MAX_PX_SUM = 10_000;
/** Legacy spellings (ADR-0103 D9) — the same numbers under their old names. */
export const TELEGRAM_PHOTO_MAX_BYTES = PHOTO_MAX_BYTES;
export const TELEGRAM_PHOTO_MAX_PX_SUM = PHOTO_MAX_PX_SUM;

export type MermaidImageReason = 'no-chrome' | 'parse' | 'budget' | 'too-large';

export class MermaidImageError extends Error {
	readonly reason: MermaidImageReason;
	constructor(reason: MermaidImageReason, message: string) {
		super(message);
		this.name = 'MermaidImageError';
		this.reason = reason;
	}
}

/** What the renderer needs from a browser: a page it can drive. */
export interface RenderPage {
	setContent(html: string): Promise<unknown>;
	addScriptTag(opts: { content: string }): Promise<unknown>;
	evaluate(fn: unknown, arg?: unknown): Promise<unknown>;
	$(selector: string): Promise<{ screenshot(): Promise<Uint8Array> } | null>;
}
export interface RenderBrowser {
	newPage(opts: { viewport: { width: number; height: number }; deviceScaleFactor: number }): Promise<RenderPage>;
	close(): Promise<void>;
}
/** The launcher seam: playwright's `chromium.launch`, or a test double. */
export type MermaidLauncher = (opts: {
	executablePath?: string;
	channel?: string;
	headless: boolean;
}) => Promise<RenderBrowser>;

export interface RenderOptions {
	/** Seam for tests; defaults to playwright-core's chromium.launch (no Chrome is started by a fake). */
	launch?: MermaidLauncher;
	/** Overrides DSI_MERMAID_CHROME_PATH (and its legacy name). */
	chromePath?: string;
	/** Overall budget; defaults to MERMAID_RENDER_BUDGET_MS. */
	budgetMs?: number;
	/** The mermaid UMD bundle to inject; defaults to the installed package's dist/mermaid.min.js. */
	bundlePath?: string;
}

/**
 * Pure sizing (D9): scale (width, height) down so the CSS width fits maxCssWidth.
 * A diagram already inside the cap is returned untouched; height follows the
 * same ratio; the result is whole pixels.
 */
export function fitWithin(
	width: number,
	height: number,
	maxCssWidth = MERMAID_MAX_CSS_WIDTH
): { width: number; height: number; scale: number } {
	const scale = Math.min(1, maxCssWidth / width);
	return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), scale };
}

/** The launch options of the discovery order: the env path wins; else the 'chrome' channel. */
export type ChromeLaunchLocation = { executablePath: string; channel?: never } | { channel: 'chrome'; executablePath?: never };

/** The configured Chrome path: the new env name wins; the Telegram-era name is honoured for one release (ADR-0125 D3). */
export function configuredChromePath(env: NodeJS.ProcessEnv = process.env): string | undefined {
	return env.DSI_MERMAID_CHROME_PATH || env.TELEGRAM_MERMAID_CHROME_PATH || undefined;
}

export function chromeLaunchOptions(chromePath = configuredChromePath()): ChromeLaunchLocation {
	return chromePath ? { executablePath: chromePath } : { channel: 'chrome' };
}

/** The slice of the page the render touches (this package has no DOM lib). */
interface PageElement {
	innerHTML: string;
	style: Record<string, string>;
	getBoundingClientRect(): { width: number; height: number };
}
interface PageDocument {
	querySelector(selector: string): PageElement | null;
	getElementById(id: string): PageElement | null;
}
interface PageGlobal extends MermaidGlobal {
	document: PageDocument;
}

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** What the injected bundle puts on the page's global (UMD: `mermaid`). */
interface MermaidGlobal {
	mermaid: { initialize(opts: unknown): void; render(id: string, source: string): Promise<{ svg?: unknown }> };
	__m: MermaidGlobal['mermaid'];
}

/** Reject with 'budget' if the work is not done by the deadline. */
async function within<T>(work: Promise<T>, deadline: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new MermaidImageError('budget', 'mermaid render exceeded its budget')), Math.max(0, deadline - Date.now()));
			})
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/**
 * Render one mermaid source to PNG bytes. The recipe is the proven spike
 * (ADR-0103 D6): blank page 1600×1200 at scale 2, the mermaid UMD bundle
 * injected, `mermaid.render`, the SVG scaled to fit, element screenshot.
 */
export async function renderMermaidImage(source: string, opts: RenderOptions = {}): Promise<Uint8Array> {
	const deadline = Date.now() + (opts.budgetMs ?? MERMAID_RENDER_BUDGET_MS);
	// Bound: playwright's launch reads its receiver — never call it detached.
	const launch: MermaidLauncher =
		opts.launch ??
		((o) =>
			chromium.launch({
				headless: o.headless,
				...(o.executablePath ? { executablePath: o.executablePath } : { channel: 'chrome' as const })
			}));
	const bundle = readFileSync(opts.bundlePath ?? new URL(import.meta.resolve('mermaid/dist/mermaid.min.js')), 'utf8');

	let browser: RenderBrowser;
	try {
		browser = await within(launch({ ...chromeLaunchOptions(opts.chromePath), headless: true }), deadline);
	} catch (err) {
		if (err instanceof MermaidImageError) throw err;
		throw new MermaidImageError('no-chrome', `Chrome could not be launched: ${messageOf(err)}`);
	}

	try {
		const page = await browser.newPage({ viewport: { width: MERMAID_MAX_CSS_WIDTH, height: 1_200 }, deviceScaleFactor: MERMAID_SCALE });
		await page.setContent('<!doctype html><body style="margin:0;background:#fff"><div id="root"></div></body>');
		await page.addScriptTag({ content: bundle });
		await page.evaluate(() => {
			const g = globalThis as unknown as PageGlobal;
			g.__m = g.mermaid;
			g.__m.initialize({ startOnLoad: false, theme: 'default' });
		});
		let svg: string;
		try {
			const rendered = (await page.evaluate((src: string) => (globalThis as unknown as PageGlobal).__m.render('d0', src), source)) as { svg?: unknown };
			if (typeof rendered?.svg !== 'string' || rendered.svg.length === 0) throw new Error('mermaid returned no svg');
			svg = rendered.svg;
		} catch (err) {
			if (Date.now() > deadline) throw new MermaidImageError('budget', 'mermaid render exceeded its budget');
			throw new MermaidImageError('parse', `mermaid could not render the diagram: ${messageOf(err)}`);
		}
		await page.evaluate((markup: string) => {
			(globalThis as unknown as PageGlobal).document.getElementById('root')!.innerHTML = markup;
		}, svg);
		const box = (await page.evaluate(() => {
			const s = (globalThis as unknown as PageGlobal).document.querySelector('#root svg');
			const r = s ? s.getBoundingClientRect() : null;
			return r ? { width: r.width, height: r.height } : null;
		})) as { width: number; height: number } | null;
		if (!box || box.width <= 0 || box.height <= 0) throw new MermaidImageError('parse', 'the diagram rendered empty');
		const fit = fitWithin(box.width, box.height);
		await page.evaluate(({ width }: { width: number }) => {
			const doc = (globalThis as unknown as PageGlobal).document;
			const s = doc.querySelector('#root svg')!;
			s.style.maxWidth = 'none';
			s.style.width = `${width}px`;
			s.style.height = 'auto';
			const root = doc.getElementById('root')!;
			root.style.width = 'fit-content';
			root.style.display = 'inline-block';
			root.style.background = '#fff';
		}, fit);
		const el = await page.$('#root');
		if (!el) throw new MermaidImageError('parse', 'the diagram left the page');
		const png = await within(el.screenshot(), deadline);
		if (png.byteLength > PHOTO_MAX_BYTES) throw new MermaidImageError('too-large', `PNG is ${png.byteLength} bytes`);
		if ((fit.width + fit.height) * MERMAID_SCALE > PHOTO_MAX_PX_SUM) throw new MermaidImageError('too-large', `picture is ${fit.width}×${fit.height} CSS px at scale ${MERMAID_SCALE}`);
		return png;
	} catch (err) {
		if (err instanceof MermaidImageError) throw err;
		if (Date.now() > deadline) throw new MermaidImageError('budget', 'mermaid render exceeded its budget');
		throw new MermaidImageError('no-chrome', `Chrome could not render the diagram: ${messageOf(err)}`);
	} finally {
		// Not awaited: closing Google Chrome takes ~5 s on this machine (measured
		// 2026-12-09) — the picture is already in hand, so the reply must not wait.
		void browser.close().catch(() => undefined);
	}
}
