/**
 * GlassSession — the glass session machine as a plain module (ADR-0019 thin
 * shell, BrowserPanel W5): the SSE lifecycle and the Ghost Glass death arms,
 * the tab strip mirror + external-activate re-attach (ADR-0040 D5), tab
 * activate / open / close (ADR-0040 D4, ADR-0042 D3), frame drawing, and the
 * poll-while-live. The mounted-panel pins are browser-panel.test.ts,
 * browser-panel-tabs, browser-panel-death-arm, browser-panel-es-error and
 * browser-panel-branch-mop / -mop2.
 *
 * ADR-0152 D2: the session constructs NO EventSource — it subscribes the
 * tab's glass wire (floor/glass-wire.svelte.ts). EventSource is stubbed with
 * the wire-speaking GlassWireEventSource helper: ONE socket per attach set,
 * `?subs=[{ glassId, fromSeq }]` in the URL, frames via fire()/frame().
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlassSession } from '$lib/components/browser/controller/glass-session.svelte';
import { GlassWireEventSource } from './helpers/floor-hub-event-source';
import { resetGlassWireForTests } from '$lib/services/floor/glass-wire.svelte';

class FakeImage {
	static last: FakeImage | null = null;
	width = 0;
	height = 0;
	onload: (() => void) | null = null;
	_src = '';
	constructor() {
		FakeImage.last = this;
	}
	set src(v: string) {
		this._src = v;
	}
}

const tab = (targetId: string, tabId: number, active = false, url = 'https://a.test/') => ({
	targetId, tabId, url, title: 't' + tabId, active
});

let calls: { url: string; init?: RequestInit }[];
let answers: Record<string, () => Response>;
let ctx: { fillStyle: string; fillRect: ReturnType<typeof vi.fn>; drawImage: ReturnType<typeof vi.fn> };
let canvas: { width: number; height: number; getContext: () => typeof ctx };
let box: { w: number; h: number };
let onClosed: ReturnType<typeof vi.fn<() => void>>;
let sync: ReturnType<typeof vi.fn<() => void>>;
let resetPosted: ReturnType<typeof vi.fn<() => void>>;
let sessionId: string | null;
let gs: GlassSession | null;

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
/** The wire's URL for glass s1 at a resume seq (ADR-0152 D2). */
const wireUrl = (fromSeq: number) =>
	'/api/glass/stream?subs=' + encodeURIComponent(JSON.stringify([{ channel: 'glass', payload: { glassId: 's1', fromSeq } }]));
const flush = async () => {
	for (let i = 0; i < 6; i++) await Promise.resolve();
};
/** A macrotask: the wire re-opens on a deferred 0 ms setTimeout after a set change. */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => {
	calls = [];
	answers = {};
	ctx = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
	canvas = { width: 0, height: 0, getContext: () => ctx };
	box = { w: 400, h: 200 };
	onClosed = vi.fn<() => void>();
	sync = vi.fn<() => void>();
	resetPosted = vi.fn<() => void>();
	sessionId = 's1';
	GlassWireEventSource.reset();
	FakeImage.last = null;
	vi.stubGlobal('EventSource', GlassWireEventSource);
	vi.stubGlobal('Image', FakeImage);
	vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		return Promise.resolve((answers[url] ?? (() => ok({})))());
	});
});

afterEach(() => {
	gs?.destroy();
	gs = null;
	resetGlassWireForTests(); // ADR-0152 D2: the wire pins its state on globalThis
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const make = (sid: () => string | null = () => sessionId) =>
	(gs = new GlassSession(
		() => ({ getBoundingClientRect: () => ({ width: box.w, height: box.h, left: 0, top: 0 }) }) as unknown as HTMLDivElement,
		() => canvas as unknown as HTMLCanvasElement,
		sid,
		() => '',
		() => box,
		sync,
		resetPosted,
		onClosed
	));

describe('GlassSession — the SSE lifecycle (ADR-0029)', () => {
	it('attachStream opens ONE socket at fromSeq and releases the previous one', () => {
		const s = make();
		s.attachStream(0);
		expect(GlassWireEventSource.instances.map((e) => e.url)).toEqual([wireUrl(0)]);
		expect(GlassWireEventSource.instances[0].subs()).toEqual([{ glassId: 's1', fromSeq: 0 }]);
		s.attachStream(42);
		expect(GlassWireEventSource.instances).toHaveLength(2);
		expect(GlassWireEventSource.instances[1].url).toBe(wireUrl(42));
		expect(GlassWireEventSource.instances[1].subs()).toEqual([{ glassId: 's1', fromSeq: 42 }]);
		expect(GlassWireEventSource.instances[0].closed).toBe(1);
	});

	it('no session, no socket', () => {
		make(() => null).attachStream(0);
		expect(GlassWireEventSource.instances).toHaveLength(0);
	});

	it('a frame sets the lamp live, clears the failure reason, draws, syncs the viewport', async () => {
		const s = make();
		s.status = 'failed';
		s.failReason = 'boom';
		s.attachStream(0);
		GlassWireEventSource.instances[0].fire('frame', JSON.stringify({ jpeg: 'AAA', metadata: {} }));
		await flush();
		expect(s.status).toBe('live');
		expect(s.failReason).toBeNull();
		expect(FakeImage.last!._src).toBe('data:image/jpeg;base64,AAA');
		expect(sync).toHaveBeenCalled();
	});

	it('an SSE error sets failed — unless the lamp is already closed', () => {
		const s = make();
		s.attachStream(0);
		GlassWireEventSource.instances[0].fireError(); // the wire's onerror → every listener hears { event: 'error' }
		expect(s.status).toBe('failed');
		s.markClosed();
		GlassWireEventSource.instances[0].fireError(); // a late error on the released socket
		expect(s.status).toBe('closed');
	});
});

describe('GlassSession — the Ghost Glass death arms (RCA 2026-10-31)', () => {
	it("a 'died' event flips the lamp, empties the strip and closes the source", async () => {
		const s = make();
		answers['/api/browser/s1/tabs'] = () => ok({ tabs: [tab('a', 1, true)] });
		await s.refreshTabs();
		expect(s.tabs).toHaveLength(1);
		s.attachStream(0);
		GlassWireEventSource.instances[0].fire('died');
		expect(s.status).toBe('closed');
		expect(s.tabs).toEqual([]);
		expect(GlassWireEventSource.instances[0].closed).toBe(1);
	});

	it('markClosed is the one seam: lamp closed, socket released', () => {
		const s = make();
		s.attachStream(0);
		s.markClosed();
		expect(s.status).toBe('closed');
		expect(GlassWireEventSource.instances[0].closed).toBe(1);
	});
});

describe('GlassSession — the tab strip mirror (ADR-0040 D5)', () => {
	it('refreshTabs replaces the strip from the registry; a malformed payload degrades to no tabs', async () => {
		const s = make();
		answers['/api/browser/s1/tabs'] = () => ok({ tabs: [tab('a', 1, true), tab('b', 2)] });
		await s.refreshTabs();
		expect(calls.map((c) => c.url)).toEqual(['/api/browser/s1/tabs']);
		expect(s.tabs.map((t) => t.targetId)).toEqual(['a', 'b']);
		answers['/api/browser/s1/tabs'] = () => ok({ nope: 1 });
		await s.refreshTabs();
		expect(s.tabs).toEqual([]);
		answers['/api/browser/s1/tabs'] = () => new Response('not json', { status: 200 });
		await s.refreshTabs();
		expect(s.tabs).toEqual([]);
	});

	it('a definitive 404 or 409 closes the lamp and empties the strip; other statuses are ignored', async () => {
		const s = make();
		s.tabs = [tab('a', 1, true)];
		answers['/api/browser/s1/tabs'] = () => new Response('', { status: 500 });
		await s.refreshTabs();
		expect(s.status).toBe('opening');
		for (const code of [404, 409]) {
			s.status = 'live';
			s.tabs = [tab('a', 1, true)];
			answers['/api/browser/s1/tabs'] = () => new Response('', { status: code });
			await s.refreshTabs();
			expect([s.status, s.tabs]).toEqual(['closed', []]);
		}
	});

	it('a network blip is transient — the strip keeps its face', async () => {
		const s = make();
		s.tabs = [tab('a', 1, true)];
		vi.stubGlobal('fetch', () => Promise.reject(new Error('down')));
		await s.refreshTabs();
		expect(s.tabs).toHaveLength(1);
	});

	it('an EXTERNAL activate re-attaches the stream exactly once; the first read and a mid-switch do not', async () => {
		const s = make();
		s.attachStream(0);
		answers['/api/browser/s1/tabs'] = () => ok({ tabs: [tab('a', 1, true)] });
		await s.refreshTabs();
		expect(GlassWireEventSource.instances).toHaveLength(1); // first read: nothing to compare
		await s.refreshTabs();
		expect(GlassWireEventSource.instances).toHaveLength(1); // same active tab
		answers['/api/browser/s1/tabs'] = () => ok({ tabs: [tab('a', 1), tab('b', 2, true)] });
		s.switching = true;
		await s.refreshTabs();
		expect(GlassWireEventSource.instances).toHaveLength(1); // the panel's own activate re-attaches itself
		s.switching = false;
		answers['/api/browser/s1/tabs'] = () => ok({ tabs: [tab('c', 3, true)] });
		await s.refreshTabs();
		expect(GlassWireEventSource.instances).toHaveLength(2);
		expect(GlassWireEventSource.instances[1].subs()).toEqual([{ glassId: 's1', fromSeq: 0 }]);
		await s.refreshTabs();
		expect(GlassWireEventSource.instances).toHaveLength(2);
	});
});

describe('GlassSession — activateTab (ADR-0040 D4)', () => {
	it('guards: no session, mid-switch, or the tab already active post nothing', async () => {
		const s = make();
		s.tabs = [tab('a', 1, true), tab('b', 2)];
		await s.activateTab('a');
		s.switching = true;
		await s.activateTab('b');
		s.switching = false;
		await make(() => null).activateTab('b');
		expect(calls).toHaveLength(0);
	});

	it('paints the boundary frame, learns dpr, re-attaches at the carried seq, refreshes the strip', async () => {
		const s = make();
		s.tabs = [tab('a', 1, true), tab('b', 2)];
		s.attachStream(0);
		answers['/api/browser/s1/activate'] = () => ok({ seq: 77, jpeg: 'BBB', url: 'https://b.test/' });
		await s.activateTab('b');
		expect(calls.map((c) => [c.url, c.init?.body && JSON.parse(String(c.init.body))])).toEqual([
			['/api/browser/s1/activate', { targetId: 'b' }],
			['/api/browser/s1/page?targetId=b', undefined],
			['/api/browser/s1/tabs', undefined] // the immediate strip refresh
		]);
		expect(FakeImage.last!._src).toBe('data:image/jpeg;base64,BBB');
		expect(s.dpr).toBe(1); // {} answer → default
		expect(GlassWireEventSource.instances[1].subs()).toEqual([{ glassId: 's1', fromSeq: 77 }]);
		expect(GlassWireEventSource.instances[0].closed).toBe(1);
		expect(s.switching).toBe(false);
	});

	it('the dpr answer is honoured and a missing boundary jpeg paints nothing', async () => {
		const s = make();
		s.tabs = [tab('a', 1, true), tab('b', 2)];
		answers['/api/browser/s1/activate'] = () => ok({ seq: 5, jpeg: null, url: '' });
		answers['/api/browser/s1/page?targetId=b'] = () => ok({ dpr: 2 });
		await s.activateTab('b');
		expect(s.dpr).toBe(2);
		expect(FakeImage.last).toBeNull();
	});

	it("the activate path's frame handler carries the round-8b viewport relapse reset; the plain attach path does not", async () => {
		const s = make();
		s.tabs = [tab('a', 1, true), tab('b', 2)];
		answers['/api/browser/s1/activate'] = () => ok({ seq: 5, jpeg: null, url: '' });
		await s.activateTab('b');
		// viewport from a 1000-px-wide frame over dpr 1 → 1000 vs a 400 box: relapse
		s.viewport = { w: 1000, h: 500 };
		expect(GlassWireEventSource.instances).toHaveLength(1); // the activate's socket
		GlassWireEventSource.instances[0].fire('frame', '{}');
		expect(resetPosted).toHaveBeenCalledTimes(1);
		s.attachStream(0);
		GlassWireEventSource.instances[1].fire('frame', '{}');
		expect(resetPosted).toHaveBeenCalledTimes(1); // not on the plain path
	});

	it('a 409 closes the lamp and reports upward; other refusals and network errors are silent', async () => {
		const s = make();
		s.tabs = [tab('a', 1, true), tab('b', 2)];
		s.attachStream(0);
		answers['/api/browser/s1/activate'] = () => new Response('', { status: 409 });
		await s.activateTab('b');
		expect(s.status).toBe('closed');
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(GlassWireEventSource.instances[0].closed).toBe(1);
		answers['/api/browser/s1/activate'] = () => new Response('', { status: 500 });
		await s.activateTab('b');
		vi.stubGlobal('fetch', () => Promise.reject(new Error('down')));
		await s.activateTab('b');
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(s.switching).toBe(false);
	});
});

describe('GlassSession — openTab / closeTab (ADR-0042 D3)', () => {
	it('openTab posts an EMPTY body for the + chip and {url} for a link, then re-attaches at the answer seq', async () => {
		const s = make();
		answers['/api/browser/s1/opentab'] = () => ok({ targetId: 'n', seq: 9, jpeg: null });
		await s.openTab('');
		expect(calls[0]).toMatchObject({ url: '/api/browser/s1/opentab', init: { method: 'POST', body: '{}' } });
		expect(GlassWireEventSource.instances[0].subs()).toEqual([{ glassId: 's1', fromSeq: 9 }]);
		calls = [];
		await s.openTab('https://x.test/');
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({ url: 'https://x.test/' });
		expect(calls[1].url).toBe('/api/browser/s1/page?targetId=n');
	});

	it('a refused opentab changes nothing; no session, nothing at all', async () => {
		const s = make();
		answers['/api/browser/s1/opentab'] = () => new Response('', { status: 500 });
		await s.openTab('');
		expect(GlassWireEventSource.instances).toHaveLength(0);
		calls = [];
		await make(() => null).openTab('');
		expect(calls).toHaveLength(0);
	});

	it('closeTab posts the target and resyncs the stream from the top', async () => {
		const s = make();
		await s.closeTab('b');
		expect(calls[0]).toMatchObject({ url: '/api/browser/s1/closetab', init: { method: 'POST', body: JSON.stringify({ targetId: 'b' }) } });
		expect(GlassWireEventSource.instances[0].subs()).toEqual([{ glassId: 's1', fromSeq: 0 }]);
		await flush();
		expect(calls.some((c) => c.url === '/api/browser/s1/tabs')).toBe(true);
	});
});

describe('GlassSession — frame drawing (round 8b, 2026-10-26)', () => {
	it('the canvas bitmap is the wrap box; the viewport is the frame size over dpr; the frame is contain-fit', () => {
		const s = make();
		s.dpr = 2;
		s.draw({ jpeg: 'AAA', metadata: {} });
		const img = FakeImage.last!;
		img.width = 800;
		img.height = 400;
		img.onload!();
		expect([canvas.width, canvas.height]).toEqual([400, 200]);
		expect(s.viewport).toEqual({ w: 400, h: 200 });
		expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 400, 200);
		expect(ctx.drawImage).toHaveBeenCalledWith(img, 0, 0, 400, 200);
	});

	it('a wider frame letterboxes top and bottom; a relapsed 1920x993 frame is centered the same way', () => {
		const s = make();
		s.draw({ jpeg: 'AAA', metadata: {} });
		const img = FakeImage.last!;
		img.width = 1600;
		img.height = 400;
		img.onload!();
		// scale 0.25 → 400x100 image centered vertically: top bar at y=50
		expect(ctx.drawImage).toHaveBeenCalledWith(img, 0, 50, 400, 100);
	});

	it('without a canvas or a wrap the frame is dropped', () => {
		const s = new GlassSession(
			() => null,
			() => canvas as unknown as HTMLCanvasElement,
			() => 's1',
			() => '',
			() => box,
			sync,
			resetPosted,
			onClosed
		);
		s.draw({ jpeg: 'AAA', metadata: {} });
		const img = FakeImage.last!;
		img.width = 10;
		img.height = 10;
		img.onload!();
		expect(ctx.drawImage).not.toHaveBeenCalled();
		s.destroy();
	});
});

describe('GlassSession — the strip poll', () => {
	it('polls every 2s only while live, and tears down on close and on destroy', async () => {
		vi.useFakeTimers();
		const s = make();
		await vi.advanceTimersByTimeAsync(0); // effects flush
		await vi.advanceTimersByTimeAsync(4000);
		expect(calls.filter((c) => c.url.endsWith('/tabs'))).toHaveLength(0); // not live yet
		s.status = 'live';
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(2001);
		const polled = () => calls.filter((c) => c.url.endsWith('/tabs')).length;
		expect(polled()).toBe(1);
		await vi.advanceTimersByTimeAsync(2000);
		expect(polled()).toBe(2);
		s.status = 'closed';
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(4000);
		expect(polled()).toBe(2); // the poll stopped with the lamp
		s.status = 'live';
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(2001);
		expect(polled()).toBe(3);
		s.destroy();
		gs = null;
		await vi.advanceTimersByTimeAsync(4000);
		expect(polled()).toBe(3);
	});

	it('maybeRefreshTabs is stale-gated at 2s', async () => {
		const s = make();
		s.maybeRefreshTabs();
		await flush();
		s.maybeRefreshTabs();
		await flush();
		expect(calls.filter((c) => c.url.endsWith('/tabs'))).toHaveLength(1);
	});
});

/*
 * ADR-0152 D2 (spec task 2.1-T): the session SUBSCRIBES the tab's glass wire —
 * it never constructs the per-id /api/browser/[id]/stream EventSource any more.
 * Both attach paths (the plain attachStream(N) and activateTab's boundary-seq
 * re-attach) are pinned the same way, through a THROWING spy that refuses any
 * EventSource whose url is not the wire's.
 */
describe('ADR-0152 D2 — the session subscribes the glass wire', () => {
	/** Every url any EventSource constructor was asked for, in order. */
	const asked: string[] = [];

	/** A throwing spy: records the url and refuses anything but the wire — a
	 *  resurrected per-id route fails the test AT ITS SOURCE, not downstream. */
	class WireOnlyEventSource extends GlassWireEventSource {
		constructor(url: string) {
			asked.push(url);
			if (!url.includes('/api/glass/stream?subs=')) {
				throw new Error('non-wire EventSource — the per-id route is retired (ADR-0152 D2): ' + url);
			}
			super(url);
		}
	}

	const PATHS = [
		{
			name: 'attachStream(N)',
			fromSeq: 42,
			run: async (s: GlassSession) => {
				s.attachStream(42);
			}
		},
		{
			name: 'activateTab (the boundary seq)',
			fromSeq: 77,
			run: async (s: GlassSession) => {
				s.tabs = [tab('a', 1, true), tab('b', 2)];
				answers['/api/browser/s1/activate'] = () => ok({ seq: 77, jpeg: null, url: 'https://b.test/' });
				await s.activateTab('b');
			}
		}
	];

	for (const p of PATHS) {
		describe(p.name, () => {
			beforeEach(() => {
				asked.length = 0;
				vi.stubGlobal('EventSource', WireOnlyEventSource as unknown as typeof EventSource);
			});

			it('(a) never opens the per-id route — the only EventSource is the wire', async () => {
				const s = make();
				await p.run(s);
				expect(asked).toHaveLength(1);
				expect(asked[0]).toContain('/api/glass/stream?subs=');
				expect(asked[0]).not.toContain('/api/browser/s1/stream');
			});

			it('(b) the subs body is exactly [{ glassId: s1, fromSeq: N }] — fromSeq rides the subscription', async () => {
				const s = make();
				await p.run(s);
				const wire = GlassWireEventSource.live().at(-1)!;
				expect(wire.url).toBe(wireUrl(p.fromSeq));
				expect(wire.subs()).toEqual([{ glassId: 's1', fromSeq: p.fromSeq }]);
			});

			it("(c) a frame draws and goes live; a 'died' frame closes, empties the strip, and the session unsubscribes — the wire's close() runs as the last attach", async () => {
				const s = make();
				answers['/api/browser/s1/tabs'] = () => ok({ tabs: [tab('a', 1, true)] });
				await s.refreshTabs();
				expect(s.tabs).toHaveLength(1);
				await p.run(s);
				const wire = GlassWireEventSource.live().at(-1)!;
				wire.fire('frame', JSON.stringify({ seq: p.fromSeq + 1, jpeg: 'AAA', metadata: {} }));
				await settle();
				expect(s.status).toBe('live');
				expect(FakeImage.last!._src).toBe('data:image/jpeg;base64,AAA');
				wire.fire('died', JSON.stringify({ reason: 'reaped' }));
				expect(s.status).toBe('closed');
				expect(s.tabs).toEqual([]);
				// the session let go — it was the wire's last attach, so the socket closed
				expect(wire.closed).toBe(1);
				expect(GlassWireEventSource.live()).toHaveLength(0);
			});

			it("(d) an error frame sets 'failed' — not 'closed' — and leaves the wire up", async () => {
				const s = make();
				await p.run(s);
				const wire = GlassWireEventSource.live().at(-1)!;
				// the server's refusal shape: a __glass__ frame reaches the listener as event 'error' + code
				wire.onmessage!({ data: JSON.stringify({ channel: '__glass__', data: { glassId: 's1', code: 'NO_SESSION' } }) } as MessageEvent<string>);
				expect(s.status).toBe('failed');
				expect(s.status).not.toBe('closed');
				expect(wire.closed).toBe(0);
				expect(GlassWireEventSource.live()).toHaveLength(1);
			});
		});
	}
});
