/*
 * voice-note — the heard voice note (ADR-0126 D1–D6). The ONE module that turns a
 * push-to-talk note into the prompt the operator spoke; both doors call it through
 * their attachment seam and neither keeps a copy.
 *
 * D1 transcription lives here, in chat-bridge, once — not in the agent, not in a route.
 * D2 the engine is whisper.cpp's CLI, spawned on the bot host per note: ffmpeg makes a
 *    16 kHz mono WAV in a 0600 temp file and whisper reads that file, printing plain
 *    text to stdout. Nothing leaves the machine, no key is managed, no server is babysat.
 * D3 the transcript REPLACES the file — the caller never lands the audio. The temp WAV
 *    is the engine's input only: deleted before the result returns (ADR-0126 D3, amended
 *    2026-12-16 — see the RCA "The Engine That Heard Everything and Said Nothing").
 * D4 both doors share this seam (WhatsApp `audioMessage`, Telegram `voice`).
 * D5 a missing or failing engine is `{ ok: false, reason }` — ONE prompt line and ONE
 *    log line; the audio is dropped and the turn is never failed.
 * D6 an absent `voice` settings block means defaults, which means on.
 *
 * ADR-0156 D5: every surface that reports the gap names the flag. The two
 * "installable" reasons (engine-missing, model-missing) carry VOICE_ENABLE_HINT on the
 * prompt line, `/voice` answers VOICE_INSTALL_CMD when off, and the boot line of each
 * door prints the same status — all spelled here, once.
 * ADR-0158 D2: a caller passes its own cap per call (`maxSeconds`); the bots pass nothing and keep VOICE_MAX_S.
 *
 * Why a file and not a pipe: whisper-cli takes `-` to mean stdin for INPUT and also
 * treats it as its OUTPUT file name, so `-f -` silences stdout — exit 0, no transcript.
 * The file is what makes the transcript exist; the 0600 mode and the unlink keep D3 true.
 *
 * This is the ONLY module that names `ffmpeg` or `whisper`: pure functions over an
 * injected `spawn`, so no door src/ names either binary and no test runs a real one.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { accessSync, closeSync, constants as FS, openSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { resolveAsset } from './home.ts';

/** A note longer than this is refused before anything is spawned. */
export const VOICE_MAX_S = 120;
/** Wall-clock budget for one transcription; on expiry both children are killed. */
export const VOICE_BUDGET_MS = 30_000;
/** The whisper.cpp `base` model, kept off the repo on the bot host. */
export const DEFAULT_MODEL = resolveAsset('models/ggml-base.bin');
/** Probe order (ADR-0126 D2): Homebrew's whisper-cpp ships the first, Debian has shipped both. */
export const WHISPER_BINS = ['whisper-cli', 'whisper-cpp'] as const;
/** The engine's input file: this prefix in the OS temp dir, mode 0600, unlinked before the result returns. */
export const VOICE_TMP_PREFIX = 'dsi-voice-';
/** A `dsi-voice-*.wav` older than this belongs to a process that died mid-transcription; the next call sweeps it. */
export const VOICE_TMP_STALE_MS = 60 * 60_000;
/** The sentence a failed note carries when the operator can fix it (ADR-0156 D5). */
export const VOICE_ENABLE_HINT = 'send /voice to enable voice';
/** The ONE spelling of the installer command (ADR-0156 D1): `dsi dsh --voice` runs before anything boots. */
export const VOICE_INSTALL_CMD = 'dsi dsh --voice';

export type VoiceReason = 'too-long' | 'engine-missing' | 'model-missing' | 'budget' | 'failed' | 'empty';

export type VoiceResult =
  | { ok: true; seconds?: number; text: string }
  | { ok: false; seconds?: number; reason: VoiceReason; detail?: string };

export interface VoiceSettings {
  /** Path to a ggml model file on the bot host. */
  model: string;
  /** ISO 639-1 language pinned for whisper; absent = auto-detect. */
  language?: string;
}

/** The process seam: tests inject a fake; production spawns with `shell: false`. */
export type SpawnFn = (cmd: string, args: string[]) => ChildProcess;

/** The door-side seam: a door hands the note's bytes (and duration) to a transcriber and gets a result — tests fake it at the door. */
export type VoiceTranscriber = (bytes: Buffer, seconds?: number) => Promise<VoiceResult>;

/** The temp-file seam: tests point it at a scratch dir; production uses the OS temp dir. */
export interface TranscribeOptions {
  settings: VoiceSettings;
  /** The note's duration as the door read it; absent or non-finite = unknown. */
  seconds?: number;
  /**
   * The caller's cap in seconds; absent or non-positive = VOICE_MAX_S (ADR-0158 D2 — the desk passes 180).
   */
  maxSeconds?: number;
  spawn?: SpawnFn;
  env?: NodeJS.ProcessEnv;
  budgetMs?: number;
  now?: () => number;
  /** Where the engine's input WAV lives; defaults to `os.tmpdir()`. */
  tmpDir?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function withSeconds<T extends object>(base: T, seconds: number | undefined): T & { seconds?: number } {
  return seconds === undefined ? base : { ...base, seconds };
}

function failed(reason: VoiceReason, seconds?: number, detail?: string): VoiceResult {
  const base = detail === undefined ? { ok: false as const, reason } : { ok: false as const, reason, detail };
  return withSeconds(base, seconds);
}

/** Reads the optional `voice` block of a settings YAML (`{ model?, language? }`); anything else is the defaults. */
export function resolveVoiceSettings(raw: unknown): VoiceSettings {
  const block = isRecord(raw) && isRecord(raw.voice) ? raw.voice : {};
  const model = typeof block.model === 'string' && block.model.trim() !== '' ? block.model.trim() : DEFAULT_MODEL;
  const language = typeof block.language === 'string' ? block.language.trim() : '';
  return language === '' ? { model } : { model, language };
}

/** Executable regular file, checked with stat + X_OK. */
function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, FS.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isRegularFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

const probeCache = new Map<string, string | null>();

/** Forgets the PATH probe (ADR-0126 D2: probed per process, so tests reset it). */
export function resetVoiceProbeCache(): void {
  probeCache.clear();
}

/** The first of WHISPER_BINS that is an executable on PATH, as its full path; null when the engine is not installed. */
export function findWhisperBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const path = env.PATH ?? '';
  const cached = probeCache.get(path);
  if (cached !== undefined) return cached;
  let found: string | null = null;
  search: for (const name of WHISPER_BINS) {
    for (const dir of path.split(delimiter)) {
      const candidate = join(dir === '' ? '.' : dir, name);
      if (isExecutableFile(candidate)) {
        found = candidate;
        break search;
      }
    }
  }
  probeCache.set(path, found);
  return found;
}

const lead = (seconds: number | undefined): string => (seconds === undefined ? 'Voice note' : `Voice note (${seconds} s)`);

/** The reasons whose fix is an install the operator runs (ADR-0156 D5); every other failure keeps ADR-0126's bare line. */
const INSTALLABLE_REASONS: ReadonlySet<VoiceReason> = new Set(['engine-missing', 'model-missing']);

/**
 * The ONE prompt line for a note (ADR-0126 D3/D5; ADR-0156 D5 appends VOICE_ENABLE_HINT for the two installable reasons only).
 * @param result The transcription result the door's seam produced.
 * @returns The prompt line: `Voice note (N s): "text"` or `Voice note could not be transcribed (reason)`.
 */
export function voiceNoteLine(result: VoiceResult): string {
	if (result.ok) return `${lead(result.seconds)}: "${result.text}"`;
	const base = `${lead(result.seconds)} could not be transcribed (${result.reason})`;
	return INSTALLABLE_REASONS.has(result.reason) ? `${base} — ${VOICE_ENABLE_HINT}` : base;
}

export interface VoiceStatus {
  on: boolean;
  /** `on (<bin>, model <name>)` or the reason it is off. */
  detail: string;
}

/** What `/voice` reports (ADR-0126 D6): reports, never toggles. */
export function voiceStatus(settings: VoiceSettings, env?: NodeJS.ProcessEnv): VoiceStatus {
  const bin = findWhisperBin(env);
  if (bin === null) return { on: false, detail: 'whisper-cli not found on PATH' };
  if (!isRegularFile(settings.model)) return { on: false, detail: `model missing at ${settings.model}` };
	return { on: true, detail: `on (${basename(bin)}, model ${basename(settings.model)})` };
}

/**
 * The `/voice` reply (ADR-0126 D6 reports, never toggles; ADR-0156 D5 names the flag when off).
 * Takes the STATUS a door's `deps.voiceStatus` seam produced — never the settings — so the text
 * cannot bypass the probe seam the door's tests fake.
 * @param st The status the door's seam produced.
 * @returns `voice notes: <detail>` when on; `voice notes: off — <detail>. Run: <VOICE_INSTALL_CMD> (...)` when off.
 */
export function voiceReplyText(st: VoiceStatus): string {
	return st.on ? `voice notes: ${st.detail}` : `voice notes: off — ${st.detail}. Run: ${VOICE_INSTALL_CMD} (installs whisper-cpp, ffmpeg and the model)`;
}

/** The last `n` chars of a child's stderr, else a fallback naming the exit. */
function tail(text: string, n: number, fallback: string): string {
  const t = text.trim().slice(-n).trim();
  return t === '' ? fallback : t;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

let tmpSeq = 0;

/** Removes a path if it is there; never throws (the result is already decided by the time this runs). */
function unlinkQuiet(p: string): void {
  try {
    unlinkSync(p);
  } catch {
    // already gone, or not ours to remove — nothing to do
  }
}

/**
 * Reserves the engine's input file: `<dir>/dsi-voice-<pid>-<seq>.wav`, created exclusively with mode 0600,
 * so no other process can pre-create or read it. Then sweeps stale siblings (a process that died
 * mid-transcription cannot unlink; the next call does it for it).
 */
function reserveWav(dir: string, now: () => number): string {
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(VOICE_TMP_PREFIX) || !name.endsWith('.wav')) continue;
    const p = join(dir, name);
    try {
      if (now() - statSync(p).mtimeMs > VOICE_TMP_STALE_MS) unlinkQuiet(p);
    } catch {
      // raced away — fine
    }
  }
  for (;;) {
    const p = join(dir, `${VOICE_TMP_PREFIX}${process.pid}-${++tmpSeq}.wav`);
    try {
      closeSync(openSync(p, 'wx', 0o600));
      return p;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

const realSpawn: SpawnFn = (cmd, args) => nodeSpawn(cmd, args, { shell: false });

/**
 * Transcribes one note. Failure order (pinned by 1.1-T): too-long → engine-missing →
 * model-missing → budget / failed / empty; nothing is spawned before the first three.
 * Never throws and never rejects — every outcome is a VoiceResult. The temp WAV is
 * unlinked on every path, including the budget kill and a spawn that throws.
 */
export async function transcribeVoice(bytes: Buffer, opts: TranscribeOptions): Promise<VoiceResult> {
  const seconds = finite(opts.seconds) ? opts.seconds : undefined;
  const cap = opts.maxSeconds !== undefined && Number.isFinite(opts.maxSeconds) && opts.maxSeconds > 0 ? opts.maxSeconds : VOICE_MAX_S;
  if (seconds !== undefined && seconds > cap) return failed('too-long', seconds);
  const bin = findWhisperBin(opts.env);
  if (bin === null) return failed('engine-missing', seconds);
  if (!isRegularFile(opts.settings.model)) return failed('model-missing', seconds, opts.settings.model);

  const spawnFn = opts.spawn ?? realSpawn;
  const budget = opts.budgetMs ?? VOICE_BUDGET_MS;
  const now = opts.now ?? Date.now;
  let wav: string;
  try {
    wav = reserveWav(opts.tmpDir ?? tmpdir(), now);
  } catch (err) {
    return failed('failed', seconds, errText(err).slice(-200));
  }
  const started = now();
  try {
    return await new Promise<VoiceResult>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let spawned: ChildProcess[] = [];
      let errW = '';
      let errF = '';
      const settle = (r: VoiceResult): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        for (const c of spawned) {
          try {
            c.kill();
          } catch {
            // already gone
          }
        }
        unlinkQuiet(wav);
        resolve(r);
      };
      const overBudget = (): boolean => now() - started > budget;

      const spawnW = (): void => {
        const wArgs = ['-m', opts.settings.model, '-nt', '-f', wav];
        if (opts.settings.language !== undefined) wArgs.push('-l', opts.settings.language);
        const w = spawnFn(bin, wArgs);
        spawned.push(w);
        let out = '';
        let codeW: number | null | undefined;
        const finish = (): void => {
          if (codeW === undefined) return; // whisper has not closed yet
          if (overBudget()) {
            settle(failed('budget', seconds));
            return;
          }
          if (codeW !== 0) {
            settle(failed('failed', seconds, tail(errW, 200, `whisper exited with code ${codeW}`)));
            return;
          }
          const text = out.replace(/\s+/g, ' ').trim();
          settle(text === '' ? failed('empty', seconds) : withSeconds({ ok: true as const, text }, seconds));
        };
        w.stdout?.on('data', (d: Buffer) => {
          out += d.toString();
        });
        w.stderr?.on('data', (d: Buffer) => {
          errW += d.toString();
        });
        w.on('error', (err: Error) => {
          codeW = -1;
          errW += err.message;
          finish();
        });
        w.on('close', (code: number | null) => {
          codeW = code;
          finish();
        });
      };

      timer = setTimeout(() => settle(failed('budget', seconds)), budget);

      let codeF: number | null | undefined;
      let ffErrored = false;
      const afterFfmpeg = (): void => {
        if (settled || codeF === undefined) return;
        if (overBudget()) {
          settle(failed('budget', seconds));
          return;
        }
        if (ffErrored) {
          settle(failed('failed', seconds, tail(errF, 200, 'ffmpeg could not be spawned')));
          return;
        }
        if (codeF !== 0) {
          settle(failed('failed', seconds, tail(errF, 200, `ffmpeg exited with code ${codeF}`)));
          return;
        }
        try {
          spawnW();
        } catch (err) {
          settle(failed('failed', seconds, errText(err).slice(-200)));
        }
      };
      try {
        const ff = spawnFn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'pipe:0', '-ar', '16000', '-ac', '1', '-f', 'wav', wav]);
        spawned.push(ff);
        ff.stderr?.on('data', (d: Buffer) => {
          errF += d.toString();
        });
        ff.on('error', (err: Error) => {
          ffErrored = true;
          codeF ??= -1;
          errF += err.message;
          afterFfmpeg();
        });
        ff.on('close', (code: number | null) => {
          codeF = code;
          afterFfmpeg();
        });
        ff.stdin?.on('error', () => {
          // EPIPE when ffmpeg died first; ffmpeg's error/close carries the reason
        });
        ff.stdin?.end(bytes);
      } catch (err) {
        settle(failed('failed', seconds, errText(err).slice(-200)));
      }
    });
  } catch (err) {
    unlinkQuiet(wav);
    return failed('failed', seconds, errText(err).slice(-200));
  }
}
