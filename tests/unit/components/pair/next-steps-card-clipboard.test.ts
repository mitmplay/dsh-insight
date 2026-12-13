/**
 * NextStepsCard clipboard tests (The Pairing Screen, ADR-0117) — interactive
 * copy buttons, `copiedKey` reactive transitions, 1800ms timer replacement
 * and expiry, clipboard failure/absence guards, and `onDestroy` cleanup.
 */

import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
import NextStepsCard from '$lib/components/pair/NextStepsCard.svelte';

type WriteText = (text: string) => Promise<void>;

const COPY_LABEL = 'Copy';
const COPIED_LABEL = 'Copied';

const COPY_KEYS = ['status-slash', 'status-cli', 'id', 'restart', 'wake'] as const;
type CopyKey = (typeof COPY_KEYS)[number];

const ALL_IDLE: Record<CopyKey, string> = {
	'status-slash': COPY_LABEL,
	'status-cli': COPY_LABEL,
	id: COPY_LABEL,
	restart: COPY_LABEL,
	wake: COPY_LABEL
};

function makeRecord(overrides: Partial<WhatsAppPairSnapshot> = {}): WhatsAppPairSnapshot {
	return {
		bot: 'bot-std',
		slot: 0,
		state: 'paired',
		version: null,
		qr: null,
		modules: null,
		expiresAt: null,
		updatedAt: '2026-12-13T00:00:00.000Z',
		number: '6281234567890',
		allowCount: 0,
		privateMessage: 'mention',
		wakeupBot: '@',
		reason: null,
		...overrides
	};
}

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const mounted: Array<ReturnType<typeof mount>> = [];

function stubClipboard(impl: WriteText): ReturnType<typeof vi.fn<WriteText>> {
	const writeText = vi.fn<WriteText>(impl);
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		writable: true,
		value: { writeText }
	});
	return writeText;
}

function clearClipboard(): void {
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		writable: true,
		value: undefined
	});
}

function restoreClipboard(): void {
	if (originalClipboardDescriptor) {
		Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
	} else {
		Reflect.deleteProperty(navigator, 'clipboard');
	}
}

function mountCard(record: WhatsAppPairSnapshot = makeRecord()) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const comp = mount(NextStepsCard, { target, props: { record } });
	mounted.push(comp);
	flushSync();
	return {
		target,
		comp,
		destroy: () => {
			const idx = mounted.indexOf(comp);
			if (idx !== -1) mounted.splice(idx, 1);
			unmount(comp);
		}
	};
}

/** Flush Svelte microtasks without advancing fake timers. */
async function settle(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

function findCopyButtonFor(target: HTMLElement, commandText: string): HTMLButtonElement {
	const codes = Array.from(target.querySelectorAll('code'));
	const codeEl = codes.find((el) => el.textContent?.trim() === commandText);
	if (!codeEl) {
		throw new Error(`Expected <code> element with text "${commandText}"`);
	}
	const btn = codeEl.parentElement?.querySelector('button');
	if (!(btn instanceof HTMLButtonElement)) {
		throw new Error(`Expected copy <button> sibling for "${commandText}"`);
	}
	return btn;
}

function getFiveButtons(target: HTMLElement, wakeCmd = '@bot hello'): Record<CopyKey, HTMLButtonElement> {
	const allButtons = Array.from(target.querySelectorAll('button'));
	expect(allButtons).toHaveLength(5);
	return {
		'status-slash': findCopyButtonFor(target, '/dsi-whatsapp'),
		'status-cli': findCopyButtonFor(target, 'dsi-whatsapp'),
		id: findCopyButtonFor(target, '/id'),
		restart: findCopyButtonFor(target, '/dsi-whatsapp --off && /dsi-whatsapp --on'),
		wake: findCopyButtonFor(target, wakeCmd)
	};
}

function readButtonLabels(buttons: Record<CopyKey, HTMLButtonElement>): Record<CopyKey, string> {
	return {
		'status-slash': buttons['status-slash'].textContent?.trim() ?? '',
		'status-cli': buttons['status-cli'].textContent?.trim() ?? '',
		id: buttons.id.textContent?.trim() ?? '',
		restart: buttons.restart.textContent?.trim() ?? '',
		wake: buttons.wake.textContent?.trim() ?? ''
	};
}

function expectOnlyCopied(buttons: Record<CopyKey, HTMLButtonElement>, activeKey: CopyKey | null): void {
	const expectedLabels: Record<CopyKey, string> = activeKey
		? { ...ALL_IDLE, [activeKey]: COPIED_LABEL }
		: { ...ALL_IDLE };
	expect(readButtonLabels(buttons)).toEqual(expectedLabels);

	for (const key of COPY_KEYS) {
		const svg = buttons[key].querySelector('svg');
		expect(svg).not.toBeNull();
		if (key === activeKey) {
			expect(svg?.classList.contains('lucide-check')).toBe(true);
			expect(svg?.classList.contains('text-status-pass')).toBe(true);
			expect(svg?.classList.contains('lucide-copy')).toBe(false);
		} else {
			expect(svg?.classList.contains('lucide-copy')).toBe(true);
			expect(svg?.classList.contains('lucide-check')).toBe(false);
		}
	}
}

beforeEach(() => {
	stubClipboard(() => Promise.resolve());
});

afterEach(() => {
	while (mounted.length > 0) {
		const comp = mounted.pop();
		if (comp) unmount(comp);
	}
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	restoreClipboard();
	document.body.innerHTML = '';
});

describe('NextStepsCard — all 5 copy buttons', () => {
	it('clicking status-slash copies /dsi-whatsapp and flips only status-slash to Copied (Check)', async () => {
		const writeText = stubClipboard(() => Promise.resolve());
		const { target, destroy } = mountCard();
		const buttons = getFiveButtons(target);

		expectOnlyCopied(buttons, null);
		buttons['status-slash'].click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText).toHaveBeenCalledWith('/dsi-whatsapp');
		expectOnlyCopied(buttons, 'status-slash');
		destroy();
	});

	it('clicking status-cli copies dsi-whatsapp and flips only status-cli to Copied (Check)', async () => {
		const writeText = stubClipboard(() => Promise.resolve());
		const { target, destroy } = mountCard();
		const buttons = getFiveButtons(target);

		buttons['status-cli'].click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText).toHaveBeenCalledWith('dsi-whatsapp');
		expectOnlyCopied(buttons, 'status-cli');
		destroy();
	});

	it('clicking id copies /id (with allowCount: 0) and flips only id to Copied (Check)', async () => {
		const writeText = stubClipboard(() => Promise.resolve());
		const { target, destroy } = mountCard(makeRecord({ allowCount: 0 }));
		const buttons = getFiveButtons(target);

		buttons.id.click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText).toHaveBeenCalledWith('/id');
		expectOnlyCopied(buttons, 'id');
		destroy();
	});

	it('clicking restart copies /dsi-whatsapp --off && /dsi-whatsapp --on (with allowCount: 0) and flips only restart to Copied (Check)', async () => {
		const writeText = stubClipboard(() => Promise.resolve());
		const { target, destroy } = mountCard(makeRecord({ allowCount: 0 }));
		const buttons = getFiveButtons(target);

		buttons.restart.click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText).toHaveBeenCalledWith('/dsi-whatsapp --off && /dsi-whatsapp --on');
		expectOnlyCopied(buttons, 'restart');
		destroy();
	});

	it('clicking wake copies @bot hello (default wakeupBot "@", privateMessage: mention) and flips only wake to Copied (Check)', async () => {
		const writeText = stubClipboard(() => Promise.resolve());
		const { target, destroy } = mountCard(makeRecord({ privateMessage: 'mention', wakeupBot: '@' }));
		const buttons = getFiveButtons(target, '@bot hello');

		buttons.wake.click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText).toHaveBeenCalledWith('@bot hello');
		expectOnlyCopied(buttons, 'wake');
		destroy();
	});

	it('clicking wake copies !bot hello for custom wakeupBot "!" and falls back to @bot hello when wakeupBot is null', async () => {
		const writeText = stubClipboard(() => Promise.resolve());
		const first = mountCard(makeRecord({ privateMessage: 'mention', wakeupBot: '!' }));
		const firstButtons = getFiveButtons(first.target, '!bot hello');

		firstButtons.wake.click();
		await settle();

		expect(writeText).toHaveBeenCalledWith('!bot hello');
		expectOnlyCopied(firstButtons, 'wake');
		first.destroy();

		writeText.mockClear();
		const second = mountCard(makeRecord({ privateMessage: 'mention', wakeupBot: null }));
		const secondButtons = getFiveButtons(second.target, '@bot hello');

		secondButtons.wake.click();
		await settle();

		expect(writeText).toHaveBeenCalledWith('@bot hello');
		expectOnlyCopied(secondButtons, 'wake');
		second.destroy();
	});
});

describe('NextStepsCard — copyTimer replacement and 1800ms expiry', () => {
	it('rapid clicks on two different copy buttons before 1800ms clear the prior timer, switch copiedKey, and reset after 1800ms', async () => {
		vi.useFakeTimers();
		const writeText = stubClipboard(() => Promise.resolve());
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
		const { target, destroy } = mountCard();
		const buttons = getFiveButtons(target);

		// First click arms the initial timer (copyTimer was undefined -> no clearTimeout).
		buttons['status-slash'].click();
		await settle();
		expect(clearTimeoutSpy).not.toHaveBeenCalled();
		expectOnlyCopied(buttons, 'status-slash');

		// Advance 1000ms (< 1800ms): first button is still Copied.
		await vi.advanceTimersByTimeAsync(1000);
		await settle();
		expectOnlyCopied(buttons, 'status-slash');

		// Second click on a different button clears the pending timer and moves copiedKey.
		buttons.restart.click();
		await settle();
		expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
		expect(writeText.mock.calls.map((c) => c[0])).toEqual([
			'/dsi-whatsapp',
			'/dsi-whatsapp --off && /dsi-whatsapp --on'
		]);
		expectOnlyCopied(buttons, 'restart');

		// Advance 800ms (1800ms after first click, 800ms after second): prior timer was cleared, so restart stays Copied.
		await vi.advanceTimersByTimeAsync(800);
		await settle();
		expectOnlyCopied(buttons, 'restart');

		// Advance 999ms (1799ms after second click): still Copied right before the deadline.
		await vi.advanceTimersByTimeAsync(999);
		await settle();
		expectOnlyCopied(buttons, 'restart');

		// Final 1ms crosses 1800ms: copiedKey resets to null and every button returns to Copy.
		await vi.advanceTimersByTimeAsync(1);
		await settle();
		expectOnlyCopied(buttons, null);

		destroy();
	});
});

describe('NextStepsCard — clipboard failure and absence guards', () => {
	it('silently catches writeText rejection, keeps button at Copy, and produces no unhandled rejection', async () => {
		vi.useFakeTimers();
		const writeText = stubClipboard(() => Promise.reject(new Error('Clipboard permission denied')));
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);

		const { target, destroy } = mountCard();
		const buttons = getFiveButtons(target);
		const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

		try {
			buttons.id.click();
			await settle();
			await vi.advanceTimersByTimeAsync(0);

			expect(writeText).toHaveBeenCalledTimes(1);
			expect(writeText).toHaveBeenCalledWith('/id');
			expectOnlyCopied(buttons, null);
			expect(setTimeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 1800);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off('unhandledRejection', unhandled);
			destroy();
		}
		expect(clearTimeoutSpy).not.toHaveBeenCalled();
	});

	it('returns early without error when navigator.clipboard is undefined', async () => {
		vi.useFakeTimers();
		clearClipboard();
		const { target, destroy } = mountCard();
		const buttons = getFiveButtons(target);
		const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

		expect(() => buttons['status-cli'].click()).not.toThrow();
		await settle();

		expect(setTimeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 1800);
		expectOnlyCopied(buttons, null);
		destroy();
		expect(clearTimeoutSpy).not.toHaveBeenCalled();
	});

	it('returns early without error when navigator itself is undefined', async () => {
		vi.useFakeTimers();
		const { target, destroy } = mountCard();
		const buttons = getFiveButtons(target);
		const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

		vi.stubGlobal('navigator', undefined);
		expect(() => buttons.wake.click()).not.toThrow();
		await settle();

		expect(setTimeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 1800);
		expectOnlyCopied(buttons, null);
		destroy();
		expect(clearTimeoutSpy).not.toHaveBeenCalled();
	});
});

describe('NextStepsCard — onDestroy timer cleanup', () => {
	it('unmounting while a copyTimer is pending clears the timer cleanly without throwing', async () => {
		vi.useFakeTimers();
		const writeText = stubClipboard(() => Promise.resolve());
		const { target, destroy } = mountCard();
		const buttons = getFiveButtons(target);

		buttons['status-slash'].click();
		await settle();
		expect(writeText).toHaveBeenCalledTimes(1);
		expectOnlyCopied(buttons, 'status-slash');

		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
		expect(() => destroy()).not.toThrow();
		expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

		// Advancing past 1800ms after unmount does not throw or touch torn-down DOM.
		await vi.advanceTimersByTimeAsync(1800);
		await settle();
		expect(target.querySelectorAll('button')).toHaveLength(0);
	});

	it('unmounting with no active timer (copyTimer === undefined) succeeds cleanly without calling clearTimeout', () => {
		const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
		const { destroy } = mountCard();

		expect(() => destroy()).not.toThrow();
		expect(clearTimeoutSpy).not.toHaveBeenCalled();
	});
});
