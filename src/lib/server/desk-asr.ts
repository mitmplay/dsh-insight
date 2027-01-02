/*
 * desk-asr — the desk's ONE home for microphone transcription (ADR-0158 D1/D2).
 *
 * D1 one transcriber: `/api/asr` calls `transcribeVoice` — the engine the bots installed
 * (ADR-0156) — through this module; no second engine, and neither route owns logic.
 * D2 the desk's cap and budget live here, once, and are passed per call; the bots pass
 * nothing and keep VOICE_MAX_S / VOICE_BUDGET_MS.
 */
import { resolveVoiceSettings, transcribeVoice, voiceStatus, type VoiceResult } from '@deepseek-insight/chat-bridge/voice-note.ts';

/** The desk's per-call cap in seconds (ADR-0158 D2); the only home of the number under `src/`. */
export const DESK_MAX_SECONDS = 180;
/** The desk's wall-clock budget per transcription (ADR-0158 D2 — a 180 s clip needs more than the bots' 30 s). */
export const DESK_BUDGET_MS = 90_000;
/** The largest audio body `/api/asr` reads before refusing with 413. */
export const DESK_BODY_LIMIT = 20 * 1024 * 1024;

/** What `GET /api/asr/status` returns: the engine's status plus the desk's two numbers. */
export interface DeskAsrStatus {
	on: boolean;
	/** `on (<bin>, model <name>)` or the reason it is off. */
	detail: string;
	maxSeconds: number;
	budgetMs: number;
}

/** The transcription seam: tests inject a fake; production calls `transcribeVoice`. */
export type DeskTranscribe = typeof transcribeVoice;

/** The seams `transcribeDesk` reads; each defaults to the real function. */
export interface DeskSeams {
	transcribe?: DeskTranscribe;
}

/**
 * The desk's voice status for a settings document (ADR-0158 D1 — the same probe the bots report).
 * @param doc The parsed settings YAML; anything that is not a record means the defaults.
 * @param env The environment whose PATH is probed; defaults to `process.env`.
 * @returns `voiceStatus` plus `DESK_MAX_SECONDS` and `DESK_BUDGET_MS`.
 */
export function deskAsrStatus(doc: unknown, env?: NodeJS.ProcessEnv): DeskAsrStatus {
	return { ...voiceStatus(resolveVoiceSettings(doc), env), maxSeconds: DESK_MAX_SECONDS, budgetMs: DESK_BUDGET_MS };
}

/**
 * Transcribes one desk recording through the shared engine with the desk's cap and budget (ADR-0158 D1/D2).
 * Never catches — the route turns a rejection into a 500.
 * @param bytes The audio bytes as the browser sent them.
 * @param seconds The recording's duration, when the browser reported one.
 * @param doc The parsed settings document; its `voice` block is the engine's settings.
 * @param seams The test seams.
 * @returns The engine's result, verbatim.
 */
export async function transcribeDesk(
	bytes: Buffer,
	seconds: number | undefined,
	doc: unknown,
	seams: DeskSeams = {}
): Promise<VoiceResult> {
	const result = await (seams.transcribe ?? transcribeVoice)(bytes, {
		settings: resolveVoiceSettings(doc),
		seconds,
		maxSeconds: DESK_MAX_SECONDS,
		budgetMs: DESK_BUDGET_MS
	});
	// whisper.cpp prints a token, not nothing, for a clip with no speech (observed 2027-01-02 through the
	// live door: "[BLANK_AUDIO]" landed in the draft) — the desk reads it as `empty`, never as text.
	if (result.ok && isBlankTranscript(result.text)) return { ok: false, reason: 'empty', seconds: result.seconds };
	return result;
}

/**
 * whisper.cpp's no-speech tokens — `[BLANK_AUDIO]`, `(silence)`, `*blank audio*` and their spellings —
 * normalised by stripping brackets, parens and asterisks; a real transcript never reduces to one of these words.
 * @param text The engine's stdout, whitespace-collapsed.
 * @returns True when the text is a no-speech token.
 */
export function isBlankTranscript(text: string): boolean {
	const t = text.toLowerCase().replace(/[\[\](){}*]/g, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
	return t === '' || ['blank audio', 'silence', 'silent', 'blank', 'inaudible', 'nothing'].includes(t);
}

/**
 * The HTTP status for an engine outcome: ok 200 · too-long 413 · engine-missing 503 ·
 * model-missing 503 · budget 504 · empty 422 · failed 500.
 * @param result The engine's result.
 * @returns The status code the route answers with.
 */
export function httpStatusFor(result: VoiceResult): number {
	if (result.ok) return 200;
	switch (result.reason) {
		case 'too-long':
			return 413;
		case 'engine-missing':
		case 'model-missing':
			return 503;
		case 'budget':
			return 504;
		case 'empty':
			return 422;
		case 'failed':
			return 500;
		default: {
			const never: never = result.reason;
			return never;
		}
	}
}
