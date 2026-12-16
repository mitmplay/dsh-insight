/**
 * NextStepsCard — the compiler's nullish fallback arms on the copy-button
 * labels `{t(m.pair_copy)}` / `{t(m.pair_copied)}` (coverage mop 2026-12-16).
 *
 * t() returns a string in every real locale, so the compiled `t(...) ?? ''`
 * arms are unreachable in production. Mirrors turn-error-chip-i18n-fallback:
 * the catalog is mocked to lack both keys and this file pins that all five
 * copy buttons still render (icon intact, no 'undefined' text leak) in the
 * idle AND the copied state — the arms next-steps-card-states/-clipboard
 * cannot reach.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/services/locale/locale-state.svelte', () => ({
	// pass the (undefined) message straight through → nullish
	t: (msg: unknown) => msg as string | undefined
}));
vi.mock('$lib/paraglide/messages', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/paraglide/messages')>()),
	pair_copy: undefined,
	pair_copied: undefined
}));

import type { WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
import NextStepsCard from '$lib/components/pair/NextStepsCard.svelte';

const ORIGINAL_CLIPBOARD = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function stubClipboard(): ReturnType<typeof vi.fn<(text: string) => Promise<void>>> {
	const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		writable: true,
		value: { writeText }
	});
	return writeText;
}

function makeRecord(): WhatsAppPairSnapshot {
	return {
		bot: 'bot-i18n',
		slot: 0,
		state: 'paired',
		version: null,
		qr: null,
		modules: null,
		expiresAt: null,
		updatedAt: '2026-12-16T00:00:00.000Z',
		number: '6281234567890',
		allowCount: 0,
		privateMessage: 'mention',
		wakeupBot: '@',
		reason: null
	};
}

function mountCard(): { target: HTMLElement; destroy: () => void } {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(NextStepsCard, { target, props: { record: makeRecord() } });
	flushSync();
	return { target, destroy: () => unmount(instance) };
}

/** Flush Svelte microtasks without advancing timers. */
async function settle(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

function copyButtons(target: HTMLElement): HTMLButtonElement[] {
	return Array.from(target.querySelectorAll('button'));
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	if (ORIGINAL_CLIPBOARD) {
		Object.defineProperty(navigator, 'clipboard', ORIGINAL_CLIPBOARD);
	} else {
		Reflect.deleteProperty(navigator, 'clipboard');
	}
	document.body.innerHTML = '';
});

describe('NextStepsCard — missing copy/copied i18n keys ride the compiler fallback arms', () => {
	it('renders all five idle copy buttons with an empty label, no undefined leak, and the Copy icon intact', () => {
		const { target, destroy } = mountCard();
		const buttons = copyButtons(target);

		expect(buttons).toHaveLength(5);
		for (const button of buttons) {
			expect(button.textContent?.trim()).toBe('');
			expect(button.textContent).not.toMatch(/undefined|null/);
			// aria-label={t(m.pair_copy)} → nullish → attribute dropped, not 'null'
			expect(button.hasAttribute('aria-label')).toBe(false);
			expect(button.querySelector('svg.lucide-copy')).not.toBeNull();
		}
		destroy();
	});

	it('renders the copied state with an empty label too (Check icon, no Copied/undefined text) after a click', async () => {
		vi.useFakeTimers();
		const writeText = stubClipboard();
		const { target, destroy } = mountCard();
		const buttons = copyButtons(target);
		const clicked = buttons[3]!;

		clicked.click();
		await settle();

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText).toHaveBeenCalledWith('/dsi-whatsapp --off && /dsi-whatsapp --on');
		expect(clicked.querySelector('svg.lucide-check.text-status-pass')).not.toBeNull();
		expect(clicked.querySelector('svg.lucide-copy')).toBeNull();
		for (const button of buttons) {
			expect(button.textContent?.trim()).toBe('');
			expect(button.textContent).not.toMatch(/undefined|null|Copied/);
		}
		destroy();
	});
});

