/**
 * ProxyVerbs — the proxy verbs as a plain module (ADR-0019 thin shell,
 * BrowserPanel W3): the busy guard, the history bounds from the navigate
 * answer, the dead-session answers through the one death seam, and the
 * long-press history pick. The mounted-panel pins are
 * browser-header-proxy / browser-panel-proxy / browser-panel-misc /
 * browser-panel-omnibox-altfocus.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProxyVerbs } from '$lib/components/browser/controller/proxy-verbs.svelte';

let calls: { method: string; url: string; body?: unknown }[];
let answer: (url: string) => Response;
let header: { clearInput: () => number };
let focusTargetId: string | undefined;
let onDead: ReturnType<typeof vi.fn<(notify: boolean) => void>>;
let sessionId: string | null;
let pv: ProxyVerbs;

const okNavigate = (currentIndex: number, entryCount: number) =>
	new Response(JSON.stringify({ currentIndex, entryCount }), { status: 200 });

beforeEach(() => {
	calls = [];
	header = { clearInput: vi.fn(() => 0) };
	focusTargetId = 't-7';
	onDead = vi.fn<(notify: boolean) => void>();
	sessionId = 's1';
	answer = () => okNavigate(0, 1);
	vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
		calls.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined });
		return Promise.resolve(answer(url));
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const make = () =>
	(pv = new ProxyVerbs(() => sessionId, () => '', () => header, () => focusTargetId, onDead));

describe('ProxyVerbs — guards (ADR-0031 D1)', () => {
	it('starts idle: not busy, both history bounds off', () => {
		const p = make();
		expect(p.busy).toBe(false);
		expect(p.canBack).toBe(false);
		expect(p.canForward).toBe(false);
	});

	it('no session, no POST', async () => {
		sessionId = null;
		await make().proxy({ action: 'reload' });
		expect(calls).toHaveLength(0);
	});

	it('the in-flight guard drops a second verb while the first is pending', async () => {
		let release!: (r: Response) => void;
		answer = () =>
			new Promise<Response>((res) => {
				release = res;
			}) as unknown as Response;
		const p = make();
		const first = p.proxy({ url: 'https://a.test' });
		expect(p.busy).toBe(true);
		await p.proxy({ action: 'back' });
		await p.goHistoryTo(2);
		expect(calls).toHaveLength(1);
		release(okNavigate(1, 3));
		await first;
		expect(p.busy).toBe(false);
	});
});

describe('ProxyVerbs — history bounds from the navigate answer', () => {
	it('an ok answer sets both bounds and clears the header input', async () => {
		answer = () => okNavigate(2, 5);
		const p = make();
		await p.proxy({ url: 'https://a.test' });
		expect(calls).toEqual([{ method: 'POST', url: '/api/browser/s1/navigate', body: { url: 'https://a.test' } }]);
		expect(p.canBack).toBe(true);
		expect(p.canForward).toBe(true);
		expect(header.clearInput).toHaveBeenCalledTimes(1);
	});

	it('at the start of the history neither back nor forward is available; at the end only back', async () => {
		answer = () => okNavigate(0, 1);
		const p = make();
		await p.proxy({ action: 'reload' });
		expect([p.canBack, p.canForward]).toEqual([false, false]);
		answer = () => okNavigate(3, 4);
		await p.proxy({ action: 'reload' });
		expect([p.canBack, p.canForward]).toEqual([true, false]);
	});

	it('a missing answer field falls back to index 0 of 1 entry', async () => {
		answer = () => new Response('{}', { status: 200 });
		await make().proxy({ action: 'reload' });
		expect([pv!.canBack, pv!.canForward]).toEqual([false, false]);
	});

	it('goHistory rides the same POST with the direction as the action', async () => {
		const p = make();
		p.goHistory('back');
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0].body).toEqual({ action: 'back' });
	});
});

describe('ProxyVerbs — dead-session answers (the one death seam)', () => {
	it('a 409 navigate closes AND reports upward', async () => {
		answer = () => new Response('', { status: 409 });
		await make().proxy({ action: 'reload' });
		expect(onDead).toHaveBeenCalledTimes(1);
		expect(onDead).toHaveBeenCalledWith(true);
		expect(header.clearInput).not.toHaveBeenCalled();
	});

	it('a 404 navigate closes WITHOUT reporting upward', async () => {
		answer = () => new Response('', { status: 404 });
		await make().proxy({ url: 'https://a.test' });
		expect(onDead).toHaveBeenCalledWith(false);
	});

	it('any other refusal is silent and leaves the bounds alone', async () => {
		answer = () => new Response('', { status: 500 });
		const p = make();
		await p.proxy({ action: 'reload' });
		expect(onDead).not.toHaveBeenCalled();
		expect([p.canBack, p.canForward]).toEqual([false, false]);
		expect(p.busy).toBe(false);
	});

	it('a network error clears the busy flag and reports nothing', async () => {
		vi.stubGlobal('fetch', () => Promise.reject(new Error('down')));
		const p = make();
		await p.proxy({ action: 'reload' });
		expect(p.busy).toBe(false);
		expect(onDead).not.toHaveBeenCalled();
	});
});

describe('ProxyVerbs — the long-press history pick (2026-10-28)', () => {
	it('posts the focused target and the picked index, then refreshes the bounds', async () => {
		answer = () => okNavigate(1, 4);
		const p = make();
		await p.goHistoryTo(3);
		expect(calls).toEqual([{ method: 'POST', url: '/api/browser/s1/history', body: { targetId: 't-7', index: 3 } }]);
		expect([p.canBack, p.canForward]).toEqual([true, true]);
		expect(header.clearInput).toHaveBeenCalledTimes(1);
	});

	it('a missing focused target posts an undefined targetId', async () => {
		focusTargetId = undefined;
		await make().goHistoryTo(0);
		expect(calls[0].body).toEqual({ targetId: undefined, index: 0 });
	});

	it('its 409 reports upward; a 404 here is only a refusal', async () => {
		answer = () => new Response('', { status: 409 });
		await make().goHistoryTo(1);
		expect(onDead).toHaveBeenCalledWith(true);
		onDead.mockClear();
		answer = () => new Response('', { status: 404 });
		await make().goHistoryTo(1);
		expect(onDead).not.toHaveBeenCalled();
	});
});
