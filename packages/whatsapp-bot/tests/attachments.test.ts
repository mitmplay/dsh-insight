import { describe, expect, it, vi } from 'vitest';

import { WHATSAPP_FILE_CAP_BYTES, composePrompt, fallbackName, inboxSafeName, landFiles, readInboundMedia, shapeInbound } from '../src/attachments.ts';

const bytes = (n: number, fill = 'x'): Buffer => Buffer.alloc(n, fill);

function downloader(...buffers: Buffer[]) {
	const queue = [...buffers];
	return vi.fn(async () => queue.shift() ?? bytes(3));
}

describe('attachments — the media split (W4 4.1-T, ADR-0098 D7)', () => {
	it('an imageMessage → images[0] as base64, with WhatsApp\'s mimetype (jpeg default), no file landing', async () => {
		const dl = downloader(bytes(4, 'a'));
		const s = await shapeInbound({ imageMessage: { mimetype: 'image/png' } }, { downloadMediaMessage: dl });
		expect(s.images).toEqual([{ mediaType: 'image/png', data: bytes(4, 'a').toString('base64'), name: expect.stringMatching(/^image-\d{4}-.*\.bin$/) }]);
		expect(s.files).toEqual([]);
		expect(dl).toHaveBeenCalledTimes(1);
	});

	it('a documentMessage → files[0] with the SENT filename, mimetype and base64 data', async () => {
		const s = await shapeInbound({ documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf', fileLength: 4 } }, { downloadMediaMessage: downloader(bytes(4, 'p')) });
		expect(s.files).toEqual([{ name: 'spec.pdf', mediaType: 'application/pdf', data: bytes(4, 'p').toString('base64') }]);
		expect(s.images).toEqual([]);
	});

	it('a missing filename → generated <kind>-<ts>.bin; a missing mimetype → application/octet-stream; audio and video are files', async () => {
		const now = () => Date.parse('2026-12-05T01:02:03.456Z');
		expect(fallbackName('audio', now)).toBe('audio-2026-12-05T01-02-03-456Z.bin');
		const s = await shapeInbound({ audioMessage: {}, videoMessage: { mimetype: 'video/mp4' } }, { downloadMediaMessage: downloader(bytes(2, 'a'), bytes(2, 'v')), now });
		expect(s.files.map((f) => [f.name, f.mediaType])).toEqual([
			['audio-2026-12-05T01-02-03-456Z.bin', 'application/octet-stream'],
			['video-2026-12-05T01-02-03-456Z.bin', 'video/mp4']
		]);
	});

	it('an image DOCUMENT (png) rides as an image, not a file (Telegram parity)', async () => {
		const s = await shapeInbound({ documentMessage: { mimetype: 'image/webp', fileName: 'pic.webp' } }, { downloadMediaMessage: downloader(bytes(2)) });
		expect(s.images[0]).toMatchObject({ mediaType: 'image/webp', name: 'pic.webp' });
		expect(s.files).toEqual([]);
	});

	it('over the cap → dropped with a too large line, and NEVER downloaded (declared length or actual bytes)', async () => {
		const dl = downloader();
		const declared = await shapeInbound({ documentMessage: { fileName: 'big.zip', fileLength: WHATSAPP_FILE_CAP_BYTES + 1 } }, { downloadMediaMessage: dl });
		expect(dl).not.toHaveBeenCalled();
		expect(declared.files).toEqual([]);
		expect(declared.notes[0]).toMatch(/^"big\.zip" is too large \(20 MB, cap 20 MB\) — not attached$/);
		const actual = await shapeInbound({ documentMessage: { fileName: 'big.zip' } }, { downloadMediaMessage: downloader(bytes(WHATSAPP_FILE_CAP_BYTES + 1)), capBytes: WHATSAPP_FILE_CAP_BYTES });
		expect(actual.notes[0]).toMatch(/^"big\.zip" is too large/);
		const small = await shapeInbound({ documentMessage: { fileName: 'ok.zip', fileLength: WHATSAPP_FILE_CAP_BYTES } }, { downloadMediaMessage: downloader(bytes(10)) });
		expect(small.notes).toEqual([]); // exactly at the cap is fine
	});

	it('a failed download is one note; the other media still shapes', async () => {
		const dl = vi.fn(async (media: { fileName?: string }) => {
			if (media.fileName === 'x.pdf') throw new Error('media decrypt failed');
			return bytes(2, 'y');
		});
		const s = await shapeInbound({ documentMessage: { mimetype: 'application/pdf', fileName: 'x.pdf' }, imageMessage: { mimetype: 'image/jpeg' } }, { downloadMediaMessage: dl });
		expect(s.notes).toEqual(['"x.pdf" could not be downloaded (media decrypt failed)']);
		expect(s.images).toHaveLength(1);
	});

	it('the caption is the prompt text; a fileLength Long is read; an unsafe filename is folded for the flat inbox', async () => {
		const longLike = { toNumber: () => 7 };
		const s = await shapeInbound({ documentMessage: { mimetype: 'text/plain', fileName: '../../etc/passwd', fileLength: longLike, caption: '  summarize this  ' } }, { downloadMediaMessage: downloader(bytes(7)) });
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
		expect((await shapeInbound({ conversation: 'hi' }, { downloadMediaMessage: dl })).files).toEqual([]);
		expect(dl).not.toHaveBeenCalled();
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

	it('composePrompt: Attached files first, then the caption, then the notes — and nothing when there is nothing', () => {
		expect(composePrompt({ images: [], files: [], caption: 'what is this?', notes: [] }, ['/ws/.telegram-inbox/t/a.pdf'])).toBe('Attached files:\n- /ws/.telegram-inbox/t/a.pdf\n\nwhat is this?');
		expect(composePrompt({ images: [], files: [], caption: '', notes: ['"z" is too large (20 MB, cap 20 MB) — not attached'] })).toBe('"z" is too large (20 MB, cap 20 MB) — not attached');
		expect(composePrompt({ images: [], files: [], caption: '', notes: [] })).toBe('');
		expect(composePrompt({ images: [], files: [], caption: 'c', notes: ['n1'] }, [], ['n2'])).toBe('c\n\nn1\nn2');
	});
});
