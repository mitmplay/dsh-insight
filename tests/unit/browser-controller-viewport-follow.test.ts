/**
 * ViewportFollow — the viewport-follow settle gate as a plain module
 * (ADR-0019 thin shell, BrowserPanel W1). Constructed directly with a fake
 * wrap and a counting fetch: ADR-0031 amendment 2 (box = viewport), ADR-0041
 * D1/D2 (the transform-true rect, the page-prefs zoom input), ADR-0048 D1
 * (one POST per gesture). The pre-move suite that pins the same arms
 * through the mounted panel is browser-panel-viewport.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewportFollow } from '$lib/components/browser/controller/viewport-follow.svelte';

type Box = { width: number; height: number };

let box: Box;
let wrap: { getBoundingClientRect: () => Box };
let posts: { url: string; init: RequestInit }[];
let sessionId: string | null;
let vf: ViewportFollow | null;

class FakeRO {
	static last: FakeRO | null = null;
	disconnected = 0;
	constructor(public cb: () => void) {
		FakeRO.last = this;
	}
	observe() {}
	disconnect() {
		this.disconnected++;
	}
}

const posted = () => posts.map((p) => JSON.parse(String(p.init.body)));

beforeEach(() => {
	vi.useFakeTimers();
	box = { width: 600, height: 400 };
	wrap = { getBoundingClientRect: () => ({ ...box, left: 0, top: 0 }) };
	posts = [];
	sessionId = 's1';
	vi.stubGlobal('ResizeObserver', FakeRO);
	vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
		posts.push({ url, init });
		return Promise.resolve(new Response('{}', { status: 200 }));
	});
});

afterEach(() => {
	vf?.destroy();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const make = (sid: () => string | null = () => sessionId) => {
	vf = new ViewportFollow(() => wrap as unknown as HTMLDivElement, sid, () => '');
	return vf;
};

describe('ViewportFollow — the guards (ADR-0031 amendment 2)', () => {
	it('measures the transform-true rect, rounded', () => {
		box = { width: 640.4, height: 399.6 };
		expect(make().measure()).toEqual({ w: 640, h: 400 });
	});

	it('measures an absent wrap as the zero box and posts nothing', () => {
		const v = new ViewportFollow(() => null, () => 's1', () => '');
		v.sync();
		vi.advanceTimersByTime(1000);
		expect(v.measure()).toEqual({ w: 0, h: 0 });
		expect(posts).toHaveLength(0);
		v.destroy();
	});

	it('a collapsed or hidden box is nothing honest to send', () => {
		box = { width: 99, height: 400 };
		make().sync();
		box = { width: 600, height: 79 };
		vf!.sync();
		vi.advanceTimersByTime(1000);
		expect(posts).toHaveLength(0);
	});

	it('no session, no POST', () => {
		make(() => null).sync();
		vi.advanceTimersByTime(1000);
		expect(posts).toHaveLength(0);
	});
});

describe('ViewportFollow — the settle gate (ADR-0048 D1: one POST per gesture)', () => {
	it('posts the box once, 180ms after the hand stops', () => {
		make().sync();
		vi.advanceTimersByTime(179);
		expect(posts).toHaveLength(0);
		vi.advanceTimersByTime(1);
		expect(posts).toHaveLength(1);
		expect(posts[0].url).toBe('/api/browser/s1/viewport');
		expect(posts[0].init.method).toBe('POST');
		expect(posted()).toEqual([{ width: 600, height: 400 }]);
	});

	it('the same box again never re-posts (±2px dead-band against the posted box)', () => {
		make().sync();
		vi.advanceTimersByTime(180);
		box = { width: 601, height: 399 };
		vf!.sync();
		vi.advanceTimersByTime(1000);
		expect(posts).toHaveLength(1);
	});

	it('a continuous gesture re-arms on every real change and posts exactly once, carrying the LAST box', () => {
		make().sync();
		vi.advanceTimersByTime(120);
		box = { width: 640, height: 400 };
		vf!.sync();
		vi.advanceTimersByTime(120);
		box = { width: 700, height: 410 };
		vf!.sync();
		expect(posts).toHaveLength(0);
		vi.advanceTimersByTime(179);
		expect(posts).toHaveLength(0);
		vi.advanceTimersByTime(1);
		expect(posts).toHaveLength(1);
		expect(posted()).toEqual([{ width: 700, height: 410 }]);
	});

	it('a call reporting the box already pending lets the pending timer be (no starvation)', () => {
		make().sync();
		vi.advanceTimersByTime(100);
		vf!.sync(); // a frame stream over the unchanged box
		vi.advanceTimersByTime(80); // t = 180 from the FIRST call
		expect(posts).toHaveLength(1);
	});

	it('re-arms on a change vs the last SEEN box, not the posted box', () => {
		make().sync();
		vi.advanceTimersByTime(180); // 600x400 posted
		box = { width: 640, height: 400 };
		vf!.sync();
		vi.advanceTimersByTime(50);
		box = { width: 680, height: 400 };
		vf!.sync();
		vi.advanceTimersByTime(179);
		expect(posts).toHaveLength(1); // only the first
		vi.advanceTimersByTime(1);
		expect(posts).toHaveLength(2);
		expect(posted()[1]).toEqual({ width: 680, height: 400 });
	});

	it('the timer re-measures and re-guards: a box collapsed before the deadline posts nothing', () => {
		make().sync();
		vi.advanceTimersByTime(100);
		box = { width: 0, height: 0 };
		vi.advanceTimersByTime(80);
		expect(posts).toHaveLength(0);
	});

	it('resetPosted alone re-posts nothing — the unchanged box still stops at the last-SEEN guard', () => {
		make().sync();
		vi.advanceTimersByTime(180);
		vf!.resetPosted();
		vf!.sync();
		vi.advanceTimersByTime(1000);
		expect(posts).toHaveLength(1);
	});

	it('resetPosted mid-gesture makes the returning box re-post (the round-8b relapse reset)', () => {
		// control: A posted, B seen, back to A before the deadline — the timer
		// sees A == the posted box and stays silent
		make().sync();
		vi.advanceTimersByTime(180);
		box = { width: 640, height: 400 };
		vf!.sync();
		box = { width: 600, height: 400 };
		vf!.sync();
		vi.advanceTimersByTime(180);
		expect(posts).toHaveLength(1);
		// the reset (a relapsed frame arrived between the two reads)
		box = { width: 640, height: 400 };
		vf!.sync();
		vf!.resetPosted();
		box = { width: 600, height: 400 };
		vf!.sync();
		vi.advanceTimersByTime(180);
		expect(posts).toHaveLength(2);
		expect(posted()[1]).toEqual({ width: 600, height: 400 });
	});
});

describe('ViewportFollow — the effects ride one root', () => {
	it('observes the wrap through a ResizeObserver and releases it on destroy', async () => {
		make();
		await vi.waitFor(() => expect(FakeRO.last).not.toBeNull());
		const ro = FakeRO.last!;
		expect(ro.disconnected).toBe(0);
		box = { width: 620, height: 400 };
		ro.cb(); // the observer's callback is the sync entry
		vi.advanceTimersByTime(180);
		expect(posted()).toEqual([{ width: 620, height: 400 }]);
		vf!.destroy();
		await Promise.resolve();
		expect(ro.disconnected).toBe(1);
	});
});
