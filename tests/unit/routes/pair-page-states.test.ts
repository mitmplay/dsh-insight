/**
 * Route state & fetch coverage for `/pair` (`src/routes/pair/+page.svelte`).
 * Covers query-parameter fetching, list record selection, all 6 UI render
 * branches (qr, paired, expired ± reason, error ± reason, waiting, idle),
 * HTTP/network error handling + refresh recovery, and header chrome.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
	WhatsAppPairGetResult,
	WhatsAppPairSnapshot
} from '@deepseek-insight/chat-bridge/dsi-client.js';
import PairPage from '../../../src/routes/pair/+page.svelte';
import { reactiveTestPage } from '../../stubs/app-state-shared.svelte';

const INITIAL_PAGE_URL = new URL(reactiveTestPage.url.toString());
const POLL_MS = 1_500;
const POLLING_FOOTER_TEXT = 'Live polling every 1.5s';
const LOAD_ERROR_TEXT = 'Could not reach the DSI pairing API. Retrying automatically…';

const mountedInstances: Array<ReturnType<typeof mount>> = [];

function makeSnapshot(overrides: Partial<WhatsAppPairSnapshot> = {}): WhatsAppPairSnapshot {
	return {
		bot: 'whatsapp-1',
		slot: 1,
		state: 'qr',
		version: 1,
		qr: '2@mock-qr-payload',
		modules: ['101', '010', '101'],
		expiresAt: '2026-12-13T10:00:20.000Z',
		updatedAt: '2026-12-13T10:00:00.000Z',
		number: null,
		allowCount: null,
		privateMessage: null,
		wakeupBot: null,
		reason: null,
		...overrides
	};
}

function makeJsonResponse(
	body: WhatsAppPairGetResult | Record<string, unknown>,
	status = 200
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

async function flushAsync(): Promise<void> {
	for (let i = 0; i < 40; i++) {
		await Promise.resolve();
	}
	flushSync();
}

interface MountedPairPage {
	target: HTMLElement;
	fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
	instance: ReturnType<typeof mount>;
}

async function mountPairPage(
	url: string,
	fetchImpl: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>
): Promise<MountedPairPage> {
	reactiveTestPage.url = new URL(url);
	const fetchMock = vi.fn<typeof fetch>(fetchImpl);
	vi.stubGlobal('fetch', fetchMock);

	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(PairPage, { target });
	mountedInstances.push(instance);
	flushSync();
	await flushAsync();

	return { target, fetchMock, instance };
}

function headerBadges(target: HTMLElement): string[] {
	const h1 = target.querySelector('header h1');
	const badgeRow = h1?.parentElement;
	if (!badgeRow) return [];
	return Array.from(badgeRow.querySelectorAll('span')).map((el) => el.textContent?.trim() ?? '');
}

beforeEach(() => {
	vi.useFakeTimers();
	reactiveTestPage.url = new URL('http://dsi/pair');
});

afterEach(() => {
	while (mountedInstances.length > 0) {
		const instance = mountedInstances.pop();
		if (instance) unmount(instance);
	}
	reactiveTestPage.url = new URL(INITIAL_PAGE_URL.toString());
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
	document.body.innerHTML = '';
});

describe('/pair — query parameter fetching (?bot=)', () => {
	it('fetches /api/dsh/whatsapp/pair?bot=whatsapp-2 with cache: no-store and renders data.record', async () => {
		const qrRecord = makeSnapshot({ bot: 'whatsapp-2', slot: 2, state: 'qr' });
		const { target, fetchMock } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true, record: qrRecord })
		);

		expect(fetchMock).toHaveBeenCalledWith('/api/dsh/whatsapp/pair?bot=whatsapp-2', {
			cache: 'no-store'
		});
		expect(target.querySelector('[data-testid="pair-qr-card"]')).not.toBeNull();
		expect(headerBadges(target)).toEqual(['whatsapp-2', 'Slot 2']);
	});

	it('URL-encodes ?bot= query values (e.g. ?bot=bot+a -> ?bot=bot%20a)', async () => {
		const { target, fetchMock } = await mountPairPage('http://dsi/pair?bot=bot+a', async () =>
			makeJsonResponse({ ok: true, record: null })
		);

		expect(fetchMock).toHaveBeenCalledWith('/api/dsh/whatsapp/pair?bot=bot%20a', {
			cache: 'no-store'
		});
		const waiting = target.querySelector('[data-testid="pair-waiting"]');
		expect(waiting).not.toBeNull();
		expect(waiting?.textContent).toContain('bot a');
	});

	it('trims surrounding whitespace on ?bot= and encodes reserved characters', async () => {
		const { fetchMock } = await mountPairPage(
			'http://dsi/pair?bot=%20bot%2Falpha%261%20',
			async () => makeJsonResponse({ ok: true, record: null })
		);

		expect(fetchMock).toHaveBeenCalledWith('/api/dsh/whatsapp/pair?bot=bot%2Falpha%261', {
			cache: 'no-store'
		});
	});

	it('uses null (waiting state) when ?bot= response returns record: null', async () => {
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true, record: null })
		);

		expect(target.querySelector('[data-testid="pair-waiting"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="pair-idle"]')).toBeNull();
	});

	it('uses null (waiting state) when ?bot= response omits record', async () => {
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true })
		);

		expect(target.querySelector('[data-testid="pair-waiting"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="pair-waiting"]')?.textContent).toContain(
			'whatsapp-2'
		);
	});
});

describe('/pair — list fetching & record selection (no ?bot= or whitespace-only)', () => {
	it('fetches /api/dsh/whatsapp/pair without ?bot= and selects the first record in state qr', async () => {
		const pairedFirst = makeSnapshot({
			bot: 'whatsapp-1',
			slot: 1,
			state: 'paired',
			qr: null,
			modules: null
		});
		const qrSecond = makeSnapshot({ bot: 'whatsapp-2', slot: 2, state: 'qr' });
		const qrThird = makeSnapshot({ bot: 'whatsapp-3', slot: 3, state: 'qr' });

		const { target, fetchMock } = await mountPairPage('http://dsi/pair', async () =>
			makeJsonResponse({ ok: true, records: [pairedFirst, qrSecond, qrThird] })
		);

		expect(fetchMock).toHaveBeenCalledWith('/api/dsh/whatsapp/pair', { cache: 'no-store' });
		expect(target.querySelector('[data-testid="pair-qr-card"]')).not.toBeNull();
		expect(headerBadges(target)).toEqual(['whatsapp-2', 'Slot 2']);
	});

	it('treats whitespace-only ?bot=   as no requested bot and fetches /api/dsh/whatsapp/pair', async () => {
		const { target, fetchMock } = await mountPairPage('http://dsi/pair?bot=%20%20%20', async () =>
			makeJsonResponse({ ok: true, records: [] })
		);

		expect(fetchMock).toHaveBeenCalledWith('/api/dsh/whatsapp/pair', { cache: 'no-store' });
		expect(target.querySelector('[data-testid="pair-idle"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="pair-waiting"]')).toBeNull();
	});

	it('falls back to data.records[0] when no record has state qr', async () => {
		const pairedFirst = makeSnapshot({
			bot: 'whatsapp-alpha',
			slot: 3,
			state: 'paired',
			qr: null,
			modules: null,
			number: '6590001111'
		});
		const expiredSecond = makeSnapshot({
			bot: 'whatsapp-beta',
			slot: 4,
			state: 'expired',
			qr: null,
			modules: null
		});

		const { target } = await mountPairPage('http://dsi/pair', async () =>
			makeJsonResponse({ ok: true, records: [pairedFirst, expiredSecond] })
		);

		expect(target.querySelector('[data-testid="pair-paired-card"]')).not.toBeNull();
		expect(headerBadges(target)).toEqual(['whatsapp-alpha', 'Slot 3']);
	});

	it('falls back to null (idle state) when data.records is empty', async () => {
		const { target } = await mountPairPage('http://dsi/pair', async () =>
			makeJsonResponse({ ok: true, records: [] })
		);

		expect(target.querySelector('[data-testid="pair-idle"]')).not.toBeNull();
	});

	it('falls back to null (idle state) when data.records is omitted', async () => {
		const { target } = await mountPairPage('http://dsi/pair', async () =>
			makeJsonResponse({ ok: true })
		);

		expect(target.querySelector('[data-testid="pair-idle"]')).not.toBeNull();
	});
});

describe('/pair — all 6 UI render branches', () => {
	it('qr: renders QrCard, header bot & slot badges, and polling footer', async () => {
		const qrRecord = makeSnapshot({
			bot: 'whatsapp-2',
			slot: 2,
			state: 'qr',
			version: 3
		});
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true, record: qrRecord })
		);

		expect(target.querySelector('[data-testid="pair-qr-card"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="pair-paired-card"]')).toBeNull();
		expect(target.querySelector('[data-testid="pair-expired-card"]')).toBeNull();
		expect(target.querySelector('[data-testid="pair-error-card"]')).toBeNull();
		expect(target.querySelector('[data-testid="pair-waiting"]')).toBeNull();
		expect(target.querySelector('[data-testid="pair-idle"]')).toBeNull();
		expect(headerBadges(target)).toEqual(['whatsapp-2', 'Slot 2']);
		expect(target.textContent).toContain(POLLING_FOOTER_TEXT);
	});

	it('paired: renders NextStepsCard, header bot & slot badges, and hides polling footer', async () => {
		const pairedRecord = makeSnapshot({
			bot: 'whatsapp-2',
			slot: 2,
			state: 'paired',
			qr: null,
			modules: null,
			number: '6591234567',
			allowCount: 1,
			privateMessage: 'mention',
			wakeupBot: '@'
		});
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true, record: pairedRecord })
		);

		expect(target.querySelector('[data-testid="pair-paired-card"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="pair-qr-card"]')).toBeNull();
		expect(headerBadges(target)).toEqual(['whatsapp-2', 'Slot 2']);
		expect(target.textContent).not.toContain(POLLING_FOOTER_TEXT);
	});

	it('expired with reason: renders expired card, reason box, CLI and slash repair commands, and hides polling footer', async () => {
		const expiredRecord = makeSnapshot({
			bot: 'whatsapp-2',
			slot: 2,
			state: 'expired',
			qr: null,
			modules: null,
			reason: 'QR scan timed out after 60 seconds'
		});
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true, record: expiredRecord })
		);

		const card = target.querySelector('[data-testid="pair-expired-card"]');
		expect(card).not.toBeNull();
		const reasonBox = card?.querySelector('p.font-mono');
		expect(reasonBox).not.toBeNull();
		expect(reasonBox?.textContent?.trim()).toBe('QR scan timed out after 60 seconds');

		const codes = Array.from(card?.querySelectorAll('code') ?? []).map((el) => el.textContent?.trim());
		expect(codes).toEqual([
			'dsi-whatsapp pair --bot whatsapp-2',
			'/dsi-whatsapp --pair --bot whatsapp-2'
		]);
		expect(headerBadges(target)).toEqual(['whatsapp-2', 'Slot 2']);
		expect(target.textContent).not.toContain(POLLING_FOOTER_TEXT);
	});

	it('expired without reason (null): omits reason box, keeps CLI and slash repair commands, and hides polling footer', async () => {
		const expiredRecord = makeSnapshot({
			bot: 'whatsapp-3',
			slot: 3,
			state: 'expired',
			qr: null,
			modules: null,
			reason: null
		});
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-3', async () =>
			makeJsonResponse({ ok: true, record: expiredRecord })
		);

		const card = target.querySelector('[data-testid="pair-expired-card"]');
		expect(card).not.toBeNull();
		expect(card?.querySelector('p.font-mono')).toBeNull();

		const codes = Array.from(card?.querySelectorAll('code') ?? []).map((el) => el.textContent?.trim());
		expect(codes).toEqual([
			'dsi-whatsapp pair --bot whatsapp-3',
			'/dsi-whatsapp --pair --bot whatsapp-3'
		]);
		expect(target.textContent).not.toContain(POLLING_FOOTER_TEXT);
	});

	it('error with reason: renders error card, reason box, repair CLI command, and hides polling footer', async () => {
		const errorRecord = makeSnapshot({
			bot: 'whatsapp-2',
			slot: 2,
			state: 'error',
			qr: null,
			modules: null,
			reason: 'Stream closed with status 401'
		});
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true, record: errorRecord })
		);

		const card = target.querySelector('[data-testid="pair-error-card"]');
		expect(card).not.toBeNull();
		const reasonBox = card?.querySelector('p.font-mono');
		expect(reasonBox).not.toBeNull();
		expect(reasonBox?.textContent?.trim()).toBe('Stream closed with status 401');

		const codes = Array.from(card?.querySelectorAll('code') ?? []).map((el) => el.textContent?.trim());
		expect(codes).toEqual(['dsi-whatsapp pair --bot whatsapp-2']);
		expect(headerBadges(target)).toEqual(['whatsapp-2', 'Slot 2']);
		expect(target.textContent).not.toContain(POLLING_FOOTER_TEXT);
	});

	it('error without reason (null): omits reason box, keeps repair CLI command, and hides polling footer', async () => {
		const errorRecord = makeSnapshot({
			bot: 'whatsapp-4',
			slot: 4,
			state: 'error',
			qr: null,
			modules: null,
			reason: null
		});
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-4', async () =>
			makeJsonResponse({ ok: true, record: errorRecord })
		);

		const card = target.querySelector('[data-testid="pair-error-card"]');
		expect(card).not.toBeNull();
		expect(card?.querySelector('p.font-mono')).toBeNull();

		const codes = Array.from(card?.querySelectorAll('code') ?? []).map((el) => el.textContent?.trim());
		expect(codes).toEqual(['dsi-whatsapp pair --bot whatsapp-4']);
		expect(target.textContent).not.toContain(POLLING_FOOTER_TEXT);
	});

	it('waiting (record === null, requestedBot !== null): mentions requestedBot, shows bot badge without slot badge, shows polling footer', async () => {
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-sales', async () =>
			makeJsonResponse({ ok: true, record: null })
		);

		const waiting = target.querySelector('[data-testid="pair-waiting"]');
		expect(waiting).not.toBeNull();
		expect(waiting?.textContent).toContain('whatsapp-sales');
		expect(headerBadges(target)).toEqual(['whatsapp-sales']);
		expect(target.textContent).toContain(POLLING_FOOTER_TEXT);
	});

	it('idle (record === null, requestedBot === null): shows default command, hides bot & slot badges, shows polling footer', async () => {
		const { target } = await mountPairPage('http://dsi/pair', async () =>
			makeJsonResponse({ ok: true, records: [] })
		);

		const idle = target.querySelector('[data-testid="pair-idle"]');
		expect(idle).not.toBeNull();
		expect(idle?.querySelector('code')?.textContent?.trim()).toBe(
			'dsi-whatsapp pair --bot whatsapp-1'
		);
		expect(headerBadges(target)).toEqual([]);
		expect(target.textContent).toContain(POLLING_FOOTER_TEXT);
	});
});

describe('/pair — error handling, refresh recovery, and header chrome', () => {
	it('sets loadError and renders [role="alert"] on non-OK HTTP response (500)', async () => {
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: false, error: 'internal error' }, 500)
		);

		const alert = target.querySelector('[role="alert"]');
		expect(alert).not.toBeNull();
		expect(alert?.textContent).toContain(LOAD_ERROR_TEXT);
	});

	it('sets loadError and renders [role="alert"] when fetch rejects with a network error', async () => {
		const { target } = await mountPairPage('http://dsi/pair', async () => {
			throw new TypeError('Failed to fetch');
		});

		const alert = target.querySelector('[role="alert"]');
		expect(alert).not.toBeNull();
		expect(alert?.textContent).toContain(LOAD_ERROR_TEXT);
	});

	it('clicking refresh button re-fetches and clears loadError on a subsequent OK response (from HTTP 500)', async () => {
		let shouldFail = true;
		const qrRecord = makeSnapshot({ bot: 'whatsapp-2', slot: 2, state: 'qr' });

		const { target, fetchMock } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () => {
			if (shouldFail) {
				return makeJsonResponse({ ok: false, error: 'server down' }, 500);
			}
			return makeJsonResponse({ ok: true, record: qrRecord });
		});

		expect(target.querySelector('[role="alert"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="pair-qr-card"]')).toBeNull();

		shouldFail = false;
		const callsBefore = fetchMock.mock.calls.length;
		const refreshBtn = target.querySelector<HTMLButtonElement>('[data-testid="pair-refresh-btn"]');
		expect(refreshBtn).not.toBeNull();
		refreshBtn?.click();
		await flushAsync();

		expect(fetchMock.mock.calls.length).toBe(callsBefore + 1);
		expect(fetchMock).toHaveBeenLastCalledWith('/api/dsh/whatsapp/pair?bot=whatsapp-2', {
			cache: 'no-store'
		});
		expect(target.querySelector('[role="alert"]')).toBeNull();
		expect(target.querySelector('[data-testid="pair-qr-card"]')).not.toBeNull();
	});

	it('clicking refresh button recovers from a thrown network error and clears [role="alert"]', async () => {
		let shouldThrow = true;
		const pairedRecord = makeSnapshot({
			bot: 'whatsapp-1',
			slot: 1,
			state: 'paired',
			qr: null,
			modules: null
		});

		const { target, fetchMock } = await mountPairPage('http://dsi/pair', async () => {
			if (shouldThrow) {
				throw new TypeError('Network unreachable');
			}
			return makeJsonResponse({ ok: true, records: [pairedRecord] });
		});

		expect(target.querySelector('[role="alert"]')).not.toBeNull();

		shouldThrow = false;
		const callsBefore = fetchMock.mock.calls.length;
		target.querySelector<HTMLButtonElement>('[data-testid="pair-refresh-btn"]')?.click();
		await flushAsync();

		expect(fetchMock.mock.calls.length).toBe(callsBefore + 1);
		expect(fetchMock).toHaveBeenLastCalledWith('/api/dsh/whatsapp/pair', { cache: 'no-store' });
		expect(target.querySelector('[role="alert"]')).toBeNull();
		expect(target.querySelector('[data-testid="pair-paired-card"]')).not.toBeNull();
	});

	it('renders header back-to-workspace anchor <a href="/">', async () => {
		const { target } = await mountPairPage('http://dsi/pair', async () =>
			makeJsonResponse({ ok: true, records: [] })
		);

		const backLink = target.querySelector<HTMLAnchorElement>('header a[href="/"]');
		expect(backLink).not.toBeNull();
		expect(backLink?.getAttribute('href')).toBe('/');
		expect(backLink?.textContent).toContain('Open DSI workspace');
	});
});

describe('/pair — retry (New QR) behavior', () => {
	const expiredRecord = makeSnapshot({
		bot: 'whatsapp-2',
		slot: 2,
		state: 'expired',
		qr: null,
		modules: null,
		reason: 'QR scan timed out after 60 seconds'
	});
	const qrRecord = makeSnapshot({ bot: 'whatsapp-2', slot: 2, state: 'qr', version: 2 });

	function retryResponse(body: Record<string, unknown>, status = 200): Response {
		return new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json' }
		});
	}

	it('expired-card New QR fires POST retry with { bot, slot } then fetches the fresh snapshot', async () => {
		let calls = 0;
		const { target, fetchMock } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async (_input, init) => {
			if (init?.method === 'POST') {
				return retryResponse({ ok: true, output: 'pairing' });
			}
			calls += 1;
			// mount fires the fetch twice (afterNavigate + onMount); keep expired until the retry's refresh
			return makeJsonResponse({ ok: true, record: calls >= 3 ? qrRecord : expiredRecord });
		});

		const btn = target.querySelector<HTMLButtonElement>("[data-testid='pair-retry-btn']");
		expect(btn).not.toBeNull();
		btn!.click();
		await flushAsync();

		const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
		expect(post?.[0]).toBe('/api/dsh/whatsapp/pair/retry');
		expect(JSON.parse(String(post?.[1]?.body))).toEqual({ bot: 'whatsapp-2', slot: 2 });
		expect(target.querySelector("[data-testid='pair-qr-card']")).not.toBeNull();
	});

	it('renders the CLI refusal line in the card when the retry answers 502', async () => {
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async (_input, init) =>
			init?.method === 'POST'
				? retryResponse({ ok: false, output: 'not pairing: already paired' }, 502)
				: makeJsonResponse({ ok: true, record: expiredRecord })
		);

		const btn = target.querySelector<HTMLButtonElement>("[data-testid='pair-retry-btn']");
		btn!.click();
		await flushAsync();

		const err = target.querySelector("[data-testid='pair-retry-error']");
		expect(err).not.toBeNull();
		expect(err?.textContent?.trim()).toBe('not pairing: already paired');
	});

	it('disables the button and shows the in-flight label while the retry is in flight', async () => {
		const gate: { release: (() => void) | null } = { release: null };
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async (_input, init) => {
			if (init?.method === 'POST') {
				return new Promise<Response>((resolve) => {
					gate.release = () => resolve(retryResponse({ ok: true, output: 'pairing' }));
				});
			}
			return makeJsonResponse({ ok: true, record: expiredRecord });
		});

		const btn = target.querySelector<HTMLButtonElement>("[data-testid='pair-retry-btn']");
		btn!.click();
		await flushAsync();

		const inFlight = target.querySelector<HTMLButtonElement>("[data-testid='pair-retry-btn']");
		expect(inFlight?.disabled).toBe(true);
		expect(target.textContent).toContain('Requesting a fresh QR…');
		gate.release?.();
		await flushAsync();
		expect(target.querySelector<HTMLButtonElement>("[data-testid='pair-retry-btn']")?.disabled).toBe(false);
	});

	it('QR-card header Refresh stays read-only (never POSTs)', async () => {
		const { target, fetchMock } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () =>
			makeJsonResponse({ ok: true, record: qrRecord })
		);

		target.querySelector<HTMLButtonElement>("[data-testid='pair-refresh-btn']")!.click();
		await flushAsync();

		expect(fetchMock.mock.calls.every(([, init]) => init?.method === undefined)).toBe(true);
		expect(target.querySelector("[data-testid='pair-qr-card']")).not.toBeNull();
	});

	it('post-eviction: GET returns null after a record existed -> idle card, not waiting spinner', async () => {
		let calls = 0;
		const { target } = await mountPairPage('http://dsi/pair?bot=whatsapp-2', async () => {
			calls += 1;
			// mount fires the fetch twice; eviction null arrives only on a later poll
			return makeJsonResponse({ ok: true, record: calls >= 3 ? null : expiredRecord });
		});

		expect(target.querySelector("[data-testid='pair-expired-card']")).not.toBeNull();
		// expired is terminal, so the poll timer stops — eviction shows through a manual Refresh
		target.querySelector<HTMLButtonElement>("[data-testid='pair-refresh-btn']")!.click();
		await flushAsync();

		expect(target.querySelector("[data-testid='pair-idle']")).not.toBeNull();
		expect(target.querySelector("[data-testid='pair-waiting']")).toBeNull();
	});
});

