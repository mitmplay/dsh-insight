import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { DEFAULT_WAKEUP, privateGate, splitWake, type PrivateMessageMode } from '../src/private-gate.ts';

const mode = (privateMessage: PrivateMessageMode | undefined, wakeupBot?: string) => ({ ...(privateMessage === undefined ? {} : { privateMessage }), ...(wakeupBot === undefined ? {} : { wakeupBot }) });

describe('splitWake — the wake test and the strip (ADR-0113 D3, D4)', () => {
	it('AC4 — @Widi woi with wake @ → wakes, and the body is woi', () => {
		expect(splitWake('@Widi woi', '@')).toEqual({ wakes: true, body: 'woi' });
	});

	it('AC5 — any name counts; a wake word not first, a lone wake character, an empty text or an empty wake never wake; nothing throws', () => {
		expect(splitWake('@Widi', '@')).toEqual({ wakes: true, body: '@Widi' }); // a lone wake word comes back as the body
		expect(splitWake('@Widi /status', '@')).toEqual({ wakes: true, body: '/status' });
		expect(splitWake('@', '@')).toEqual({ wakes: false, body: '@' });
		expect(splitWake('woi @Widi', '@')).toEqual({ wakes: false, body: 'woi @Widi' });
		expect(splitWake('', '@')).toEqual({ wakes: false, body: '' });
		expect(splitWake('@Widi woi', '')).toEqual({ wakes: false, body: '@Widi woi' }); // an empty wake never wakes
		expect(splitWake('', '')).toEqual({ wakes: false, body: '' });
	});

	it('AC5b — every name a sender may type counts: @Boss, @Sidekick, a number, a non-Latin word', () => {
		for (const name of ['@Boss woi', '@Sidekick woi', '@123 woi', '@Budi_Saja woi']) {
			expect(splitWake(name, '@'), name).toEqual({ wakes: true, body: 'woi' });
		}
	});

	it('a wake that is a regex metacharacter or punctuation is an ordinary character: ! and . (startsWith and slicing, no pattern)', () => {
		expect(splitWake('!Widi woi', '!')).toEqual({ wakes: true, body: 'woi' });
		expect(splitWake('woi !Widi', '!')).toEqual({ wakes: false, body: 'woi !Widi' });
		expect(splitWake('.Widi look', '.')).toEqual({ wakes: true, body: 'look' });
		expect(splitWake('a.b look', '.')).toEqual({ wakes: false, body: 'a.b look' }); // the wake is not looked for mid-text
	});

	it('a wake of two characters works whole: both must start the text', () => {
		expect(splitWake('!!Widi woi', '!!')).toEqual({ wakes: true, body: 'woi' });
		expect(splitWake('!Widi woi', '!!')).toEqual({ wakes: false, body: '!Widi woi' });
	});

	it('leading spaces are trimmed by the caller; what reaches the gate starts with the wake word or does not wake', () => {
		expect(splitWake('  @Widi woi', '@')).toEqual({ wakes: false, body: '  @Widi woi' });
		expect(splitWake('  @Widi woi'.trim(), '@')).toEqual({ wakes: true, body: 'woi' });
	});

	it('a text that is only the wake character, or the wake character and spaces, does not wake', () => {
		expect(splitWake('@', '@')).toEqual({ wakes: false, body: '@' });
		expect(splitWake('@   ', '@')).toEqual({ wakes: false, body: '@   ' });
	});

	it('a multi-line body: only the first word is the wake word; the rest is the body, trimmed at its ends only', () => {
		expect(splitWake('@Widi\nline one\nline two', '@')).toEqual({ wakes: true, body: 'line one\nline two' });
		expect(splitWake('@Widi first line\nsecond', '@')).toEqual({ wakes: true, body: 'first line\nsecond' });
	});
});

describe('privateGate — the three modes (ADR-0113 D1, D3, D5)', () => {
	it('AC6 — allow: always admit, with the text as written (a wake word is not stripped, a stranger text is not judged)', () => {
		for (const text of ['woi', '@Widi woi', '@', '']) {
			expect(privateGate(mode('allow', '@'), text), text).toEqual({ verdict: 'admit', text });
		}
	});

	it('AC7 — disabled: always disabled, whatever the text and the wake', () => {
		for (const text of ['woi', '@Widi woi', '/status', '']) {
			expect(privateGate(mode('disabled', '@'), text), text).toEqual({ verdict: 'disabled' });
		}
	});

	it('AC8 — mention: admitted with the stripped body, or no-wake', () => {
		expect(privateGate(mode('mention', '@'), '@Widi woi')).toEqual({ verdict: 'admit', text: 'woi' });
		expect(privateGate(mode('mention', '@'), 'woi')).toEqual({ verdict: 'no-wake' });
		expect(privateGate(mode('mention', '@'), 'woi @Widi')).toEqual({ verdict: 'no-wake' });
		expect(privateGate(mode('mention', '@'), '@')).toEqual({ verdict: 'no-wake' });
		expect(privateGate(mode('mention', '@'), '')).toEqual({ verdict: 'no-wake' }); // a photo with no caption (D7)
		expect(privateGate(mode('mention', '@'), '@Widi')).toEqual({ verdict: 'admit', text: '@Widi' }); // a lone wake word goes as written (D4)
	});

	it('mention reads the wake character the settings carry — a multi-character one, and a regex metacharacter', () => {
		expect(privateGate(mode('mention', '!'), '!Widi woi')).toEqual({ verdict: 'admit', text: 'woi' });
		expect(privateGate(mode('mention', '!'), '@Widi woi')).toEqual({ verdict: 'no-wake' });
		expect(privateGate(mode('mention', '.'), '.Widi look')).toEqual({ verdict: 'admit', text: 'look' });
	});

	it('the defaults live here too (BC-4): no mode → allow; mention with no wake → the default wake @; a blank wake → @', () => {
		expect(privateGate(mode(undefined), 'woi')).toEqual({ verdict: 'admit', text: 'woi' });
		expect(privateGate({}, '@Widi woi')).toEqual({ verdict: 'admit', text: '@Widi woi' });
		expect(privateGate(mode('mention'), '@Widi woi')).toEqual({ verdict: 'admit', text: 'woi' });
		expect(privateGate(mode('mention', '   '), '@Widi woi')).toEqual({ verdict: 'admit', text: 'woi' });
		expect(DEFAULT_WAKEUP).toBe('@');
	});
});

describe('private-gate.ts — the source gate (ADR-0113 D9, AC21)', () => {
	const src = readFileSync(new URL('../src/private-gate.ts', import.meta.url), 'utf8');

	it('imports nothing — no node: module, no Baileys, no index.ts — and never logs', () => {
		expect(src).not.toMatch(/^\s*import\b/m); // zero imports: the rule is one self-contained module
		expect(src).not.toMatch(/\bconsole\b/);
		expect(src).not.toMatch(/[Bb]aileys/);
	});
});
