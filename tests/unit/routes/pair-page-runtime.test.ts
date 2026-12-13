import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppPairGetResult, WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
import PairPage from '../../../src/routes/pair/+page.svelte';
import { reactiveTestPage } from '../../stubs/app-state-shared.svelte';

const BASE_TIME_ISO = '2026-12-13T10:00:00.000Z';
const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

let mountedInstance: Record<string, unknown> | null = null;

function makeSnapshot(overrides: Partial<WhatsAppPairSnapshot> = {}): WhatsAppPairSnapshot {
	return {
		bot: 'whatsapp-1',
		slot: 1,
		state: 'qr',
		version: 1,
		qr: 'raw-qr-payload',
		modules: ['10', '01'],
		expiresAt: '2026-12-13T10:00:20.000Z',
		updatedAt: BASE_TIME_ISO,
		number: null,
		allowCount: null,
		privateMessage: null,
		wakeupBot: null,
		reason: null,
		...overrides
	};
}

function jsonResponse(body: WhatsAppPairGetResult, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function installFetch(responder: (url: string, init?: RequestInit) => Promise<Response> | Response) {
	const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
		return responder(url, init);
	});
	vi.stubGlobal('fetch', spy as unknown as typeof fetch);
	return spy;
}

function installClipboard(writeText: (value: string) => Promise<void>) {
	const spy = vi.fn(writeText);
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		value: { writeText: spy }
	});
	return spy;
}

function restoreClipboard(): void {
	if (originalClipboardDescriptor) {
		Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
	} else {
		delete (navigator as unknown as { clipboard?: unknown }).clipboard;
	}
}

async function settle(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

async function mountPairPage(url = 'http://dsi/pair'): Promise<Record<string, unknown>> {
	reactiveTestPage.url = new URL(url);
	reactiveTestPage.params = {};
	reactiveTestPage.data = {};
	const target = document.createElement('div');
	document.body.appendChild(target);
	mountedInstance = mount(PairPage, { target });
	await settle();
	return mountedInstance;
}

function buttonText(btn: Element | null): string {
	return btn?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(BASE_TIME_ISO));
	reactiveTestPage.url = new URL('http://dsi/pair');
	reactiveTestPage.params = {};
	reactiveTestPage.data = {};
});

afterEach(() => {
	if (mountedInstance) {
		unmount(mountedInstance);
		mountedInstance = null;
	}
	restoreClipboard();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
	reactiveTestPage.url = new URL('http://dsi/?sessionKey=s-test');
});

describe('/pair page — polling interval (1500ms)', () => {
	it('polls every 1500ms while non-terminal and transitions waiting -> qr -> paired, then stops', async () => {
		let payload: WhatsAppPairGetResult = { ok: true, record: null };
		const fetchSpy = installFetch(() => jsonResponse(payload));

		await mountPairPage('http://dsi/pair?bot=whatsapp-2');

		expect(document.querySelector('[data-testid="pair-waiting"]')).not.toBeNull();
		expect(document.body.textContent).toContain('Live polling every 1.5s');

		// Transition 1: waiting -> qr (v1)
		fetchSpy.mockClear();
		payload = {
			ok: true,
			record: makeSnapshot({ bot: 'whatsapp-2', slot: 2, state: 'qr', version: 1 })
		};
		await vi.advanceTimersByTimeAsync(1500);
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(fetchSpy).toHaveBeenLastCalledWith('/api/dsh/whatsapp/pair?bot=whatsapp-2', { cache: 'no-store' });
		expect(document.querySelector('[data-testid="pair-qr-card"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="pair-qr-version"]')?.textContent?.trim()).toBe('v1');
		expect(document.body.textContent).toContain('Live polling every 1.5s');

		// Transition 2: qr (v1) -> qr (v2 rotation) still polls
		payload = {
			ok: true,
			record: makeSnapshot({ bot: 'whatsapp-2', slot: 2, state: 'qr', version: 2 })
		};
		await vi.advanceTimersByTimeAsync(1500);
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(document.querySelector('[data-testid="pair-qr-version"]')?.textContent?.trim()).toBe('v2');

		// Transition 3: qr -> paired (terminal)
		payload = {
			ok: true,
			record: makeSnapshot({
				bot: 'whatsapp-2',
				slot: 2,
				state: 'paired',
				qr: null,
				modules: null,
				expiresAt: null,
				number: '6591234567'
			})
		};
		await vi.advanceTimersByTimeAsync(1500);
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(3);
		expect(document.querySelector('[data-testid="pair-paired-card"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain('Live polling every 1.5s');

		// Once terminal (paired) with loadError === false, further ticks do not fetch
		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(3000);
		await settle();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('polls every 1500ms while idle and transitions to qr when a session appears', async () => {
		let payload: WhatsAppPairGetResult = { ok: true, records: [] };
		const fetchSpy = installFetch(() => jsonResponse(payload));

		await mountPairPage('http://dsi/pair');
		expect(document.querySelector('[data-testid="pair-idle"]')).not.toBeNull();

		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(1500);
		await settle();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(fetchSpy).toHaveBeenLastCalledWith('/api/dsh/whatsapp/pair', { cache: 'no-store' });
		expect(document.querySelector('[data-testid="pair-idle"]')).not.toBeNull();

		payload = { ok: true, records: [makeSnapshot({ bot: 'whatsapp-1', state: 'qr' })] };
		await vi.advanceTimersByTimeAsync(1500);
		await settle();
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(document.querySelector('[data-testid="pair-qr-card"]')).not.toBeNull();
	});

	it.each<readonly [WhatsAppPairSnapshot['state'], string]>([
		['paired', 'pair-paired-card'],
		['expired', 'pair-expired-card'],
		['error', 'pair-error-card']
	])('does not poll on 1500ms/3000ms ticks once terminal (%s) with loadError === false', async (state, testId) => {
		const snapshot = makeSnapshot({
			bot: 'whatsapp-2',
			state,
			qr: null,
			modules: null,
			expiresAt: null,
			reason: state === 'error' ? 'socket closed' : null
		});
		const fetchSpy = installFetch(() => jsonResponse({ ok: true, record: snapshot }));

		await mountPairPage('http://dsi/pair?bot=whatsapp-2');
		expect(document.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
		expect(document.querySelector('[role="alert"]')).toBeNull();
		expect(document.body.textContent).not.toContain('Live polling every 1.5s');

		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(1500);
		await settle();
		expect(fetchSpy).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(3000);
		await settle();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('retries on 1500ms poll tick when terminal AND loadError === true after a 500 refresh, then clears loadError on success', async () => {
		const expiredSnapshot = makeSnapshot({
			bot: 'whatsapp-2',
			state: 'expired',
			qr: null,
			modules: null,
			expiresAt: null
		});
		let mode: 'ok' | 'http500' = 'ok';
		const fetchSpy = installFetch(() => {
			if (mode === 'http500') {
				return new Response('Internal Server Error', { status: 500 });
			}
			return jsonResponse({ ok: true, record: expiredSnapshot });
		});

		await mountPairPage('http://dsi/pair?bot=whatsapp-2');
		expect(document.querySelector('[data-testid="pair-expired-card"]')).not.toBeNull();
		expect(document.querySelector('[role="alert"]')).toBeNull();

		// Confirm terminal polling is idle before error
		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(1500);
		await settle();
		expect(fetchSpy).not.toHaveBeenCalled();

		// Manual refresh click fails with 500 -> loadError becomes true
		mode = 'http500';
		const refreshBtn = document.querySelector('[data-testid="pair-refresh-btn"]') as HTMLButtonElement;
		refreshBtn.click();
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(document.querySelector('[role="alert"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="pair-expired-card"]')).not.toBeNull();

		// Next 1500ms poll tick retries despite terminal state and clears loadError on success
		mode = 'ok';
		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(1500);
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(document.querySelector('[role="alert"]')).toBeNull();

		// Once recovered in terminal state, polling stops again
		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(3000);
		await settle();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('retries on 1500ms poll tick when terminal AND loadError === true after a rejected fetch', async () => {
		const errorSnapshot = makeSnapshot({
			bot: 'whatsapp-2',
			state: 'error',
			qr: null,
			modules: null,
			expiresAt: null,
			reason: 'auth rejected'
		});
		let shouldThrow = false;
		const fetchSpy = installFetch(() => {
			if (shouldThrow) {
				return Promise.reject(new Error('network down'));
			}
			return jsonResponse({ ok: true, record: errorSnapshot });
		});

		await mountPairPage('http://dsi/pair?bot=whatsapp-2');
		expect(document.querySelector('[data-testid="pair-error-card"]')).not.toBeNull();

		shouldThrow = true;
		fetchSpy.mockClear();
		(document.querySelector('[data-testid="pair-refresh-btn"]') as HTMLButtonElement).click();
		await settle();
		expect(document.querySelector('[role="alert"]')).not.toBeNull();

		shouldThrow = false;
		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(1500);
		await settle();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(document.querySelector('[role="alert"]')).toBeNull();
	});
});

describe('/pair page — clock interval (1000ms)', () => {
	it('ticks nowMs every 1000ms while state === qr and decrements pair-qr-countdown', async () => {
		const qrSnapshot = makeSnapshot({
			bot: 'whatsapp-1',
			state: 'qr',
			expiresAt: '2026-12-13T10:00:20.000Z'
		});
		installFetch(() => jsonResponse({ ok: true, records: [qrSnapshot] }));

		await mountPairPage('http://dsi/pair');

		const countdown = (): string =>
			document.querySelector('[data-testid="pair-qr-countdown"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

		expect(countdown()).toContain('00:20');

		await vi.advanceTimersByTimeAsync(1000);
		await settle();
		expect(countdown()).toContain('00:19');

		await vi.advanceTimersByTimeAsync(1000);
		await settle();
		expect(countdown()).toContain('00:18');

		await vi.advanceTimersByTimeAsync(2000);
		await settle();
		expect(countdown()).toContain('00:16');
	});

	it('treats 1000ms clock ticks as a safe no-op in idle (record === null) and paired states', async () => {
		installFetch(() => jsonResponse({ ok: true, records: [] }));

		const idleInstance = await mountPairPage('http://dsi/pair');
		expect(document.querySelector('[data-testid="pair-idle"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="pair-qr-countdown"]')).toBeNull();

		await vi.advanceTimersByTimeAsync(1000);
		await settle();
		expect(document.querySelector('[data-testid="pair-idle"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="pair-qr-countdown"]')).toBeNull();

		unmount(idleInstance);
		mountedInstance = null;
		document.body.innerHTML = '';

		const pairedSnapshot = makeSnapshot({
			bot: 'whatsapp-1',
			state: 'paired',
			qr: null,
			modules: null,
			expiresAt: null,
			number: '6590001111'
		});
		const fetchSpy = installFetch(() => jsonResponse({ ok: true, records: [pairedSnapshot] }));

		await mountPairPage('http://dsi/pair');
		fetchSpy.mockClear();

		await vi.advanceTimersByTimeAsync(2000);
		await settle();
		expect(document.querySelector('[data-testid="pair-paired-card"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="pair-qr-countdown"]')).toBeNull();
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('/pair page — copy buttons & clipboard guards', () => {
	it('copies repair-cli and repair-slash in expired state with activeBot and resets after 1800ms', async () => {
		const writeText = installClipboard(async () => undefined);
		const expiredSnapshot = makeSnapshot({
			bot: 'whatsapp-2',
			state: 'expired',
			qr: null,
			modules: null,
			expiresAt: null
		});
		installFetch(() => jsonResponse({ ok: true, record: expiredSnapshot }));

		await mountPairPage('http://dsi/pair?bot=whatsapp-2');

		const buttons = Array.from(
			document.querySelectorAll('[data-testid="pair-expired-card"] button[aria-label="Copy"]')
		) as HTMLButtonElement[];
		expect(buttons).toHaveLength(2);
		const [cliBtn, slashBtn] = buttons;

		// repair-cli button
		expect(buttonText(cliBtn)).toBe('Copy');
		expect(buttonText(slashBtn)).toBe('Copy');
		cliBtn.click();
		await settle();

		expect(writeText).toHaveBeenCalledWith('dsi-whatsapp pair --bot whatsapp-2');
		expect(buttonText(cliBtn)).toBe('Copied');
		expect(buttonText(slashBtn)).toBe('Copy');

		await vi.advanceTimersByTimeAsync(1800);
		await settle();
		expect(buttonText(cliBtn)).toBe('Copy');

		// repair-slash button
		slashBtn.click();
		await settle();

		expect(writeText).toHaveBeenLastCalledWith('/dsi-whatsapp --pair --bot whatsapp-2');
		expect(buttonText(slashBtn)).toBe('Copied');
		expect(buttonText(cliBtn)).toBe('Copy');

		await vi.advanceTimersByTimeAsync(1800);
		await settle();
		expect(buttonText(slashBtn)).toBe('Copy');
	});

	it('copies error-repair in error state with activeBot and shows Copied', async () => {
		const writeText = installClipboard(async () => undefined);
		const errorSnapshot = makeSnapshot({
			bot: 'whatsapp-3',
			state: 'error',
			qr: null,
			modules: null,
			expiresAt: null,
			reason: 'connection lost'
		});
		installFetch(() => jsonResponse({ ok: true, record: errorSnapshot }));

		await mountPairPage('http://dsi/pair?bot=whatsapp-3');

		const errorBtn = document.querySelector(
			'[data-testid="pair-error-card"] button[aria-label="Copy"]'
		) as HTMLButtonElement;
		expect(errorBtn).not.toBeNull();
		expect(buttonText(errorBtn)).toBe('Copy');

		errorBtn.click();
		await settle();

		expect(writeText).toHaveBeenCalledWith('dsi-whatsapp pair --bot whatsapp-3');
		expect(buttonText(errorBtn)).toBe('Copied');

		await vi.advanceTimersByTimeAsync(1800);
		await settle();
		expect(buttonText(errorBtn)).toBe('Copy');
	});

	it('copies idle-cmd in idle state with default whatsapp-1 and shows Copied', async () => {
		const writeText = installClipboard(async () => undefined);
		installFetch(() => jsonResponse({ ok: true, records: [] }));

		await mountPairPage('http://dsi/pair');

		const idleBtn = document.querySelector(
			'[data-testid="pair-idle"] button[aria-label="Copy"]'
		) as HTMLButtonElement;
		expect(idleBtn).not.toBeNull();
		expect(buttonText(idleBtn)).toBe('Copy');

		idleBtn.click();
		await settle();

		expect(writeText).toHaveBeenCalledWith('dsi-whatsapp pair --bot whatsapp-1');
		expect(buttonText(idleBtn)).toBe('Copied');

		await vi.advanceTimersByTimeAsync(1800);
		await settle();
		expect(buttonText(idleBtn)).toBe('Copy');
	});

	it('replaces prior copyTimer on rapid click from repair-cli to repair-slash before 1800ms', async () => {
		const writeText = installClipboard(async () => undefined);
		const expiredSnapshot = makeSnapshot({
			bot: 'whatsapp-2',
			state: 'expired',
			qr: null,
			modules: null,
			expiresAt: null
		});
		installFetch(() => jsonResponse({ ok: true, record: expiredSnapshot }));

		await mountPairPage('http://dsi/pair?bot=whatsapp-2');

		const [cliBtn, slashBtn] = Array.from(
			document.querySelectorAll('[data-testid="pair-expired-card"] button[aria-label="Copy"]')
		) as HTMLButtonElement[];

		// Click repair-cli at t = 0
		cliBtn.click();
		await settle();
		expect(buttonText(cliBtn)).toBe('Copied');
		expect(buttonText(slashBtn)).toBe('Copy');

		// Click repair-slash at t = 1000ms (before first 1800ms timer expires)
		await vi.advanceTimersByTimeAsync(1000);
		await settle();
		slashBtn.click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(2);
		expect(buttonText(cliBtn)).toBe('Copy');
		expect(buttonText(slashBtn)).toBe('Copied');

		// Advance to t = 1900ms (past original 1800ms deadline) — prior timer was cleared
		await vi.advanceTimersByTimeAsync(900);
		await settle();
		expect(buttonText(slashBtn)).toBe('Copied');

		// Advance remaining 900ms to t = 2800ms (1800ms after second click) — resets to Copy
		await vi.advanceTimersByTimeAsync(900);
		await settle();
		expect(buttonText(slashBtn)).toBe('Copy');
	});

	it('catches navigator.clipboard.writeText rejection silently and keeps button as Copy', async () => {
		const writeText = installClipboard(async () => {
			throw new Error('Clipboard permission denied');
		});
		installFetch(() => jsonResponse({ ok: true, records: [] }));

		await mountPairPage('http://dsi/pair');

		const idleBtn = document.querySelector(
			'[data-testid="pair-idle"] button[aria-label="Copy"]'
		) as HTMLButtonElement;
		idleBtn.click();
		await settle();

		expect(writeText).toHaveBeenCalledWith('dsi-whatsapp pair --bot whatsapp-1');
		expect(buttonText(idleBtn)).toBe('Copy');
	});

	it('returns early without error when navigator.clipboard is undefined', async () => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: undefined
		});
		installFetch(() => jsonResponse({ ok: true, records: [] }));

		await mountPairPage('http://dsi/pair');

		const idleBtn = document.querySelector(
			'[data-testid="pair-idle"] button[aria-label="Copy"]'
		) as HTMLButtonElement;
		expect(() => idleBtn.click()).not.toThrow();
		await settle();
		expect(buttonText(idleBtn)).toBe('Copy');
	});
});

describe('/pair page — unmount cleanup', () => {
	it('clears pollTimer, clockTimer, and pending copyTimer on unmount and fires zero further fetches', async () => {
		installClipboard(async () => undefined);
		const fetchSpy = installFetch(() => jsonResponse({ ok: true, records: [] }));

		const instance = await mountPairPage('http://dsi/pair');
		const idleBtn = document.querySelector(
			'[data-testid="pair-idle"] button[aria-label="Copy"]'
		) as HTMLButtonElement;
		idleBtn.click();
		await settle();
		expect(buttonText(idleBtn)).toBe('Copied');

		const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

		unmount(instance);
		mountedInstance = null;

		expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
		expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(10_000);
		await settle();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('clears pollTimer and clockTimer cleanly on unmount when copyTimer is undefined', async () => {
		const fetchSpy = installFetch(() => jsonResponse({ ok: true, records: [] }));

		const instance = await mountPairPage('http://dsi/pair');
		const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

		unmount(instance);
		mountedInstance = null;

		expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
		expect(clearTimeoutSpy).not.toHaveBeenCalled();

		fetchSpy.mockClear();
		await vi.advanceTimersByTimeAsync(10_000);
		await settle();
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
