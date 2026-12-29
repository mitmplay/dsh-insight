import { describe, expect, it, vi } from 'vitest';
import { DsiClientError } from '@deepseek-insight/chat-bridge/dsi-client.ts';

import { WHATSAPP_FILE_CAP_BYTES, composePrompt, type InboundMedia, fallbackName, inboxSafeName, landFiles, readInboundMedia, shapeInbound } from '../src/attachments.ts';

const bytes = (n: number, fill = 'x'): Buffer => Buffer.alloc(n, fill);

/** The whole message as Baileys delivers it — the downloader's second argument (ADR-0110 D1). */
const KEY = { remoteJid: '1@s.whatsapp.net', fromMe: false, id: 'm1' };
const FULL = { key: KEY, message: { imageMessage: { mimetype: 'image/png' } } };

function downloader(...buffers: Buffer[]) {
	const queue = [...buffers];
	return vi.fn(async () => queue.shift() ?? bytes(3));
}

describe('attachments — the media split (W4 4.1-T, ADR-0098 D7)', () => {
	it('an imageMessage → images[0] as base64, with WhatsApp\'s mimetype (jpeg default), no file landing', async () => {
		const dl = downloader(bytes(4, 'a'));
		const s = await shapeInbound({ imageMessage: { mimetype: 'image/png' } }, { fullMessage: FULL, downloadMediaMessage: dl });
		expect(s.images).toEqual([{ mediaType: 'image/png', data: bytes(4, 'a').toString('base64'), name: expect.stringMatching(/^image-\d{4}-.*\.bin$/) }]);
		expect(s.files).toEqual([]);
		expect(dl).toHaveBeenCalledTimes(1);
	});

	it('a documentMessage → files[0] with the SENT filename, mimetype and base64 data', async () => {
		const s = await shapeInbound({ documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf', fileLength: 4 } }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(4, 'p')) });
		expect(s.files).toEqual([{ name: 'spec.pdf', mediaType: 'application/pdf', data: bytes(4, 'p').toString('base64') }]);
		expect(s.images).toEqual([]);
	});

	it('a missing filename → generated <kind>-<ts>.bin; a missing mimetype → application/octet-stream; audio and video are files', async () => {
		const now = () => Date.parse('2026-12-05T01:02:03.456Z');
		expect(fallbackName('audio', now)).toBe('audio-2026-12-05T01-02-03-456Z.bin');
		const s = await shapeInbound({ audioMessage: {}, videoMessage: { mimetype: 'video/mp4' } }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(2, 'a'), bytes(2, 'v')), now });
		expect(s.files.map((f) => [f.name, f.mediaType])).toEqual([
			['audio-2026-12-05T01-02-03-456Z.bin', 'application/octet-stream'],
			['video-2026-12-05T01-02-03-456Z.bin', 'video/mp4']
		]);
	});

	it('an image DOCUMENT (png) rides as an image, not a file (Telegram parity)', async () => {
		const s = await shapeInbound({ documentMessage: { mimetype: 'image/webp', fileName: 'pic.webp' } }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(2)) });
		expect(s.images[0]).toMatchObject({ mediaType: 'image/webp', name: 'pic.webp' });
		expect(s.files).toEqual([]);
	});

	it('over the cap → dropped with a too large line, and NEVER downloaded (declared length or actual bytes)', async () => {
		const dl = downloader();
		const declared = await shapeInbound({ documentMessage: { fileName: 'big.zip', fileLength: WHATSAPP_FILE_CAP_BYTES + 1 } }, { fullMessage: FULL, downloadMediaMessage: dl });
		expect(dl).not.toHaveBeenCalled();
		expect(declared.files).toEqual([]);
		expect(declared.notes[0]).toMatch(/^"big\.zip" is too large \(20 MB, cap 20 MB\) — not attached$/);
		const actual = await shapeInbound({ documentMessage: { fileName: 'big.zip' } }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(WHATSAPP_FILE_CAP_BYTES + 1)), capBytes: WHATSAPP_FILE_CAP_BYTES });
		expect(actual.notes[0]).toMatch(/^"big\.zip" is too large/);
		const small = await shapeInbound({ documentMessage: { fileName: 'ok.zip', fileLength: WHATSAPP_FILE_CAP_BYTES } }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(10)) });
		expect(small.notes).toEqual([]); // exactly at the cap is fine
	});

	it('a failed download is one note; the other media still shapes', async () => {
		const dl = vi.fn(async (media: { fileName?: string }) => {
			if (media.fileName === 'x.pdf') throw new Error('media decrypt failed');
			return bytes(2, 'y');
		});
		const s = await shapeInbound({ documentMessage: { mimetype: 'application/pdf', fileName: 'x.pdf' }, imageMessage: { mimetype: 'image/jpeg' } }, { fullMessage: FULL, downloadMediaMessage: dl });
		expect(s.notes).toEqual(['"x.pdf" could not be downloaded (media decrypt failed)']);
		expect(s.images).toHaveLength(1);
	});

	it('the caption is the prompt text; a fileLength Long is read; an unsafe filename is folded for the flat inbox', async () => {
		const longLike = { toNumber: () => 7 };
		const s = await shapeInbound({ documentMessage: { mimetype: 'text/plain', fileName: '../../etc/passwd', fileLength: longLike, caption: '  summarize this  ' } }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(7)) });
		expect(s.caption).toBe('summarize this');
		expect(s.files[0]?.name).toBe('______etc_passwd'); // '..' → '__' per segment, then each '/' → '_'
		expect(readInboundMedia({ documentMessage: { fileLength: longLike } })[0]?.fileLength).toBe(7);
		expect(inboxSafeName('a/b\\c')).toBe('a_b_c');
		expect(inboxSafeName('')).toBe('file');
	});

	it('no media → nothing read, nothing downloaded', async () => {
		expect(readInboundMedia(undefined)).toEqual([]);
		expect(readInboundMedia({ conversation: 'hi' })).toEqual([]);
		const dl = downloader();
		expect((await shapeInbound({ conversation: 'hi' }, { fullMessage: FULL, downloadMediaMessage: dl })).files).toEqual([]);
		expect(dl).not.toHaveBeenCalled();
	});
});

describe('the download seam carries the whole message (ADR-0110 D1, D8)', () => {
	const message = {
		imageMessage: { mimetype: 'image/jpeg' },
		documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf' },
		audioMessage: { mimetype: 'audio/mpeg' },
		videoMessage: { mimetype: 'video/mp4' }
	};
	const full = { key: KEY, message };

	it("for an image, a document, an audio and a video item the downloader's SECOND argument is the whole message object", async () => {
		const dl = vi.fn(async (_media: InboundMedia, _full: Record<string, unknown>) => bytes(2));
		await shapeInbound(message, { fullMessage: full, downloadMediaMessage: dl });
		const kinds = dl.mock.calls.map(([media]) => media.kind);
		expect(kinds).toEqual(['image', 'document', 'audio', 'video']);
		for (const call of dl.mock.calls) expect(call[1]).toBe(full);
	});

	it('a Boom-shaped failure (output.statusCode 400, data.message = { imageMessage }) → the unchanged note AND one failures entry', async () => {
		const err = Object.assign(new Error('No message present'), { output: { statusCode: 400 }, data: { message: { imageMessage: {} } } });
		const dl = vi.fn(async () => {
			throw err;
		});
		const s = await shapeInbound({ imageMessage: { mimetype: 'image/jpeg' } }, { fullMessage: full, downloadMediaMessage: dl });
		expect(s.notes[0]).toMatch(/^"image-\d{4}-.*\.bin" could not be downloaded \(No message present\)$/);
		expect(s.failures).toEqual([{ name: expect.stringMatching(/^image-\d{4}-.*\.bin$/), status: 400, message: 'No message present', keys: ['imageMessage'] }]);
		expect(s.images).toEqual([]);
	});

	it('an error with neither output nor data → an entry with NO status key and keys [] (and the whole message content keys when it has them)', async () => {
		const plain = await shapeInbound({ documentMessage: { mimetype: 'application/pdf', fileName: 'x.pdf' } }, { fullMessage: { key: KEY, message: {} }, downloadMediaMessage: async () => { throw new Error('boom'); } });
		expect(plain.failures).toHaveLength(1);
		const entry = plain.failures[0];
		expect(entry).toBeDefined();
		expect('status' in (entry ?? {})).toBe(false);
		expect(entry).toMatchObject({ name: 'x.pdf', message: 'boom', keys: [] });
		const keyed = await shapeInbound({ documentMessage: { mimetype: 'application/pdf', fileName: 'x.pdf' } }, { fullMessage: full, downloadMediaMessage: async () => { throw new Error('boom'); } });
		expect(keyed.failures[0]?.keys).toEqual(['imageMessage', 'documentMessage', 'audioMessage', 'videoMessage']);
	});

	it('a message with no media → failures: []', async () => {
		const s = await shapeInbound({ conversation: 'hi' }, { fullMessage: full, downloadMediaMessage: downloader() });
		expect(s.failures).toEqual([]);
	});
});

describe('landing + prompt composition', () => {
	it('landFiles posts each file through the guarded route and returns the landed paths; one failure is one note', async () => {
		const file = vi.fn(async (_s: string, input: { name: string }) => {
			if (input.name === 'bad.bin') throw new Error('session-not-found');
			return { ok: true, path: `/ws/.telegram-inbox/2026-12-05T01-00-00-000Z/${input.name}` };
		});
		const r = await landFiles([{ name: 'a.pdf', mediaType: 'application/pdf', data: 'AAA=' }, { name: 'bad.bin', mediaType: 'application/octet-stream', data: 'AAA=' }, { name: 'b.md', mediaType: 'text/markdown', data: 'AAA=' }], { file }, 's-1');
		expect(r.landed).toEqual(['/ws/.telegram-inbox/2026-12-05T01-00-00-000Z/a.pdf', '/ws/.telegram-inbox/2026-12-05T01-00-00-000Z/b.md']);
		expect(r.notes).toEqual(['"bad.bin" could not be landed (session-not-found)']);
		expect(file).toHaveBeenCalledTimes(3);
		expect(file).toHaveBeenCalledWith('s-1', { name: 'a.pdf', mediaType: 'application/pdf', data: 'AAA=' });
	});

	it('landFiles rethrows DsiClientError(404, session-not-found) and DsiClientError(502, session/not-found) so stale sessions heal (ADR-0123 D2/D3)', async () => {
		const err404 = new DsiClientError(404, 'session-not-found', 'no such session');
		const file404 = vi.fn(async () => { throw err404; });
		await expect(
			landFiles([{ name: 'spec.pdf', mediaType: 'application/pdf', data: 'AAA=' }], { file: file404 }, 's-stale')
		).rejects.toBe(err404);

		const err502 = new DsiClientError(502, 'session/not-found', 'gone');
		const file502 = vi.fn(async () => { throw err502; });
		await expect(
			landFiles([{ name: 'spec.pdf', mediaType: 'application/pdf', data: 'AAA=' }], { file: file502 }, 's-stale')
		).rejects.toBe(err502);

		const err503 = new DsiClientError(503, 'host-unreachable', 'down');
		const file503 = vi.fn(async () => { throw err503; });
		const out = await landFiles([{ name: 'spec.pdf', mediaType: 'application/pdf', data: 'AAA=' }], { file: file503 }, 's-live');
		expect(out.landed).toEqual([]);
		expect(out.notes[0]).toContain('could not be landed');
	});

	it('composePrompt: Attached files first, then the caption, then the notes — and nothing when there is nothing', () => {
		expect(composePrompt({ images: [], files: [], caption: 'what is this?', notes: [], failures: [], voice: [] }, ['/ws/.telegram-inbox/t/a.pdf'])).toBe('Attached files:\n- /ws/.telegram-inbox/t/a.pdf\n\nwhat is this?');
		expect(composePrompt({ images: [], files: [], caption: '', notes: ['"z" is too large (20 MB, cap 20 MB) — not attached'], failures: [], voice: [] })).toBe('"z" is too large (20 MB, cap 20 MB) — not attached');
		expect(composePrompt({ images: [], files: [], caption: '', notes: [], failures: [], voice: [] })).toBe('');
		expect(composePrompt({ images: [], files: [], caption: 'c', notes: ['n1'], failures: [], voice: [] }, [], ['n2'])).toBe('c\n\nn1\nn2');
	});
});
// ─── ADR-0126 The Heard Voice Note (task 2.1-T): audio → words when a transcriber is injected ───
describe('attachments — the audio branch (ADR-0126 D3/D5)', () => {
	const OGG = { mimetype: 'audio/ogg; codecs=opus', seconds: 7 };
	const ok7 = vi.fn(async () => ({ ok: true as const, seconds: 7, text: 'hello there' }));
	const full = (message: Record<string, unknown>) => ({ key: KEY, message });

	it('(1) audioMessage + an ok transcriber → files EMPTY, caption is the voice line, the transcriber got the downloaded bytes and 7', async () => {
		const dl = downloader(bytes(4, 'o'));
		const s = await shapeInbound({ audioMessage: OGG }, { fullMessage: FULL, downloadMediaMessage: dl, transcribe: ok7 });
		expect(s.files).toEqual([]);
		expect(s.caption).toBe('Voice note (7 s): "hello there"');
		expect(s.voice).toEqual([{ ok: true, seconds: 7, text: 'hello there' }]);
		expect(s.notes).toEqual([]);
		expect(dl).toHaveBeenCalledTimes(1);
		expect(ok7).toHaveBeenCalledWith(bytes(4, 'o'), 7);
	});

	it('(2) a failing transcriber → files empty, the could-not-be-transcribed line in notes, caption empty', async () => {
		const s = await shapeInbound({ audioMessage: OGG }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(2)), transcribe: async () => ({ ok: false, seconds: 7, reason: 'engine-missing' }) });
		expect(s.files).toEqual([]);
		expect(s.caption).toBe('');
		expect(s.notes).toEqual(['Voice note (7 s) could not be transcribed (engine-missing) — send /voice to enable voice']);
		expect(s.voice).toEqual([{ ok: false, seconds: 7, reason: 'engine-missing' }]);
	});

	it('(3) no transcribe in deps → today\'s behaviour: the audio is a file, voice is empty', async () => {
		const now = () => Date.parse('2026-12-16T01:02:03.456Z');
		const s = await shapeInbound({ audioMessage: OGG }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(2, 'a')), now });
		expect(s.files[0]?.name).toBe('audio-2026-12-16T01-02-03-456Z.bin');
		expect(s.files[0]?.mediaType).toBe('audio/ogg; codecs=opus');
		expect(s.voice).toEqual([]);
		expect(s.caption).toBe('');
	});

	it('(4) a caption AND an ok transcript → the voice line first, the caption after it', async () => {
		const s = await shapeInbound({ audioMessage: { ...OGG, caption: 'and this?' } }, { fullMessage: FULL, downloadMediaMessage: downloader(bytes(2)), transcribe: ok7 });
		expect(s.caption).toBe('Voice note (7 s): "hello there"\nand this?');
	});

	it('(5) a transcriber that THROWS → caught, a (failed) note, and the loop goes on to the next media item', async () => {
		const dl = downloader(bytes(2, 'a'), bytes(3, 'p'));
		const s = await shapeInbound(
			{ audioMessage: OGG, documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf' } },
			{ fullMessage: full({ audioMessage: OGG }), downloadMediaMessage: dl, transcribe: async () => { throw new Error('spawn EACCES'); } }
		);
		expect(s.notes).toEqual(['Voice note (7 s) could not be transcribed (failed)']);
		expect(s.voice).toEqual([{ ok: false, seconds: 7, reason: 'failed', detail: 'spawn EACCES' }]);
		expect(s.files.map((f) => f.name)).toEqual(['spec.pdf']);
		expect(dl).toHaveBeenCalledTimes(2);
	});

	it('(6) readInboundMedia reads seconds when present and omits it when absent or non-finite', () => {
		expect(readInboundMedia({ audioMessage: { mimetype: 'audio/ogg', seconds: 9 } })[0]).toMatchObject({ kind: 'audio', seconds: 9 });
		expect(readInboundMedia({ audioMessage: { mimetype: 'audio/ogg', seconds: { toNumber: () => 11 } } })[0]).toMatchObject({ seconds: 11 });
		const absent = readInboundMedia({ audioMessage: { mimetype: 'audio/ogg' } })[0]!;
		expect('seconds' in absent).toBe(false);
		for (const bad of [NaN, Infinity, '7', {}]) {
			expect('seconds' in readInboundMedia({ audioMessage: { mimetype: 'audio/ogg', seconds: bad } })[0]!).toBe(false);
		}
	});
});
