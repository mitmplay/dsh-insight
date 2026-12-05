import { describe, expect, it } from 'vitest';

import {
	assertBotIndex,
	assertSlot,
	BOT_SLOTS_PER_FLOOR,
	peekSlotFromStamp,
	slotFromStamp,
	statusUrl,
	telegramPortForSlot,
	whatsappPortForSlot,
	whatsappStatusUrl
} from '../src/slot.ts';

describe('slotFromStamp — DSI_UI is the only resolution (ADR-0091 D3)', () => {
	it('5175 → slot 1 dev, upstream verbatim', () => {
		expect(slotFromStamp('http://127.0.0.1:5175')).toEqual({ slot: 1, mode: 'dev', upstream: 'http://127.0.0.1:5175' });
	});

	it('5274 → slot 2 build', () => {
		expect(slotFromStamp('http://127.0.0.1:5274')).toEqual({ slot: 2, mode: 'build', upstream: 'http://127.0.0.1:5274' });
	});

	it('the last digit names the mode — 5x75 dev, 5x74 build — for every slot 1–9', () => {
		for (let k = 1; k <= 9; k++) {
			expect(slotFromStamp(`http://127.0.0.1:5${k}75`)).toMatchObject({ slot: k, mode: 'dev' });
			expect(slotFromStamp(`http://127.0.0.1:5${k}74`)).toMatchObject({ slot: k, mode: 'build' });
		}
	});

	it('unset / empty → throws naming DSI_UI', () => {
		expect(() => slotFromStamp(undefined)).toThrow(/DSI_UI/);
		expect(() => slotFromStamp('')).toThrow(/DSI_UI/);
	});

	it('not x74/x75, slot 0, non-5xxx, other host → throws naming DSI_UI', () => {
		for (const bad of [
			'http://127.0.0.1:5173',
			'http://127.0.0.1:5075',
			'http://127.0.0.1:5176',
			'http://127.0.0.1:3180',
			'http://localhost:5175',
			'http://127.0.0.1:5180',
			'5175'
		]) {
			expect(() => slotFromStamp(bad), bad).toThrow(/DSI_UI/);
		}
	});

	it('peekSlotFromStamp reports null instead of throwing', () => {
		expect(peekSlotFromStamp('http://127.0.0.1:5175')?.slot).toBe(1);
		expect(peekSlotFromStamp('http://127.0.0.1:5180')).toBeNull();
		expect(peekSlotFromStamp(undefined)).toBeNull();
	});
});

describe('telegramPortForSlot / statusUrl — floor k owns 4k90 (ADR-0091 D1)', () => {
	it('4190 … 4990', () => {
		expect(telegramPortForSlot(1)).toBe(4190);
		expect(telegramPortForSlot(2)).toBe(4290);
		expect(telegramPortForSlot(9)).toBe(4990);
		expect(statusUrl(1)).toBe('http://127.0.0.1:4190/');
		expect(statusUrl(9)).toBe('http://127.0.0.1:4990/');
	});

	it('slot 0 and 10 are rejected, not special-cased (D7)', () => {
		for (const bad of [0, 10, -1, 1.5, Number.NaN]) {
			expect(() => telegramPortForSlot(bad), String(bad)).toThrow(/1–9/);
			expect(() => assertSlot(bad), String(bad)).toThrow(/1–9/);
		}
	});
});

describe('whatsappPortForSlot / whatsappStatusUrl — floor k owns 4k91 (ADR-0098 D8)', () => {
	it('4191 … 4991, one above the Telegram port', () => {
		expect(whatsappPortForSlot(1)).toBe(4191);
		expect(whatsappPortForSlot(9)).toBe(4991);
		for (let k = 1; k <= 9; k++) expect(whatsappPortForSlot(k)).toBe(telegramPortForSlot(k) + 1);
	});

	it('whatsappStatusUrl is http://127.0.0.1:4k91/; slot 0 and 10 are rejected like Telegram', () => {
		expect(whatsappStatusUrl(1)).toBe('http://127.0.0.1:4191/');
		expect(whatsappStatusUrl(9)).toBe('http://127.0.0.1:4991/');
		for (const bad of [0, 10, Number.NaN]) expect(() => whatsappPortForSlot(bad), String(bad)).toThrow(/1–9/);
	});
});

describe('telegramPortForSlot(k, i) — the 4k90 band skips the +1 (ADR-0100 D2)', () => {
	it('i = 0 → 4k90 (the single-bot port, unchanged); i ≥ 1 → 4k92 … 4k97', () => {
		expect(telegramPortForSlot(1, 0)).toBe(4190);
		expect(telegramPortForSlot(1, 1)).toBe(4192);
		expect(telegramPortForSlot(1, 6)).toBe(4197);
		expect(telegramPortForSlot(9, 6)).toBe(4997);
		expect(BOT_SLOTS_PER_FLOOR).toBe(7);
		expect(statusUrl(1, 1)).toBe('http://127.0.0.1:4192/');
		// the band, whole: 4k90, then 4k92 … 4k97
		expect(Array.from({ length: BOT_SLOTS_PER_FLOOR }, (_, i) => telegramPortForSlot(1, i))).toEqual([4190, 4192, 4193, 4194, 4195, 4196, 4197]);
	});

	it('the eighth bot on a floor dies loud — "the floor is full"; so does a negative or fractional index', () => {
		expect(() => telegramPortForSlot(1, 7)).toThrow(/bot index must be 0–6 \(got 7\) — the floor is full \(ADR-0100 D2\)/);
		expect(() => telegramPortForSlot(1, -1)).toThrow(/full/);
		expect(() => assertBotIndex(1.5)).toThrow(/full/);
		expect(() => assertBotIndex(Number.NaN)).toThrow(/full/);
		expect(assertBotIndex(0)).toBe(0);
		expect(assertBotIndex(6)).toBe(6);
	});

	it('WhatsApp keeps 4k91: no port of the Telegram band is ever WhatsApp’s', () => {
		expect(whatsappPortForSlot(1)).toBe(4191);
		expect(telegramPortForSlot(1, 0)).not.toBe(4191);
		expect(telegramPortForSlot(1, 1)).not.toBe(4191);
		for (let k = 1; k <= 9; k++) {
			for (let i = 0; i < BOT_SLOTS_PER_FLOOR; i++) expect(telegramPortForSlot(k, i), `${k}:${i}`).not.toBe(whatsappPortForSlot(k));
		}
	});
});
