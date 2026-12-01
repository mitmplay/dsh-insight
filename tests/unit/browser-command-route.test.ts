/**
 * Wave 1 task 1.1-T — the grammar's third door (ADR 2026-11-30 D1):
 * each TabCommand kind dispatches to the EXISTING registry verbs; ordinal
 * resolution is registry-side (peek + resolveTab); refusal vocabulary is
 * verbatim (BAD_INPUT 400, NO_TARGET 404, NO_SESSION 404, CLOSED 409);
 * source pin: the route IMPORTS parseTabCommand and holds no tab grammar
 * regex of its own.
 */
import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	peek: vi.fn(),
	activate: vi.fn(),
	navigate: vi.fn(),
	openTab: vi.fn(),
	closeTab: vi.fn(),
	pageInfo: vi.fn(),
	list: vi.fn()
}));

const resolver = vi.hoisted(() => ({ resolveConversationId: vi.fn() }));

vi.mock('$lib/server/browser/conversation-resolver.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/browser/conversation-resolver.js')>();
	return { ...actual, resolveConversationId: resolver.resolveConversationId };
});

vi.mock('$lib/server/browser/registry.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/browser/registry.js')>();
	return { ...actual, browserRegistry: mocks };
});

import { POST } from '../../src/routes/api/browser/[id]/command/+server';
import { BrowserRegistryRefusal } from '$lib/server/browser/registry.js';

const INFO = { url: 'https://x/', title: 'X', dpr: 1, innerWidth: 800, innerHeight: 600, playerError: null, mediaErrorCode: null };

const post = (input: unknown) =>
	POST({
		params: { id: 'b1' },
		request: new Request('http://x/command', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ input })
		})
	});

/** A two-tab registry entry fixture: ordinal 1 → target t1, ordinal 2 → t2. */
function entry(tabIds: Record<number, string> = { 1: 't1', 2: 't2' }) {
	return { tabIds: new Map(Object.entries(tabIds).map(([k, v]) => [Number(k), v])), activeTargetId: 't1' };
}

beforeEach(() => {
	for (const m of Object.values(mocks)) m.mockReset();
	mocks.pageInfo.mockResolvedValue(INFO);
	mocks.peek.mockReturnValue(entry());
	resolver.resolveConversationId.mockResolvedValue(null);
});

describe('POST /api/browser/[id]/command — dispatch per grammar kind', () => {
	it('the success response carries the ADR-0087 receipt — live when the owner resolves', async () => {
		mocks.peek.mockReturnValue({ ...entry(), ownerSessionId: 'session-agent-9' });
		resolver.resolveConversationId.mockResolvedValue('session-conv-9');
		mocks.activate.mockResolvedValue({ targetId: 't1', seq: 1, jpeg: null, url: '', title: '' });
		const res = await post('focus https://google.com');
		const body = await res.json();
		expect(resolver.resolveConversationId).toHaveBeenCalledWith('session-agent-9');
		expect(body).toMatchObject({ panelAttached: true, visibility: 'live' });
	});

	it('an unresolvable owner confesses visibility:"unverified" and the command still succeeds', async () => {
		mocks.peek.mockReturnValue({ ...entry(), ownerSessionId: 'session-ghost' });
		resolver.resolveConversationId.mockResolvedValue(null);
		const res = await post('query-active');
		const body = await res.json();
		expect(res.status).toBe(200);
		expect(body).toMatchObject({ panelAttached: false, visibility: 'unverified' });
	});

	it('reuse tab:2 <url> resolves ordinal 2 registry-side and activate+navigates THAT tab', async () => {
		mocks.activate.mockResolvedValue({ targetId: 't2', seq: 1, jpeg: null, url: '', title: '' });
		mocks.navigate.mockResolvedValue(undefined);
		const res = await post('reuse tab:2 https://google.com');
		expect(res.status).toBe(200);
		expect(mocks.peek).toHaveBeenCalledWith('b1');
		expect(mocks.activate).toHaveBeenCalledWith('b1', 't2');
		expect(mocks.navigate).toHaveBeenCalledWith('b1', 'https://google.com', { waitLoad: true, targetId: 't2' });
		const body = await res.json();
		expect(body).toMatchObject({ tabId: 2, targetId: 't2', url: INFO.url });
	});

	it('focus without url activates only — no navigate arm', async () => {
		mocks.activate.mockResolvedValue({ targetId: 't2', seq: 1, jpeg: null, url: '', title: '' });
		const res = await post('change to tab:2');
		expect(res.status).toBe(200);
		expect(mocks.activate).toHaveBeenCalledWith('b1', 't2');
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	it('close tab:N forwards the ordinal to closeTab', async () => {
		mocks.closeTab.mockResolvedValue({ ok: true, activeTargetId: 't1' });
		const res = await post('close tab:2');
		expect(res.status).toBe(200);
		expect(mocks.closeTab).toHaveBeenCalledWith('b1', 2);
	});

	it('close active forwards the active ref to closeTab', async () => {
		mocks.closeTab.mockResolvedValue({ ok: true, activeTargetId: null });
		await post('close active');
		expect(mocks.closeTab).toHaveBeenCalledWith('b1', 'active');
	});

	it('glass <url> opens a new tab with that url', async () => {
		mocks.openTab.mockResolvedValue({ tabId: 3, targetId: 't3', seq: 0, jpeg: null, url: 'https://example.com', title: '' });
		const res = await post('glass https://example.com');
		expect(res.status).toBe(200);
		expect(mocks.openTab).toHaveBeenCalledWith('b1', 'https://example.com');
	});

	it('glass <phrase> opens the search engine (the panel omnibox split)', async () => {
		mocks.openTab.mockResolvedValue({ tabId: 3, targetId: 't3', seq: 0, jpeg: null, url: '', title: '' });
		await post('glass hello world');
		expect(mocks.openTab).toHaveBeenCalledWith('b1', 'https://www.google.com/search?q=' + encodeURIComponent('hello world'));
	});

	it('url-or-search: URL-shaped text navigates the ACTIVE tab verbatim', async () => {
		mocks.navigate.mockResolvedValue(undefined);
		await post('https://example.com/page');
		expect(mocks.navigate).toHaveBeenCalledWith('b1', 'https://example.com/page', { waitLoad: true });
	});

	it('url-or-search: a phrase rides the search engine on the ACTIVE tab', async () => {
		mocks.navigate.mockResolvedValue(undefined);
		await post('what is the weather today');
		expect(mocks.navigate).toHaveBeenCalledWith('b1', 'https://www.google.com/search?q=' + encodeURIComponent('what is the weather today'), { waitLoad: true });
		expect(mocks.pageInfo).toHaveBeenCalledWith('b1');
	});

	it('active answers pageInfo of the active tab', async () => {
		const res = await post('active');
		expect(res.status).toBe(200);
		expect(mocks.pageInfo).toHaveBeenCalledWith('b1');
	});
});

describe('POST /api/browser/[id]/command — refusal vocabulary', () => {
	it('a parse error is 400 BAD_INPUT with the parser error VERBATIM', async () => {
		const res = await post('tab:abc');
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'BAD_INPUT', reason: 'invalid tab reference: tab:abc' });
	});

	it('a non-string input is 400 BAD_INPUT without touching the parser path', async () => {
		const res = await post({ input: 42 });
		expect(res.status).toBe(400);
		expect((await res.json()).error).toBe('BAD_INPUT');
	});

	it('an unparseable body is 400 BAD_REQUEST', async () => {
		const res = await POST({
			params: { id: 'b1' },
			request: new Request('http://x/command', { method: 'POST', body: 'not-json{' })
		});
		expect(res.status).toBe(400);
		expect((await res.json()).error).toBe('BAD_REQUEST');
	});

	it('a retired ordinal is 404 NO_TARGET — never a silent nearest-match', async () => {
		mocks.peek.mockReturnValue(entry({ 1: 't1' }));
		const res = await post('reuse tab:2 https://google.com');
		expect(res.status).toBe(404);
		const body = await res.json();
		expect(body.error).toBe('NO_TARGET');
		expect(body.reason).toContain('2');
	});

	it('an unknown session is 404 NO_SESSION', async () => {
		mocks.peek.mockImplementation(() => {
			throw new BrowserRegistryRefusal('NO_SESSION', 'no such browser session');
		});
		const res = await post('reuse tab:2 https://google.com');
		expect(res.status).toBe(404);
		expect((await res.json()).error).toBe('NO_SESSION');
	});

	it('a closed session is 409 CLOSED', async () => {
		mocks.activate.mockRejectedValue(new BrowserRegistryRefusal('CLOSED', 'session is closing'));
		const res = await post('reuse tab:2 https://google.com');
		expect(res.status).toBe(409);
		expect((await res.json()).error).toBe('CLOSED');
	});
});

describe('source pin — the both-doors rule', () => {
	const src = readFileSync('src/routes/api/browser/[id]/command/+server.ts', 'utf8');

	it('the route imports parseTabCommand from the shared grammar module', () => {
		expect(src).toMatch(/import\s*\{[^}]*parseTabCommand[^}]*\}\s*from\s*'[^']*tab-grammar[^']*'/);
	});

	it('the route holds no tab-grammar regex of its own', () => {
		expect(src).not.toMatch(/reuse/);
		expect(src).not.toMatch(/change to/);
		expect(src).not.toMatch(/close\\s+tab/);
	});
});
