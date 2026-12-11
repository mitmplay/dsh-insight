import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DsiClient } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import {
	inboxSafeName,
	shapeAttachments,
	TELEGRAM_FILE_CAP_BYTES,
	type TelegramMediaLoader
} from '../src/attachments.ts';

const LANDED_PATH = '/ws/.telegram-inbox/2026-12-12T00-00-00-000Z/file';

function makeLoader(bytes = Buffer.from('payload'), size = bytes.length) {
	return vi.fn<TelegramMediaLoader>(async () => ({ bytes, size }));
}

function makeFileMock(path = LANDED_PATH) {
	return vi.fn<DsiClient['file']>(async () => ({ ok: true, path }));
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('inboxSafeName', () => {
	it('returns "file" when given an empty string', () => {
		expect(inboxSafeName('')).toBe('file');
	});

	it('folds parent traversal and both slash directions while preserving safe names', () => {
		expect(inboxSafeName('../dir/sub\\doc.txt')).toBe('___dir_sub_doc.txt');
		expect(inboxSafeName('report.pdf')).toBe('report.pdf');
	});
});

describe('shapeAttachments — download failures, error formatting, and metadata fallbacks', () => {
	it('photo download failure with a plain Error (no code) appends error.message note without throwing', async () => {
		const load = vi.fn<TelegramMediaLoader>(async () => {
			throw new Error('network timeout');
		});
		const file = makeFileMock();

		const out = await shapeAttachments({
			photo: { fileId: 'ph-err' },
			caption: 'check this',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.images).toEqual([]);
		expect(out.text).toBe('check this\n\nphoto could not be downloaded (network timeout)');
		expect(file).not.toHaveBeenCalled();
	});

	it('photo download failure with a non-Error value formats String(err) and handles empty caption', async () => {
		const load = vi.fn<TelegramMediaLoader>(async () => {
			throw 'telegram 502';
		});
		const file = makeFileMock();

		const out = await shapeAttachments({
			photo: { fileId: 'ph-str' },
			caption: '',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.images).toEqual([]);
		expect(out.text).toBe('photo could not be downloaded (telegram 502)');
		expect(file).not.toHaveBeenCalled();
	});

	it('photo download failure with a coded Error prefers the code field', async () => {
		const load = vi.fn<TelegramMediaLoader>(async () => {
			throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
		});
		const file = makeFileMock();

		const out = await shapeAttachments({
			photo: { fileId: 'ph-code' },
			caption: '',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.text).toBe('photo could not be downloaded (ECONNRESET)');
	});

	it('whitelisted image document download failure with a plain Error appends image download note', async () => {
		const load = vi.fn<TelegramMediaLoader>(async () => {
			throw new Error('getFile failed');
		});
		const file = makeFileMock();

		const out = await shapeAttachments({
			document: { fileId: 'img-1', mimeType: 'image/webp', fileName: 'diagram.webp' },
			caption: 'explain',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.images).toEqual([]);
		expect(out.text).toBe('explain\n\nimage "diagram.webp" could not be downloaded (getFile failed)');
		expect(file).not.toHaveBeenCalled();
	});

	it('whitelisted image document download failure with a non-Error and omitted fileName falls back to "file"', async () => {
		const load = vi.fn<TelegramMediaLoader>(async () => {
			throw 404;
		});
		const file = makeFileMock();

		const out = await shapeAttachments({
			document: { fileId: 'img-2', mimeType: 'image/png' },
			caption: '',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.images).toEqual([]);
		expect(out.text).toBe('image "file" could not be downloaded (404)');
		expect(file).not.toHaveBeenCalled();
	});

	it('non-image document download failure with a plain Error appends note and skips landing when bytes is null', async () => {
		const load = vi.fn<TelegramMediaLoader>(async () => {
			throw new Error('stream aborted');
		});
		const file = makeFileMock();

		const out = await shapeAttachments({
			document: { fileId: 'doc-err', mimeType: 'application/pdf', fileName: 'report.pdf' },
			caption: 'read',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.images).toEqual([]);
		expect(out.text).toBe('read\n\n"report.pdf" could not be downloaded (stream aborted)');
		expect(file).not.toHaveBeenCalled();
	});

	it('non-image document download failure with a non-Error and omitted metadata falls back to "file"', async () => {
		const load = vi.fn<TelegramMediaLoader>(async () => {
			throw 'E_TIMEOUT';
		});
		const file = makeFileMock();

		const out = await shapeAttachments({
			document: { fileId: 'doc-raw' },
			caption: '',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.text).toBe('"file" could not be downloaded (E_TIMEOUT)');
		expect(file).not.toHaveBeenCalled();
	});

	it('document with omitted fileName and omitted mimeType lands as "file" with application/octet-stream', async () => {
		const bytes = Buffer.from('raw-bytes');
		const load = makeLoader(bytes);
		const file = makeFileMock();

		const out = await shapeAttachments({
			document: { fileId: 'doc-anon' },
			caption: 'inspect',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(file).toHaveBeenCalledTimes(1);
		expect(file).toHaveBeenCalledWith('s1', {
			name: 'file',
			mediaType: 'application/octet-stream',
			data: bytes.toString('base64')
		});
		expect(out.images).toEqual([]);
		expect(out.text).toBe(`Attached files:\n- ${LANDED_PATH}\n\ninspect`);
	});

	it('document with empty-string mimeType lands with application/octet-stream', async () => {
		const bytes = Buffer.from('bin');
		const load = makeLoader(bytes);
		const file = makeFileMock();

		await shapeAttachments({
			document: { fileId: 'doc-empty-mime', fileName: 'blob.bin', mimeType: '' },
			caption: '',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(file).toHaveBeenCalledWith('s1', {
			name: 'blob.bin',
			mediaType: 'application/octet-stream',
			data: bytes.toString('base64')
		});
	});

	it('document landing failures format both plain Error messages and non-Error values', async () => {
		const load = makeLoader();
		const plainErrFile = vi.fn<DsiClient['file']>(async () => {
			throw new Error('disk full');
		});
		const out1 = await shapeAttachments({
			document: { fileId: 'd1', fileName: 'a.txt', mimeType: 'text/plain' },
			caption: 'x',
			client: { file: plainErrFile },
			sessionId: 's1',
			load
		});
		expect(out1.text).toBe('x\n\n"a.txt" could not be landed (disk full)');

		const nonErrFile = vi.fn<DsiClient['file']>(async () => {
			throw 'unexpected failure';
		});
		const out2 = await shapeAttachments({
			document: { fileId: 'd2', fileName: 'b.txt', mimeType: 'text/plain' },
			caption: '',
			client: { file: nonErrFile },
			sessionId: 's1',
			load
		});
		expect(out2.text).toBe('"b.txt" could not be landed (unexpected failure)');
	});

	it('skips document when loaded bytes.length exceeds 20 MB even if reported size is smaller', async () => {
		const oversizedBuf = Buffer.alloc(TELEGRAM_FILE_CAP_BYTES + 1);
		const load = makeLoader(oversizedBuf, 10);
		const file = makeFileMock();

		const out = await shapeAttachments({
			document: { fileId: 'huge', fileName: 'huge.bin', mimeType: 'application/octet-stream' },
			caption: '',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(file).not.toHaveBeenCalled();
		expect(out.text).toBe('"huge.bin" is over 20 MB — not attached');
	});

	it('combines a photo download failure note with a landed document in the same prompt', async () => {
		const load = vi.fn<TelegramMediaLoader>(async (fileId) => {
			if (fileId === 'ph-bad') throw new Error('photo gone');
			return { bytes: Buffer.from('ok'), size: 2 };
		});
		const file = makeFileMock('/ws/.telegram-inbox/notes.txt');

		const out = await shapeAttachments({
			photo: { fileId: 'ph-bad' },
			document: { fileId: 'doc-ok', fileName: 'notes.txt', mimeType: 'text/plain' },
			caption: 'both',
			client: { file },
			sessionId: 's1',
			load
		});

		expect(out.images).toEqual([]);
		expect(out.text).toBe(
			'Attached files:\n- /ws/.telegram-inbox/notes.txt\n\nboth\n\nphoto could not be downloaded (photo gone)'
		);
	});
});
