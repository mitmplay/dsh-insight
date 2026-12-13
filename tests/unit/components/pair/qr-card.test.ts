/**
 * QrCard unit tests — WhatsApp pairing QR card (ADR-0117):
 *
 *   - SVG QR rendering from square 0/1 modules matrix with 4-module quiet zone
 *   - Raw QR fallback when modules are null, empty, or invalid (plus null qr)
 *   - Version badge (explicit version + null -> v1 default)
 *   - Countdown badge (omitted for null/invalid expiresAt, MM:SS future, 00:00 clamp)
 *   - copyRawQr clipboard flows (success, rapid double-click timer reset, rejection,
 *     missing clipboard/navigator, null/empty qr)
 *   - onDestroy timer cleanup with and without a pending copyTimer
 *   - Auto-refresh note and 3-step pairing instructions
 */

import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
import QrCard from '$lib/components/pair/QrCard.svelte';

type WriteText = (text: string) => Promise<void>;

const BASE_NOW_MS = Date.parse('2026-12-13T10:00:00.000Z');
const SAMPLE_MODULES = ['101', '010', '101'];
const EXPECTED_SAMPLE_PATH = 'M4 4h1v1h-1zM6 4h1v1h-1zM5 5h1v1h-1zM4 6h1v1h-1zM6 6h1v1h-1z';

const mounted: Array<ReturnType<typeof mount>> = [];
let originalClipboardDescriptor: PropertyDescriptor | undefined;

function makeRecord(overrides: Partial<WhatsAppPairSnapshot> = {}): WhatsAppPairSnapshot {
	return {
		bot: 'whatsapp-1',
		slot: 1,
		state: 'qr',
		version: 2,
		qr: '2@raw-qr-payload-token',
		modules: SAMPLE_MODULES,
		expiresAt: '2026-12-13T10:01:15.000Z',
		updatedAt: '2026-12-13T10:00:00.000Z',
		number: null,
		allowCount: 0,
		privateMessage: 'mention',
		wakeupBot: '@',
		reason: null,
		...overrides
	};
}

function mountQrCard(props: Partial<ComponentProps<typeof QrCard>> = {}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const comp = mount(QrCard, {
		target,
		props: {
			record: makeRecord(),
			nowMs: BASE_NOW_MS,
			...props
		} as ComponentProps<typeof QrCard>
	});
	mounted.push(comp);
	flushSync();
	return { target, comp };
}

function stubClipboard(value: { writeText: WriteText } | undefined): void {
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		value
	});
}

function restoreClipboard(): void {
	if (originalClipboardDescriptor) {
		Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
	} else {
		delete (navigator as unknown as Record<string, unknown>).clipboard;
	}
}

/** Microtask-only settle — safe under fake timers. */
async function settle(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

beforeEach(() => {
	originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
});

afterEach(() => {
	while (mounted.length > 0) {
		const comp = mounted.pop();
		if (comp) unmount(comp);
	}
	vi.unstubAllGlobals();
	restoreClipboard();
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

describe('QrCard — SVG rendering and static instructions', () => {
	it('renders white QR surface and SVG geometry for a valid square modules matrix', () => {
		const { target } = mountQrCard({
			record: makeRecord({ bot: 'ops-bot', modules: SAMPLE_MODULES })
		});

		const card = target.querySelector('[data-testid="pair-qr-card"]');
		expect(card).not.toBeNull();

		const surface = target.querySelector('[data-testid="pair-qr-surface"]') as HTMLElement | null;
		expect(surface).not.toBeNull();
		expect(surface?.getAttribute('style')).toContain('#ffffff');

		const svg = target.querySelector('[data-testid="pair-qr-svg"]');
		expect(svg).not.toBeNull();
		expect(svg?.getAttribute('role')).toBe('img');
		expect(svg?.getAttribute('viewBox')).toBe('0 0 11 11');
		expect(svg?.getAttribute('width')).toBe('256');
		expect(svg?.getAttribute('height')).toBe('256');
		expect(svg?.getAttribute('shape-rendering')).toBe('crispEdges');
		expect(svg?.getAttribute('aria-label')).toContain('ops-bot');

		const rect = svg?.querySelector('rect');
		expect(rect).not.toBeNull();
		expect(rect?.getAttribute('width')).toBe('11');
		expect(rect?.getAttribute('height')).toBe('11');
		expect(rect?.getAttribute('fill')).toBe('#ffffff');

		const path = svg?.querySelector('path');
		expect(path).not.toBeNull();
		expect(path?.getAttribute('d')).toBe(EXPECTED_SAMPLE_PATH);
		expect(path?.getAttribute('fill')).toBe('#000000');

		expect(target.querySelector('[data-testid="pair-qr-raw"]')).toBeNull();
	});

	it('renders the scan heading, auto-refresh note, and 3-step instruction list', () => {
		const { target } = mountQrCard();

		const heading = target.querySelector('h2');
		expect(heading?.textContent?.trim()).toBe('Scan with WhatsApp');

		expect(target.textContent).toContain(
			'Updates automatically whenever WhatsApp rotates the QR (~20s).'
		);

		const steps = Array.from(target.querySelectorAll('ol > li')).map((li) =>
			(li.textContent ?? '').trim()
		);
		expect(steps).toEqual([
			'Open WhatsApp on your phone.',
			'Go to Settings → Linked devices → Link a device.',
			'Point your camera at the QR code above.'
		]);
	});
});

describe('QrCard — raw QR fallback', () => {
	it('falls back to raw payload view when modules is null', () => {
		const { target } = mountQrCard({
			record: makeRecord({ modules: null, qr: '2@fallback-qr-string' })
		});

		expect(target.querySelector('[data-testid="pair-qr-surface"]')).toBeNull();
		expect(target.querySelector('[data-testid="pair-qr-svg"]')).toBeNull();

		const raw = target.querySelector('[data-testid="pair-qr-raw"]');
		expect(raw).not.toBeNull();
		expect(raw?.textContent).toContain('QR image unavailable');
		const pre = raw?.querySelector('pre');
		expect(pre?.textContent).toBe('2@fallback-qr-string');
	});

	it('falls back to raw payload view when modules is empty or invalid', () => {
		const invalidMatrices: string[][] = [[], ['101', '01'], ['10x', '010', '101']];
		for (const modules of invalidMatrices) {
			const { target } = mountQrCard({
				record: makeRecord({ modules, qr: '2@invalid-modules-fallback' })
			});
			expect(target.querySelector('[data-testid="pair-qr-svg"]')).toBeNull();
			const pre = target.querySelector('[data-testid="pair-qr-raw"] pre');
			expect(pre?.textContent).toBe('2@invalid-modules-fallback');
		}
	});

	it('renders an empty <pre> when modules and qr are both null', () => {
		const { target } = mountQrCard({
			record: makeRecord({ modules: null, qr: null })
		});

		const pre = target.querySelector('[data-testid="pair-qr-raw"] pre');
		expect(pre).not.toBeNull();
		expect(pre?.textContent).toBe('');
	});
});

describe('QrCard — version and countdown badges', () => {
	it('renders v{version} when record.version is set and defaults to v1 when null', () => {
		const explicit = mountQrCard({ record: makeRecord({ version: 3 }) });
		expect(
			explicit.target.querySelector('[data-testid="pair-qr-version"]')?.textContent?.trim()
		).toBe('v3');

		const fallback = mountQrCard({ record: makeRecord({ version: null }) });
		expect(
			fallback.target.querySelector('[data-testid="pair-qr-version"]')?.textContent?.trim()
		).toBe('v1');
	});

	it('omits countdown badge when expiresAt is null or invalid', () => {
		const nullExp = mountQrCard({ record: makeRecord({ expiresAt: null }) });
		expect(nullExp.target.querySelector('[data-testid="pair-qr-countdown"]')).toBeNull();

		const invalidExp = mountQrCard({ record: makeRecord({ expiresAt: 'not-a-date' }) });
		expect(invalidExp.target.querySelector('[data-testid="pair-qr-countdown"]')).toBeNull();
	});

	it('formats future expiresAt relative to nowMs as MM:SS (rounding up sub-seconds)', () => {
		const exact = mountQrCard({
			record: makeRecord({ expiresAt: '2026-12-13T10:01:15.000Z' }),
			nowMs: BASE_NOW_MS
		});
		expect(
			exact.target.querySelector('[data-testid="pair-qr-countdown"]')?.textContent?.trim()
		).toBe('Expires in 01:15');

		const subSecond = mountQrCard({
			record: makeRecord({ expiresAt: '2026-12-13T10:00:00.250Z' }),
			nowMs: BASE_NOW_MS
		});
		expect(
			subSecond.target.querySelector('[data-testid="pair-qr-countdown"]')?.textContent?.trim()
		).toBe('Expires in 00:01');
	});

	it('clamps countdown to 00:00 when expiresAt is in the past', () => {
		const past = mountQrCard({
			record: makeRecord({ expiresAt: '2026-12-13T09:59:30.000Z' }),
			nowMs: BASE_NOW_MS
		});
		expect(
			past.target.querySelector('[data-testid="pair-qr-countdown"]')?.textContent?.trim()
		).toBe('Expires in 00:00');
	});
});

describe('QrCard — copyRawQr clipboard handler', () => {
	it('writes record.qr to clipboard, toggles Copied, resets timer on rapid second click, and reverts after 1800ms', async () => {
		vi.useFakeTimers();
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
		const writeText = vi.fn<WriteText>(() => Promise.resolve());
		stubClipboard({ writeText });

		const { target } = mountQrCard({
			record: makeRecord({ modules: null, qr: '2@copy-me-raw' })
		});
		const btn = target.querySelector('[data-testid="pair-qr-raw"] button') as HTMLButtonElement;
		expect(btn).not.toBeNull();
		expect(btn.textContent?.trim()).toBe('Copy');
		expect(btn.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true);

		// First click: copies and enters Copied state.
		btn.click();
		await settle();
		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText).toHaveBeenCalledWith('2@copy-me-raw');
		expect(btn.textContent?.trim()).toBe('Copied');
		expect(btn.querySelector('svg')?.classList.contains('lucide-check')).toBe(true);
		expect(clearTimeoutSpy).not.toHaveBeenCalled();

		// Advance 1000ms (still < 1800ms) and click a second time to reset copyTimer.
		await vi.advanceTimersByTimeAsync(1000);
		flushSync();
		expect(btn.textContent?.trim()).toBe('Copied');

		btn.click();
		await settle();
		expect(writeText).toHaveBeenCalledTimes(2);
		expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
		expect(btn.textContent?.trim()).toBe('Copied');

		// Advance 1000ms (2000ms from first click, only 1000ms from second) -> still Copied.
		await vi.advanceTimersByTimeAsync(1000);
		flushSync();
		expect(btn.textContent?.trim()).toBe('Copied');

		// Advance 799ms (1799ms from second click) -> still Copied; +1ms -> reverts to Copy.
		await vi.advanceTimersByTimeAsync(799);
		flushSync();
		expect(btn.textContent?.trim()).toBe('Copied');

		await vi.advanceTimersByTimeAsync(1);
		flushSync();
		expect(btn.textContent?.trim()).toBe('Copy');
		expect(btn.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true);
	});

	it('catches rejected clipboard.writeText silently and remains in Copy state', async () => {
		const writeText = vi.fn<WriteText>(() => Promise.reject(new Error('clipboard blocked')));
		stubClipboard({ writeText });

		const { target } = mountQrCard({
			record: makeRecord({ modules: null, qr: '2@copy-fail' })
		});
		const btn = target.querySelector('[data-testid="pair-qr-raw"] button') as HTMLButtonElement;
		btn.click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(btn.textContent?.trim()).toBe('Copy');
	});

	it('returns early without throwing when navigator.clipboard is undefined', async () => {
		stubClipboard(undefined);

		const { target } = mountQrCard({
			record: makeRecord({ modules: null, qr: '2@no-clipboard' })
		});
		const btn = target.querySelector('[data-testid="pair-qr-raw"] button') as HTMLButtonElement;
		expect(() => btn.click()).not.toThrow();
		await settle();
		expect(btn.textContent?.trim()).toBe('Copy');
	});

	it('returns early without throwing when navigator is undefined', async () => {
		const { target } = mountQrCard({
			record: makeRecord({ modules: null, qr: '2@no-navigator' })
		});
		const btn = target.querySelector('[data-testid="pair-qr-raw"] button') as HTMLButtonElement;

		vi.stubGlobal('navigator', undefined);
		try {
			expect(() => btn.click()).not.toThrow();
			await settle();
		} finally {
			vi.unstubAllGlobals();
		}
		expect(btn.textContent?.trim()).toBe('Copy');
	});

	it('returns early without calling writeText when record.qr is null or empty', async () => {
		const writeText = vi.fn<WriteText>(() => Promise.resolve());
		stubClipboard({ writeText });

		for (const qr of [null, ''] as const) {
			const { target } = mountQrCard({
				record: makeRecord({ modules: null, qr })
			});
			const btn = target.querySelector('[data-testid="pair-qr-raw"] button') as HTMLButtonElement;
			btn.click();
			await settle();
			expect(btn.textContent?.trim()).toBe('Copy');
		}
		expect(writeText).not.toHaveBeenCalled();
	});
});

describe('QrCard — onDestroy lifecycle cleanup', () => {
	it('clears a pending copyTimer when unmounted before the 1800ms timeout fires', async () => {
		vi.useFakeTimers();
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
		const writeText = vi.fn<WriteText>(() => Promise.resolve());
		stubClipboard({ writeText });

		const { target, comp } = mountQrCard({
			record: makeRecord({ modules: null, qr: '2@cleanup-pending' })
		});
		const btn = target.querySelector('[data-testid="pair-qr-raw"] button') as HTMLButtonElement;
		btn.click();
		await settle();
		expect(vi.getTimerCount()).toBe(1);

		// Remove from auto-cleanup list and explicitly unmount while timer is pending.
		const idx = mounted.indexOf(comp);
		if (idx !== -1) mounted.splice(idx, 1);
		unmount(comp);

		expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not call clearTimeout when unmounted without starting copyTimer', () => {
		vi.useFakeTimers();
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

		const { comp } = mountQrCard();
		const idx = mounted.indexOf(comp);
		if (idx !== -1) mounted.splice(idx, 1);
		unmount(comp);

		expect(clearTimeoutSpy).not.toHaveBeenCalled();
	});
});
