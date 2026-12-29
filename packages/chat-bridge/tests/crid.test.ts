import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { cridLine, cridTag, telegramCridId, withCridLine } from '../src/crid.ts';
import { cridTagFor } from '../src/crid.ts';
import { cleanCrid as cleanCridFromMap } from '../src/chat-map.ts';
import { cleanCrid } from '../src/crid.ts';

/** The WhatsApp rows (AC1–AC8) kept verbatim from whatsapp-bot/tests/crid.test.ts: the old `group: boolean` fact maps onto the base's `channel` + `scope` (ADR-0154 D2). */
const line = (id: string | null | undefined, botName: string | undefined, group: boolean) =>
	cridLine({ id, channel: 'WhatsApp', botName, scope: group ? 'group' : 'private' });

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

	it('AC10 — a Telegram group message: [crid:<chatId>/<messageId>] via Telegram · <bot> · group, the `-` and the `/` kept (ADR-0154 D3)', () => {
		expect(cridLine({ id: telegramCridId(-100, 4123), channel: 'Telegram', botName: 'tg-1', scope: 'group' })).toBe('[crid:-100/4123] via Telegram · tg-1 · group');
	});

	it('AC11 — a Telegram private message: the same, saying private', () => {
		expect(cridLine({ id: telegramCridId(7, 4123), channel: 'Telegram', botName: 'tg-1', scope: 'private' })).toBe('[crid:7/4123] via Telegram · tg-1 · private');
	});

	it('AC12 — the Telegram id is the two numbers on the update, joined by a `/`: nothing generated, nothing hashed', () => {
		expect(telegramCridId(-100, 4123)).toBe('-100/4123');
		expect(telegramCridId(7, 4123)).toBe('7/4123');
	});

	it('AC13 — an update without a message id → no id, and so no line', () => {
		expect(telegramCridId(7, undefined)).toBeUndefined();
		expect(cridLine({ id: telegramCridId(7, undefined), channel: 'Telegram', botName: 'tg-1', scope: 'private' })).toBe('');
	});

	it('AC35 — cridTagFor, the tag for the door: a Telegram id verbatim (the live gate\'s id of 2026-12-29), a WhatsApp id cleaned, a non-id → no tag', () => {
		expect(cridTagFor({ id: '-1003817121854/15859', channel: 'Telegram' })).toBe('[crid:-1003817121854/15859]');
		expect(cridTagFor({ id: '3EB0ABC==', channel: 'WhatsApp' })).toBe('[crid:3EB0ABC]');
		expect(cridTagFor({ id: 'bad id', channel: 'Telegram' })).toBe('');
		expect(cridTagFor({ id: telegramCridId(7, undefined), channel: 'Telegram' })).toBe('');
	});
});

describe('cleanCrid — ONE cleaner, re-exported by the chat map (ADR-0154 D1)', () => {
	it('AC14 — cleanCrid from chat-map.ts IS the function from crid.ts, and still returns null for undefined/empty', () => {
		expect(cleanCridFromMap).toBe(cleanCrid);
		expect(cleanCridFromMap(undefined)).toBeNull();
		expect(cleanCridFromMap('')).toBeNull();
		expect(cleanCridFromMap('3EB0-TEST')).toBe('3EB0TEST');
	});
});

describe('crid.ts — the source gate (BC-11, ADR-0154 D1)', () => {
	const src = readFileSync(new URL('../src/crid.ts', import.meta.url), 'utf8');

	it('AC9 — imports nothing: no node: module, no chat-map.ts, no console; never an @ or a # in the tag', () => {
		expect(src).not.toMatch(/^\s*import\b/m);
		expect(src).not.toMatch(/chat-map/);
		expect(src).not.toMatch(/\bconsole\b/);
		expect(src).not.toMatch(/^\s*export\s+.*\sfrom\b/m); // a re-export would be an import too
		expect(cridTag('3EB0TEST')).not.toMatch(/[@#]/);
		expect(cridTag('-100/4123')).toBe('[crid:1004123]'); // the cleaner drops `-` and `/` — which is why a Telegram id never goes through cridTag's input raw (D3)
	});
});
