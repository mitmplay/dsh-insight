// @vitest-environment node
/**
 * /api/asr and /api/asr/status (ADR-0158 D1, Task 1.3-T): the handlers called directly with
 * `new Request(...)` (the api-config-route pattern). `transcribeDesk` is mocked; everything else
 * is the real module. A temp DSI_HOME with a fake whisper-cli on PATH — never ~/.dsi, never the network.
 */
const home = await vi.hoisted(async () => {
	const fs = await import('node:fs');
	const dir = `${process.env.TMPDIR ?? '/tmp'}/asr-route-home-${process.pid}-${Date.now()}`;
	fs.mkdirSync(`${dir}/bin`, { recursive: true });
	fs.writeFileSync(`${dir}/bin/whisper-cli`, '#!/bin/sh\nexit 0\n');
	fs.chmodSync(`${dir}/bin/whisper-cli`, 0o755);
	fs.writeFileSync(`${dir}/ggml-test.bin`, 'lala');
	fs.writeFileSync(`${dir}/settings.yaml`, `voice:\n  model: ${dir}/ggml-test.bin\n`);
	process.env.DSI_HOME = dir;
	process.env.DSI_CONFIG_PATH = `${dir}/settings.yaml`;
	process.env.PATH = `${dir}/bin:${process.env.PATH ?? ''}`;
	return dir;
});

const seam = vi.hoisted(() => ({ transcribeDesk: vi.fn() }));

vi.mock('$lib/server/desk-asr', async (importOriginal) => {
	const orig = await importOriginal<typeof import('../../src/lib/server/desk-asr')>();
	return { ...orig, transcribeDesk: seam.transcribeDesk };
});

import { rmSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetVoiceProbeCache } from '@deepseek-insight/chat-bridge/voice-note.ts';
import { DESK_BODY_LIMIT } from '../../src/lib/server/desk-asr';
import { POST } from '../../src/routes/api/asr/+server';
import { GET } from '../../src/routes/api/asr/status/+server';

const post = (url: string, init?: RequestInit) => POST({ request: new Request(url, init), url: new URL(url) } as unknown as Parameters<typeof POST>[0]);

beforeEach(() => {
	resetVoiceProbeCache();
	seam.transcribeDesk.mockReset();
});

afterAll(() => {
	rmSync(home, { recursive: true, force: true });
});

describe('GET /api/asr/status (AC9)', () => {
	it('200 with on, detail, maxSeconds 180 and budgetMs 90000 — the fake whisper-cli is on PATH', async () => {
		const res = await GET(new Request('http://dsi/api/asr/status') as unknown as Parameters<typeof GET>[0]);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ on: true, detail: 'on (whisper-cli, model ggml-test.bin)', maxSeconds: 180, budgetMs: 90000 });
	});
});

describe('POST /api/asr (AC10)', () => {
	it('hands the bytes, seconds and the parsed voice block to transcribeDesk; each result maps to its code', async () => {
		const cases = [
			[{ ok: true as const, text: 'open slack', seconds: 3 }, 200, { ok: true, text: 'open slack', seconds: 3 }],
			[{ ok: false as const, reason: 'too-long' as const }, 413, { ok: false, reason: 'too-long' }],
			[{ ok: false as const, reason: 'engine-missing' as const, detail: 'whisper-cli not found on PATH' }, 503, { ok: false, reason: 'engine-missing', detail: 'whisper-cli not found on PATH' }],
			[{ ok: false as const, reason: 'budget' as const }, 504, { ok: false, reason: 'budget' }],
			[{ ok: false as const, reason: 'empty' as const }, 422, { ok: false, reason: 'empty' }],
			[{ ok: false as const, reason: 'failed' as const }, 500, { ok: false, reason: 'failed' }]
		];
		for (const [result, code, body] of cases) {
			seam.transcribeDesk.mockResolvedValueOnce(result);
			const res = await post('http://dsi/api/asr?seconds=3', { method: 'POST', body: 'OggS-bytes' });
			expect(res.status).toBe(code);
			expect(await res.json()).toEqual(body);
		}
			const [bytes, seconds, doc] = seam.transcribeDesk.mock.calls[0]!;
			expect(Buffer.isBuffer(bytes) && bytes.toString()).toBe('OggS-bytes');
			expect(seconds).toBe(3);
			expect(doc).toEqual({ voice: { model: `${home}/ggml-test.bin` } });
	});
});

describe('POST /api/asr — the guards (AC11)', () => {
	it('a content-length over DESK_BODY_LIMIT → 413 and the transcriber is never called', async () => {
		const res = await post('http://dsi/api/asr?seconds=3', { method: 'POST', body: 'tiny', headers: { 'content-length': String(DESK_BODY_LIMIT + 1) } });
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ ok: false, reason: 'too-long', detail: 'body over the desk limit' });
		expect(seam.transcribeDesk).not.toHaveBeenCalled();
	});

	it('a body over DESK_BODY_LIMIT in bytes → 413 and the transcriber is never called', async () => {
		const res = await post('http://dsi/api/asr', { method: 'POST', body: new Uint8Array(DESK_BODY_LIMIT + 1) });
		expect(res.status).toBe(413);
		expect(seam.transcribeDesk).not.toHaveBeenCalled();
	});

	it('a transcriber that throws → 500 { ok:false, reason:failed } with the message tail; no unhandled rejection', async () => {
		seam.transcribeDesk.mockRejectedValueOnce(new Error('boom'));
		const res = await post('http://dsi/api/asr?seconds=2', { method: 'POST', body: 'abc' });
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ ok: false, reason: 'failed', detail: 'boom' });
	});

	it('?seconds=abc and no param → undefined is passed', async () => {
		seam.transcribeDesk.mockResolvedValue({ ok: false, reason: 'empty' });
		await post('http://dsi/api/asr?seconds=abc', { method: 'POST', body: 'abc' });
		await post('http://dsi/api/asr', { method: 'POST', body: 'abc' });
		expect(seam.transcribeDesk.mock.calls.map((c) => c[1])).toEqual([undefined, undefined]);
	});
});
