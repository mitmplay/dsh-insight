/**
 * NextStepsCard rendering, derived defaults, and conditional branch coverage.
 *
 * Covers every non-clipboard state & branch in NextStepsCard.svelte:
 * - Paired card (`[data-testid="pair-paired-card"]`), badge (`[data-testid="pair-paired-badge"]`),
 *   and headings (`WhatsApp linked!`, `Next steps`).
 * - `record.number` truthy vs falsy (`null`, empty string) connection copy.
 * - Step 1 status slash (`/dsi-whatsapp`) and CLI (`dsi-whatsapp`) code chips.
 * - Step 2 `allowCount` derived default (`null` -> `0`), explicit `0`, and `> 0`
 *   configured branches (`allowCount: 3`, `allowCount: 1`).
 * - Step 3 `privateMessage` (`null` -> `mention`, `mention`, `allow`, `disabled`)
 *   and `wakeupBot` (`null` -> `@`, custom `!`) branches.
 * - Back-to-workspace `<a href="/">` anchor resolved via `$app/paths` `resolve('/')`.
 */

import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolve } from '$app/paths';
import type { WhatsAppPairSnapshot } from '@deepseek-insight/chat-bridge/dsi-client.js';
import NextStepsCard from '$lib/components/pair/NextStepsCard.svelte';

type MountedComponent = ReturnType<typeof mount>;

let mounted: MountedComponent[] = [];

function makeSnapshot(overrides: Partial<WhatsAppPairSnapshot> = {}): WhatsAppPairSnapshot {
	return {
		bot: 'whatsapp-1',
		slot: 1,
		state: 'paired',
		version: null,
		qr: null,
		modules: null,
		expiresAt: null,
		updatedAt: '2026-12-13T08:00:00.000Z',
		number: '6591234567',
		allowCount: 0,
		privateMessage: 'mention',
		wakeupBot: '@',
		reason: null,
		...overrides
	};
}

function mountCard(overrides: Partial<WhatsAppPairSnapshot> = {}): HTMLElement {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(NextStepsCard, {
		target,
		props: { record: makeSnapshot(overrides) }
	});
	flushSync();
	mounted.push(instance);
	return target;
}

function codeChipTexts(root: HTMLElement): string[] {
	return Array.from(root.querySelectorAll('code'), (el) => el.textContent?.trim() ?? '');
}

beforeEach(() => {
	mounted = [];
	document.body.innerHTML = '';
});

afterEach(() => {
	for (const instance of mounted) {
		unmount(instance);
	}
	mounted = [];
	document.body.innerHTML = '';
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('NextStepsCard — paired chrome and headings', () => {
	it('renders pair-paired-card, pair-paired-badge (Paired), WhatsApp linked!, and Next steps', () => {
		const target = mountCard();
		const card = target.querySelector('[data-testid="pair-paired-card"]');
		const badge = target.querySelector('[data-testid="pair-paired-badge"]');
		const heading = target.querySelector('h2');
		const nextStepsHeading = target.querySelector('h3');

		expect(card).not.toBeNull();
		expect(card?.tagName).toBe('SECTION');
		expect(badge).not.toBeNull();
		expect(badge?.textContent?.trim()).toBe('Paired');
		expect(heading?.textContent?.trim()).toBe('WhatsApp linked!');
		expect(nextStepsHeading?.textContent?.trim()).toBe('Next steps');
	});
});

describe('NextStepsCard — record.number branch', () => {
	it('shows Bot <bot> is now connected to +<number>. when number is non-null', () => {
		const target = mountCard({ bot: 'whatsapp-1', number: '6591234567' });
		const text = target.textContent ?? '';

		expect(text).toContain('Bot whatsapp-1 is now connected to +6591234567.');
		expect(text).not.toContain('Bot whatsapp-1 is now connected to WhatsApp.');
	});

	it('shows Bot <bot> is now connected to WhatsApp. when number is null', () => {
		const target = mountCard({ bot: 'whatsapp-2', number: null });
		const text = target.textContent ?? '';

		expect(text).toContain('Bot whatsapp-2 is now connected to WhatsApp.');
		expect(text).not.toContain('is now connected to +');
	});

	it('falls back to WhatsApp connection copy when number is an empty string', () => {
		const target = mountCard({ bot: 'whatsapp-3', number: '' });
		const text = target.textContent ?? '';

		expect(text).toContain('Bot whatsapp-3 is now connected to WhatsApp.');
		expect(text).not.toContain('is now connected to +');
	});
});

describe('NextStepsCard — Step 1 status commands', () => {
	it('renders Step 1 copy with both /dsi-whatsapp and dsi-whatsapp code chips and Copy buttons', () => {
		const target = mountCard({ allowCount: 3, privateMessage: 'allow' });
		const text = target.textContent ?? '';

		expect(text).toContain('1. Check bot status anytime');
		expect(text).toContain(
			'Run this slash command in DSI chat or the CLI command in your terminal to confirm the bot is running.'
		);
		expect(codeChipTexts(target)).toEqual(['/dsi-whatsapp', 'dsi-whatsapp']);

		const buttons = Array.from(target.querySelectorAll('button'));
		expect(buttons).toHaveLength(2);
		for (const button of buttons) {
			expect(button.getAttribute('type')).toBe('button');
			expect(button.getAttribute('aria-label')).toBe('Copy');
			expect(button.textContent?.trim()).toBe('Copy');
		}
	});
});

describe('NextStepsCard — Step 2 allowCount branches', () => {
	it('defaults allowCount: null to 0 and renders empty allow-list guidance, /id, allowJids key, and restart command', () => {
		const target = mountCard({ allowCount: null, privateMessage: 'allow' });
		const text = target.textContent ?? '';
		const codes = codeChipTexts(target);

		expect(text).toContain('2. Authorize your WhatsApp number');
		expect(text).toContain(
			'Your allow-list is currently empty (pairing mode). Send /id to the bot on WhatsApp to see your number, add it to whatsapp.bots[].allowJids in ~/.dsi/settings.yaml, then restart the bot.'
		);
		expect(text).toContain('Restart after saving ~/.dsi/settings.yaml:');
		expect(text).not.toContain('2. Allow-list already configured');
		expect(text).not.toContain('authorized number(s)');
		expect(codes).toContain('/id');
		expect(codes).toContain('whatsapp.bots[].allowJids');
		expect(codes).toContain('/dsi-whatsapp --off && /dsi-whatsapp --on');
	});

	it('renders empty allow-list guidance and code chips when allowCount is 0', () => {
		const target = mountCard({ allowCount: 0, privateMessage: 'allow' });
		const text = target.textContent ?? '';

		expect(text).toContain('2. Authorize your WhatsApp number');
		expect(text).toContain('Your allow-list is currently empty (pairing mode).');
		expect(text).toContain('Restart after saving ~/.dsi/settings.yaml:');
		expect(codeChipTexts(target)).toEqual([
			'/dsi-whatsapp',
			'dsi-whatsapp',
			'/id',
			'whatsapp.bots[].allowJids',
			'/dsi-whatsapp --off && /dsi-whatsapp --on'
		]);
	});

	it('renders configured allow-list title and count for allowCount: 3 and omits /id and restart command', () => {
		const target = mountCard({ allowCount: 3, privateMessage: 'allow' });
		const text = target.textContent ?? '';
		const codes = codeChipTexts(target);

		expect(text).toContain('2. Allow-list already configured');
		expect(text).toContain(
			'3 authorized number(s) are already set in allowJids — you can chat right away.'
		);
		expect(text).not.toContain('2. Authorize your WhatsApp number');
		expect(text).not.toContain('Your allow-list is currently empty');
		expect(text).not.toContain('Restart after saving ~/.dsi/settings.yaml:');
		expect(codes).not.toContain('/id');
		expect(codes).not.toContain('whatsapp.bots[].allowJids');
		expect(codes).not.toContain('/dsi-whatsapp --off && /dsi-whatsapp --on');
		expect(codes).toEqual(['/dsi-whatsapp', 'dsi-whatsapp']);
	});

	it('renders configured allow-list count for allowCount: 1 boundary', () => {
		const target = mountCard({ allowCount: 1, privateMessage: 'allow' });
		const text = target.textContent ?? '';

		expect(text).toContain('2. Allow-list already configured');
		expect(text).toContain(
			'1 authorized number(s) are already set in allowJids — you can chat right away.'
		);
	});
});

describe('NextStepsCard — Step 3 privateMessage and wakeupBot branches', () => {
	it('defaults privateMessage: null to mention and wakeupBot: null to @ with @bot hello chip', () => {
		const target = mountCard({ allowCount: 2, privateMessage: null, wakeupBot: null });
		const text = target.textContent ?? '';
		const codes = codeChipTexts(target);

		expect(text).toContain('3. Private-chat wake rule');
		expect(text).toContain(
			'Safe shared-inbox mode (mention, default): normal personal 1:1 messages stay untouched. Start a message with @bot (for example, "@bot hello") or a contact mention chip to wake the bot.'
		);
		expect(text).not.toContain('Direct mode (allow)');
		expect(text).not.toContain('Disabled mode (disabled)');
		expect(codes).toEqual(['/dsi-whatsapp', 'dsi-whatsapp', '@bot hello']);
	});

	it('renders mention guidance with custom wakeupBot: "!" and !bot hello code chip', () => {
		const target = mountCard({ allowCount: 2, privateMessage: 'mention', wakeupBot: '!' });
		const text = target.textContent ?? '';
		const codes = codeChipTexts(target);

		expect(text).toContain('3. Private-chat wake rule');
		expect(text).toContain(
			'Safe shared-inbox mode (mention, default): normal personal 1:1 messages stay untouched. Start a message with !bot (for example, "!bot hello") or a contact mention chip to wake the bot.'
		);
		expect(codes).toContain('!bot hello');
		expect(codes).not.toContain('@bot hello');
	});

	it('uses default @ wake prefix when privateMessage is mention and wakeupBot is null', () => {
		const target = mountCard({ allowCount: 2, privateMessage: 'mention', wakeupBot: null });
		const text = target.textContent ?? '';

		expect(text).toContain('Start a message with @bot (for example, "@bot hello")');
		expect(codeChipTexts(target)).toContain('@bot hello');
	});

	it('renders direct mode (allow) text and omits wake-example code chip', () => {
		const target = mountCard({ allowCount: 2, privateMessage: 'allow', wakeupBot: '!' });
		const text = target.textContent ?? '';
		const codes = codeChipTexts(target);

		expect(text).toContain('3. Private-chat wake rule');
		expect(text).toContain(
			'Direct mode (allow): every 1:1 message from an authorized number reaches the bot without a wake word.'
		);
		expect(text).not.toContain('Safe shared-inbox mode');
		expect(text).not.toContain('Disabled mode (disabled)');
		expect(codes).toEqual(['/dsi-whatsapp', 'dsi-whatsapp']);
	});

	it('renders disabled mode text and omits wake-example code chip', () => {
		const target = mountCard({ allowCount: 2, privateMessage: 'disabled', wakeupBot: '@' });
		const text = target.textContent ?? '';
		const codes = codeChipTexts(target);

		expect(text).toContain('3. Private-chat wake rule');
		expect(text).toContain(
			'Disabled mode (disabled): private 1:1 chats are ignored; the bot only responds in allowed groups when mentioned.'
		);
		expect(text).not.toContain('Safe shared-inbox mode');
		expect(text).not.toContain('Direct mode (allow)');
		expect(codes).toEqual(['/dsi-whatsapp', 'dsi-whatsapp']);
	});
});

describe('NextStepsCard — back-to-workspace anchor', () => {
	it('renders Open DSI workspace anchor with href resolved from $app/paths resolve("/")', () => {
		const target = mountCard();
		const card = target.querySelector('[data-testid="pair-paired-card"]');
		const anchors = Array.from(card?.querySelectorAll('a') ?? []);

		expect(anchors).toHaveLength(1);
		expect(anchors[0]?.getAttribute('href')).toBe(resolve('/'));
		expect(anchors[0]?.getAttribute('href')).toBe('/');
		expect(anchors[0]?.textContent?.trim()).toBe('Open DSI workspace');
	});
});
