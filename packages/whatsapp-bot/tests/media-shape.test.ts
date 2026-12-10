import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { downloadMediaMessage } from 'baileys';

/**
 * The real-Baileys pin (ADR-0110 D9): the bug and the fix, by EXACT error, offline.
 * Every URL here is http://127.0.0.1:9/x — NOT a WhatsApp media host — so Baileys refuses before any socket.
 */
const off = { mimetype: 'image/jpeg', url: 'http://127.0.0.1:9/x', mediaKey: Buffer.alloc(32) };
const KEY = { remoteJid: 'x@s.whatsapp.net', id: '1' };

/** Baileys' Boom: the message and the HTTP status it carries. */
async function rejection(run: () => Promise<unknown>): Promise<{ message: string; status: unknown }> {
	let caught: unknown;
	try {
		await run();
	} catch (err) {
		caught = err;
	}
	expect(caught).toBeDefined();
	const e = caught as { message?: string; output?: { statusCode?: unknown }; isBoom?: boolean };
	return { message: e.message ?? '', status: e.output?.statusCode };
}

describe('the real downloadMediaMessage on both shapes (ADR-0110 D1, D9)', () => {
	it('(1) the CONTENT shape — what the door handed before — is rejected with exactly `No message present`, 400', async () => {
		const r = await rejection(() => downloadMediaMessage({ imageMessage: off } as never, 'buffer', {}));
		expect(r.message).toBe('No message present');
		expect(r.status).toBe(400);
	});

	it('(2) the WHOLE-MESSAGE shape — key + message — gets past that check and is rejected with exactly `Media URL is not on a WhatsApp media host`, 400', async () => {
		const r = await rejection(() => downloadMediaMessage({ key: KEY, message: { imageMessage: off } }, 'buffer', {}));
		expect(r.message).toBe('Media URL is not on a WhatsApp media host');
		expect(r.status).toBe(400);
	});

	it('(3) a view-once wrapper in its proto shape (`message`, NOT `content`) gives the same `Media URL …` message', async () => {
		const r = await rejection(() => downloadMediaMessage({ key: KEY, message: { viewOnceMessageV2: { message: { imageMessage: off } } } }, 'buffer', {}));
		expect(r.message).toBe('Media URL is not on a WhatsApp media host');
		expect(r.status).toBe(400);
	});
});

describe('the belt — the door hands the downloader the whole message', () => {
	const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf-8');

	it('main injects downloadMediaMessage(full, …) — and never downloadMediaMessage(message, …)', () => {
		expect(src).toMatch(/downloadMediaMessage\(\s*full\b/);
		expect(src).not.toMatch(/downloadMediaMessage\(\s*message\b/);
	});

	it('this file never names a WhatsApp media host', () => {
		const self = readFileSync(new URL(import.meta.url), 'utf-8');
		expect(self.includes(['mmg', 'whatsapp', 'net'].join('.'))).toBe(false);
	});
});
