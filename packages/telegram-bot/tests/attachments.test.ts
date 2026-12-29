import { describe, expect, it, vi } from 'vitest';

import { downloadTelegramMedia, landTelegramMedia, shapeAttachments, TELEGRAM_FILE_CAP_BYTES, type TelegramMediaLoader } from '../src/attachments.ts';
import { DsiClientError, type DsiClient } from '@deepseek-insight/chat-bridge/dsi-client.ts';

const PATH = '/ws/.telegram-inbox/2026-12-02T09-46-24-000Z/notes.txt';

function loader(bytes = Buffer.from('file-bytes'), size = bytes.length) {
	return vi.fn<TelegramMediaLoader>(async () => ({ bytes, size }));
}

describe('shapeAttachments (ADR-0090 D5)', () => {
	it('photo → exactly one image part (jpeg, base64) and the text unchanged', async () => {
		const load = loader(Buffer.from('jpg-bytes'));
		const file = vi.fn(async () => ({ ok: true as const, path: PATH }));
		const out = await shapeAttachments({ photo: { fileId: 'ph1' }, caption: 'why does this throw?', client: { file }, sessionId: 's1', load });
		expect(out.images).toEqual([{ mediaType: 'image/jpeg', data: Buffer.from('jpg-bytes').toString('base64'), name: 'photo.jpg' }]);
		expect(out.text).toBe('why does this throw?');
		expect(file).not.toHaveBeenCalled();
		expect(load).toHaveBeenCalledWith('ph1');
	});

	it('a .txt document → file route called once; text prefixed with Attached files: + the returned path', async () => {
		const load = loader(Buffer.from('hello'));
		const file = vi.fn(async () => ({ ok: true as const, path: PATH }));
		const out = await shapeAttachments({ document: { fileId: 'd1', mimeType: 'text/plain', fileName: 'notes.txt', fileSize: 5 }, caption: 'quote this', client: { file }, sessionId: 's1', load });
		expect(file).toHaveBeenCalledTimes(1);
		expect(file).toHaveBeenCalledWith('s1', { name: 'notes.txt', mediaType: 'text/plain', data: Buffer.from('hello').toString('base64') });
		expect(out.images).toEqual([]);
		expect(out.text).toBe(`Attached files:\n- ${PATH}\n\nquote this`);
	});

	it('text AND a document → both ride', async () => {
		const load = loader();
		const file = vi.fn(async () => ({ ok: true as const, path: PATH }));
		const out = await shapeAttachments({ document: { fileId: 'd1', mimeType: 'application/pdf', fileName: 'spec.pdf' }, caption: 'summarise', client: { file }, sessionId: 's1', load });
		expect(out.text).toContain('summarise');
		expect(out.text).toContain(PATH);
		expect(out.text.startsWith('Attached files:')).toBe(true);
	});

	it('a whitelisted image/* document rides as an image, not through the file route', async () => {
		const load = loader(Buffer.from('png'));
		const file = vi.fn(async () => ({ ok: true as const, path: PATH }));
		const out = await shapeAttachments({ document: { fileId: 'd2', mimeType: 'image/png', fileName: 'shot.png' }, caption: 'read this', client: { file }, sessionId: 's1', load });
		expect(out.images).toEqual([{ mediaType: 'image/png', data: Buffer.from('png').toString('base64'), name: 'shot.png' }]);
		expect(out.text).toBe('read this');
		expect(file).not.toHaveBeenCalled();
	});

	it('over 20 MB → skipped with a note, nothing downloaded or landed', async () => {
		const load = loader();
		const file = vi.fn(async () => ({ ok: true as const, path: PATH }));
		const out = await shapeAttachments({ document: { fileId: 'big', mimeType: 'application/zip', fileName: 'big.zip', fileSize: TELEGRAM_FILE_CAP_BYTES + 1 }, caption: '', client: { file }, sessionId: 's1', load });
		expect(file).not.toHaveBeenCalled();
		expect(load).not.toHaveBeenCalled();
		expect(out.text).toBe('"big.zip" is over 20 MB — not attached');
	});

	it('oversized only once downloaded (no file_size from Telegram) → skipped too', async () => {
		const load = loader(Buffer.alloc(10), TELEGRAM_FILE_CAP_BYTES + 1);
		const file = vi.fn(async () => ({ ok: true as const, path: PATH }));
		const out = await shapeAttachments({ document: { fileId: 'big2', mimeType: 'application/zip', fileName: 'big2.zip' }, caption: 'x', client: { file }, sessionId: 's1', load });
		expect(file).not.toHaveBeenCalled();
		expect(out.text).toBe('x\n\n"big2.zip" is over 20 MB — not attached');
	});

	it('separators and .. in a file name are folded (the inbox is flat)', async () => {
		const load = loader();
		const file = vi.fn<DsiClient['file']>(async () => ({ ok: true, path: PATH }));
		await shapeAttachments({ document: { fileId: 'd3', mimeType: 'text/plain', fileName: '../../etc/passwd' }, caption: 'x', client: { file }, sessionId: 's1', load });
		const landedName = file.mock.calls[0]?.[1]?.name ?? '';
		expect(landedName).toMatch(/^_+etc_passwd$/); // flat: no separators, no '..'
		expect(landedName).not.toMatch(/[/\\]|\.\./);
	});

	it('a file-route failure becomes a note, never a throw', async () => {
		const load = loader();
		const file = vi.fn(async () => { throw new DsiClientError(409, 'no-workspace', 'no cwd'); });
		const out = await shapeAttachments({ document: { fileId: 'd4', mimeType: 'text/plain', fileName: 'a.txt' }, caption: 'x', client: { file }, sessionId: 's1', load });
		expect(out.text).toBe('x\n\n"a.txt" could not be landed (no-workspace)');
	});

	it('landTelegramMedia rethrows DsiClientError(404, session-not-found) and DsiClientError(502, session/not-found) while download runs once (ADR-0123 D2/D3)', async () => {
		const load = loader(Buffer.from('pdf-bytes'));
		const downloaded = await downloadTelegramMedia({
			document: { fileId: 'd-stale', mimeType: 'application/pdf', fileName: 'spec.pdf' },
			load
		});
		expect(load).toHaveBeenCalledTimes(1);
		expect(downloaded.files).toEqual([
			{ name: 'spec.pdf', mediaType: 'application/pdf', data: Buffer.from('pdf-bytes').toString('base64') }
		]);

		const err404 = new DsiClientError(404, 'session-not-found', 'no such session');
		const file404 = vi.fn(async () => { throw err404; });
		await expect(landTelegramMedia(downloaded, 'read', { file: file404 }, 's-stale')).rejects.toBe(err404);

		const err502 = new DsiClientError(502, 'session/not-found', 'gone');
		const file502 = vi.fn(async () => { throw err502; });
		await expect(landTelegramMedia(downloaded, 'read', { file: file502 }, 's-stale')).rejects.toBe(err502);

		// Re-landing the SAME downloaded bytes on the healed session succeeds without calling load again
		const fileOk = vi.fn(async () => ({ ok: true as const, path: PATH }));
		const landed = await landTelegramMedia(downloaded, 'read', { file: fileOk }, 's-fresh');
		expect(landed.text).toBe(`Attached files:\n- ${PATH}\n\nread`);
		expect(load).toHaveBeenCalledTimes(1);
	});
});
// ─── ADR-0126 The Heard Voice Note (task 2.3-T): voice as a media kind ───
describe('attachments — voice notes (ADR-0126 D3/D4/D5)', () => {
	const ok9 = vi.fn(async () => ({ ok: true as const, seconds: 9, text: 'open slack' }));
	const harness = (over: Partial<Parameters<typeof shapeAttachments>[0]> = {}) => {
		const load = vi.fn(async () => ({ bytes: Buffer.from('ogg'), size: 3 }));
		const client = { file: vi.fn(async () => ({ ok: true, path: '/ws/.telegram-inbox/t/f' })) };
		const input = { caption: '', load, client: client as never, sessionId: 's1', ...over };
		return { load, client, input };
	};

	it('(1) voice + an ok transcriber → the caption is the voice line; client.file never called; load got the fileId', async () => {
		const h = harness({ voice: { fileId: 'v1', duration: 9 }, transcribe: ok9 });
		const s = await shapeAttachments(h.input);
		expect(s.text).toBe('Voice note (9 s): "open slack"');
		expect(s.voice).toEqual([{ ok: true, seconds: 9, text: 'open slack' }]);
		expect(h.client.file).not.toHaveBeenCalled();
		expect(h.load).toHaveBeenCalledTimes(1);
		expect(h.load).toHaveBeenCalledWith('v1');
		expect(ok9).toHaveBeenCalledWith(Buffer.from('ogg'), 9);
	});

	it('(1b) voice + a caption → the voice line first, then the caption', async () => {
		const h = harness({ caption: 'and this?', voice: { fileId: 'v1', duration: 9 }, transcribe: ok9 });
		expect((await shapeAttachments(h.input)).text).toBe('Voice note (9 s): "open slack"\nand this?');
	});

	it('(2) a failing transcriber → the could-not-be-transcribed line among the notes; a throwing one → (failed)', async () => {
		const h = harness({ voice: { fileId: 'v1', duration: 9 }, transcribe: async () => ({ ok: false as const, seconds: 9, reason: 'engine-missing' }) });
		expect((await shapeAttachments(h.input)).text).toBe('Voice note (9 s) could not be transcribed (engine-missing) — send /voice to enable voice');
		const t = harness({ voice: { fileId: 'v1' }, transcribe: async () => { throw new Error('boom'); } });
		const s = await shapeAttachments(t.input);
		expect(s.text).toBe('Voice note could not be transcribed (failed)');
		expect(s.voice).toEqual([{ ok: false, reason: 'failed', detail: 'boom' }]);
	});

	it('(3) voice + document together → the document still lands as a file, the voice does not', async () => {
		const h = harness({ voice: { fileId: 'v1', duration: 4 }, document: { fileId: 'd1', mimeType: 'application/pdf', fileName: 'spec.pdf' }, transcribe: ok9 });
		const s = await shapeAttachments(h.input);
		expect(h.client.file).toHaveBeenCalledWith('s1', { name: 'spec.pdf', mediaType: 'application/pdf', data: Buffer.from('ogg').toString('base64') });
		expect(s.text).toBe('Attached files:\n- /ws/.telegram-inbox/t/f\n\nVoice note (9 s): "open slack"');
		expect(h.load).toHaveBeenCalledTimes(2);
	});

	it('(4) voice without a transcriber → the not-configured note, nothing landed', async () => {
		const h = harness({ voice: { fileId: 'v1', duration: 4 } });
		const s = await shapeAttachments(h.input);
		expect(s.text).toBe('Voice note received — transcription is not configured on this door');
		expect(h.client.file).not.toHaveBeenCalled();
		expect(h.load).not.toHaveBeenCalled();
		expect(s.voice).toEqual([]);
	});

	it('(5) photo + voice → the image still rides in images[]', async () => {
		const h = harness({ photo: { fileId: 'p1' }, voice: { fileId: 'v1', duration: 2 }, transcribe: ok9 });
		const s = await shapeAttachments(h.input);
		expect(s.images).toEqual([{ mediaType: 'image/jpeg', data: Buffer.from('ogg').toString('base64'), name: 'photo.jpg' }]);
		expect(s.text).toBe('Voice note (9 s): "open slack"');
	});

	it('a voice download that fails → one note, the turn goes on; a message with no voice → voice [] and no voice lines', async () => {
		const h = harness({ voice: { fileId: 'v1' }, transcribe: ok9, load: async () => { throw new Error('Telegram file download failed (400)'); } });
		expect((await shapeAttachments(h.input)).text).toBe('voice note could not be downloaded (Telegram file download failed (400))');
		const plain = harness();
		expect((await shapeAttachments(plain.input)).voice).toEqual([]);
	});
});
