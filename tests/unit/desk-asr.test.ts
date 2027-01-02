// @vitest-environment node
/**
 * desk-asr (ADR-0158 D1/D2, Task 1.2-T): the desk's one home for the cap, the budget, the
 * status, the per-call seam and the HTTP mapping. Everything runs under a temp DSI_HOME
 * with a fake whisper-cli — no test touches the network or the real ~/.dsi.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// vi.hoisted cannot touch the imports above. The model file must EXIST before chat-bridge evaluates
// DEFAULT_MODEL: resolveAsset falls back to the shared ~/.dsi/models when the floor's own file is absent.
const home = await vi.hoisted(async () => {
	process.env.DSI_HOME = `${process.env.TMPDIR ?? '/tmp'}/desk-asr-home-${process.pid}-${Date.now()}`;
	const fs = await import('node:fs');
	fs.mkdirSync(`${process.env.DSI_HOME}/models`, { recursive: true });
	fs.writeFileSync(`${process.env.DSI_HOME}/models/ggml-base.bin`, 'lala');
	return process.env.DSI_HOME;
});

import { resetVoiceProbeCache, type VoiceResult } from '@deepseek-insight/chat-bridge/voice-note.ts';
import { DESK_BUDGET_MS, DESK_BODY_LIMIT, DESK_MAX_SECONDS, deskAsrStatus, httpStatusFor, isBlankTranscript, transcribeDesk } from '../../src/lib/server/desk-asr';

let tmp: string;
let binDir: string;
let emptyDir: string;
let model: string;

beforeEach(() => {
	resetVoiceProbeCache();
	tmp = mkdtempSync(join(tmpdir(), 'desk-asr-'));
	binDir = join(tmp, 'bin');
	emptyDir = join(tmp, 'empty');
	mkdirSync(binDir);
	mkdirSync(emptyDir);
	const bin = join(binDir, 'whisper-cli');
	writeFileSync(bin, '#!/bin/sh\nexit 0\n');
	chmodSync(bin, 0o755);
	// the default model lives at <DSI_HOME>/models/ggml-base.bin — the temp home makes `{}` resolve here
	rmSync(home, { recursive: true, force: true });
	mkdirSync(join(home, 'models'), { recursive: true });
	model = join(home, 'models', 'ggml-base.bin');
	writeFileSync(model, 'lala');
});

afterEach(() => {
	resetVoiceProbeCache();
	rmSync(tmp, { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
});

describe('deskAsrStatus (AC5)', () => {
	it('a fake whisper-cli on PATH and a model file → on, with the desk cap and budget', () => {
		expect(deskAsrStatus({}, { PATH: binDir })).toEqual({ on: true, detail: 'on (whisper-cli, model ggml-base.bin)', maxSeconds: 180, budgetMs: 90000 });
	});

	it('neither binary nor model → off, and the detail names what is missing', () => {
		const noBin = deskAsrStatus({}, { PATH: emptyDir });
		expect(noBin.on).toBe(false);
		expect(noBin.detail).toContain('whisper-cli');
		const noModel = deskAsrStatus({ voice: { model: join(tmp, 'gone.bin') } }, { PATH: binDir });
		expect(noModel.on).toBe(false);
		expect(noModel.detail).toContain('model missing at');
	});
});

describe('httpStatusFor (AC6) — all seven outcomes', () => {
	it('ok 200 · too-long 413 · engine-missing 503 · model-missing 503 · budget 504 · empty 422 · failed 500', () => {
		const cases: [VoiceResult, number][] = [
			[{ ok: true, text: 'x' }, 200],
			[{ ok: false, reason: 'too-long' }, 413],
			[{ ok: false, reason: 'engine-missing' }, 503],
			[{ ok: false, reason: 'model-missing' }, 503],
			[{ ok: false, reason: 'budget' }, 504],
			[{ ok: false, reason: 'empty' }, 422],
			[{ ok: false, reason: 'failed' }, 500]
		];
		for (const [result, code] of cases) expect(httpStatusFor(result)).toBe(code);
	});
});

describe('transcribeDesk (AC7)', () => {
	it('hands the seam (bytes, settings, seconds, DESK_MAX_SECONDS, DESK_BUDGET_MS) and returns its result verbatim', async () => {
		const bytes = Buffer.from('OggS');
		const fake = vi.fn(async () => ({ ok: true as const, text: 'halo' }));
		const r = await transcribeDesk(bytes, 42, { voice: { language: 'id' } }, { transcribe: fake });
		expect(fake).toHaveBeenCalledTimes(1);
		expect(fake).toHaveBeenCalledWith(bytes, { settings: { model, language: 'id' }, seconds: 42, maxSeconds: 180, budgetMs: 90000 });
		expect(r).toEqual({ ok: true, text: 'halo' });
	});

	it('a seam that throws rejects the promise — the route catches (AC11)', async () => {
		const boom = new Error('engine exploded');
		await expect(transcribeDesk(Buffer.alloc(1), 1, {}, { transcribe: async () => { throw boom; } })).rejects.toBe(boom);
	});
});

describe('the constants (AC8)', () => {
	it('DESK_MAX_SECONDS 180 · DESK_BUDGET_MS 90000 · DESK_BODY_LIMIT 20 MiB', () => {
		expect(DESK_MAX_SECONDS).toBe(180);
		expect(DESK_BUDGET_MS).toBe(90000);
		expect(DESK_BODY_LIMIT).toBe(20 * 1024 * 1024);
	});

	it('no other file under src/ carries the literal `maxSeconds: 180`', () => {
		const root = join(import.meta.dirname, '../../src');
		const hits: string[] = [];
		const walk = (dir: string): void => {
			for (const name of readdirSync(dir)) {
				const p = join(dir, name);
				if (statSync(p).isDirectory()) {
					walk(p);
					continue;
				}
				if (p.endsWith('desk-asr.ts')) continue;
				if (/\.(ts|js|svelte)$/.test(p) && readFileSync(p, 'utf8').includes('maxSeconds: 180')) hits.push(p);
			}
		};
		walk(root);
		expect(hits).toEqual([]);
	});
});

// ADR-0158 D1 (amended 2027-01-02): whisper prints a token for no speech — observed live through the door.
describe('isBlankTranscript (ADR-0158 D1, amended 2027-01-02)', () => {
	it("whisper's no-speech tokens are blank; a real transcript is not", () => {
		for (const t of ['[BLANK_AUDIO]', '(silence)', '*blank audio*', 'BLANK_AUDIO', '  ( nothing )  ']) expect(isBlankTranscript(t), t).toBe(true);
		for (const t of ['hello', 'you', 'Voice test 123.', 'blank page']) expect(isBlankTranscript(t), t).toBe(false);
	});
	it('transcribeDesk maps a blank transcript to empty, keeping the seconds', async () => {
		const r = await transcribeDesk(Buffer.alloc(1), 2, {}, { transcribe: async () => ({ ok: true, text: '[BLANK_AUDIO]', seconds: 2 }) });
		expect(r).toEqual({ ok: false, reason: 'empty', seconds: 2 });
	});
});

