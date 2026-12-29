/**
 * voice-shelf unit tests — ADR-0156 The Voice Shelf (2.1-T, 2.2-T).
 * Every effect is faked: no brew, no network, no real binary except AC18 (the one
 * conditional row, which runs only when whisper-cli is on PATH). HOME and DSI_HOME are
 * pointed at temp dirs, so resolveAsset never resolves to the operator's ~/.dsi and the
 * real model is never read or written (BC-9, BC-12).
 */
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveAsset } from '@deepseek-insight/chat-bridge/home.js';
import { findWhisperBin, resetVoiceProbeCache, resolveVoiceSettings, transcribeVoice } from '@deepseek-insight/chat-bridge/voice-note.js';
import { ENGINE_BREW, ENGINE_HINTS, SMOKE_CLIP, VOICE_MODEL, ensureVoice, planVoice, voiceHint } from '../../bin/lib/voice-shelf.mjs';

const realHome = process.env.HOME;
let home = '';
/** every temp dir made by a test, removed after it */
let roots: string[] = [];
const keep = <T extends string>(p: T): T => {
	roots.push(p);
	return p;
};
beforeAll(() => {
	// os.homedir() reads $HOME: pointed at a temp dir, resolveAsset's shared probe (<home>/.dsi/…) never finds the real model.
	home = mkdtempSync(join(tmpdir(), 'voice-shelf-home-'));
	process.env.HOME = home;
});
afterAll(() => {
	process.env.HOME = realHome;
	rmSync(home, { recursive: true, force: true });
});
afterEach(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
	roots = [];
	resetVoiceProbeCache();
	vi.unstubAllEnvs();
});
const tmp = (prefix: string) => keep(mkdtempSync(join(tmpdir(), prefix)));

/** A 0755 empty file named `name` in a fresh dir; returns the dir (ready for PATH). */
const binDirWith = (prefix: string, ...names: string[]): string => {
	const dir = tmp(prefix);
	for (const name of names) {
		const p = join(dir, name);
		writeFileSync(p, '');
		chmodSync(p, 0o755);
	}
	return dir;
};
/** env with a given PATH and DSI_HOME typed to a FRESH temp floor (one per call, so no row inherits another's installed model). */
const envFor = (path: string): Record<string, string | undefined> => ({ PATH: path, DSI_HOME: keep(mkdtempSync(join(tmpdir(), 'vs-floor-'))) });

const fakeSh = () => {
	const cmds: string[] = [];
	const sh = vi.fn((cmd: string) => {
		cmds.push(cmd);
		return { status: 0 };
	});
	return { sh, cmds };
};
const chunkedFetch = (chunks: number, size = 16) =>
	vi.fn(async () => ({
		ok: true,
		status: 200,
		statusText: 'OK',
		body: (async function* () {
			for (let i = 0; i < chunks; i++) yield Buffer.alloc(size);
		})()
	}));
const pinnedVerify = () => vi.fn(async () => ({ bytes: VOICE_MODEL.bytes, sha256: VOICE_MODEL.sha256 }));
const okTranscribe = (text = 'voice test') => vi.fn(async () => ({ ok: true as const, text }));
const lines = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls.map((c) => String(c[0]));

describe('the smoke clip (2.1-T)', () => {
	it('(AC17) bin/lib/assets/voice-smoke.wav is RIFF/WAVE, 16 kHz mono 16-bit PCM (byte rate 32000), 1 000–100 000 bytes', () => {
		const b = readFileSync(SMOKE_CLIP);
		expect(b.subarray(0, 4).toString('ascii')).toBe('RIFF');
		expect(b.subarray(8, 12).toString('ascii')).toBe('WAVE');
		expect(b.subarray(12, 16).toString('ascii')).toBe('fmt ');
		expect(b.readUInt16LE(20)).toBe(1); // PCM
		expect(b.readUInt16LE(22)).toBe(1); // channels
		expect(b.readUInt32LE(24)).toBe(16000); // sample rate
		expect(b.readUInt32LE(28)).toBe(32000); // byte rate
		expect(b.readUInt16LE(32)).toBe(2); // block align
		expect(b.readUInt16LE(34)).toBe(16); // bits per sample
		expect(b.length).toBeGreaterThanOrEqual(1000);
		expect(b.length).toBeLessThanOrEqual(100_000);
	});
});

describe('the smoke clip through the real pipeline (2.1-T, AC18 — the one conditional row)', () => {
	const whisper = findWhisperBin(process.env);
	const model = resolveVoiceSettings({}).model;
	const ready = whisper !== null && statSync(model, { throwIfNoEntry: false })?.isFile() === true;
	const it18 = ready ? it : it.skip;
	it18(
		ready
			? '(AC18) transcribeVoice on the committed clip with the real whisper-cli → ok:true and non-empty text'
			: `(AC18) SKIPPED — ${whisper === null ? 'whisper-cli is not on PATH' : `the model is absent at ${model}`}; the real smoke transcription cannot run on this machine (the ONE allowed skip, BC-3)`,
		async () => {
			const r = await transcribeVoice(readFileSync(SMOKE_CLIP), { settings: { model } });
			expect(r.ok).toBe(true);
			if (r.ok) expect(r.text.trim()).not.toBe('');
		},
		120_000
	);
});

describe('VOICE_MODEL — the pin lives once (AC19, ADR-0156 D7)', () => {
	it('(AC19) bytes, sha256 and url are the pinned values', () => {
		expect(VOICE_MODEL.bytes).toBe(147951465);
		expect(VOICE_MODEL.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(VOICE_MODEL.sha256).toBe('60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe');
		expect(VOICE_MODEL.url.startsWith('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/')).toBe(true);
		expect(VOICE_MODEL.file).toBe('ggml-base.bin');
		expect(ENGINE_BREW).toEqual(['whisper-cpp', 'ffmpeg']);
		expect(Object.keys(ENGINE_HINTS).sort()).toEqual(['darwin', 'linux']);
	});
});

describe('planVoice — pure (AC20–AC23)', () => {
	it('(AC20) both binaries absent, hasBrew true → engine install', () => {
		const env = envFor(binDirWith('vs-empty-'));
		expect(planVoice({ env, settings: {}, targetExists: false, hasBrew: true }).engine).toBe('install');
	});
	it('(AC21) absent, hasBrew false → missing', () => {
		const env = envFor(binDirWith('vs-empty-'));
		expect(planVoice({ env, settings: {}, targetExists: false, hasBrew: false }).engine).toBe('missing');
	});
	it('(AC22) both present → already, whatever brew says', () => {
		const env = envFor(binDirWith('vs-bin-', 'whisper-cli', 'ffmpeg'));
		expect(planVoice({ env, settings: {}, targetExists: false, hasBrew: false }).engine).toBe('already');
	});
	it('(AC23) model present → already, absent → download; target is resolveAsset(models/ggml-base.bin, env) under the temp DSI_HOME', () => {
		const env = envFor(binDirWith('vs-bin-', 'whisper-cli'));
		const target = resolveAsset('models/ggml-base.bin', env);
		expect(target).toBe(join(env.DSI_HOME!, 'models', 'ggml-base.bin'));
		expect(target.startsWith(home)).toBe(false); // never the operator's ~/.dsi
		const p = planVoice({ env, settings: {}, targetExists: true, hasBrew: false });
		expect(p.model).toBe('already');
		expect(p.target).toBe(target);
		expect(planVoice({ env, settings: {}, targetExists: false, hasBrew: false }).model).toBe('download');
		// whisper without ffmpeg is still an engine gap
		expect(p.engine).toBe('missing');
	});
});

describe('voiceHint — pure (AC24, AC25)', () => {
	it('(AC24) PATH without whisper → the one line naming the flag', () => {
		expect(voiceHint({}, envFor(binDirWith('vs-nopath-')))).toBe('dsi dsh: voice notes are off — whisper-cli not found on PATH. Run: dsi dsh --voice');
	});
	it('(AC25) a temp model file + a fake whisper-cli on PATH → empty string', () => {
		const dir = tmp('vs-on-');
		const model = join(dir, 'ggml-base.bin');
		writeFileSync(model, 'model');
		const env = envFor(binDirWith('vs-bin-', 'whisper-cli'));
		expect(voiceHint({ voice: { model } }, env)).toBe('');
	});
});

describe('ensureVoice — every path returns the report, never throws (AC26–AC30)', () => {
	it('(AC26) end-to-end happy path, all faked: brew install → download → verify → rename → smoke → ok', async () => {
		const env = envFor(binDirWith('vs-empty-'));
		const { sh, cmds } = fakeSh();
		const fetch = chunkedFetch(3);
		const verify = pinnedVerify();
		const transcribe = okTranscribe();
		const log = vi.fn();
		const warn = vi.fn();
		const r = await ensureVoice({ env, sh, fetch, verify, transcribe, log, warn });
		expect(r).toEqual({ ok: true, engine: 'install', model: 'download', smoke: { ok: true, text: 'voice test' }, error: null });
		expect(cmds).toEqual(['command -v brew', 'brew install whisper-cpp ffmpeg']);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch.mock.calls[0]![0]).toBe(VOICE_MODEL.url);
		const target = resolveAsset('models/ggml-base.bin', env);
		expect(existsSync(target)).toBe(true);
		expect(existsSync(`${target}.part`)).toBe(false);
		expect(readdirSync(join(target, '..')).filter((n) => n.endsWith('.part'))).toEqual([]);
		expect(lines(log)).toEqual([
			'dsi dsh: installing whisper-cpp and ffmpeg (brew install whisper-cpp ffmpeg)',
			`dsi dsh: downloaded 16 / ${VOICE_MODEL.bytes}`,
			`dsi dsh: downloaded 32 / ${VOICE_MODEL.bytes}`,
			`dsi dsh: downloaded 48 / ${VOICE_MODEL.bytes}`,
			`dsi dsh: model installed — ${target}`,
			'dsi dsh: voice notes ready — smoke heard "voice test"'
		]);
		expect(warn).not.toHaveBeenCalled();
		expect(transcribe).toHaveBeenCalledWith(readFileSync(SMOKE_CLIP), { settings: { model: target } });
	});

	it('(AC27) sha mismatch → .part unlinked, ok:false, warn carries expected and actual', async () => {
		const env = envFor(binDirWith('vs-bin-', 'whisper-cli', 'ffmpeg'));
		const verify = vi.fn(async () => ({ bytes: VOICE_MODEL.bytes, sha256: 'f'.repeat(64) }));
		const warn = vi.fn();
		const r = await ensureVoice({ env, sh: fakeSh().sh, fetch: chunkedFetch(2), verify, transcribe: okTranscribe(), log: vi.fn(), warn });
		expect(r.ok).toBe(false);
		expect(r.error).toContain('pin');
		const target = resolveAsset('models/ggml-base.bin', env);
		expect(existsSync(target)).toBe(false);
		expect(existsSync(`${target}.part`)).toBe(false);
		const w = lines(warn).join('\n');
		expect(w).toContain('expected');
		expect(w).toContain('actual');
		expect(w).toContain(VOICE_MODEL.sha256);
		expect(w).toContain('f'.repeat(64));
	});

	it('(AC28) engine missing and no brew → ok:false, fetch never called, warn carries apt-get', async () => {
		const env = envFor(binDirWith('vs-empty-'));
		const fetch = chunkedFetch(1);
		const transcribe = okTranscribe();
		const warn = vi.fn();
		const r = await ensureVoice({ env, sh: () => ({ status: 1 }), fetch, transcribe, verify: pinnedVerify(), log: vi.fn(), warn });
		expect(r).toEqual({ ok: false, engine: 'missing', model: 'download', smoke: { ok: false }, error: expect.any(String) });
		expect(fetch).not.toHaveBeenCalled();
		expect(transcribe).not.toHaveBeenCalled();
		expect(lines(warn).length).toBe(1);
		expect(lines(warn)[0]).toContain('apt-get');
	});

	it('(AC29) smoke returns {ok:false, reason:"empty"} → ok:false, warn carries empty', async () => {
		const dir = tmp('vs-model-');
		mkdirSync(join(dir, 'models'));
		writeFileSync(join(dir, 'models', 'ggml-base.bin'), 'model');
		const env = { PATH: binDirWith('vs-bin-', 'whisper-cli', 'ffmpeg'), DSI_HOME: dir };
		const warn = vi.fn();
		const log = vi.fn();
		const r = await ensureVoice({ env, sh: fakeSh().sh, fetch: chunkedFetch(1), verify: pinnedVerify(), transcribe: async () => ({ ok: false as const, reason: 'empty' as const }), log, warn });
		expect(r).toEqual({ ok: false, engine: 'already', model: 'already', smoke: { ok: false, reason: 'empty' }, error: 'smoke test empty' });
		expect(lines(warn).join('\n')).toContain('empty');
		expect(lines(log)).toEqual([]);
	});

	it('(AC30) transcribe throws → caught, ok:false, never rejects', async () => {
		const dir = tmp('vs-model-');
		mkdirSync(join(dir, 'models'));
		writeFileSync(join(dir, 'models', 'ggml-base.bin'), 'model');
		const env = { PATH: binDirWith('vs-bin-', 'whisper-cli', 'ffmpeg'), DSI_HOME: dir };
		const warn = vi.fn();
		const r = await ensureVoice({ env, sh: fakeSh().sh, fetch: chunkedFetch(1), verify: pinnedVerify(), transcribe: async () => { throw new Error('engine died'); }, log: vi.fn(), warn });
		expect(r.ok).toBe(false);
		expect(r.error).toBe('engine died');
		expect(lines(warn)[0]).toContain('engine died');
	});

	it('a fetch that fails mid-stream → .part unlinked, ok:false, warn names the error; nothing left behind', async () => {
		const env = envFor(binDirWith('vs-bin-', 'whisper-cli', 'ffmpeg'));
		const fetch = vi.fn(async () => ({ ok: false, status: 503, statusText: 'Service Unavailable', body: null }));
		const warn = vi.fn();
		const r = await ensureVoice({ env, sh: fakeSh().sh, fetch, verify: pinnedVerify(), transcribe: okTranscribe(), log: vi.fn(), warn });
		expect(r.ok).toBe(false);
		expect(r.error).toContain('503');
		expect(existsSync(`${resolveAsset('models/ggml-base.bin', env)}.part`)).toBe(false);
		expect(lines(warn)[0]).toContain('503');
	});
});
