import { afterEach, describe, expect, it, vi } from 'vitest';

import { contextInfoFor, createWhatsAppOut, LOG_PREFIX } from '../src/whatsapp-out.ts';

const JID = '1@s.whatsapp.net';

function rejectFirstWith(err: unknown) {
	let calls = 0;
	const sendMessage = vi.fn(async (_jid: string, _content: Record<string, unknown>) => {
		calls += 1;
		if (calls === 1) throw err;
		return { key: { id: 'sent-plain' } };
	});
	return { sendMessage, sock: { sendMessage } };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('contextInfoFor — missing participant and remoteJid branches', () => {
	it('omits the participant key when neither participant nor remoteJid is set on quote.key', () => {
		const info = contextInfoFor({ key: { id: 'm-bare' } });
		expect(info).toEqual({ stanzaId: 'm-bare', quotedMessage: {} });
		expect(info && 'participant' in info).toBe(false);
	});

	it('omits the participant key when both participant and remoteJid are null', () => {
		const info = contextInfoFor({
			key: { id: 'm-null', participant: null, remoteJid: null },
			message: { conversation: 'hello' }
		});
		expect(info).toEqual({ stanzaId: 'm-null', quotedMessage: { conversation: 'hello' } });
		expect(info && 'participant' in info).toBe(false);
	});

	it('omits the participant key when participant is absent and remoteJid is an empty string', () => {
		const info = contextInfoFor({ key: { id: 'm-empty', remoteJid: '' } });
		expect(info).toEqual({ stanzaId: 'm-empty', quotedMessage: {} });
		expect(info && 'participant' in info).toBe(false);
	});

	it('sendPlain forwards contextInfo without participant when quote.key only provides id', async () => {
		const sendMessage = vi.fn(async () => ({}));
		const out = createWhatsAppOut({ sendMessage }, JID, () => {});

		await out.sendPlain('reply', { quote: { key: { id: 'm-only-id' } } });

		expect(sendMessage).toHaveBeenCalledWith(JID, {
			text: 'reply',
			contextInfo: { stanzaId: 'm-only-id', quotedMessage: {} }
		});
	});
});

describe('createWhatsAppOut — describe(err) fallback logging branches', () => {
	it('logs numeric err.data when Error has an empty message', async () => {
		const log = vi.fn();
		const { sock, sendMessage } = rejectFirstWith(Object.assign(new Error(''), { data: 429 }));

		await createWhatsAppOut(sock, JID, log).send({ text: '*hello*' });

		expect(sendMessage).toHaveBeenCalledTimes(2);
		expect(sendMessage.mock.calls[1]?.[1]).toEqual({ text: 'hello' });
		expect(log).toHaveBeenCalledWith(`${LOG_PREFIX} markers rejected, sent plain (429)`);
	});

	it('logs numeric err.data when a plain object without message is thrown', async () => {
		const log = vi.fn();
		const { sock } = rejectFirstWith({ data: 408 });

		await createWhatsAppOut(sock, JID, log).send({ text: '_italics_' });

		expect(log).toHaveBeenCalledWith(`${LOG_PREFIX} markers rejected, sent plain (408)`);
	});

	it('logs numeric err.output.statusCode when err has no message and no data', async () => {
		const log = vi.fn();
		const { sock } = rejectFirstWith({ output: { statusCode: 503 } });

		await createWhatsAppOut(sock, JID, log).send({ text: '*boom*' });

		expect(log).toHaveBeenCalledWith(`${LOG_PREFIX} markers rejected, sent plain (503)`);
	});

	it('falls back to String(err) when thrown object has neither message nor numeric code', async () => {
		const log = vi.fn();
		const { sock } = rejectFirstWith({});

		await createWhatsAppOut(sock, JID, log).send({ text: '*plain*' });

		expect(log).toHaveBeenCalledWith(`${LOG_PREFIX} markers rejected, sent plain ([object Object])`);
	});

	it('falls back to String(err) when thrown object has output without numeric statusCode', async () => {
		const log = vi.fn();
		const customObj = {
			message: '',
			output: {},
			toString() {
				return 'custom-err';
			}
		};
		const { sock } = rejectFirstWith(customObj);

		await createWhatsAppOut(sock, JID, log).send({ text: '*plain*' });

		expect(log).toHaveBeenCalledWith(`${LOG_PREFIX} markers rejected, sent plain (custom-err)`);
	});

	it('falls back to String(err) for primitive string, number, undefined, and null rejections', async () => {
		const cases: Array<[unknown, string]> = [
			['socket closed', 'socket closed'],
			[500, '500'],
			[null, 'null'],
			[undefined, 'undefined']
		];

		for (const [thrown, expected] of cases) {
			const log = vi.fn();
			const { sock, sendMessage } = rejectFirstWith(thrown);
			await createWhatsAppOut(sock, JID, log).send({ text: '*ok*' });
			expect(sendMessage).toHaveBeenCalledTimes(2);
			expect(log).toHaveBeenCalledWith(`${LOG_PREFIX} markers rejected, sent plain (${expected})`);
		}
	});

	it('uses console.error as the default logger when log argument is omitted', async () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { sock, sendMessage } = rejectFirstWith({ output: { statusCode: 400 } });

		await createWhatsAppOut(sock, JID).send({ text: '*retry*' });

		expect(sendMessage).toHaveBeenCalledTimes(2);
		expect(errSpy).toHaveBeenCalledWith(`${LOG_PREFIX} markers rejected, sent plain (400)`);
	});
});
