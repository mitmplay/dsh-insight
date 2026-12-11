import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { ENVELOPE_KEYS, readEnvelope } from '../src/envelope.ts';

/** A media box the way the wire carries it: a mimetype, a caption, and its own list of addressed contacts. */
const mediaBox = (kind: string, caption: string, mentionedJid: string[] = []) => ({ [kind]: { mimetype: kind === 'audioMessage' ? 'audio/mpeg' : kind === 'documentMessage' ? 'application/pdf' : 'video/mp4', caption, contextInfo: { mentionedJid } } });

describe('envelope — the reader takes the text from the text box and the list from every box (ADR-0114 D1)', () => {
	it('AC1 — a conversation text → the text, and no list', () => {
		expect(readEnvelope({ conversation: 'woi' })).toEqual({ text: 'woi', mentions: [] });
	});

	it('AC2 — an extendedTextMessage with its own list → its text and its list', () => {
		expect(readEnvelope({ extendedTextMessage: { text: 'hello', contextInfo: { mentionedJid: ['1@lid'] } } })).toEqual({ text: 'hello', mentions: ['1@lid'] });
	});

	it('AC3 — an image box: the caption is NOT the text; its own list is read', () => {
		const r = readEnvelope({ imageMessage: { mimetype: 'image/jpeg', caption: 'look', contextInfo: { mentionedJid: ['999@lid'] } } });
		expect(r.text).toBe(''); // BC-4: a caption is never returned as the text
		expect(r.mentions).toEqual(['999@lid']);
	});

	it('AC4 — a document box: the caption is not the text; its own list is read', () => {
		const r = readEnvelope(mediaBox('documentMessage', 'review', ['999@lid']));
		expect(r.text).toBe('');
		expect(r.mentions).toEqual(['999@lid']);
	});

	it('AC5 — an audio box: the caption is not the text; its own list is read', () => {
		const r = readEnvelope(mediaBox('audioMessage', 'listen', ['999@lid']));
		expect(r.text).toBe('');
		expect(r.mentions).toEqual(['999@lid']);
	});

	it('AC6 — a video box: the caption is not the text; its own list is read', () => {
		const r = readEnvelope(mediaBox('videoMessage', 'watch', ['999@lid']));
		expect(r.text).toBe('');
		expect(r.mentions).toEqual(['999@lid']);
	});

	it('AC7 — two boxes with lists in one message → one list, in the fixed order, a duplicate named once', () => {
		const r = readEnvelope({ ...mediaBox('videoMessage', '', ['1@lid']), ...mediaBox('imageMessage', 'look', ['999@lid', '1@lid']) });
		expect(r.mentions).toEqual(['999@lid', '1@lid']); // image is visited before video; '1@lid' is kept once, at its first occurrence
	});

	it('AC8 — ENVELOPE_KEYS is exactly the five keys, in the order text, image, document, audio, video', () => {
		expect(ENVELOPE_KEYS).toEqual(['extendedTextMessage', 'imageMessage', 'documentMessage', 'audioMessage', 'videoMessage']);
	});

	it('AC9 — never throws: a missing, a null, a non-object, a malformed list; non-string entries are skipped and a string among them is kept', () => {
		for (const bad of [undefined, null, 'woi', {}]) expect(readEnvelope(bad)).toEqual({ text: '', mentions: [] });
		expect(readEnvelope({ imageMessage: { contextInfo: null } })).toEqual({ text: '', mentions: [] });
		expect(readEnvelope({ imageMessage: { contextInfo: { mentionedJid: 'x' } } })).toEqual({ text: '', mentions: [] });
		expect(readEnvelope({ imageMessage: { contextInfo: { mentionedJid: [1, null, 'a@lid'] } } })).toEqual({ text: '', mentions: ['a@lid'] });
		expect(readEnvelope({ conversation: 5 })).toEqual({ text: '', mentions: [] }); // not a string → not the text
		expect(readEnvelope({ conversation: 'a', extendedTextMessage: { text: 'b' } })).toEqual({ text: 'a', mentions: [] }); // today's order: the conversation first
	});
});

describe('envelope.ts — the source gate (ADR-0113 D9, kept)', () => {
	const src = readFileSync(new URL('../src/envelope.ts', import.meta.url), 'utf8');

	it('AC10 — imports nothing: no node: module, no Baileys, no console, no index.ts', () => {
		expect(src).not.toMatch(/^\s*import\b/m);
		expect(src).not.toMatch(/node:/);
		expect(src).not.toMatch(/[Bb]aileys/);
		expect(src).not.toMatch(/\bconsole\b/);
		expect(src).not.toMatch(/from '\.\/index/);
	});
});
