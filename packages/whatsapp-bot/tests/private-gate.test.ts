import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { DEFAULT_PRIVATE_MODE, DEFAULT_WAKEUP, privateGate, splitWake, type PrivateMessageMode } from '../src/private-gate.ts';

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

	it('the defaults live here too (ADR-0117 D6): no mode → mention; mention with no wake → the default wake @; a blank wake → @', () => {
		expect(DEFAULT_PRIVATE_MODE).toBe('mention');
		expect(privateGate(mode(undefined), 'woi')).toEqual({ verdict: 'no-wake' });
		expect(privateGate({}, '@Widi woi')).toEqual({ verdict: 'admit', text: 'woi' });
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
// ─── ADR-0114 The Chip Is an Address — a chip of this bot in the first word is an address in allow and mention alike (1.2-T) ──
describe('private-gate — the chip rule (ADR-0114 D2–D5): both halves, the first word removed by position', () => {
	it('AC11 — allow, addressed, @999 /new --coder → admit with /new --coder', () => {
		expect(privateGate(mode('allow'), '@999 /new --coder', true)).toEqual({ verdict: 'admit', text: '/new --coder' });
	});

	it('AC12 — allow, addressed, @999 alone → admit with the text as written (nothing follows the chip)', () => {
		expect(privateGate(mode('allow'), '@999', true)).toEqual({ verdict: 'admit', text: '@999' });
	});

	it('AC13 — allow, NOT addressed, the same text → admit as written (today)', () => {
		expect(privateGate(mode('allow'), '@999 /new --coder')).toEqual({ verdict: 'admit', text: '@999 /new --coder' });
		expect(privateGate(mode('allow'), '@999 /new --coder', false)).toEqual({ verdict: 'admit', text: '@999 /new --coder' });
	});

	it('AC14 — allow, addressed, but the chip is not first → admit as written', () => {
		expect(privateGate(mode('allow'), 'ask @999 tomorrow', true)).toEqual({ verdict: 'admit', text: 'ask @999 tomorrow' });
	});

	it('AC15 — allow, addressed, a text that does not start with @ → as written', () => {
		expect(privateGate(mode('allow'), 'woi', true)).toEqual({ verdict: 'admit', text: 'woi' });
		expect(privateGate(mode('allow'), '@ woi', true)).toEqual({ verdict: 'admit', text: '@ woi' }); // a lone at sign is not a chip
	});

	it('AC16 — mention, addressed, wakeupBot !: @999 woi → admit with woi (the chip is an address whatever the wake character, D5)', () => {
		expect(privateGate(mode('mention', '!'), '@999 woi', true)).toEqual({ verdict: 'admit', text: 'woi' });
	});

	it('AC17 — mention, addressed, woi with no chip first → no-wake (the typed wake rule, unchanged)', () => {
		expect(privateGate(mode('mention'), 'woi', true)).toEqual({ verdict: 'no-wake' });
		expect(privateGate(mode('mention', '!'), '@999 woi')).toEqual({ verdict: 'no-wake' }); // not addressed: the chip rule does not apply
	});

	it('AC18 — disabled, addressed → disabled: the list changes nothing', () => {
		expect(privateGate(mode('disabled'), '@999 /new --coder', true)).toEqual({ verdict: 'disabled' });
	});

	it('AC19 — the chip test on a trimmed input with a multi-line body: only the first word goes', () => {
		expect(privateGate(mode('allow'), '  @999 woi', true)).toEqual({ verdict: 'admit', text: '  @999 woi' }); // leading spaces: the router trims before the gate
		expect(privateGate(mode('allow'), '@999\nline one\nline two', true)).toEqual({ verdict: 'admit', text: 'line one\nline two' });
		expect(privateGate(mode('mention'), '@999\t/status', true)).toEqual({ verdict: 'admit', text: '/status' });
	});
});

describe('private-gate.ts — the source gate of the chip rule (ADR-0114 D4)', () => {
	const src = readFileSync(new URL('../src/private-gate.ts', import.meta.url), 'utf8');

	it('AC20 — splitWake(text, \'@\') is the only strip: the source never searches the text with a replace call', () => {
		expect(src).toContain("splitWake(text, '@')");
		expect(src).not.toMatch(/\.replace\s*\(/);
		expect(src).not.toMatch(/import\b/); // still pure (ADR-0113 D9, kept)
	});
});
// ─── ADR-0114 amendment — several chips are one address line (A1-T) ──
describe('private-gate — the whole run of leading chips is the address line (ADR-0114 D4, amendment 2026-12-11)', () => {
	it('AC37 — allow, addressed, @999 @888 /new --coder → admit with /new --coder (every leading chip goes)', () => {
		expect(privateGate(mode('allow'), '@999 @888 /new --coder', true)).toEqual({ verdict: 'admit', text: '/new --coder' });
	});

	it('AC38 — allow, addressed, a message that is only chips → admit as written', () => {
		expect(privateGate(mode('allow'), '@999 @888', true)).toEqual({ verdict: 'admit', text: '@999 @888' });
		expect(privateGate(mode('allow'), '@999 @888 @777', true)).toEqual({ verdict: 'admit', text: '@999 @888 @777' });
	});

	it('AC39 — allow, addressed, a chip that is not at the front → as written', () => {
		expect(privateGate(mode('allow'), 'ask @999 @888 tomorrow', true)).toEqual({ verdict: 'admit', text: 'ask @999 @888 tomorrow' });
	});

	it('AC40 — mention, typed double prefix (no list needed): @Widi @Boss woi → woi; @Widi @Boss /status → /status', () => {
		expect(privateGate(mode('mention'), '@Widi @Boss woi')).toEqual({ verdict: 'admit', text: 'woi' });
		expect(privateGate(mode('mention'), '@Widi @Boss /status')).toEqual({ verdict: 'admit', text: '/status' });
		expect(privateGate(mode('mention', '!'), '!Widi !!Boss woi')).toEqual({ verdict: 'admit', text: 'woi' }); // a non-wake leading word stops the run
	});

	it('AC41 — three chips, then a multi-line body: only the address line goes', () => {
		expect(privateGate(mode('mention'), '@a @b @c\nline one\nline two')).toEqual({ verdict: 'admit', text: 'line one\nline two' });
		expect(privateGate(mode('allow'), '@999  @888   woi', true)).toEqual({ verdict: 'admit', text: 'woi' });
	});

	it('AC42 — splitWake itself: the run, a run alone, one word alone', () => {
		expect(splitWake('@A @B woi', '@')).toEqual({ wakes: true, body: 'woi' });
		expect(splitWake('@A @B', '@')).toEqual({ wakes: true, body: '@A @B' });
		expect(splitWake('@A', '@')).toEqual({ wakes: true, body: '@A' });
		expect(splitWake('@', '@')).toEqual({ wakes: false, body: '@' });
		expect(splitWake('woi @A', '@')).toEqual({ wakes: false, body: 'woi @A' });
	});

	it('AC43 — one chip, or none: unchanged', () => {
		expect(privateGate(mode('allow'), '@999 woi', true)).toEqual({ verdict: 'admit', text: 'woi' });
		expect(privateGate(mode('allow'), '@999 woi')).toEqual({ verdict: 'admit', text: '@999 woi' });
		expect(privateGate(mode('mention'), 'woi')).toEqual({ verdict: 'no-wake' });
		expect(privateGate(mode('disabled'), '@999 @888 woi', true)).toEqual({ verdict: 'disabled' });
	});
});
