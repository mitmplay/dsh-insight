/*
 * mermaid-image tests (ADR-0103 D6/D7/D9, task 3.1-T; moved into chat-bridge by
 * ADR-0125 D3, task 1.2-T — imports re-pointed, the D3 cases appended). The default run never
 * starts Chrome: a fake launcher records every page call. The ONE live case is
 * behind DSH_LIVE=1 and renders the RCA sequence diagram on this machine.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
	MERMAID_MAX_CSS_WIDTH,
	MermaidImageError,
	PHOTO_MAX_BYTES,
	PHOTO_MAX_PX_SUM,
	TELEGRAM_PHOTO_MAX_BYTES,
	TELEGRAM_PHOTO_MAX_PX_SUM,
	chromeLaunchOptions,
	configuredChromePath,
	fitWithin,
	renderMermaidImage,
	type MermaidLauncher
} from '../src/mermaid-image.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A fake browser: one page, every call recorded; page.evaluate answers by call order. */
function fakeChrome(behaviour: { png?: Uint8Array; renderThrows?: string; box?: { width: number; height: number }; launchThrows?: string; neverLaunches?: boolean } = {}) {
	const calls: Array<[string, unknown, unknown?]> = [];
	const page = {
		setContent: vi.fn(async (html: string) => {
			calls.push(['setContent', html]);
		}),
		addScriptTag: vi.fn(async (opts: { content: string }) => {
			calls.push(['addScriptTag', opts.content.length]);
		}),
		evaluate: vi.fn(async (fn: unknown, arg?: unknown) => {
			calls.push(['evaluate', fn, arg]);
			const step = calls.filter((c) => c[0] === 'evaluate').length;
			if (step === 2) {
				if (behaviour.renderThrows) throw new Error(behaviour.renderThrows);
				return { svg: '<svg viewBox="0 0 800 400"></svg>' };
			}
			if (step === 4) return behaviour.box ?? { width: 800, height: 400 };
			return null;
		}),
		$: vi.fn(async () => ({ screenshot: vi.fn(async () => behaviour.png ?? PNG) }))
	};
	const browser = { newPage: vi.fn(async () => page), close: vi.fn(async () => undefined) };
	const launch = vi.fn(async (opts: { executablePath?: string; channel?: string; headless: boolean }) => {
		calls.push(['launch', opts]);
		if (behaviour.neverLaunches) return new Promise<typeof browser>(() => undefined);
		if (behaviour.launchThrows) throw new Error(behaviour.launchThrows);
		return browser;
	}) as unknown as MermaidLauncher & ReturnType<typeof vi.fn>;
	return { launch, browser, page, calls };
}

const reasonOf = async (p: Promise<unknown>): Promise<string> => {
	try {
		await p;
	} catch (err) {
		expect(err).toBeInstanceOf(MermaidImageError);
		return (err as MermaidImageError).reason;
	}
	throw new Error('expected a rejection');
};

describe('renderMermaidImage — the fake-launcher contract (ADR-0103 D6/D9)', () => {
	it('(a) happy path: PNG bytes out, the page received the source, the fixed chrome, browser closed once', async () => {
		const f = fakeChrome({ png: new Uint8Array([9, 9, 9]) });
		const png = await renderMermaidImage('graph TD\n  A-->B', { launch: f.launch });
		expect(Array.from(png)).toEqual([9, 9, 9]);
		expect(f.launch).toHaveBeenCalledTimes(1);
		const launchOpts = (f.launch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0];
		expect(launchOpts).toEqual({ channel: 'chrome', headless: true }); // no executablePath, no download
		expect(f.browser.newPage).toHaveBeenCalledWith({ viewport: { width: MERMAID_MAX_CSS_WIDTH, height: 1_200 }, deviceScaleFactor: 2 });
		const renderCall = f.calls.find((c, i) => c[0] === 'evaluate' && f.calls.slice(0, i).filter((x) => x[0] === 'evaluate').length === 1);
		expect(renderCall?.[2]).toBe('graph TD\n  A-->B'); // the SOURCE, verbatim
		const script = f.calls.find((c) => c[0] === 'addScriptTag');
		expect(script?.[1] as number).toBeGreaterThan(100_000); // the real mermaid UMD bundle
		expect(String(f.calls.find((c) => c[0] === 'setContent')?.[1])).toContain('background:#fff');
		expect(f.page.$).toHaveBeenCalledWith('#root');
		expect(f.browser.close).toHaveBeenCalledTimes(1);
	});

	it('(b) a 2 000-px diagram is scaled to 1 600 CSS px before the shot; height follows', async () => {
		const f = fakeChrome({ box: { width: 2_000, height: 1_000 } });
		await renderMermaidImage('graph TD', { launch: f.launch });
		const fitCall = f.calls.filter((c) => c[0] === 'evaluate').at(-1);
		expect(fitCall?.[2]).toEqual({ width: 1_600, height: 800, scale: 0.8 });
	});

	it('(c) a mermaid parse throw classifies as parse and carries the message; the browser still closes', async () => {
		const f = fakeChrome({ renderThrows: 'Parse error on line 2' });
		const p = renderMermaidImage('flowchart LR\n  A -->', { launch: f.launch });
		expect(await reasonOf(p)).toBe('parse');
		await expect(p).rejects.toThrow('Parse error on line 2');
		expect(f.browser.close).toHaveBeenCalledTimes(1);
	});

	it('(d) a launch failure classifies as no-chrome — nothing else of the page runs', async () => {
		const f = fakeChrome({ launchThrows: 'Executable does not exist' });
		const p = renderMermaidImage('graph TD', { launch: f.launch });
		expect(await reasonOf(p)).toBe('no-chrome');
		expect(f.browser.newPage).not.toHaveBeenCalled();
	});

	it('(e) the budget expiring classifies as budget', async () => {
		const f = fakeChrome({ neverLaunches: true });
		const p = renderMermaidImage('graph TD', { launch: f.launch, budgetMs: 20 });
		expect(await reasonOf(p)).toBe('budget');
	});

	it('(f) over the byte cap or the pixel cap classifies as too-large', async () => {
		const big = fakeChrome({ png: new Uint8Array(10 * 1024 * 1024 + 1) });
		expect(await reasonOf(renderMermaidImage('graph TD', { launch: big.launch }))).toBe('too-large');
		const tall = fakeChrome({ box: { width: 1_600, height: 4_000 } }); // (1600 + 4000) × 2 = 11 200 px > 10 000
		expect(await reasonOf(renderMermaidImage('graph TD', { launch: tall.launch }))).toBe('too-large');
	});

	it('(g) discovery order: an explicit path is preferred over the chrome channel; none → the channel', () => {
		const f = fakeChrome();
		const saved = process.env['TELEGRAM_MERMAID_CHROME_PATH'];
		try {
			process.env['TELEGRAM_MERMAID_CHROME_PATH'] = '/custom/Chrome';
			expect(chromeLaunchOptions()).toEqual({ executablePath: '/custom/Chrome' });
			expect(chromeLaunchOptions('/explicit/Chrome')).toEqual({ executablePath: '/explicit/Chrome' });
			delete process.env['TELEGRAM_MERMAID_CHROME_PATH'];
			expect(chromeLaunchOptions()).toEqual({ channel: 'chrome' });
		} finally {
			if (saved === undefined) delete process.env['TELEGRAM_MERMAID_CHROME_PATH'];
			else process.env['TELEGRAM_MERMAID_CHROME_PATH'] = saved;
		}
		expect(f.launch).not.toHaveBeenCalled();
	});
});

describe('fitWithin (ADR-0103 D9 / BC-11)', () => {
	it('scales a wide diagram down to the cap with the height following the same ratio', () => {
		expect(fitWithin(2_000, 1_000)).toEqual({ width: 1_600, height: 800, scale: 0.8 });
		expect(fitWithin(3_000, 500)).toEqual({ width: 1_600, height: 266, scale: 0.5333333333333333 });
	});
	it('leaves a diagram inside the cap untouched', () => {
		expect(fitWithin(800, 400)).toEqual({ width: 800, height: 400, scale: 1 });
		expect(fitWithin(1_600, 10)).toEqual({ width: 1_600, height: 10, scale: 1 });
	});
	it('honours a custom cap and never returns zero pixels', () => {
		expect(fitWithin(2_000, 1_000, 1_000)).toEqual({ width: 1_000, height: 500, scale: 0.5 });
		expect(fitWithin(0, 10).width).toBe(1);
	});
});

describe('chrome discovery + limit aliases (ADR-0125 D3, task 1.2-T)', () => {
	const NAMES = ['DSI_MERMAID_CHROME_PATH', 'TELEGRAM_MERMAID_CHROME_PATH'] as const;
	const saved: Record<string, string | undefined> = {};
	const withEnv = async (env: Record<string, string | undefined>, run: () => void) => {
		for (const n of NAMES) {
			saved[n] = process.env[n];
			if (env[n] === undefined) delete process.env[n];
			else process.env[n] = env[n]!;
		}
		try {
			run();
		} finally {
			for (const n of NAMES) {
				if (saved[n] === undefined) delete process.env[n];
				else process.env[n] = saved[n]!;
			}
		}
	};

	it('(1) neither env name set → the chrome channel', async () => {
		await withEnv({}, () => {
			expect(configuredChromePath()).toBeUndefined();
			expect(chromeLaunchOptions()).toEqual({ channel: 'chrome' });
		});
	});
	it('(2) DSI_MERMAID_CHROME_PATH alone → that executable', async () => {
		await withEnv({ DSI_MERMAID_CHROME_PATH: '/x' }, () => {
			expect(chromeLaunchOptions()).toEqual({ executablePath: '/x' });
		});
	});
	it('(3) ONLY the legacy TELEGRAM_MERMAID_CHROME_PATH → still honoured for one release', async () => {
		await withEnv({ TELEGRAM_MERMAID_CHROME_PATH: '/y' }, () => {
			expect(chromeLaunchOptions()).toEqual({ executablePath: '/y' });
		});
	});
	it('(4) both set → the new name wins', async () => {
		await withEnv({ DSI_MERMAID_CHROME_PATH: '/x', TELEGRAM_MERMAID_CHROME_PATH: '/y' }, () => {
			expect(configuredChromePath()).toBe('/x');
			expect(chromeLaunchOptions()).toEqual({ executablePath: '/x' });
		});
	});
	it('(5) the limits were renamed, not changed: the legacy names alias the new ones', () => {
		expect(PHOTO_MAX_BYTES).toBe(10 * 1024 * 1024);
		expect(TELEGRAM_PHOTO_MAX_BYTES).toBe(PHOTO_MAX_BYTES);
		expect(PHOTO_MAX_PX_SUM).toBe(10_000);
		expect(TELEGRAM_PHOTO_MAX_PX_SUM).toBe(PHOTO_MAX_PX_SUM);
	});
});

describe('renderMermaidImage — live on this machine (DSH_LIVE=1)', () => {
	it.skipIf(process.env['DSH_LIVE'] !== '1')('the RCA sequence diagram renders through the installed Chrome to a PNG ≥ 800 px wide', async () => {
		const source = ['sequenceDiagram',
			'  U->>G: task; G->>S: POST message; S->>M: prompt',
			'  M-->>S: tool call; S->>F: read/write; M-->>S: reply',
			'  S-->>G: WS stream; G-->>U: answer'].join('\n');
		const started = Date.now();
		const png = await renderMermaidImage(source);
		const ms = Date.now() - started;
		const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
		expect(view.getUint32(0)).toBe(0x89504e47); // PNG signature
		const width = view.getUint32(16); // IHDR width
		expect(width).toBeGreaterThanOrEqual(800);
		const dir = join(import.meta.dirname, '__snapshots__');
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'mermaid-live.png'), png);
		console.log(`[live] ${width}x${view.getUint32(20)} px, ${png.byteLength} bytes, ${ms} ms`);
	}, 60_000);
});
