import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { cridLine, cridTag, withCridLine } from '../src/crid.ts';

const line = (id: string | null | undefined, botName: string | undefined, group: boolean) => cridLine({ id, botName, group });

describe('crid — the line a bot prompt begins with (ADR-0115 D1–D4)', () => {
	it('AC1 — a group message: [crid:<id>] via WhatsApp · <bot> · group', () => {
		expect(line('3EB0TEST', 'whatsapp-2', true)).toBe('[crid:3EB0TEST] via WhatsApp · whatsapp-2 · group');
	});

	it('AC2 — a private message: the same, saying private', () => {
		expect(line('3EB0TEST', 'whatsapp-1', false)).toBe('[crid:3EB0TEST] via WhatsApp · whatsapp-1 · private');
	});

	it('AC3 — no bot name → no line (a bot that does not know its name does not sign, D4)', () => {
		expect(line('3EB0TEST', undefined, true)).toBe('');
		expect(line('3EB0TEST', '', true)).toBe('');
		expect(line('3EB0TEST', '   ', false)).toBe('');
	});

	it('AC4 — no id on the key → no line', () => {
		expect(line(undefined, 'whatsapp-2', true)).toBe('');
		expect(line('', 'whatsapp-2', false)).toBe('');
		expect(cridTag(undefined)).toBe('');
		expect(line(null, 'whatsapp-2', true)).toBe(''); // the key's id is typed `string | null | undefined` by Baileys
		expect(cridTag(null)).toBe('');
	});

	it('AC5 — the id is cleaned to letters and digits, case kept, nothing generated', () => {
		expect(cridTag('3EB0-TEST_1a')).toBe('[crid:3EB0TEST1a]');
		expect(cridTag(' 3EB0TEST\n')).toBe('[crid:3EB0TEST]');
		expect(line('3EB0-TEST', ' whatsapp-2 ', true)).toBe('[crid:3EB0TEST] via WhatsApp · whatsapp-2 · group'); // the name is trimmed
	});

	it('AC6 — an id with nothing usable → no line, never a bare tag', () => {
		expect(cridTag('---')).toBe('');
		expect(cridTag('  ')).toBe('');
		expect(cridTag('..//..')).toBe('');
		expect(line('---', 'whatsapp-2', true)).toBe('');
	});

	it('AC7 — the line, ONE blank line, then the text exactly as it was; with no line the text untouched', () => {
		const l = line('3EB0TEST', 'whatsapp-2', true);
		expect(withCridLine('what are you', l)).toBe('[crid:3EB0TEST] via WhatsApp · whatsapp-2 · group\n\nwhat are you');
		expect(withCridLine('what are you', '')).toBe('what are you');
		expect(withCridLine('@999 woi\nline two', l).endsWith('@999 woi\nline two')).toBe(true); // the text is not touched
	});

	it('AC8 — an empty text: the line and the blank line, nothing else', () => {
		expect(withCridLine('', '[crid:3EB0TEST] via WhatsApp · whatsapp-2 · private')).toBe('[crid:3EB0TEST] via WhatsApp · whatsapp-2 · private\n\n');
	});
});

describe('crid.ts — the source gate (BC-11)', () => {
	const src = readFileSync(new URL('../src/crid.ts', import.meta.url), 'utf8');

	it('AC9 — imports nothing: no node: module, no Baileys, no console, no index.ts; never an @ or a # in the tag', () => {
		expect(src).not.toMatch(/^\s*import\b/m);
		expect(src).not.toMatch(/[Bb]aileys/);
		expect(src).not.toMatch(/\bconsole\b/);
		expect(cridTag('3EB0TEST')).not.toMatch(/[@#]/);
	});
});
