/**
 * InputMirror — the operator input mirror as a plain module (ADR-0019 thin
 * shell, BrowserPanel W4): ADR-0029 D6 letterbox-aware scaling, ADR-0061
 * D6 the live pointer state, the panel's own context menu, the wire
 * clipboard (D2/D3/D5) and the selection verbs (D7/D8). The mounted-panel
 * pins are browser-panel.test.ts (input mapping), browser-panel-contextmenu,
 * browser-panel-paste, browser-header-paste and chord-verbs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputMirror } from '$lib/components/browser/controller/input-mirror.svelte';

type Rect = { left: number; top: number; width: number; height: number };

let rect: Rect;
let viewport: { w: number; h: number };
let posts: { url: string; body: unknown }[];
let answers: Record<string, () => Response>;
let rafCb: (() => void) | null;
let proxy: ReturnType<typeof vi.fn<(body: unknown) => Promise<void>>>;
let openTab: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>;
let onDead: ReturnType<typeof vi.fn<(notify: boolean) => void>>;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
let readText: ReturnType<typeof vi.fn<() => Promise<string>>>;
let sessionId: string | null;
let mir: InputMirror | null;

const wrap = { getBoundingClientRect: () => ({ ...rect }) } as unknown as HTMLDivElement;

const bodies = () => posts.map((p) => p.body);

beforeEach(() => {
	posts = [];
	rect = { left: 100, top: 50, width: 400, height: 200 };
	viewport = { w: 800, h: 400 }; // scale 0.5, no letterbox
	answers = {};
	rafCb = null;
	proxy = vi.fn<(body: unknown) => Promise<void>>().mockResolvedValue(undefined);
	openTab = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
	onDead = vi.fn<(notify: boolean) => void>();
	writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
	readText = vi.fn<() => Promise<string>>().mockResolvedValue('');
	sessionId = 's1';
	vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
		rafCb = cb;
		return 1;
	});
	Object.defineProperty(navigator, 'clipboard', {
		value: { writeText, readText },
		configurable: true
	});
	vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
		posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
		const key = url.replace('/api/browser/s1', '');
		return Promise.resolve((answers[key] ?? (() => new Response('{}', { status: 200 })))());
	});
});

afterEach(() => {
	mir?.destroy();
	mir = null;
	vi.unstubAllGlobals();
});

const make = () =>
	(mir = new InputMirror(() => wrap, () => sessionId, () => '', () => viewport, proxy, openTab, onDead));

const mouse = (x: number, y: number, extra: Partial<MouseEvent> = {}) =>
	({ clientX: x, clientY: y, button: 0, detail: 1, preventDefault: vi.fn(), ...extra }) as unknown as MouseEvent;

const flush = async () => {
	for (let i = 0; i < 4; i++) await Promise.resolve();
};

describe('InputMirror — coordinate mapping (ADR-0029 D6)', () => {
	it('scales a click by displayed ÷ viewport against the wrap rect', async () => {
		const m = make();
		m.pointerDown(mouse(300, 250));
		await flush();
		expect(posts).toEqual([{ url: '/api/browser/s1/input', body: { kind: 'mouse', type: 'mousePressed', x: 400, y: 400, button: 'left', clickCount: 1 } }]);
	});

	it('a click on the letterbox bars maps to nothing — no phantom dispatch', async () => {
		viewport = { w: 800, h: 200 }; // 400x100 image centered in the 400x200 box: bars at top and bottom
		const m = make();
		m.pointerDown(mouse(300, 90)); // inside the top bar
		await flush();
		expect(posts).toHaveLength(0);
		m.pointerDown(mouse(300, 150)); // inside the image
		await flush();
		expect(posts).toHaveLength(1);
	});

	it('no wrap, no dispatch', async () => {
		const m = new InputMirror(() => null, () => 's1', () => '', () => viewport, proxy, openTab, onDead);
		m.pointerDown(mouse(300, 250));
		await flush();
		expect(posts).toHaveLength(0);
		m.destroy();
	});
});

describe('InputMirror — the pointer relay (ADR-0061 D6)', () => {
	it('only the LEFT button is dispatched; clickCount rides MouseEvent.detail', async () => {
		const m = make();
		m.pointerDown(mouse(300, 250, { button: 2, detail: 2 }));
		await flush();
		expect(posts).toHaveLength(0);
		m.pointerDown(mouse(300, 250, { detail: 2 }));
		m.pointerUp(mouse(300, 250, { detail: 2 }));
		await flush();
		expect(bodies()).toEqual([
			{ kind: 'mouse', type: 'mousePressed', x: 400, y: 400, button: 'left', clickCount: 2 },
			{ kind: 'mouse', type: 'mouseReleased', x: 400, y: 400, button: 'left', clickCount: 2 }
		]);
	});

	it('a missing detail is one click', async () => {
		make().pointerDown(mouse(300, 250, { detail: 0 }));
		await flush();
		expect((bodies()[0] as { clickCount: number }).clickCount).toBe(1);
	});

	it('moves coalesce to ONE mouseMoved per frame, the LAST position wins', async () => {
		const m = make();
		m.pointerMove(mouse(200, 150));
		m.pointerMove(mouse(240, 160));
		m.pointerMove(mouse(280, 170));
		expect(posts).toHaveLength(0);
		expect(rafCb).not.toBeNull();
		rafCb!();
		await flush();
		expect(bodies()).toEqual([{ kind: 'mouse', type: 'mouseMoved', x: 360, y: 240 }]);
	});

	it('a move while the LEFT button is held is a DRAG (buttons 1, clickCount 1) — the dead drag-select fix', async () => {
		const m = make();
		m.pointerDown(mouse(300, 250));
		await flush();
		posts = [];
		m.pointerMove(mouse(320, 250));
		rafCb!();
		await flush();
		expect(bodies()).toEqual([{ kind: 'mouse', type: 'mouseMoved', x: 440, y: 400, button: 'left', buttons: 1, clickCount: 1 }]);
		m.pointerUp(mouse(320, 250));
		posts = [];
		m.pointerMove(mouse(340, 250));
		rafCb!();
		await flush();
		expect(bodies()).toEqual([{ kind: 'mouse', type: 'mouseMoved', x: 480, y: 400 }]);
	});

	it('wheel is prevented and posts its deltas', async () => {
		const e = { clientX: 300, clientY: 250, deltaX: 3, deltaY: -120, preventDefault: vi.fn() } as unknown as WheelEvent;
		make().wheel(e);
		await flush();
		expect(e.preventDefault).toHaveBeenCalledTimes(1);
		expect(bodies()).toEqual([{ kind: 'mouse', type: 'mouseWheel', x: 400, y: 400, deltaX: 3, deltaY: -120 }]);
	});
});

describe('InputMirror — the death notice on dispatch (Ladder D4)', () => {
	it('a 409 on /input reports upward through the one seam', async () => {
		answers['/input'] = () => new Response('', { status: 409 });
		make().pointerDown(mouse(300, 250));
		await flush();
		expect(onDead).toHaveBeenCalledTimes(1);
		expect(onDead).toHaveBeenCalledWith(true);
	});

	it('no session, no dispatch and no notice; a network error is transient', async () => {
		sessionId = null;
		make().pointerDown(mouse(300, 250));
		await flush();
		expect(posts).toHaveLength(0);
		sessionId = 's1';
		vi.stubGlobal('fetch', () => Promise.reject(new Error('down')));
		make().pointerDown(mouse(300, 250));
		await flush();
		expect(onDead).not.toHaveBeenCalled();
	});
});

describe('InputMirror — the context menu (ADR-0061 D4)', () => {
	it('opens wrap-local, clamped inside the wrap, and asks /element what was hit', async () => {
		answers['/element'] = () =>
			new Response(JSON.stringify({ href: 'https://x.test/a', src: null, selection: 'sel text' }), { status: 200 });
		const m = make();
		const e = mouse(490, 240, { clientX: 490, clientY: 240 });
		m.contextMenu(e);
		expect(e.preventDefault).toHaveBeenCalledTimes(1);
		// wrap-local: x clamped by the 190px menu width (390 → 204), y clamped up to the 6px margin
		const px = 204;
		const py = 6;
		await flush();
		expect(posts[0].body).toEqual({ x: 780, y: 380 });
		expect(m.ctxMenu).toEqual({ px, py, href: 'https://x.test/a', src: null, selection: 'sel text' });
	});

	it('a menu closed before /element answers stays closed (no ghost menu)', async () => {
		let release!: (r: Response) => void;
		answers['/element'] = () =>
			new Promise<Response>((res) => {
				release = res;
			}) as unknown as Response;
		const m = make();
		m.contextMenu(mouse(300, 250));
		m.ctxClose();
		release(new Response(JSON.stringify({ href: 'h', src: null, selection: null }), { status: 200 }));
		await flush();
		expect(m.ctxMenu).toBeNull();
	});

	it('a refused /element leaves the wire-independent items on the menu', async () => {
		answers['/element'] = () => new Response('', { status: 500 });
		const m = make();
		m.contextMenu(mouse(300, 250));
		await flush();
		expect(m.ctxMenu).toEqual({ px: 200, py: 6, href: null, src: null, selection: null });
	});

	it('no session still opens the menu, without the data pass', async () => {
		sessionId = null;
		const m = make();
		m.contextMenu(mouse(300, 250));
		await flush();
		expect(posts).toHaveLength(0);
		expect(m.ctxMenu).not.toBeNull();
	});
});

describe('InputMirror — ctxAct fan-out', () => {
	const openWith = (facts: { href?: string | null; src?: string | null; selection?: string | null }) => {
		const m = make();
		answers['/element'] = () => new Response(JSON.stringify({ href: null, src: null, selection: null, ...facts }), { status: 200 });
		m.contextMenu(mouse(300, 250));
		return m;
	};

	it('open-image / open-link ride the panel openTab; copy-image / copy-link / copy-text ride the clipboard', async () => {
		let m = await openWith({ src: 'https://x.test/i.png' });
		await flush();
		m.ctxAct('open-image');
		expect(openTab).toHaveBeenCalledWith('https://x.test/i.png');
		expect(m.ctxMenu).toBeNull();
		m = await openWith({ href: 'https://x.test/a' });
		await flush();
		m.ctxAct('copy-link');
		await flush();
		expect(writeText).toHaveBeenCalledWith('https://x.test/a');
		m = await openWith({ selection: 'the words' });
		await flush();
		m.ctxAct('copy-text');
		await flush();
		expect(writeText).toHaveBeenCalledWith('the words');
	});

	it('reload rides the proxy; send-right-click posts a right press/release pair at the menu point', async () => {
		const m = make();
		m.contextMenu(mouse(300, 250));
		await flush();
		m.ctxAct('reload');
		expect(proxy).toHaveBeenCalledWith({ action: 'reload' });
		m.contextMenu(mouse(300, 250));
		await flush();
		posts = [];
		m.ctxAct('send-right-click');
		await flush();
		expect(bodies()).toEqual([
			{ kind: 'mouse', type: 'mousePressed', x: 400, y: 400, button: 'right', clickCount: 1 },
			{ kind: 'mouse', type: 'mouseReleased', x: 400, y: 400, button: 'right', clickCount: 1 }
		]);
		expect(m.ctxMenu).toBeNull();
	});

	it('an action without its fact is a no-op that still closes the menu; no menu, nothing', async () => {
		const m = make();
		m.ctxAct('open-link');
		expect(openTab).not.toHaveBeenCalled();
		m.contextMenu(mouse(300, 250));
		await flush();
		m.ctxAct('open-link'); // href null
		expect(openTab).not.toHaveBeenCalled();
		expect(m.ctxMenu).toBeNull();
	});
});

describe('InputMirror — the wire clipboard (ADR-0061 D2/D3/D5)', () => {
	it('a native paste is prevented and posts its text as ONE chunk', async () => {
		const e = { preventDefault: vi.fn(), clipboardData: { getData: () => 'hello glass' } } as unknown as ClipboardEvent;
		make().paste(e);
		await flush();
		expect(e.preventDefault).toHaveBeenCalledTimes(1);
		expect(bodies()).toEqual([{ kind: 'text', text: 'hello glass' }]);
	});

	it('an empty clipboard is a no-op (no POST)', async () => {
		const e = { preventDefault: vi.fn(), clipboardData: { getData: () => '' } } as unknown as ClipboardEvent;
		make().paste(e);
		await flush();
		expect(posts).toHaveLength(0);
	});

	it('a paste over 4096 chars chunks IN ORDER, awaiting each response', async () => {
		const text = 'a'.repeat(4096) + 'b'.repeat(10);
		const m = make();
		let release!: () => void;
		let first = true;
		vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
			posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
			if (first) {
				first = false;
				return new Promise<Response>((res) => {
					release = () => res(new Response('{}', { status: 200 }));
				});
			}
			return Promise.resolve(new Response('{}', { status: 200 }));
		});
		const done = m.sendTextChunks(text);
		await flush();
		expect(posts).toHaveLength(1); // the second chunk waits for the first answer
		release();
		await done;
		expect(posts.map((p) => (p.body as { text: string }).text.length)).toEqual([4096, 10]);
	});

	it('the header Paste button reads the host clipboard: pasted / empty / denied, honestly', async () => {
		readText.mockResolvedValueOnce('x'.repeat(5000));
		await expect(make().pasteFromHost()).resolves.toBe('pasted');
		expect(posts).toHaveLength(2);
		readText.mockResolvedValueOnce('');
		await expect(mir!.pasteFromHost()).resolves.toBe('empty');
		readText.mockRejectedValueOnce(new Error('refused'));
		await expect(mir!.pasteFromHost()).resolves.toBe('denied');
		sessionId = null;
		await expect(mir!.pasteFromHost()).resolves.toBe('denied');
		expect(posts).toHaveLength(2);
	});
});

describe('InputMirror — the key relay and the selection verbs (ADR-0061 D7/D8)', () => {
	const key = (e: Record<string, unknown>) =>
		({ preventDefault: vi.fn(), metaKey: false, ctrlKey: false, altKey: false, ...e }) as unknown as KeyboardEvent;

	it('a printable keyDown carries text; keyUp and multi-char keys do not', async () => {
		const m = make();
		m.onKey(key({ type: 'keydown', key: 'a', code: 'KeyA', keyCode: 65 }));
		m.onKey(key({ type: 'keyup', key: 'a', code: 'KeyA', keyCode: 65 }));
		m.onKey(key({ type: 'keydown', key: 'Enter', code: 'Enter', keyCode: 13 }));
		await flush();
		expect(bodies()).toEqual([
			{ kind: 'key', type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 13 - 13 + 65, text: 'a' },
			{ kind: 'key', type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, text: undefined },
			{ kind: 'key', type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: undefined }
		]);
	});

	it('⌘A posts selectAll and writes nothing; ⌘C posts selectionOnly and writes the selection', async () => {
		const m = make();
		const a = key({ type: 'keydown', key: 'a', metaKey: true });
		m.onKey(a);
		await flush();
		expect(a.preventDefault).toHaveBeenCalledTimes(1);
		expect(posts.map((p) => [p.url, p.body])).toEqual([['/api/browser/s1/element', { selectAll: true }]]);
		expect(writeText).not.toHaveBeenCalled();
		posts = [];
		answers['/element'] = () => new Response(JSON.stringify({ selection: 'picked words' }), { status: 200 });
		m.onKey(key({ type: 'keydown', key: 'c', ctrlKey: true }));
		await flush();
		expect(posts[0].body).toEqual({ selectionOnly: true });
		expect(writeText).toHaveBeenCalledWith('picked words');
	});

	it('a clipboard write that is refused breaks nothing', async () => {
		answers['/element'] = () => new Response(JSON.stringify({ selection: 's' }), { status: 200 });
		writeText.mockRejectedValueOnce(new Error('denied'));
		make().onKey(key({ type: 'keydown', key: 'c', metaKey: true }));
		await flush();
		expect(writeText).toHaveBeenCalledWith('s');
	});

	it('every other chord and Alt stay off the wire', async () => {
		const m = make();
		m.onKey(key({ type: 'keydown', key: 'v', metaKey: true }));
		m.onKey(key({ type: 'keydown', key: 'a', metaKey: true, altKey: true }));
		m.onKey(key({ type: 'keydown', key: 'n', altKey: true, code: 'Digit1' }));
		await flush();
		expect(posts).toHaveLength(0);
	});
});

describe('InputMirror — the menu closes on an outside pointerdown (capture)', () => {
	it('a pointerdown outside the menu closes it, one inside keeps it, and destroy removes the listener', async () => {
		const m = make();
		const outside = document.createElement('div');
		const menu = document.createElement('div');
		menu.setAttribute('data-testid', 'browser-ctxmenu');
		document.body.append(outside, menu);
		const pd = (el: HTMLElement) => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		m.contextMenu(mouse(300, 250));
		// the effect arms asynchronously; poll until an outside press closes the menu
		await vi.waitFor(() => {
			if (m.ctxMenu) pd(outside);
			expect(m.ctxMenu).toBeNull();
		});
		m.contextMenu(mouse(300, 250));
		pd(menu);
		expect(m.ctxMenu).not.toBeNull(); // inside the menu: kept
		m.destroy();
		mir = null;
		m.ctxClose();
		m.contextMenu(mouse(300, 250));
		pd(outside);
		expect(m.ctxMenu).not.toBeNull(); // the root is stopped: no listener left
		document.body.remove();
	});
});
