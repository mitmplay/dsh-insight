import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { contextInfoFor, createWhatsAppOut } from '../src/whatsapp-out.ts';

const JID = '1@s.whatsapp.net';

function fakeSock(behaviour?: (text: string) => Promise<unknown>) {
	const sendMessage = vi.fn(async (_jid: string, content: { text: string }) => (behaviour ? behaviour(content.text) : {}));
	return { sendMessage, sock: { sendMessage } };
}

describe('whatsapp-out — the one send seam (W3 3.2-T)', () => {
	it('one sendMessage per chunk, carrying text and nothing else (no formatting field — R2)', async () => {
		const { sock, sendMessage } = fakeSock();
		const out = createWhatsAppOut(sock, JID);
		await out.send({ text: '*bold* a\\*b' });
		await out.send({ text: 'second' });
		expect(sendMessage).toHaveBeenCalledTimes(2);
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual([JID, JID]);
		expect(sendMessage.mock.calls[0]?.[1]).toEqual({ text: '*bold* a\\*b' });
	});

	it('without a quote there is no contextInfo key at all', async () => {
		const { sock, sendMessage } = fakeSock();
		await createWhatsAppOut(sock, JID).send({ text: 'x' });
		expect(Object.keys(sendMessage.mock.calls[0]?.[1] as object)).toEqual(['text']);
	});

	it('a quote → contextInfo.stanzaId / participant / quotedMessage, first chunk quoted to the operator message', async () => {
		const { sock, sendMessage } = fakeSock();
		const quote = { key: { remoteJid: JID, fromMe: false, id: 'm-42', participant: '9@g.us' }, message: { conversation: 'hi' } };
		await createWhatsAppOut(sock, JID).send({ text: 'reply' }, { quote });
		expect(sendMessage.mock.calls[0]?.[1]).toEqual({
			text: 'reply',
			contextInfo: { stanzaId: 'm-42', participant: '9@g.us', quotedMessage: { conversation: 'hi' } }
		});
	});

	it('a quote without participant uses the sender JID; without message content an empty quotedMessage', () => {
		expect(contextInfoFor({ key: { remoteJid: JID, fromMe: false, id: 'm-1' } })).toEqual({ stanzaId: 'm-1', participant: JID, quotedMessage: {} });
		expect(contextInfoFor(undefined)).toBeUndefined();
		expect(contextInfoFor({ key: { remoteJid: JID, fromMe: false } })).toBeUndefined(); // no id → nothing to quote
	});

	it('a send reject → exactly two sends (the chunk, then its plain form: markers and escapes gone) and ONE warn', async () => {
		const log = vi.fn();
		let n = 0;
		const { sock, sendMessage } = fakeSock(async (text) => {
			if (++n === 1) throw new Error('resource limit'); // the formatted send is rejected
			return { key: { id: 'sent' } };
		});
		await createWhatsAppOut(sock, JID, log).send({ text: '*Title*\n\n*bold* a\\*b node\\_modules' });
		expect(sendMessage).toHaveBeenCalledTimes(2);
		expect(sendMessage.mock.calls[1]?.[1]).toEqual({ text: 'Title\n\nbold a*b node_modules' });
		expect(log).toHaveBeenCalledTimes(1);
		expect(log.mock.calls[0]?.[0]).toBe('[whatsapp-bot] markers rejected, sent plain (resource limit)');
	});

	it('the plain fallback keeps the quote', async () => {
		let n = 0;
		const { sock, sendMessage } = fakeSock(async () => {
			if (++n === 1) throw Object.assign(new Error('x'), { data: 400 });
			return {};
		});
		const quote = { key: { remoteJid: JID, fromMe: false, id: 'm-7' } };
		await createWhatsAppOut(sock, JID, () => {}).send({ text: '*x*' }, { quote });
		expect(sendMessage.mock.calls[1]?.[1]).toEqual({ text: 'x', contextInfo: { stanzaId: 'm-7', participant: JID, quotedMessage: {} } });
	});

	it('a plain send that ALSO rejects propagates — the fallback is exactly once', async () => {
		const { sock, sendMessage } = fakeSock(async () => { throw new Error('connection closed'); });
		await expect(createWhatsAppOut(sock, JID, () => {}).send({ text: '*x*' })).rejects.toThrow('connection closed');
		expect(sendMessage).toHaveBeenCalledTimes(2);
	});

	it('a plain-text chunk is not resent on reject (nothing to strip) — it propagates like any other double failure', async () => {
		const { sock } = fakeSock(async () => { throw new Error('no'); });
		await expect(createWhatsAppOut(sock, JID, () => {}).send({ text: 'plain words' })).rejects.toThrow('no');
	});

	it('sendPlain sends exactly the given text, once, no fallback', async () => {
		const { sock, sendMessage } = fakeSock(async () => { throw new Error('boom'); });
		await expect(createWhatsAppOut(sock, JID).sendPlain('chat id: 1')).rejects.toThrow('boom');
		expect(sendMessage).toHaveBeenCalledTimes(1);
		expect(sendMessage.mock.calls[0]?.[1]).toEqual({ text: 'chat id: 1' });
	});
	// ADR-0125 D2 (task 2.1-T): the one media seam — `{ image, mimetype }` and nothing else.
	describe('sendPhoto — the one media seam (ADR-0125 D2)', () => {
		it('sends exactly one message to the chat: keys are image + mimetype only, a PNG Buffer of the same bytes, no caption, no contextInfo', async () => {
			const sendMessage = vi.fn(async () => ({}));
			const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
			await createWhatsAppOut({ sendMessage }, JID).sendPhoto(bytes);
			expect(sendMessage).toHaveBeenCalledTimes(1);
			const [jid, content] = sendMessage.mock.calls[0]! as unknown as [string, Record<string, unknown>];
			expect(jid).toBe(JID);
			expect(Object.keys(content).sort()).toEqual(['image', 'mimetype']);
			expect(content['mimetype']).toBe('image/png');
			const image = content['image'];
			expect(Buffer.isBuffer(image)).toBe(true);
			expect([...(image as Uint8Array)]).toEqual([...bytes]);
		});

		it('a reject propagates with the same error — no retry, no second call, no plain twin, no log line', async () => {
			const sendMessage = vi.fn(async () => {
				throw new Error('connection closed');
			});
			const log = vi.fn();
			await expect(createWhatsAppOut({ sendMessage }, JID, log).sendPhoto(new Uint8Array([1]))).rejects.toThrow('connection closed');
			expect(sendMessage).toHaveBeenCalledTimes(1);
			expect(log).not.toHaveBeenCalled(); // the caller (diagramPictures.send) owns the one log line
		});
	});

	it('source gate: whatsapp-out.ts is the ONLY module in src/ that calls sendMessage (index.ts only READS inbound contextInfo.mentionedJid)', () => {
		const src = join(import.meta.dirname, '..', 'src');
		const offenders = readdirSync(src)
			.filter((f) => f.endsWith('.ts') && f !== 'whatsapp-out.ts')
			.filter((f) => /\.sendMessage\(/.test(readFileSync(join(src, f), 'utf8')));
		expect(offenders).toEqual([]);
	});
});
