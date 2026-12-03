/**
 * TerminalPanel coverage gaps — the arms terminal-panel-coverage /
 * terminal-panel-heal / terminal-panel-hmr leave dark, each pinned by its
 * OBSERVABLE effect: the theme + font $effects on a LIVE xterm instance
 * (option-setter idiom), focusTerminal's two arms, the serialized write
 * chain surviving a dead fetch, the resize gate (token '' / same dims /
 * refused POST), the mount ladder's refused-reattach and unmount-while-
 * probing arms, baton frame shape fallbacks, the fallback input's non-
 * Enter / no-token arms, the font slider's optional callback, and the HMR
 * dispose-hook lease. Same harness as terminal-panel-coverage.test.ts.
 */
import { mount, unmount, flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { themePrefs } from '$lib/utils/theme-prefs.svelte';
import { resetStreamHubForTests } from '../../src/lib/services/terminal/stream-hub.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';

interface FakeXterm {
	options: Record<string, unknown>;
	opened: unknown;
	written: string[];
	focusCount: number;
	disposed: boolean;
	cols: number;
	rows: number;
	resizeHandler: ((e: { cols: number; rows: number }) => void) | null;
	dataHandler: ((data: string) => void) | null;
}

const xtermState = vi.hoisted(() => ({
	fail: false,
	instances: [] as unknown[]
}));

const hotState = vi.hoisted(() => ({
	fake: null as null | {
		dispose: (cb: () => void) => void;
		on: (event: string, cb: (payload?: unknown) => void) => void;
	}
}));

// Default: no hot context (the production shape) — identical to the real
// module under vitest, so only the HMR dispose test arms a fake.
vi.mock('$lib/components/terminal/terminal-hmr.js', () => ({
	panelHot: () => hotState.fake ?? undefined
}));

vi.mock('@xterm/xterm', () => ({
	Terminal: class {
		options: Record<string, unknown>;
		opened: unknown = null;
		written: string[] = [];
		focusCount = 0;
		disposed = false;
		cols = 80;
		rows = 24;
		resizeHandler: ((e: { cols: number; rows: number }) => void) | null = null;
		dataHandler: ((data: string) => void) | null = null;
		constructor(options: Record<string, unknown>) {
			if (xtermState.fail) throw new Error('xterm unavailable');
			this.options = { ...options };
			xtermState.instances.push(this);
		}
		open(el: unknown) {
			this.opened = el;
		}
		loadAddon() {}
		write(data: string) {
			this.written.push(data);
		}
		onResize(fn: (e: { cols: number; rows: number }) => void) {
			this.resizeHandler = fn;
		}
		onData(fn: (data: string) => void) {
			this.dataHandler = fn;
		}
		focus() {
			this.focusCount++;
		}
		dispose() {
			this.disposed = true;
		}
	}
}));

const fitState = vi.hoisted(() => ({ instances: [] as Array<{ fitCount: number }> }));

vi.mock('@xterm/addon-fit', () => ({
	FitAddon: class {
		fitCount = 0;
		constructor() {
			fitState.instances.push(this);
		}
		fit() {
			this.fitCount++;
		}
	}
}));

let lastES: FakeEventSource | null = null;

/** The floor wire's EventSource (ADR-0088 D1): ONE page source, unnamed
 *  data lines through onmessage, frames addressed by { channel, data }. */
class FakeEventSource {
	url: string;
	closed = false;
	onmessage: ((e: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	constructor(url: string) {
		this.url = url;
		lastES = this;
	}
	close() {
		this.closed = true;
	}
	emit(kind: string, data?: string) {
		// the real hub wire ALWAYS tags frames with sessionId (ADR-0053);
		// the fake injects the attach's own id so test literals stay terse
		let o: Record<string, unknown> = {};
		try {
			o = data ? (JSON.parse(data) as Record<string, unknown>) : {};
		} catch {
			/* torn frame stays torn */
		}
		if (!('sessionId' in o)) o.sessionId = this.attachIds()[0];
		this.onmessage?.({ data: JSON.stringify({ channel: 'terminal', data: { event: kind, ...o } }) });
	}
	/** The terminal attach's ids as this connection's subs body carries them. */
	attachIds(): string[] {
		const marker = 'subs=';
		const at = this.url.indexOf(marker);
		try {
			const subs = JSON.parse(decodeURIComponent(this.url.slice(at + marker.length))) as Array<{
				channel: string;
				payload?: { ids?: string[] };
			}>;
			return subs.find((s) => s.channel === 'terminal')?.payload?.ids ?? [];
		} catch {
			return [];
		}
	}
}

class FakeResizeObserver {
	constructor(cb: () => void) {
		void cb;
	}
	observe() {}
	disconnect() {}
}

type FetchRoute = (url: string, init?: RequestInit) => Promise<Response> | undefined;
let fetchRoute: FetchRoute = () => undefined;

function jsonResponse(body: unknown, ok = true): Response {
	return new Response(JSON.stringify(body), {
		status: ok ? 200 : 500,
		headers: { 'content-type': 'application/json' }
	});
}

async function tick(ms = 10): Promise<void> {
	await new Promise((r) => setTimeout(r, ms));
}

/** A deferred fetch — the route hands back the resolver so a test can
 *  settle (or refuse) a wire call at a chosen moment. */
function deferred(): { promise: Promise<Response>; resolve: (r: Response) => void; reject: (e: unknown) => void } {
	let resolve!: (r: Response) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<Response>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** Solo-mode route: probe enabled (optionally theming / live sessions),
 *  fresh open s1/t1, everything else ok. */
function openRoute(opts: { theming?: boolean; sessions?: Array<{ id: string; exited: boolean }> } = {}): FetchRoute {
	return (url, init) => {
		if (url === '/api/terminal' && !init)
			return Promise.resolve(jsonResponse({ enabled: true, theming: opts.theming, sessions: opts.sessions ?? [] }));
		if (url === '/api/terminal' && init)
			return Promise.resolve(jsonResponse({ sessionId: 's1', token: 't1', totalBytes: 0 }));
		if (url.endsWith('/reattach')) return Promise.resolve(jsonResponse({ token: 't9', fromByte: 0 }));
		if (url.includes('/send')) return Promise.resolve(jsonResponse({ ok: true }));
		return Promise.resolve(jsonResponse({}));
	};
}

interface Mounted {
	target: HTMLElement;
	app: Record<string, unknown>;
	cleanup: () => void;
}

/** Mount the panel DIRECTLY (no host stub) so its exported focusTerminal
 *  is callable; props are static (use the tunable host for prop retunes). */
async function mountPanel(props: Record<string, unknown> = {}): Promise<Mounted> {
	const { default: Panel } = await import('$lib/components/terminal/TerminalPanel.svelte');
	const target = document.body.appendChild(document.createElement('div'));
	const app = mount(Panel as unknown as (o: Record<string, unknown>) => Record<string, unknown>, { target, props });
	flushSync();
	await tick();
	flushSync();
	return {
		target,
		app,
		cleanup: () => {
			unmount(app as never);
			target.remove();
		}
	};
}

interface Tunable extends Mounted {
	setZoom: (z: number) => void;
	setFont: (px: number) => void;
}

async function mountTunable(props: Record<string, unknown> = {}): Promise<Tunable> {
	const { default: Host } = await import('./TerminalPanelTunable.svelte');
	const target = document.body.appendChild(document.createElement('div'));
	const app = mount(Host, { target, props });
	const exports = app as unknown as Tunable['app'] & { setZoom: (z: number) => void; setFont: (px: number) => void };
	flushSync();
	await tick();
	flushSync();
	return {
		target,
		app: exports,
		setZoom: exports.setZoom,
		setFont: exports.setFont,
		cleanup: () => {
			unmount(app);
			target.remove();
		}
	};
}

function liveXterm(): FakeXterm {
	return xtermState.instances[xtermState.instances.length - 1] as FakeXterm;
}

function sendBodies(action: string): Array<Record<string, unknown>> {
	return vi
		.mocked(fetch)
		.mock.calls.filter((c) => String(c[0]).includes('/send'))
		.map((c) => JSON.parse(String((c[1] as RequestInit | undefined)?.body ?? '{}')) as Record<string, unknown>)
		.filter((b) => b.action === action);
}

function badge(h: Mounted, id: string): HTMLElement | null {
	return h.target.querySelector('[data-testid="' + id + '"]');
}

beforeEach(() => {
	resetStreamHubForTests();
	resetFloorStreamHubForTests();
	xtermState.fail = false;
	xtermState.instances.length = 0;
	fitState.instances.length = 0;
	hotState.fake = null;
	lastES = null;
	vi.stubGlobal('EventSource', FakeEventSource);
	vi.stubGlobal('ResizeObserver', FakeResizeObserver as unknown as typeof ResizeObserver);
	vi.stubGlobal('fetch', vi.fn((url: string | URL | Request, init?: RequestInit) => fetchRoute(String(url), init)));
});

afterEach(() => {
	resetStreamHubForTests();
	resetFloorStreamHubForTests();
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
	themePrefs.set('light');
});

describe('TerminalPanel — theme + font option-setter effects on the LIVE xterm', () => {
	it('theming off: a page theme flip keeps xterm on its own palette (theme stays undefined)', async () => {
		fetchRoute = openRoute({ theming: false });
		const h = await mountPanel();
		const x = liveXterm();
		expect(x.opened).not.toBeNull();
		expect(x.options.theme).toBeUndefined();
		// the resolved theme changes under a live instance → the effect
		// re-fires and writes the (null → undefined) self-dark position
		themePrefs.set('dark');
		await tick();
		flushSync();
		expect(x.options.theme).toBeUndefined();
		themePrefs.set('light');
		await tick();
		flushSync();
		expect(x.options.theme).toBeUndefined();
		h.cleanup();
	});

	it('theming on: the live xterm follows html[data-theme] flip by flip (ADR-0023 follow-up)', async () => {
		fetchRoute = openRoute({ theming: true });
		const h = await mountPanel();
		const x = liveXterm();
		// created with the resolved palette (light is the module default)
		expect((x.options.theme as { background: string }).background).toBe('#ffffff');
		themePrefs.set('dark');
		await tick();
		flushSync();
		expect((x.options.theme as { background: string }).background).toBe('#0d1117');
		expect(h.target.querySelector('[data-testid="terminal-panel"]')!.className).toContain('bg-surface-elevated');
		themePrefs.set('light');
		await tick();
		flushSync();
		expect((x.options.theme as { background: string }).background).toBe('#ffffff');
		h.cleanup();
	});

	it('zoom and base-font retunes reach the live xterm as fontSize = font × zoom, each with a refit', async () => {
		fetchRoute = openRoute();
		const h = await mountTunable();
		const x = liveXterm();
		const fit = fitState.instances[fitState.instances.length - 1];
		expect(x.options.fontSize).toBe(14); // 14px × zoom 1
		const fitsAtMount = fit.fitCount;
		h.setZoom(1.5);
		await tick();
		flushSync();
		expect(x.options.fontSize).toBe(21);
		expect(fit.fitCount).toBeGreaterThan(fitsAtMount);
		const fitsAfterZoom = fit.fitCount;
		h.setFont(10.5);
		await tick();
		flushSync();
		expect(x.options.fontSize).toBe(15.75);
		expect(fit.fitCount).toBeGreaterThan(fitsAfterZoom);
		h.cleanup();
	});

	it('an odd zoom rounds the glyph size to hundredths (no fractional-pixel drift)', async () => {
		fetchRoute = openRoute();
		const h = await mountTunable();
		h.setZoom(0.9);
		await tick();
		flushSync();
		expect(liveXterm().options.fontSize).toBe(12.6);
		h.cleanup();
	});
});

describe('TerminalPanel — focusTerminal (the desk ⌥+N shortcut target)', () => {
	it('with a live xterm: focuses the terminal surface', async () => {
		fetchRoute = openRoute();
		const h = await mountPanel();
		const x = liveXterm();
		const before = x.focusCount;
		(h.app.focusTerminal as () => void)();
		expect(x.focusCount).toBe(before + 1);
		h.cleanup();
	});

	it('without an xterm (fallback surface): focuses the textarea inside the terminal element', async () => {
		xtermState.fail = true;
		fetchRoute = openRoute();
		const h = await mountPanel();
		expect(badge(h, 'terminal-fallback')).not.toBeNull();
		const host = badge(h, 'terminal-host') as HTMLElement;
		const termEl = host.firstElementChild?.firstElementChild as HTMLElement | null;
		expect(termEl).not.toBeNull();
		const textarea = document.createElement('textarea');
		termEl!.appendChild(textarea);
		(h.app.focusTerminal as () => void)();
		expect(document.activeElement).toBe(textarea);
		// the host click routes the same way (textarea arm, no xterm)
		document.body.focus();
		expect(document.activeElement).not.toBe(textarea);
		host.click();
		expect(document.activeElement).toBe(textarea);
		h.cleanup();
	});
});

describe('TerminalPanel — the serialized write chain (queueWrite)', () => {
	it('keystrokes POST strictly one after another — the next waits for the previous write to settle', async () => {
		const first = deferred();
		let writePosts = 0;
		fetchRoute = (url, init) => {
			const body = (init?.body ?? '').toString();
			if (url.includes('/send') && body.includes('"write"')) {
				writePosts += 1;
				if (writePosts === 1) return first.promise;
			}
			return openRoute()(url, init);
		};
		const h = await mountPanel();
		const x = liveXterm();
		x.dataHandler!('a\n');
		await tick();
		expect(sendBodies('write').length).toBe(1);
		x.dataHandler!('b\n');
		await tick();
		// the second keystroke is parked behind the pending first write
		expect(sendBodies('write').length).toBe(1);
		first.resolve(jsonResponse({ ok: true }));
		await tick();
		await tick();
		const writes = sendBodies('write');
		expect(writes.length).toBe(2);
		expect(writes[1].data).toBe('b\n'); // order preserved
		h.cleanup();
	});

	it('a DEAD fetch (network rejection) under one keystroke does not break the chain — a later keystroke still posts', async () => {
		const dead = deferred();
		let writeAttempts = 0;
		fetchRoute = (url, init) => {
			const body = (init?.body ?? '').toString();
			if (url.includes('/send') && body.includes('"write"')) {
				writeAttempts += 1;
				if (writeAttempts === 1) return dead.promise;
				return Promise.resolve(jsonResponse({ ok: true }));
			}
			return openRoute()(url, init);
		};
		const h = await mountPanel();
		const x = liveXterm();
		x.dataHandler!('lost\n');
		await tick();
		expect(sendBodies('write').length).toBe(1); // the first write is out on the wire, pending
		x.dataHandler!('skipped\n'); // parked behind the dying write
		dead.reject(new TypeError('network down')); // the wire dies under the first write
		await tick();
		await tick();
		x.dataHandler!('kept\n'); // the chain recovered: the next keystroke goes out
		await tick();
		await tick();
		const writes = sendBodies('write');
		// the chain's rejection arm swallowed the dead write (no unhandled
		// rejection, panel alive): the keystroke parked BEHIND the dying write
		// is skipped, the one after it posts — order never scrambles.
		expect(writeAttempts).toBe(2);
		expect(writes.map((b) => b.data)).toEqual(['lost\n', 'kept\n']);
		h.cleanup();
	});
});

describe('TerminalPanel — PTY size sync (syncPtyDims)', () => {
	it('the fitted dims POST as a resize only when they CHANGE; a refused resize is silent', async () => {
		let resizes = 0;
		fetchRoute = (url, init) => {
			const body = (init?.body ?? '').toString();
			if (url.includes('/send') && body.includes('"resize"')) {
				resizes += 1;
				// the first resize dies at the network; the rest are accepted
				if (resizes === 1) return Promise.reject(new TypeError('offline'));
				return Promise.resolve(jsonResponse({ ok: true }));
			}
			return openRoute()(url, init);
		};
		const h = await mountPanel();
		const x = liveXterm();
		// attach pushed the fitted 80×24 once
		expect(sendBodies('resize')).toEqual([{ token: 't1', action: 'resize', cols: 80, rows: 24 }]);
		x.resizeHandler!({ cols: 80, rows: 24 }); // a refit that landed on the same cells
		await tick();
		expect(sendBodies('resize').length).toBe(1);
		x.resizeHandler!({ cols: 120, rows: 40 }); // the floor dragged the width
		await tick();
		await tick();
		const posted = sendBodies('resize');
		expect(posted.length).toBe(2);
		expect(posted[1]).toMatchObject({ cols: 120, rows: 40 });
		// the panel is still alive and writing after the refused resize
		x.dataHandler!('ok\n');
		await tick();
		expect(sendBodies('write').length).toBe(1);
		h.cleanup();
	});

	it("an ADOPTED row (token '') never pushes a resize until the baton is claimed", async () => {
		fetchRoute = openRoute();
		const h = await mountPanel({ assigned: { sessionId: 'adopted', token: '' } });
		const x = liveXterm();
		expect(x.opened).not.toBeNull();
		expect(sendBodies('resize')).toEqual([]); // attach itself sent nothing
		x.resizeHandler!({ cols: 111, rows: 33 });
		await tick();
		expect(sendBodies('resize')).toEqual([]);
		// the keystroke still queues with the empty token — the server 403
		// is what claims the baton (the heal suite pins the heal)
		x.dataHandler!('ls\n');
		await tick();
		expect(sendBodies('write')[0]).toMatchObject({ token: '', data: 'ls\n' });
		h.cleanup();
	});
});

describe('TerminalPanel — mount ladder arms the host tests skip', () => {
	it('a live session whose reattach is REFUSED → the disabled floor, no stream, no fresh open', async () => {
		fetchRoute = (url, init) => {
			if (url === '/api/terminal' && !init)
				return Promise.resolve(jsonResponse({ enabled: true, sessions: [{ id: 's9', exited: false }] }));
			if (url.endsWith('/reattach')) return Promise.resolve(jsonResponse({ error: 'gone' }, false));
			return openRoute()(url, init);
		};
		const h = await mountPanel();
		await tick();
		flushSync();
		expect(badge(h, 'terminal-disabled')).not.toBeNull();
		expect(badge(h, 'terminal-host')).toBeNull();
		expect(lastES).toBeNull();
		const posts = vi.mocked(fetch).mock.calls.filter((c) => String(c[0]) === '/api/terminal' && c[1]);
		expect(posts).toHaveLength(0); // never opened a duplicate session
		h.cleanup();
	});

	it('unmount while the probe is still in flight → the late answer never opens a stream (destroyed arm)', async () => {
		const probe = deferred();
		fetchRoute = (url, init) => {
			if (url === '/api/terminal' && !init) return probe.promise;
			return openRoute()(url, init);
		};
		const h = await mountPanel();
		h.cleanup();
		probe.resolve(jsonResponse({ enabled: true, sessions: [] }));
		await tick();
		flushSync();
		expect(lastES).toBeNull();
		expect(sendBodies('close')).toEqual([]); // nothing was ever held
		h.cleanup();
	});
});

describe('TerminalPanel — baton frame shapes (ADR-0079 D7 mirror)', () => {
	it('a frame without a holder, or a non-string holderId, renders no badge / no title — the solo panel has no desk tab to select', async () => {
		fetchRoute = openRoute();
		const h = await mountPanel();
		lastES!.emit('baton', JSON.stringify({ since: 1 }));
		await tick();
		flushSync();
		expect(badge(h, 'terminal-baton-badge')).toBeNull(); // holder '' is neither arm

		// automation WITHOUT an id: the amber badge, no title attribute
		lastES!.emit('baton', JSON.stringify({ holder: 'automation', holderId: null, since: 2 }));
		await tick();
		flushSync();
		const amber = badge(h, 'terminal-baton-badge')!;
		expect(amber.className).toContain('bg-amber-700');
		expect(amber.getAttribute('title')).toBeNull();

		// a non-string holderId (number) coerces to null the same way
		lastES!.emit('baton', JSON.stringify({ holder: 'automation', holderId: 7, since: 3 }));
		await tick();
		flushSync();
		expect(badge(h, 'terminal-baton-badge')!.getAttribute('title')).toBeNull();

		// take frames on a SOLO panel: nothing to select, nothing breaks
		lastES!.emit('baton', JSON.stringify({ holder: 'unassigned', holderId: 'x', since: 4 }));
		lastES!.emit('baton', JSON.stringify({ holder: 'automation', holderId: 'lead', since: 5 }));
		await tick();
		flushSync();
		expect(badge(h, 'terminal-baton-badge')?.textContent).toBe('agent holds this terminal');
		expect(badge(h, 'terminal-baton-badge')!.getAttribute('title')).toBe('lead');
		h.cleanup();
	});

	it('an unknown settle reason renders an EMPTY badge (settleText fallback) without closing anything', async () => {
		fetchRoute = openRoute();
		const h = await mountPanel();
		lastES!.emit('settled', JSON.stringify({ reason: 'some_future_reason' }));
		await tick();
		flushSync();
		const b = badge(h, 'terminal-settle-badge');
		expect(b).not.toBeNull();
		expect(b!.textContent).toBe('');
		expect(badge(h, 'terminal-closed')).toBeNull();
		h.cleanup();
	});

	it('a closed frame with no quiescent flag reads as NOT quiescent (the lingering suffix shows)', async () => {
		fetchRoute = openRoute();
		const h = await mountPanel();
		lastES!.emit('closed', JSON.stringify({}));
		await tick();
		flushSync();
		expect(badge(h, 'terminal-closed')?.textContent).toContain('(lingering)');
		h.cleanup();
	});
});

describe('TerminalPanel — fallback surface input + font slider', () => {
	it("a non-Enter key never posts; with NO token (adopted row, xterm failed) Enter never posts either", async () => {
		xtermState.fail = true;
		fetchRoute = openRoute();
		const h = await mountPanel({ assigned: { sessionId: 'adopted', token: '' } });
		const input = badge(h, 'terminal-input') as HTMLInputElement;
		expect(input).not.toBeNull();
		input.value = 'rm -rf';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await tick();
		expect(sendBodies('write')).toEqual([]);
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await tick();
		expect(sendBodies('write')).toEqual([]); // !token arm: nothing to send with
		expect(input.value).toBe(''); // the line was still consumed
		h.cleanup();
	});

	it('theming on + xterm failed: the fallback input wears the themed classes', async () => {
		xtermState.fail = true;
		fetchRoute = openRoute({ theming: true });
		const h = await mountPanel();
		const input = badge(h, 'terminal-input') as HTMLInputElement;
		expect(input.className).toContain('bg-surface-alt');
		expect(input.className).toContain('text-text-primary');
		expect(input.getAttribute('placeholder')).toBeTruthy();
		h.cleanup();
	});

	it('the font slider reports px through onFontChange; a missing callback is harmless', async () => {
		fetchRoute = openRoute();
		const onFontChange = vi.fn();
		const h = await mountTunable({ onFontChange });
		const slider = badge(h, 'terminal-font-slider') as HTMLInputElement;
		expect(slider).not.toBeNull();
		expect(slider.getAttribute('aria-label')).toBeTruthy();
		expect(badge(h, 'terminal-font-slider-readout')?.textContent).toBe('14px');
		slider.value = '12';
		slider.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(onFontChange).toHaveBeenCalledWith(12);
		h.cleanup();

		const plain = await mountPanel(); // no onFontChange prop
		const s2 = badge(plain, 'terminal-font-slider') as HTMLInputElement;
		s2.value = '9';
		s2.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(badge(plain, 'terminal-panel')).not.toBeNull();
		plain.cleanup();
	});

	it('termFontSize prop seeds the slider readout and the xterm font', async () => {
		fetchRoute = openRoute();
		const h = await mountTunable();
		h.setFont(18);
		await tick();
		flushSync();
		expect(badge(h, 'terminal-font-slider-readout')?.textContent).toBe('18px');
		expect(liveXterm().options.fontSize).toBe(18);
		h.cleanup();
	});
});

describe('TerminalPanel — HMR dispose-hook lease', () => {
	it('a hot-context dispose (this module invalidated) marks the teardown HMR-sourced → NO close POST', async () => {
		let disposeHook: (() => void) | null = null;
		hotState.fake = {
			dispose: (cb: () => void) => {
				disposeHook = cb;
			},
			on: () => {}
		};
		fetchRoute = openRoute();
		const h = await mountPanel();
		expect(disposeHook).not.toBeNull();
		disposeHook!();
		h.cleanup();
		await tick();
		expect(sendBodies('close')).toEqual([]);
	});

	it('dispose hook NOT fired (hot present but untouched) → the deliberate close still posts', async () => {
		hotState.fake = { dispose: () => {}, on: () => {} };
		fetchRoute = openRoute();
		const h = await mountPanel();
		h.cleanup();
		await tick();
		expect(sendBodies('close')).toHaveLength(1);
	});
});
