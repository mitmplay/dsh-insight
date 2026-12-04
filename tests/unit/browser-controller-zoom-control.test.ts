/**
 * ZoomControl — the live zoom slider as a plain module (ADR-0019 thin
 * shell, BrowserPanel W2): the GET that learns the session zoom + knob, the
 * optimistic set with the 100ms debounced POST, the honest rollback, and
 * the no-post-unmount teardown. The mounted-panel pin is
 * browser-panel-zoom-slider.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZoomControl } from '$lib/components/browser/controller/zoom-control.svelte';

let calls: { method: string; url: string; body?: unknown }[];
let answer: () => Response;
let zc: ZoomControl;
let sessionId: string | null;

beforeEach(() => {
	vi.useFakeTimers();
	calls = [];
	sessionId = 's1';
	answer = () => new Response('{}', { status: 200 });
	vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
		calls.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined });
		return Promise.resolve(answer());
	});
});

afterEach(() => {
	zc?.destroy();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const make = () => (zc = new ZoomControl(() => sessionId, () => ''));

describe('ZoomControl — learning the session zoom', () => {
	it('starts unknown: null zoom, knob off, slider hidden', () => {
		const z = make();
		expect(z.zoom).toBeNull();
		expect(z.zoomKnobEnabled).toBe(false);
	});

	it('fetch reads zoom and the knob from GET /zoom', async () => {
		answer = () => new Response(JSON.stringify({ zoom: 1.25, knobEnabled: true }), { status: 200 });
		await make().fetch();
		expect(calls).toEqual([{ method: 'GET', url: '/api/browser/s1/zoom' }]);
		expect(zc.zoom).toBe(1.25);
		expect(zc.zoomKnobEnabled).toBe(true);
	});

	it('a non-ok answer leaves the slider hidden', async () => {
		answer = () => new Response('', { status: 404 });
		await make().fetch();
		expect(zc.zoom).toBeNull();
		expect(zc.zoomKnobEnabled).toBe(false);
	});

	it('a malformed zoom is null, an unreachable endpoint breaks nothing', async () => {
		answer = () => new Response(JSON.stringify({ zoom: 'big', knobEnabled: 'yes' }), { status: 200 });
		await make().fetch();
		expect(zc.zoom).toBeNull();
		expect(zc.zoomKnobEnabled).toBe(false);
		vi.stubGlobal('fetch', () => Promise.reject(new Error('down')));
		await zc!.fetch();
		expect(zc!.zoom).toBeNull();
	});

	it('no session, no GET', async () => {
		sessionId = null;
		await make().fetch();
		expect(calls).toHaveLength(0);
	});
});

describe('ZoomControl — the live effect', () => {
	it('sets optimistically and POSTs the latest value once, 100ms later', () => {
		make().push(1.1);
		expect(zc!.zoom).toBe(1.1);
		vi.advanceTimersByTime(40);
		zc!.push(1.4);
		vi.advanceTimersByTime(99);
		expect(calls).toHaveLength(0);
		expect(zc!.zoom).toBe(1.4);
		vi.advanceTimersByTime(1);
		expect(calls).toEqual([{ method: 'POST', url: '/api/browser/s1/zoom', body: { zoom: 1.4 } }]);
	});

	it('a refused POST rolls back to the previous value', async () => {
		make();
		zc!.push(1);
		vi.advanceTimersByTime(100);
		await vi.waitFor(() => expect(zc!.zoom).toBe(1));
		answer = () => new Response('', { status: 400 });
		zc!.push(2);
		vi.advanceTimersByTime(100);
		await vi.waitFor(() => expect(zc!.zoom).toBe(1));
	});

	it('a network failure rolls back the same way', async () => {
		const z = make();
		z.push(1);
		vi.advanceTimersByTime(100);
		await vi.waitFor(() => expect(z.zoom).toBe(1));
		vi.stubGlobal('fetch', () => Promise.reject(new Error('down')));
		z.push(3);
		vi.advanceTimersByTime(100);
		await vi.waitFor(() => expect(z.zoom).toBe(1));
	});

	it('with no previous value a refused POST leaves the optimistic value (null previous stays out)', async () => {
		const z = make();
		answer = () => new Response('', { status: 400 });
		z.push(0.5);
		vi.advanceTimersByTime(100);
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		await Promise.resolve();
		expect(z.zoom).toBe(0.5);
	});

	it('destroy cancels the pending POST (fix round 1: nothing after unmount)', () => {
		make().push(1.5);
		zc!.destroy();
		vi.advanceTimersByTime(1000);
		expect(calls).toHaveLength(0);
	});
});
