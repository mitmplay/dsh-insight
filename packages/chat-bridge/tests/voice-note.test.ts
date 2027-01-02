import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_MODEL,
  VOICE_BUDGET_MS,
  VOICE_MAX_S,
  VOICE_TMP_PREFIX,
  VOICE_TMP_STALE_MS,
  WHISPER_BINS,
  VOICE_ENABLE_HINT,
  VOICE_INSTALL_CMD,
  findWhisperBin,
  resetVoiceProbeCache,
  resolveVoiceSettings,
  transcribeVoice,
  voiceNoteLine,
  voiceReplyText,
  voiceStatus,
  type SpawnFn,
  type VoiceResult,
} from '../src/voice-note.ts';

/** A scripted child: stream-shaped stdin/stdout/stderr, records kill(). */
class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill(): boolean {
    this.killed = true;
    return true;
  }
}

const BYTES = Buffer.from('OggS-not-really-an-ogg');
const WAV_ARG = /dsi-voice-\d+-\d+\.wav$/;

/** A fake `spawn` that hands out one FakeChild per command, keyed by basename, and records the argv — plus, at spawn time, whether the wav path in argv exists and with what mode. */
function harness() {
  const calls: { cmd: string; args: string[]; wav?: { path: string; existed: boolean; mode: number } }[] = [];
  const children: Record<string, FakeChild> = {};
  const spawn: SpawnFn = (cmd, args) => {
    const wavPath = args.find((a) => WAV_ARG.test(a));
    const entry = { cmd, args, ...(wavPath === undefined ? {} : { wav: { path: wavPath, existed: existsSync(wavPath), mode: statSync(wavPath).mode & 0o777 } }) };
    calls.push(entry);
    const c = new FakeChild();
    children[basename(cmd)] = c;
    return c as unknown as ChildProcess;
  };
  const ff = (): FakeChild => children['ffmpeg']!;
  const w = (): FakeChild => children['whisper-cli'] ?? children['whisper-cpp']!;
  /** ffmpeg closing 0 is what spawns whisper. */
  const ffDone = (): void => {
    ff().emit('close', 0);
  };
  const finish = (code: number, out = '', err = ''): void => {
    ffDone();
    if (out !== '') w().stdout.write(out);
    if (err !== '') w().stderr.write(err);
    w().emit('close', code);
  };
  return { calls, children, spawn, ff, w, finish, ffDone };
}

let tmp: string;
let binDir: string;
let emptyDir: string;
let model: string;

beforeEach(() => {
  resetVoiceProbeCache();
  tmp = mkdtempSync(join(tmpdir(), 'voice-note-'));
  binDir = join(tmp, 'bin');
  emptyDir = join(tmp, 'empty');
  mkdirSync(binDir);
  mkdirSync(emptyDir);
  for (const name of WHISPER_BINS) {
    writeFileSync(join(binDir, name), '#!/bin/sh\nexit 0\n');
    chmodSync(join(binDir, name), 0o755);
  }
  model = join(tmp, 'ggml-test.bin');
  writeFileSync(model, 'lala');
});

afterEach(() => {
  resetVoiceProbeCache();
  vi.useRealTimers();
  rmSync(tmp, { recursive: true, force: true });
});

const okEnv = (): { PATH: string } => ({ PATH: binDir });
const settings = (): { model: string } => ({ model });
/** Every call in this suite keeps the engine's temp file inside the scratch dir. */
const opts = (o: Parameters<typeof transcribeVoice>[1]): Parameters<typeof transcribeVoice>[1] => ({ tmpDir: tmp, ...o });

describe('voice-note (ADR-0126)', () => {
  describe('transcribeVoice — the ok path and the prompt line', () => {
    it('(1) ok → { ok: true, seconds: 12, text }; ffmpeg writes a 0600 dsi-voice-*.wav from stdin, whisper reads THAT FILE (-f <path>, never -), and the wav is gone afterwards', async () => {
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), seconds: 12, spawn: h.spawn, env: okEnv() }));
      expect(h.calls.map((c) => basename(c.cmd))).toEqual(['ffmpeg']);
      const wav = h.calls[0]!.wav!;
      expect(wav.path.startsWith(tmp)).toBe(true);
      expect(basename(wav.path).startsWith(VOICE_TMP_PREFIX)).toBe(true);
      expect(wav.mode).toBe(0o600);
      expect(h.calls[0]!.args).toEqual(['-hide_banner', '-loglevel', 'error', '-y', '-i', 'pipe:0', '-ar', '16000', '-ac', '1', '-f', 'wav', wav.path]);
      expect(h.ff().stdin.writableEnded).toBe(true);
      expect(h.ff().stdin.read()?.toString()).toBe(BYTES.toString());
      h.finish(0, '  open slack\n');
      expect(h.calls.map((c) => basename(c.cmd))).toEqual(['ffmpeg', 'whisper-cli']);
      expect(h.calls[1]!.cmd).toBe(join(binDir, 'whisper-cli'));
      expect(h.calls[1]!.args).toEqual(['-m', model, '-nt', '-f', wav.path]);
      expect(h.calls[1]!.wav).toEqual({ path: wav.path, existed: true, mode: 0o600 });
      const r = await p;
      expect(r).toEqual({ ok: true, seconds: 12, text: 'open slack' });
      expect(voiceNoteLine(r)).toBe('Voice note (12 s): "open slack"');
      expect(existsSync(wav.path)).toBe(false);
    });

    it('(1b) a pinned language adds -l <language> after the file; a whisper-cpp-only PATH spawns whisper-cpp', async () => {
      const h = harness();
      rmSync(join(binDir, 'whisper-cli'));
      const p = transcribeVoice(BYTES, opts({ settings: { model, language: 'id' }, spawn: h.spawn, env: okEnv() }));
      h.finish(0, 'halo');
      expect(h.calls[1]!.cmd).toBe(join(binDir, 'whisper-cpp'));
      expect(h.calls[1]!.args).toEqual(['-m', model, '-nt', '-f', h.calls[0]!.wav!.path, '-l', 'id']);
      expect(await p).toEqual({ ok: true, text: 'halo' });
    });

    it('(2) no seconds → the line has no duration', async () => {
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), spawn: h.spawn, env: okEnv() }));
      h.finish(0, 'open slack');
      const r = await p;
      expect(r).toEqual({ ok: true, text: 'open slack' });
      expect(r).not.toHaveProperty('seconds');
      expect(voiceNoteLine(r)).toBe('Voice note: "open slack"');
    });
  });

  describe('transcribeVoice — failure order before any spawn (A2)', () => {
    it('(3) seconds 121 → too-long; spawn is never called; 120 still proceeds', async () => {
      const h = harness();
      const r = await transcribeVoice(BYTES, opts({ settings: settings(), seconds: 121, spawn: h.spawn, env: okEnv() }));
      expect(r).toEqual({ ok: false, seconds: 121, reason: 'too-long' });
      expect(h.calls).toEqual([]);
      expect(VOICE_MAX_S).toBe(120);
      const p = transcribeVoice(BYTES, opts({ settings: settings(), seconds: 120, spawn: h.spawn, env: okEnv() }));
      h.finish(0, 'x');
      expect((await p).ok).toBe(true);
    });

    it('(4) PATH with no whisper binary → engine-missing; spawn is never called, no temp file is created', async () => {
      const h = harness();
      const r = await transcribeVoice(BYTES, opts({ settings: settings(), seconds: 12, spawn: h.spawn, env: { PATH: emptyDir } }));
      expect(r).toEqual({ ok: false, seconds: 12, reason: 'engine-missing' });
      expect(h.calls).toEqual([]);
      expect(tmpFiles()).toEqual([]);
    });

    it('(5) model path absent (or a directory) → model-missing with the path as detail; spawn is never called', async () => {
      const h = harness();
      const r = await transcribeVoice(BYTES, opts({ settings: { model: join(tmp, 'nope.bin') }, seconds: 12, spawn: h.spawn, env: okEnv() }));
      expect(r).toEqual({ ok: false, seconds: 12, reason: 'model-missing', detail: join(tmp, 'nope.bin') });
      const r2 = await transcribeVoice(BYTES, opts({ settings: { model: tmp }, spawn: h.spawn, env: okEnv() }));
      expect(r2).toEqual({ ok: false, reason: 'model-missing', detail: tmp });
      expect(h.calls).toEqual([]);
    });
  });

  describe('transcribeVoice — after the spawn (the temp wav is unlinked on EVERY exit)', () => {
    it('(6a) the timer expires while ffmpeg runs → budget, ffmpeg killed, whisper never spawned, wav gone, a late close is ignored', async () => {
      vi.useFakeTimers();
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), seconds: 12, spawn: h.spawn, env: okEnv(), budgetMs: 1000 }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(await p).toEqual({ ok: false, seconds: 12, reason: 'budget' });
      expect(h.calls.length).toBe(1);
      expect(h.ff().killed).toBe(true);
      expect(existsSync(h.calls[0]!.wav!.path)).toBe(false);
      h.ff().emit('close', 0);
      expect(h.calls.length).toBe(1);
      expect(VOICE_BUDGET_MS).toBe(30_000);
    });

    it('(6b) the injected clock runs past budgetMs before whisper closes → budget and both killed, wav gone', async () => {
      let t = 0;
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), spawn: h.spawn, env: okEnv(), budgetMs: 1000, now: () => t }));
      h.ffDone();
      t = 5000;
      h.finish(0, 'too late');
      expect(await p).toEqual({ ok: false, reason: 'budget' });
      expect(h.ff().killed).toBe(true);
      expect(h.w().killed).toBe(true);
      expect(existsSync(h.calls[0]!.wav!.path)).toBe(false);
    });

    it('(7) whisper exits 1 with stderr → failed, detail is the last 200 chars of stderr, wav gone', async () => {
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), seconds: 12, spawn: h.spawn, env: okEnv() }));
      const err = 'whisper_init: unknown magic ' + 'x'.repeat(400);
      h.finish(1, '', err);
      const r = await p;
      expect(r.ok).toBe(false);
      if (r.ok) throw new Error('unreachable');
      expect(r.reason).toBe('failed');
      expect(r.detail!.length).toBeLessThanOrEqual(200);
      expect(r.detail).toBe(err.slice(-200));
      expect(existsSync(h.calls[0]!.wav!.path)).toBe(false);
    });

    it('(7b) ffmpeg errors (spawn ENOENT) → failed with its message; whisper is never spawned, wav gone', async () => {
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), spawn: h.spawn, env: okEnv() }));
      const wav = h.calls[0]!.wav!.path;
      h.ff().emit('error', new Error('spawn ffmpeg ENOENT'));
      expect(await p).toEqual({ ok: false, reason: 'failed', detail: 'spawn ffmpeg ENOENT' });
      expect(h.calls.length).toBe(1);
      expect(existsSync(wav)).toBe(false);
    });

    it('(7c) ffmpeg exits 1 with stderr (undecodable bytes) → failed with ffmpeg stderr; whisper is never spawned', async () => {
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), seconds: 3, spawn: h.spawn, env: okEnv() }));
      h.ff().stderr.write('Invalid data found when processing input');
      h.ff().emit('close', 1);
      expect(await p).toEqual({ ok: false, seconds: 3, reason: 'failed', detail: 'Invalid data found when processing input' });
      expect(h.calls.length).toBe(1);
    });

    it('(8) whisper exits 0 with empty stdout → empty, wav gone', async () => {
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), seconds: 12, spawn: h.spawn, env: okEnv() }));
      h.finish(0, '   \n');
      expect(await p).toEqual({ ok: false, seconds: 12, reason: 'empty' });
      expect(existsSync(h.calls[0]!.wav!.path)).toBe(false);
    });

    it('a spawn that throws synchronously → failed, never a rejection, wav gone', async () => {
      let wav = '';
      const spawn: SpawnFn = (cmd, args) => {
        if (cmd === 'ffmpeg') wav = args.at(-1)!;
        throw new Error('no fork allowed');
      };
      expect(await transcribeVoice(BYTES, opts({ settings: settings(), spawn, env: okEnv() }))).toEqual({ ok: false, reason: 'failed', detail: 'no fork allowed' });
      expect(wav.startsWith(tmp)).toBe(true);
      expect(existsSync(wav)).toBe(false);
    });

    it('(8b) the stale sweep: a dsi-voice-*.wav older than VOICE_TMP_STALE_MS is removed by the next call; fresh and foreign files stay', async () => {
      const old = join(tmp, `${VOICE_TMP_PREFIX}999-1.wav`);
      const fresh = join(tmp, `${VOICE_TMP_PREFIX}999-2.wav`);
      const foreign = join(tmp, 'not-ours.wav');
      for (const p of [old, fresh, foreign]) writeFileSync(p, 'x');
      const twoHoursAgo = new Date(Date.now() - VOICE_TMP_STALE_MS * 2);
      utimesSync(old, twoHoursAgo, twoHoursAgo);
      expect(VOICE_TMP_STALE_MS).toBe(3_600_000);
      const h = harness();
      const p = transcribeVoice(BYTES, opts({ settings: settings(), spawn: h.spawn, env: okEnv() }));
      h.finish(0, 'x');
      expect((await p).ok).toBe(true);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(foreign)).toBe(true);
      expect(tmpFiles()).toEqual([basename(fresh)]);
    });
  });

  describe('voiceNoteLine (D3/D5)', () => {
    it('(9) every failure → `Voice note (12 s) could not be transcribed (<reason>)`; detail is not in the line (ADR-0156 D5: the two installable reasons are pinned separately below)', () => {
      const reasons = ['too-long', 'budget', 'failed', 'empty'] as const;
      for (const reason of reasons) {
        const r: VoiceResult = { ok: false, seconds: 12, reason, detail: 'noise' };
        expect(voiceNoteLine(r)).toBe(`Voice note (12 s) could not be transcribed (${reason})`);
      }
      expect(voiceNoteLine({ ok: false, seconds: 12, reason: 'engine-missing' })).toBe('Voice note (12 s) could not be transcribed (engine-missing) — send /voice to enable voice');
      expect(voiceNoteLine({ ok: false, seconds: 12, reason: 'model-missing' })).toBe('Voice note (12 s) could not be transcribed (model-missing) — send /voice to enable voice');
      expect(voiceNoteLine({ ok: false, reason: 'failed' })).toBe('Voice note could not be transcribed (failed)');
    });
  });

  describe('the flag named — voiceNoteLine suffix, voiceReplyText, the two constants (ADR-0156 D5)', () => {
    it('(AC1) model-missing with seconds → the ADR-0126 line + VOICE_ENABLE_HINT', () => {
      expect(voiceNoteLine({ ok: false, reason: 'model-missing', seconds: 3 })).toBe('Voice note (3 s) could not be transcribed (model-missing) — send /voice to enable voice');
    });

    it('(AC2) engine-missing without seconds → `Voice note could not be transcribed (engine-missing) — send /voice to enable voice`', () => {
      expect(voiceNoteLine({ ok: false, reason: 'engine-missing' })).toBe('Voice note could not be transcribed (engine-missing) — send /voice to enable voice');
    });

    it('(AC3) the four other reasons keep today\'s string byte for byte — no suffix', () => {
      for (const reason of ['too-long', 'budget', 'failed', 'empty'] as const) {
        expect(voiceNoteLine({ ok: false, reason })).toBe(`Voice note could not be transcribed (${reason})`);
        expect(voiceNoteLine({ ok: false, reason })).not.toContain(VOICE_ENABLE_HINT);
      }
    });

    it('(AC4) an ok result is unchanged', () => {
      expect(voiceNoteLine({ ok: true, seconds: 7, text: 'open slack' })).toBe('Voice note (7 s): "open slack"');
      expect(voiceNoteLine({ ok: true, text: 'open slack' })).toBe('Voice note: "open slack"');
    });

    it('(AC5) off — whisper-cli not found on PATH → the status + the command, from the real status of a missing model and an empty PATH', () => {
      const st = voiceStatus({ model: join(tmp, 'not-there.bin') }, { PATH: emptyDir });
      expect(st).toEqual({ on: false, detail: 'whisper-cli not found on PATH' });
      expect(voiceReplyText(st)).toBe('voice notes: off — whisper-cli not found on PATH. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)');
    });

    it('(AC6) on → `voice notes: on (whisper-cli, model <basename>)` — a real temp model file and the injected env\'s fake whisper-cli', () => {
      const model = join(tmp, 'ggml-base.bin');
      writeFileSync(model, 'model');
      const st = voiceStatus({ model }, okEnv());
      expect(st).toEqual({ on: true, detail: 'on (whisper-cli, model ggml-base.bin)' });
      expect(voiceReplyText(st)).toBe('voice notes: on (whisper-cli, model ggml-base.bin)');
      expect(voiceReplyText(st)).not.toContain('Run:');
    });

    it('(AC7) the command is spelled once — VOICE_INSTALL_CMD', () => {
      expect(VOICE_INSTALL_CMD).toBe('dsi dsh --voice');
      expect(VOICE_ENABLE_HINT).toBe('send /voice to enable voice');
    });
  });

  describe('findWhisperBin (D2 probe order)', () => {
    it('(10) prefers whisper-cli when both are on PATH; the second name covers a whisper-cpp-only PATH', () => {
      expect(findWhisperBin(okEnv())).toBe(join(binDir, 'whisper-cli'));
      expect(WHISPER_BINS).toEqual(['whisper-cli', 'whisper-cpp']);
      const cppOnly = join(tmp, 'cpp-only');
      mkdirSync(cppOnly);
      writeFileSync(join(cppOnly, 'whisper-cpp'), '');
      chmodSync(join(cppOnly, 'whisper-cpp'), 0o755);
      expect(findWhisperBin({ PATH: cppOnly })).toBe(join(cppOnly, 'whisper-cpp'));
    });

    it('a non-executable file is not an engine; the probe is cached per PATH until resetVoiceProbeCache', () => {
      chmodSync(join(binDir, 'whisper-cli'), 0o644);
      chmodSync(join(binDir, 'whisper-cpp'), 0o644);
      const env = { PATH: binDir };
      expect(findWhisperBin(env)).toBeNull();
      chmodSync(join(binDir, 'whisper-cpp'), 0o755);
      expect(findWhisperBin(env)).toBeNull(); // cached
      resetVoiceProbeCache();
      expect(findWhisperBin(env)).toBe(join(binDir, 'whisper-cpp'));
      expect(findWhisperBin({ PATH: '' })).toBeNull();
    });
  });

  describe('resolveVoiceSettings (D6)', () => {
    it('(11) reads the voice block; blank language = auto; non-strings are ignored; {} = defaults', () => {
      expect(resolveVoiceSettings({ voice: { model: '/m.bin', language: ' id ' } })).toEqual({ model: '/m.bin', language: 'id' });
      expect(resolveVoiceSettings({})).toEqual({ model: DEFAULT_MODEL });
      expect(resolveVoiceSettings({ voice: { model: 42 } })).toEqual({ model: DEFAULT_MODEL });
      expect(resolveVoiceSettings({ voice: { model: '/m.bin', language: '   ' } })).toEqual({ model: '/m.bin' });
      expect(resolveVoiceSettings({ voice: 'on' })).toEqual({ model: DEFAULT_MODEL });
      expect(resolveVoiceSettings(undefined)).toEqual({ model: DEFAULT_MODEL });
      // bare boot (no DSI_HOME): the floor's own path — the shared fallback resolves to the same file when it exists
      expect(DEFAULT_MODEL).toBe(join(process.env.HOME ?? '', '.dsi', 'models', 'ggml-base.bin'));
    });
  });

  describe('voiceStatus (D6)', () => {
    it('(12) on (whisper-cli, model <basename>) / off — whisper-cli not found on PATH / off — model missing at <path>', () => {
      expect(voiceStatus(settings(), okEnv())).toEqual({ on: true, detail: 'on (whisper-cli, model ggml-test.bin)' });
      expect(voiceStatus(settings(), { PATH: emptyDir })).toEqual({ on: false, detail: 'whisper-cli not found on PATH' });
      const missing = join(tmp, 'gone.bin');
      expect(voiceStatus({ model: missing }, okEnv())).toEqual({ on: false, detail: `model missing at ${missing}` });
    });
  });

  it('(13) module gate — the file imports ONLY node:child_process, node:fs, node:os, node:path; no dynamic import; never feeds whisper a bare dash', () => {
    const text = readFileSync(join(import.meta.dirname, '../src/voice-note.ts'), 'utf8');
    const froms = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
    // ADR-0136 D3 amended the leaf list by ONE pure sibling: the asset resolver (`./home.ts` — env + existsSync only, no spawn, no dynamic import)
    expect(froms.sort()).toEqual(['./home.ts', 'node:child_process', 'node:fs', 'node:os', 'node:path']);
    expect(text).not.toMatch(/import\s*\(/);
    expect(text).not.toMatch(/'-f',\s*'-'/);
  });

  describe('transcribeVoice — the per-call cap (ADR-0158 D2, Task 1.1-T)', () => {
    it('(14) AC1 — default options: 121 → too-long; 120 passes the cap and reaches engine-missing on a PATH with no whisper binary', async () => {
      expect(await transcribeVoice(BYTES, opts({ settings: settings(), seconds: 121, env: okEnv() }))).toEqual({ ok: false, seconds: 121, reason: 'too-long' });
      expect(await transcribeVoice(BYTES, opts({ settings: settings(), seconds: 120, env: { PATH: emptyDir } }))).toEqual({ ok: false, seconds: 120, reason: 'engine-missing' });
    });

    it('(15) AC2 — maxSeconds 180: 181 → too-long; 150 passes the cap and reaches model-missing', async () => {
      expect(await transcribeVoice(BYTES, opts({ settings: settings(), seconds: 181, maxSeconds: 180, env: okEnv() }))).toEqual({ ok: false, seconds: 181, reason: 'too-long' });
      const missing = join(tmp, 'nope.bin');
      expect(await transcribeVoice(BYTES, opts({ settings: { model: missing }, seconds: 150, maxSeconds: 180, env: okEnv() }))).toEqual({ ok: false, seconds: 150, reason: 'model-missing', detail: missing });
    });

    it('(16) AC3 — maxSeconds 0, -1 and NaN each behave as the default (121 → too-long)', async () => {
      for (const maxSeconds of [0, -1, Number.NaN]) {
        expect(await transcribeVoice(BYTES, opts({ settings: settings(), seconds: 121, maxSeconds, env: okEnv() }))).toEqual({ ok: false, seconds: 121, reason: 'too-long' });
      }
    });
  });
});

/** The dsi-voice-*.wav files left in the scratch dir. */
function tmpFiles(): string[] {
  return readdirSync(tmp).filter((n) => n.startsWith(VOICE_TMP_PREFIX) && n.endsWith('.wav')).sort();
}
