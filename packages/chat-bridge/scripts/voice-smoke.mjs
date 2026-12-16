#!/usr/bin/env node
// voice:smoke — the smoke test that CAN fail (ADR-0126 task 2.5, amended 2026-12-16; RCA "The Engine That Heard
// Everything and Said Nothing"). The first smoke fed whisper a sine tone and passed on exit 0 — the exact signature
// of a pipeline that prints nothing. This one feeds real speech through the REAL transcribeVoice (dist build) and
// passes only when words come back.
//
//   pnpm --filter @deepseek-insight/chat-bridge run voice:smoke [-- --speech sentence.wav] [-- --model /path/ggml-base.bin]
//
// Needs on this host: ffmpeg, whisper-cli (or whisper-cpp), the model at ~/.dsi/models/ggml-base.bin (or --model),
// and — unless --speech is given — macOS `say` to synthesise a sentence. Exit 0 only when the transcript is non-empty.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const SENTENCE = 'what time is it now';

const dist = new URL('../dist/voice-note.js', import.meta.url);
if (!existsSync(dist)) {
  console.error('voice:smoke: dist/voice-note.js is missing — run `pnpm --filter @deepseek-insight/chat-bridge run build` first');
  process.exit(2);
}
const { transcribeVoice, findWhisperBin } = await import(dist.href);

const bin = findWhisperBin(process.env);
if (bin === null) {
  console.error('voice:smoke: no whisper-cli / whisper-cpp on PATH');
  process.exit(2);
}
const model = flag('--model') ?? join(homedir(), '.dsi', 'models', 'ggml-base.bin');
if (!existsSync(model)) {
  console.error(`voice:smoke: model missing at ${model} (pass --model)`);
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), 'voice-smoke-'));
try {
  // 1. Speech: given, or synthesised (macOS `say`).
  let speech = flag('--speech');
  if (speech === undefined) {
    speech = join(dir, 'speech.aiff');
    try {
      execFileSync('say', ['-o', speech, SENTENCE], { stdio: 'ignore' });
    } catch {
      console.error('voice:smoke: `say` is not available here — pass --speech <a short spoken wav/aiff/ogg>');
      process.exit(2);
    }
  }
  // 2. Encode it the way the phones send a push-to-talk note: Opus in Ogg.
  const note = join(dir, 'note.ogg');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', speech, '-c:a', 'libopus', '-b:a', '32k', note], { stdio: ['ignore', 'ignore', 'inherit'] });

  // 3. The real seam, the real spawn, the real binaries.
  const bytes = readFileSync(note);
  const t0 = Date.now();
  const r = await transcribeVoice(bytes, { settings: { model }, seconds: 6 });
  const ms = Date.now() - t0;

  console.log(`engine: ${bin}`);
  console.log(`model:  ${model}`);
  console.log(`bytes:  ${bytes.length} (ogg/opus)`);
  console.log(`result: ${JSON.stringify(r)} in ${ms} ms`);
  if (!r.ok || r.text.trim() === '') {
    console.error('voice:smoke: FAIL — no transcript came back. The 2026-12-16 RCA Bug 1 signature is exactly this (exit 0, empty text).');
    process.exit(1);
  }
  const said = r.text.toLowerCase();
  const expected = SENTENCE.split(' ').filter((w) => w.length > 2);
  const hit = expected.filter((w) => said.includes(w)).length;
  if (hit < expected.length - 1) {
    console.error(`voice:smoke: FAIL — transcript does not look like "${SENTENCE}": "${r.text}"`);
    process.exit(1);
  }
  console.log(`voice:smoke: PASS — ${hit}/${expected.length} key words heard`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
