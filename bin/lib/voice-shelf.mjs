/*
 * voice-shelf — the installer the bots only look up (ADR-0156 D1/D2/D3/D7).
 *
 * D1 `dsi dsh --voice` is the ONLY thing that installs; it runs before anything boots
 *    and nothing downloads unless the flag is present. The doors never call this module.
 * D2 `ensureVoice` never throws: every path returns the report, a failed install is one
 *    loud line, and the smoke pass bar is real text from a spoken clip — never a tone.
 * D3 `voiceHint` is what `--tg`/`--wa` print (at most once) when voice notes are off; it
 *    never installs.
 * D7 the model pin lives here once: VOICE_MODEL. No other file copies the URL, size or hash.
 *
 * Every effect is a seam (`sh`, `fetch`, `transcribe`, `verify`, `log`, `warn`, `env`), so
 * the unit tests run no brew, no network and no 148 MB allocation.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants as FS, createReadStream, createWriteStream, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import { resolveAsset } from '@deepseek-insight/chat-bridge/home.js';
import { findWhisperBin, resolveVoiceSettings, transcribeVoice, voiceStatus, VOICE_INSTALL_CMD } from '@deepseek-insight/chat-bridge/voice-note.js';

/**
 * The whisper.cpp `base` model, pinned (ADR-0156 D7): the one home of the URL, the byte size
 * and the sha256. A download that does not match all three is unlinked, never kept.
 */
export const VOICE_MODEL = Object.freeze({
	file: 'ggml-base.bin',
	url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
	bytes: 147951465,
	sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
});

/** The committed spoken clip the smoke test transcribes (16 kHz mono 16-bit PCM, one phrase). */
// dirname(fileURLToPath(import.meta.url)), the house form (bot-door.mjs): vite's asset plugin rewrites `new URL('./x', import.meta.url)` under vitest.
export const SMOKE_CLIP = join(dirname(fileURLToPath(import.meta.url)), 'assets', 'voice-smoke.wav');

/** The two Homebrew formulae the engine needs, in install order. */
export const ENGINE_BREW = ['whisper-cpp', 'ffmpeg'];

/** What to run on a machine without Homebrew, per platform (ADR-0156 D2: one line says what to run). */
export const ENGINE_HINTS = {
	darwin: 'brew install whisper-cpp ffmpeg',
	linux: 'sudo apt-get install ffmpeg whisper-cpp   (Debian/Ubuntu — the binary is whisper-cpp; other distros: install whisper.cpp and ffmpeg from your package manager)'
};

/** @typedef {{ env: Record<string, string | undefined>, settings?: unknown, targetExists: boolean, hasBrew: boolean }} PlanInput */
/** @typedef {{ engine: 'already' | 'install' | 'missing', model: 'already' | 'download', target: string }} VoicePlan */
/** @typedef {{ status: number | null }} ShResult */
/** @typedef {{ bytes: number, sha256: string }} FileDigest */
/** @typedef {{ ok: boolean, engine: 'already' | 'install' | 'missing', model: 'already' | 'download', smoke: { ok: boolean, text?: string, reason?: string }, error: string | null }} EnsureReport */

const isFile = (/** @type {string} */ p) => {
	try {
		return statSync(p).isFile();
	} catch {
		// absent, or not a file — nothing to report, the caller decides
		return false;
	}
};

/** The first executable regular file named `name` on `env.PATH`; null when absent. */
function findOnPath(/** @type {string} */ name, /** @type {Record<string, string | undefined>} */ env) {
	for (const dir of (env.PATH ?? '').split(delimiter)) {
		const candidate = join(dir === '' ? '.' : dir, name);
		try {
			if (!statSync(candidate).isFile()) continue;
			accessSync(candidate, FS.X_OK);
			return candidate;
		} catch {
			// not there, or not executable — next dir
		}
	}
	return null;
}

function messageOf(/** @type {unknown} */ error) {
	return error instanceof Error ? error.message : String(error);
}

/** Removes a path if it is there; never throws (the result is already decided by the time this runs). */
function unlinkQuiet(/** @type {string} */ p) {
	try {
		unlinkSync(p);
	} catch {
		// already gone — nothing to do
	}
}

/**
 * PURE: what this run would do, decided from probed inputs only (ADR-0156 §6 nodes B and F).
 * The engine is `already` when both the whisper CLI and ffmpeg are on PATH; otherwise `install`
 * when Homebrew is resolvable, else `missing`. The model is `already` when the target exists.
 * @param {PlanInput} input
 * @returns {VoicePlan}
 */
export function planVoice({ env, targetExists, hasBrew }) {
	const target = resolveAsset(`models/${VOICE_MODEL.file}`, env);
	const engine = findWhisperBin(env) !== null && findOnPath('ffmpeg', env) !== null ? 'already' : hasBrew ? 'install' : 'missing';
	return { engine, model: targetExists ? 'already' : 'download', target };
}

/**
 * PURE: the one line `--tg`/`--wa` print when voice notes are off (ADR-0156 D3); empty when on.
 * Takes settings (the launcher reads the file, it has no status seam) and resolves them here.
 * @param {unknown} settings The settings document's `voice` block (or the whole doc — `resolveVoiceSettings` reads `.voice`).
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function voiceHint(settings, env = process.env) {
	const st = voiceStatus(resolveVoiceSettings(settings), env);
	return st.on ? '' : `dsi dsh: voice notes are off — ${st.detail}. Run: ${VOICE_INSTALL_CMD}`;
}

/** The real digest: streams the file, so the 148 MB model is never held in memory. */
async function verifyFile(/** @type {string} */ path) {
	const hash = createHash('sha256');
	let bytes = 0;
	for await (const chunk of createReadStream(path)) {
		hash.update(chunk);
		bytes += chunk.length;
	}
	return { bytes, sha256: hash.digest('hex') };
}

/**
 * The installer (ADR-0156 §6). NEVER throws: every path returns the report, and `ok` is true
 * only when the engine is present or was installed, the model is present or was downloaded and
 * verified against the pin, and the smoke clip transcribed to non-empty text.
 * @param {{
 *   env?: Record<string, string | undefined>, settings?: unknown,
 *   sh?: (cmd: string, opts?: { capture?: boolean }) => ShResult, fetch?: typeof globalThis.fetch,
 *   transcribe?: typeof transcribeVoice, verify?: (path: string) => Promise<FileDigest>,
 *   log?: (line: string) => void, warn?: (line: string) => void
 * }} [opts]
 * @returns {Promise<EnsureReport>}
 */
export async function ensureVoice({
	env = process.env,
	settings = {},
	sh = (cmd, { capture = false } = {}) => spawnSync('/bin/sh', ['-c', cmd], { stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' }),
	fetch = globalThis.fetch,
	transcribe = transcribeVoice,
	verify = verifyFile,
	log = console.log,
	warn = console.error
} = {}) {
	const say = (/** @type {string} */ line) => log(`dsi dsh: ${line}`);
	/** @type {EnsureReport} */
	const report = { ok: false, engine: 'missing', model: 'download', smoke: { ok: false }, error: null };
	try {
		let hasBrew = false;
		try {
			// capture: the probe's answer is its exit status, never a line on the operator's terminal
			hasBrew = (sh('command -v brew', { capture: true })?.status ?? 1) === 0;
		} catch {
			// no shell to ask — same answer as no brew
		}
		const target = resolveAsset(`models/${VOICE_MODEL.file}`, env);
		const plan = planVoice({ env, settings, targetExists: isFile(target), hasBrew });
		report.engine = plan.engine;
		report.model = plan.model;

		if (plan.engine === 'missing') {
			report.error = `no Homebrew to install ${ENGINE_BREW.join(' and ')}`;
			warn(`dsi dsh: voice notes need ${ENGINE_BREW.join(' and ')} and this machine has no Homebrew to install them — macOS: install Homebrew from https://brew.sh, then ${ENGINE_HINTS.darwin} · Debian/Ubuntu: ${ENGINE_HINTS.linux.split('   ')[0]}`);
			return report;
		}
		if (plan.engine === 'install') {
			say(`installing ${ENGINE_BREW.join(' and ')} (${ENGINE_HINTS.darwin})`);
			let result;
			try {
				result = sh(ENGINE_HINTS.darwin);
			} catch (error) {
				result = { status: null, error };
			}
			const code = result?.status ?? 1;
			if (code !== 0) {
				report.error = `brew install exited ${code}`;
				warn(`dsi dsh: engine not installed — "${ENGINE_HINTS.darwin}" exited ${code}; fix the cause above, then re-run ${VOICE_INSTALL_CMD}`);
				return report;
			}
		}

		if (plan.model === 'download') {
			const part = `${target}.part`;
			let out = null;
			try {
				mkdirSync(dirname(target), { recursive: true });
				const res = await fetch(VOICE_MODEL.url);
				if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} ${res.statusText}`);
				out = createWriteStream(part);
				let n = 0;
				for await (const chunk of res.body) {
					out.write(chunk);
					n += chunk.length;
					say(`downloaded ${n} / ${VOICE_MODEL.bytes}`);
				}
				out.end();
				await finished(out);
				out = null;
				const got = await verify(part);
				if (got.bytes !== VOICE_MODEL.bytes || got.sha256 !== VOICE_MODEL.sha256) {
					unlinkQuiet(part);
					report.error = 'download did not match the pin';
					warn(`dsi dsh: model not installed — expected ${VOICE_MODEL.bytes} bytes with sha256 ${VOICE_MODEL.sha256}, actual ${got.bytes} bytes with sha256 ${got.sha256}; nothing was kept — re-run ${VOICE_INSTALL_CMD}`);
					return report;
				}
				renameSync(part, target);
				say(`model installed — ${target}`);
			} catch (error) {
				if (out !== null) out.destroy();
				unlinkQuiet(part);
				report.error = messageOf(error);
				warn(`dsi dsh: model not installed — ${report.error}; nothing was kept — re-run ${VOICE_INSTALL_CMD}`);
				return report;
			}
		}

		const r = await transcribe(readFileSync(SMOKE_CLIP), { settings: { model: target } });
		if (r.ok && r.text.trim() !== '') {
			report.smoke = { ok: true, text: r.text.trim() };
			report.ok = true;
			say(`voice notes ready — smoke heard "${r.text.trim()}"`);
			return report;
		}
		const reason = r.ok ? 'empty' : r.reason;
		report.smoke = { ok: false, reason };
		report.error = `smoke test ${reason}`;
		warn(`dsi dsh: voice notes NOT ready — smoke test ${reason}${!r.ok && r.detail ? ` — ${r.detail}` : ' (the clip transcribed to no text)'}; fix the cause, then re-run ${VOICE_INSTALL_CMD}`);
		return report;
	} catch (error) {
		report.error = messageOf(error);
		warn(`dsi dsh: voice notes NOT ready — ${report.error}; fix the cause, then re-run ${VOICE_INSTALL_CMD}`);
		return report;
	}
}
