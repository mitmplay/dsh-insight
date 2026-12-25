/**
 * Branch-floor suite for POST /api/browser/[id]/navigate — the closed union
 * { url } | { action: reload|back|forward } plus the optional targetId pointer
 * (ADR-0031 D1–D4, ADR-0040 D3). Mocks the registry seam so every branch is
 * pinned deterministically — no headed Chromium (that wiring lives in
 * browser-navigate.test.ts / browser-route-target-forward.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { navigateMock, pageInfoMock, navInfoMock, reloadMock, pageHistoryMock } = vi.hoisted(() => ({
	navigateMock: vi.fn(),
	pageInfoMock: vi.fn(),
	navInfoMock: vi.fn(),
	reloadMock: vi.fn(),
	pageHistoryMock: vi.fn()
}));

vi.mock('$lib/server/browser/registry.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/browser/registry.js')>();
	return {
		...actual, // keeps BrowserRegistryRefusal a real class for instanceof
		browserRegistry: {
			navigate: navigateMock,
			navInfo: navInfoMock,
			pageInfo: pageInfoMock,
			reload: reloadMock,
			pageHistory: pageHistoryMock
		}
	};
});

import { BrowserRegistryRefusal } from '$lib/server/browser/registry.js';
import { POST as navigate } from '../../src/routes/api/browser/[id]/navigate/+server';

const refusal = (code: 'NO_SESSION' | 'CLOSED') => new BrowserRegistryRefusal(code, 'why-' + code);
const post = (body: unknown) =>
	body === undefined
		? new Request('http://x', { method: 'POST', body: 'not-json{' })
		: new Request('http://x', { method: 'POST', body: JSON.stringify(body) });
const ctx = (id = 'b1') => ({ params: { id } });
const call = (body: unknown, id?: string) => navigate({ ...ctx(id), request: post(body) });

beforeEach(() => {
	vi.clearAllMocks();
});

describe('navigate — the closed union gate (BAD_REQUEST)', () => {
	// L21-23: request.json() throws -> 400 BAD_REQUEST, registry untouched
	it('returns 400 BAD_REQUEST for an unparseable body', async () => {
		const res = await call(undefined);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'BAD_REQUEST' });
		expect(navigateMock).not.toHaveBeenCalled();
	});

	// L26-28: `!('url' in body) === !('action' in body)` — both present is NOT a union member
	it('returns 400 BAD_REQUEST when BOTH url and action are present', async () => {
		const res = await call({ url: 'https://x.test', action: 'reload' });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'BAD_REQUEST' });
		expect(navigateMock).not.toHaveBeenCalled();
		expect(reloadMock).not.toHaveBeenCalled();
	});

	// L26-28: neither present — the other side of the same equivalence
	it('returns 400 BAD_REQUEST when NEITHER url nor action is present', async () => {
		for (const body of [{}, { targetId: 't1' }, { url: undefined }]) {
			const res = await call(body);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: 'BAD_REQUEST' });
		}
		expect(navigateMock).not.toHaveBeenCalled();
	});
});

describe('navigate — the { url } member', () => {
	// L31: typeof url !== 'string' -> BAD_URL
	it('returns 400 BAD_URL for a non-string url', async () => {
		const res = await call({ url: 42 });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'BAD_URL' });
		expect(navigateMock).not.toHaveBeenCalled();
	});

	// L31: URL_OK regex rejects schemes outside ^https?:// | ^data:text/html
	it.each(['ftp://x', 'about:blank', 'HTTP://x', 'https:/x.test', 'data:text/plain,x', ''])(
		'returns 400 BAD_URL for %j (fails URL_OK)',
		async (url) => {
			const res = await call({ url });
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: 'BAD_URL' });
			expect(navigateMock).not.toHaveBeenCalled();
		}
	);

	// L33-38: happy path — navigate(waitLoad:true, targetId undefined) + pageInfo ⨯ navInfo merged
	it('navigates with waitLoad and answers pageInfo merged with navInfo', async () => {
		navigateMock.mockResolvedValue(undefined);
		pageInfoMock.mockResolvedValue({ url: 'http://x.test/', title: 'X' });
		navInfoMock.mockResolvedValue({ currentIndex: 1, entryCount: 3 });
		const res = await call({ url: 'http://x.test/' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ url: 'http://x.test/', title: 'X', currentIndex: 1, entryCount: 3 });
		expect(navigateMock).toHaveBeenCalledExactlyOnceWith('b1', 'http://x.test/', { waitLoad: true, targetId: undefined });
		expect(pageInfoMock).toHaveBeenCalledExactlyOnceWith('b1', undefined);
		expect(navInfoMock).toHaveBeenCalledExactlyOnceWith('b1', undefined);
		// navInfo wins on a key clash (spread order: pageInfo first)
		pageInfoMock.mockResolvedValue({ currentIndex: 9 });
		navInfoMock.mockResolvedValue({ currentIndex: 2 });
		expect(await (await call({ url: 'https://y.test' })).json()).toEqual({ currentIndex: 2 });
	});
});

describe('navigate — targetId (ADR-0040 D3)', () => {
	// L24: non-empty string targetId is forwarded to every registry call
	it('forwards a string targetId to navigate, pageInfo and navInfo', async () => {
		navigateMock.mockResolvedValue(undefined);
		pageInfoMock.mockResolvedValue({});
		navInfoMock.mockResolvedValue({});
		const res = await call({ url: 'https://x.test', targetId: 'tab-2' });
		expect(res.status).toBe(200);
		expect(navigateMock).toHaveBeenCalledExactlyOnceWith('b1', 'https://x.test', { waitLoad: true, targetId: 'tab-2' });
		expect(pageInfoMock).toHaveBeenCalledExactlyOnceWith('b1', 'tab-2');
		expect(navInfoMock).toHaveBeenCalledExactlyOnceWith('b1', 'tab-2');
	});

	// L24: empty string is falsy, non-string fails typeof -> both collapse to undefined
	it.each([
		['', 'empty string'],
		[7, 'number'],
		[null, 'null'],
		[{ id: 't' }, 'object']
	])('normalizes a %s targetId (%s) to undefined', async (targetId, _label) => {
		navigateMock.mockResolvedValue(undefined);
		pageInfoMock.mockResolvedValue({});
		navInfoMock.mockResolvedValue({});
		const res = await call({ url: 'https://x.test', targetId });
		expect(res.status).toBe(200);
		expect(navigateMock).toHaveBeenCalledExactlyOnceWith('b1', 'https://x.test', { waitLoad: true, targetId: undefined });
		expect(pageInfoMock).toHaveBeenCalledExactlyOnceWith('b1', undefined);
		expect(navInfoMock).toHaveBeenCalledExactlyOnceWith('b1', undefined);
		vi.clearAllMocks();
	});

	// L24 + L48/L51: targetId rides along the action members too
	it('forwards targetId through reload and back/forward', async () => {
		reloadMock.mockResolvedValue({ ok: true });
		pageHistoryMock.mockResolvedValue({ currentIndex: 0 });
		await call({ action: 'reload', targetId: 'tab-9' });
		expect(reloadMock).toHaveBeenCalledExactlyOnceWith('b1', 'tab-9');
		await call({ action: 'back', targetId: 'tab-9' });
		expect(pageHistoryMock).toHaveBeenCalledExactlyOnceWith('b1', 'back', 'tab-9');
		await call({ action: 'forward' });
		expect(pageHistoryMock).toHaveBeenLastCalledWith('b1', 'forward', undefined);
	});
});

describe('navigate — the { action } member', () => {
	// L40-42: typeof action !== 'string' -> BAD_ACTION
	it('returns 400 BAD_ACTION for a non-string action', async () => {
		const res = await call({ action: 1 });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'BAD_ACTION' });
		expect(reloadMock).not.toHaveBeenCalled();
		expect(pageHistoryMock).not.toHaveBeenCalled();
	});

	// L40-42: string outside the ACTIONS set -> BAD_ACTION (incl. stale/case variants)
	it.each(['refresh', 'Reload', 'up', ''])('returns 400 BAD_ACTION for unknown action %j', async (action) => {
		const res = await call({ action });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'BAD_ACTION' });
		expect(reloadMock).not.toHaveBeenCalled();
		expect(pageHistoryMock).not.toHaveBeenCalled();
	});

	// L43-45: reload -> registry.reload result is the body, verbatim
	it('answers with the registry.reload result for action=reload', async () => {
		reloadMock.mockResolvedValue({ ok: true, currentIndex: 0, entryCount: 1 });
		const res = await call({ action: 'reload' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, currentIndex: 0, entryCount: 1 });
		expect(reloadMock).toHaveBeenCalledExactlyOnceWith('b1', undefined);
		expect(pageInfoMock).not.toHaveBeenCalled();
		expect(navInfoMock).not.toHaveBeenCalled();
	});

	// L46-47: back / forward -> pageHistory(id, action, targetId), result verbatim
	it.each(['back', 'forward'] as const)('calls pageHistory(%j) and answers its result', async (action) => {
		const info = { currentIndex: action === 'back' ? 0 : 2, entryCount: 4 };
		pageHistoryMock.mockResolvedValue(info);
		const res = await call({ action });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(info);
		expect(pageHistoryMock).toHaveBeenCalledExactlyOnceWith('b1', action, undefined);
		expect(reloadMock).not.toHaveBeenCalled();
	});
});

describe('navigate — the one refusal path (L49-55)', () => {
	// L50-52: NO_SESSION -> 404 { error: code, reason: message }; thrown from navigate/pageInfo/navInfo alike
	it('maps a NO_SESSION refusal to 404 with error + reason', async () => {
		navigateMock.mockRejectedValueOnce(refusal('NO_SESSION'));
		const r1 = await call({ url: 'https://x.test' }, 'gone');
		expect(r1.status).toBe(404);
		expect(await r1.json()).toEqual({ error: 'NO_SESSION', reason: 'why-NO_SESSION' });

		navigateMock.mockResolvedValue(undefined);
		pageInfoMock.mockRejectedValueOnce(refusal('NO_SESSION'));
		const r2 = await call({ url: 'https://x.test' });
		expect(r2.status).toBe(404);
		expect(await r2.json()).toEqual({ error: 'NO_SESSION', reason: 'why-NO_SESSION' });
		expect(navInfoMock).not.toHaveBeenCalled(); // pageInfo refused first -> no second spread

		pageInfoMock.mockResolvedValue({});
		navInfoMock.mockRejectedValueOnce(refusal('NO_SESSION'));
		expect((await call({ url: 'https://x.test' })).status).toBe(404);

		reloadMock.mockRejectedValueOnce(refusal('NO_SESSION'));
		expect((await call({ action: 'reload' })).status).toBe(404);

		pageHistoryMock.mockRejectedValueOnce(refusal('NO_SESSION'));
		expect((await call({ action: 'back' })).status).toBe(404);
	});

	// L52: any non-NO_SESSION code -> 409, same body shape
	it('maps other refusals to 409 with error + reason', async () => {
		navigateMock.mockRejectedValueOnce(refusal('CLOSED'));
		const r1 = await call({ url: 'https://x.test' });
		expect(r1.status).toBe(409);
		expect(await r1.json()).toEqual({ error: 'CLOSED', reason: 'why-CLOSED' });

		reloadMock.mockRejectedValueOnce(refusal('CLOSED'));
		expect((await call({ action: 'reload' })).status).toBe(409);

		pageHistoryMock.mockRejectedValueOnce(refusal('CLOSED'));
		expect((await call({ action: 'forward' })).status).toBe(409);
	});

	// L54: non-refusal errors are NOT swallowed — rethrown to SvelteKit
	it('rethrows non-refusal errors from every registry verb', async () => {
		navigateMock.mockRejectedValueOnce(new Error('boom-nav'));
		await expect(call({ url: 'https://x.test' })).rejects.toThrow('boom-nav');

		pageInfoMock.mockRejectedValueOnce(new Error('boom-info'));
		await expect(call({ url: 'https://x.test' })).rejects.toThrow('boom-info');

		reloadMock.mockRejectedValueOnce(new Error('boom-reload'));
		await expect(call({ action: 'reload' })).rejects.toThrow('boom-reload');

		pageHistoryMock.mockRejectedValueOnce(new Error('boom-hist'));
		await expect(call({ action: 'back' })).rejects.toThrow('boom-hist');
	});
});
