import { describe, expect, it } from 'vitest';

import { digitsOf, guardDecision, sameNumberSibling, siblingIndices } from '../src/number-guard.ts';

const LINE = 'not pairing: bot whatsapp is already paired to 6281234 — one number is one bot (ADR-0105 D7)';

describe('number-guard — pure: one number is one live bot, between the bots of one floor (ADR-0105 D7)', () => {
	it('digitsOf: the digits before the device colon and the at-sign; anything without digits → empty', () => {
		expect(digitsOf('6281234:13@s.whatsapp.net')).toBe('6281234');
		expect(digitsOf('6281234@s.whatsapp.net')).toBe('6281234');
		expect(digitsOf('123456@g.us')).toBe('123456');
		expect(digitsOf('abc@lid')).toBe('');
		expect(digitsOf('')).toBe('');
		expect(digitsOf(null)).toBe('');
		expect(digitsOf(undefined)).toBe('');
	});

	it('sameNumberSibling: finds the sibling with equal digits; ignores null numbers and other numbers; null when alone', () => {
		const siblings = [
			{ bot: 'whatsapp', number: '6281111' },
			{ bot: 'ops', number: null },
			{ bot: 'sales', number: '6281234' }
		];
		expect(sameNumberSibling('6281234:2@s.whatsapp.net', siblings)).toEqual({ bot: 'sales', number: '6281234' });
		expect(sameNumberSibling('6281234:99@s.whatsapp.net', [{ bot: 'whatsapp', number: '6281234:1@s.whatsapp.net' }])).toEqual({ bot: 'whatsapp', number: '6281234:1@s.whatsapp.net' });
		expect(sameNumberSibling('6289999', siblings)).toBeNull(); // other numbers do not match
		expect(sameNumberSibling('6281111', [{ bot: 'ops', number: null }])).toBeNull(); // a null sibling number never matches
		expect(sameNumberSibling('6281111', [])).toBeNull(); // alone
		expect(sameNumberSibling(null, siblings)).toBeNull(); // I have no number yet
	});

	it('guardDecision — inside the pair window: refuse and move the fresh credentials aside; the line names the sibling', () => {
		const d = guardDecision('6281234:9@s.whatsapp.net', [{ bot: 'whatsapp', number: '6281234' }], { first: true, inPairWindow: true });
		expect(d).toEqual({ kind: 'refuse', hit: { bot: 'whatsapp', number: '6281234' }, moveAside: true, line: LINE });
	});

	it('guardDecision — outside the window: the first open of a later start refuses with the credentials untouched', () => {
		const siblings = [{ bot: 'whatsapp', number: '6281234' }];
		const d = guardDecision('6281234:9@s.whatsapp.net', siblings, { first: true, inPairWindow: false });
		expect(d.kind).toBe('refuse');
		expect(d.kind === 'refuse' && d.moveAside).toBe(false);
		expect(d.kind === 'refuse' && d.line).toBe(LINE);
	});

	it('guardDecision — a reconnect (not the first open, no window) is never killed; a different number is ok and becomes the status number', () => {
		const siblings = [{ bot: 'whatsapp', number: '6281234' }];
		expect(guardDecision('6281234:9@s.whatsapp.net', siblings, { first: false, inPairWindow: false })).toEqual({ kind: 'ok', number: '6281234' });
		expect(guardDecision('6285555:1@s.whatsapp.net', siblings, { first: true, inPairWindow: true })).toEqual({ kind: 'ok', number: '6285555' });
		expect(guardDecision(undefined, [], { first: true, inPairWindow: true })).toEqual({ kind: 'ok', number: null });
	});

	it('siblingIndices: the other indices of the row, in order', () => {
		expect(siblingIndices(0, 7)).toEqual([1, 2, 3, 4, 5, 6]);
		expect(siblingIndices(3, 7)).toEqual([0, 1, 2, 4, 5, 6]);
		expect(siblingIndices(6, 7)).toEqual([0, 1, 2, 3, 4, 5]);
	});
});
