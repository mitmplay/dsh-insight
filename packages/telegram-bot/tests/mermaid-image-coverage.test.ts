import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	MERMAID_MAX_CSS_WIDTH,
	MermaidImageError,
	renderMermaidImage,
	type MermaidLauncher,
	type RenderBrowser,
	type RenderPage
} from '../src/mermaid-image.ts';

interface FakeElement {
	innerHTML: string;
	style: Record<string, string>;
	getBoundingClientRect(): { width: number; height: number } | null;
}

interface FakePageGlobals {
	mermaid?: {
		initialize(opts: unknown): void;
		render(id: string, source: string): Promise<unknown>;
	};
	__m?: unknown;
	document?: {
		querySelector(selector: string): FakeElement | null;
		getElementById(id: string): FakeElement | null;
	};
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]);
const STUB_BUNDLE = '/* stub mermaid UMD bundle */';

let tmpDir = '';
let stubBundlePath = '';
const savedChromePath = process.env['TELEGRAM_MERMAID_CHROME_PATH'];

beforeAll(() => {
	tmpDir = mkdtempSync(join(tmpdir(), 'mermaid-cov-'));
	stubBundlePath = join(tmpDir, 'mermaid.min.js');
	writeFileSync(stubBundlePath, STUB_BUNDLE, 'utf8');
});

afterEach(() => {
	vi.restoreAllMocks();
	const g = globalThis as unknown as FakePageGlobals;
	delete g.mermaid;
	delete g.__m;
	delete g.document;
	if (savedChromePath === undefined) delete process.env['TELEGRAM_MERMAID_CHROME_PATH'];
	else process.env['TELEGRAM_MERMAID_CHROME_PATH'] = savedChromePath;
});

afterAll(() => {
	if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

interface FakeEnvOptions {
	renderResult?: unknown;
	renderImpl?: (id: string, source: string) => Promise<unknown>;
	svgElement?: 'present' | 'missing';
	rect?: { width: number; height: number } | null;
	rootQueryNull?: boolean;
	setContentImpl?: (html: string) => Promise<unknown>;
	screenshotImpl?: () => Promise<Uint8Array>;
	closeReject?: unknown;
}

function createEvaluatingFake(opts: FakeEnvOptions = {}) {
	const initialize = vi.fn();
	const render = vi.fn(async (id: string, source: string) => {
		if (opts.renderImpl) return opts.renderImpl(id, source);
		if ('renderResult' in opts) return opts.renderResult;
		return { svg: '<svg id="d0"></svg>' };
	});
	const rectValue = 'rect' in opts ? opts.rect : { width: 2_000, height: 1_000 };
	const svgEl: FakeElement = {
		innerHTML: '',
		style: {},
		getBoundingClientRect: () => rectValue ?? null
	};
	const rootEl: FakeElement = {
		innerHTML: '',
		style: {},
		getBoundingClientRect: () => ({ width: 0, height: 0 })
	};
	const g = globalThis as unknown as FakePageGlobals;
	g.mermaid = { initialize, render };
	g.document = {
		querySelector: (selector: string) => {
			if (selector === '#root svg') return opts.svgElement === 'missing' ? null : svgEl;
			return null;
		},
		getElementById: (id: string) => (id === 'root' ? rootEl : null)
	};

	const page: RenderPage = {
		setContent: vi.fn(async (html: string) => {
			if (opts.setContentImpl) return opts.setContentImpl(html);
			return undefined;
		}),
		addScriptTag: vi.fn(async () => undefined),
		evaluate: vi.fn(async (fn: unknown, arg?: unknown) => {
			const callable = fn as (a: unknown) => unknown;
			return await callable(arg);
		}),
		$: vi.fn(async () => {
			if (opts.rootQueryNull) return null;
			return {
				screenshot: vi.fn(async () => (opts.screenshotImpl ? opts.screenshotImpl() : PNG))
			};
		})
	};

	const browser: RenderBrowser = {
		newPage: vi.fn(async () => page),
		close: vi.fn(async () => {
			if ('closeReject' in opts) throw opts.closeReject;
		})
	};

	const launch: MermaidLauncher = vi.fn(async () => browser);
	return { launch, browser, page, initialize, render, svgEl, rootEl };
}

async function expectMermaidError(promise: Promise<unknown>, reason: MermaidImageError['reason'], messagePattern: RegExp): Promise<void> {
	try {
		await promise;
	} catch (err) {
		expect(err).toBeInstanceOf(MermaidImageError);
		const me = err as MermaidImageError;
		expect(me.reason).toBe(reason);
		expect(me.message).toMatch(messagePattern);
		return;
	}
	throw new Error(`expected MermaidImageError(${reason}) but promise resolved`);
}

describe('mermaid-image — page.evaluate callbacks and DOM styling coverage', () => {
	it('executes all five page.evaluate callbacks, injects stub bundle, scales SVG, and styles #root', async () => {
		const f = createEvaluatingFake({ rect: { width: 2_000, height: 1_000 } });
		const png = await renderMermaidImage('graph TD\n  A-->B', { launch: f.launch, bundlePath: stubBundlePath });

		expect(Array.from(png)).toEqual(Array.from(PNG));
		expect(f.page.addScriptTag).toHaveBeenCalledWith({ content: STUB_BUNDLE });
		expect(f.initialize).toHaveBeenCalledWith({ startOnLoad: false, theme: 'default' });
		expect(f.render).toHaveBeenCalledWith('d0', 'graph TD\n  A-->B');
		expect(f.rootEl.innerHTML).toBe('<svg id="d0"></svg>');
		expect(f.svgEl.style).toEqual({
			maxWidth: 'none',
			width: `${MERMAID_MAX_CSS_WIDTH}px`,
			height: 'auto'
		});
		expect(f.rootEl.style).toEqual({
			width: 'fit-content',
			display: 'inline-block',
			background: '#fff'
		});
		expect(f.browser.close).toHaveBeenCalledTimes(1);
	});

	it('swallows browser.close() rejection in finally without failing the render', async () => {
		const f = createEvaluatingFake({ closeReject: new Error('browser already gone') });
		const png = await renderMermaidImage('graph TD', { launch: f.launch, bundlePath: stubBundlePath });
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(Array.from(png)).toEqual(Array.from(PNG));
		expect(f.browser.close).toHaveBeenCalledTimes(1);
	});
});

describe('mermaid-image — render and DOM validation error branches', () => {
	it('classifies empty, non-string, or null svg results from mermaid.render as parse', async () => {
		const emptySvg = createEvaluatingFake({ renderResult: { svg: '' } });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: emptySvg.launch, bundlePath: stubBundlePath }),
			'parse',
			/mermaid returned no svg/
		);

		const nonStringSvg = createEvaluatingFake({ renderResult: { svg: 42 } });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: nonStringSvg.launch, bundlePath: stubBundlePath }),
			'parse',
			/mermaid returned no svg/
		);

		const nullResult = createEvaluatingFake({ renderResult: null });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: nullResult.launch, bundlePath: stubBundlePath }),
			'parse',
			/mermaid returned no svg/
		);
	});

	it('classifies mermaid.render failure after deadline as budget', async () => {
		let now = 10_000;
		vi.spyOn(Date, 'now').mockImplementation(() => now);
		const f = createEvaluatingFake({
			renderImpl: async () => {
				now += 500;
				throw new Error('slow render failure');
			}
		});
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: f.launch, budgetMs: 100, bundlePath: stubBundlePath }),
			'budget',
			/exceeded its budget/
		);
	});

	it('classifies missing svg, null rect, and zero-dimension boxes as parse', async () => {
		const noSvg = createEvaluatingFake({ svgElement: 'missing' });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: noSvg.launch, bundlePath: stubBundlePath }),
			'parse',
			/rendered empty/
		);

		const nullRect = createEvaluatingFake({ rect: null });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: nullRect.launch, bundlePath: stubBundlePath }),
			'parse',
			/rendered empty/
		);

		const zeroWidth = createEvaluatingFake({ rect: { width: 0, height: 100 } });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: zeroWidth.launch, bundlePath: stubBundlePath }),
			'parse',
			/rendered empty/
		);

		const zeroHeight = createEvaluatingFake({ rect: { width: 100, height: 0 } });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: zeroHeight.launch, bundlePath: stubBundlePath }),
			'parse',
			/rendered empty/
		);
	});

	it('classifies missing #root element before screenshot as parse', async () => {
		const f = createEvaluatingFake({ rootQueryNull: true });
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: f.launch, bundlePath: stubBundlePath }),
			'parse',
			/left the page/
		);
	});
});

describe('mermaid-image — outer catch, non-Error values, and default chromium launcher', () => {
	it('classifies non-MermaidImageError during page work as no-chrome (Error and non-Error) or budget when expired', async () => {
		const errCrash = createEvaluatingFake({
			setContentImpl: async () => {
				throw new Error('target page crashed');
			}
		});
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: errCrash.launch, bundlePath: stubBundlePath }),
			'no-chrome',
			/Chrome could not render the diagram: target page crashed/
		);

		const stringCrash = createEvaluatingFake({
			setContentImpl: async () => {
				throw 'raw string page failure';
			}
		});
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: stringCrash.launch, bundlePath: stubBundlePath }),
			'no-chrome',
			/Chrome could not render the diagram: raw string page failure/
		);

		let now = 20_000;
		vi.spyOn(Date, 'now').mockImplementation(() => now);
		const expiredCrash = createEvaluatingFake({
			setContentImpl: async () => {
				now += 500;
				throw new Error('late failure');
			}
		});
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: expiredCrash.launch, budgetMs: 100, bundlePath: stubBundlePath }),
			'budget',
			/exceeded its budget/
		);
	});

	it('formats non-Error launch failures through messageOf String fallback', async () => {
		const badLaunch: MermaidLauncher = async () => {
			throw 'binary not found';
		};
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: badLaunch, bundlePath: stubBundlePath }),
			'no-chrome',
			/Chrome could not be launched: binary not found/
		);
	});

	it('classifies screenshot exceeding budget as budget', async () => {
		const slowShot = createEvaluatingFake({
			screenshotImpl: () => new Promise<Uint8Array>(() => undefined)
		});
		await expectMermaidError(
			renderMermaidImage('graph TD', { launch: slowShot.launch, budgetMs: 25, bundlePath: stubBundlePath }),
			'budget',
			/exceeded its budget/
		);
	});

	it('uses default chromium.launch with executablePath when chromePath is set', async () => {
		const f = createEvaluatingFake({ rect: { width: 800, height: 400 } });
		const launchSpy = vi
			.spyOn(chromium, 'launch')
			.mockResolvedValueOnce(f.browser as unknown as Awaited<ReturnType<typeof chromium.launch>>);

		const png = await renderMermaidImage('graph TD', { chromePath: '/fake/chrome/bin', bundlePath: stubBundlePath });
		expect(Array.from(png)).toEqual(Array.from(PNG));
		expect(launchSpy).toHaveBeenCalledWith({ headless: true, executablePath: '/fake/chrome/bin' });
	});

	it('uses default chromium.launch with channel chrome and wraps launch error when opts are omitted', async () => {
		delete process.env['TELEGRAM_MERMAID_CHROME_PATH'];
		const launchSpy = vi.spyOn(chromium, 'launch').mockRejectedValueOnce(new Error('chrome channel missing'));

		await expectMermaidError(
			renderMermaidImage('graph TD'),
			'no-chrome',
			/Chrome could not be launched: chrome channel missing/
		);
		expect(launchSpy).toHaveBeenCalledWith({ headless: true, channel: 'chrome' });
	});
});
