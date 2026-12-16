/**
 * attachments — shape Telegram media into prompt parts (ADR-0090 D5).
 *  - photo / whitelisted image document → prompt.images[] as base64 (native sight)
 *  - any other document → the guarded file route, and the prompt text is
 *    prefixed with 'Attached files:' + one '- <path>' line per landing
*  - over Telegram's 20 MB cap → skipped with a note in the text
 *  - voice → words, when a transcriber is injected (ADR-0126 D3/D4): one `Voice note (N s): "…"` line before
 *    the caption, the bytes are never landed; without a transcriber the note says so (never a file)
* Pure shaping + injected loaders: this module never calls fetch (the DSI
 * door is dsi-client; the Telegram download is injected by index.ts).
 */
import { PROMPT_IMAGE_MEDIA_TYPES } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import type { DsiClient, PromptImageMediaType, PromptImagePart } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { isSessionNotFound } from '@deepseek-insight/chat-bridge/prompt-fallback.ts';
import { voiceNoteLine, type VoiceResult, type VoiceTranscriber } from '@deepseek-insight/chat-bridge/voice-note.ts';

/** A voice note as Telegram's Message carries it (ADR-0126 D4). */
export interface VoiceInput {
	fileId: string;
	/** Duration in seconds, when Telegram sent one. */
	duration?: number | undefined;
}

/** Telegram bot getFile download ceiling (platform limit). */
export const TELEGRAM_FILE_CAP_BYTES = 20 * 1024 * 1024;

export interface PhotoInput {
	/** file_id of the largest PhotoSize in the message. */
	fileId: string;
}
export interface DocumentInput {
	fileId: string;
	mimeType?: string | undefined;
	fileName?: string | undefined;
	/** Telegram's file_size, when it sent one. */
	fileSize?: number | undefined;
}

/** Loads a Telegram file's bytes — owned by index.ts (grammY + file download). */
export type TelegramMediaLoader = (fileId: string) => Promise<{ bytes: Buffer; size: number }>;

export interface ShapeInput {
	photo?: PhotoInput | undefined;
	document?: DocumentInput | undefined;
	voice?: VoiceInput | undefined;
	/** The voice transcriber (ADR-0126 D3): present → a voice note becomes a prompt line. */
	transcribe?: VoiceTranscriber | undefined;
	caption: string;
	client: Pick<DsiClient, 'file'>;
	sessionId: string;
	load: TelegramMediaLoader;
}

export interface DownloadMediaInput {
	photo?: PhotoInput | undefined;
	document?: DocumentInput | undefined;
	voice?: VoiceInput | undefined;
	transcribe?: VoiceTranscriber | undefined;
	load: TelegramMediaLoader;
}

export interface PendingTelegramFile {
	name: string;
	mediaType: string;
	/** base64 — ready for client.file(). */
	data: string;
}

export interface DownloadedTelegramMedia {
	images: PromptImagePart[];
	files: PendingTelegramFile[];
	notes: string[];
	/** The voice lines of transcribed notes (ok), in message order; they go before the caption (ADR-0126 D3). */
	voiceLines: string[];
	/** One entry per voice note heard, ok or not (ADR-0126 D5: index.ts logs the failures). */
	voice: VoiceResult[];
}

export interface ShapedPrompt {
	images: PromptImagePart[];
	text: string;
	/** One entry per voice note heard, ok or not — the way the WhatsApp door exposes it (ADR-0126 D5). */
	voice: VoiceResult[];
}

function isPromptImageMediaType(value: string): value is PromptImageMediaType {
	return (PROMPT_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}

/** The inbox is flat (file route: basename only) — fold separators to '_'. */
export function inboxSafeName(name: string): string {
	return name.length === 0 ? 'file' : name.replace(/\.\./g, '__').replace(/[/\\]/g, '_') || 'file';
}

function failureNote(err: unknown): string {
	if (err instanceof Error && 'code' in err) return `(${String((err as { code: unknown }).code)})`;
	return `(${err instanceof Error ? err.message : String(err)})`;
}

/** Download Telegram media bytes ONCE (ADR-0123 D3) so stale-session recovery retries landing without re-downloading. */
export async function downloadTelegramMedia(input: DownloadMediaInput): Promise<DownloadedTelegramMedia> {
	const images: PromptImagePart[] = [];
	const files: PendingTelegramFile[] = [];
	const notes: string[] = [];
	const voiceLines: string[] = [];
	const voice: VoiceResult[] = [];

	// ADR-0126 D3/D4: a voice note rides the same loader and is never a file. The line is written once, by chat-bridge.
	if (input.voice) {
		if (input.transcribe === undefined) {
			notes.push('Voice note received — transcription is not configured on this door');
		} else {
			try {
				const { bytes } = await input.load(input.voice.fileId);
				let r: VoiceResult;
				try {
					r = await input.transcribe(bytes, input.voice.duration);
				} catch (err) {
					r = { ok: false, ...(input.voice.duration === undefined ? {} : { seconds: input.voice.duration }), reason: 'failed', detail: err instanceof Error ? err.message : String(err) };
				}
				voice.push(r);
				if (r.ok) voiceLines.push(voiceNoteLine(r));
				else notes.push(voiceNoteLine(r));
			} catch (err) {
				notes.push(`voice note could not be downloaded ${failureNote(err)}`);
			}
		}
	}

	if (input.photo) {
		try {
			const { bytes } = await input.load(input.photo.fileId);
			images.push({ mediaType: 'image/jpeg', data: bytes.toString('base64'), name: 'photo.jpg' });
		} catch (err) {
			notes.push(`photo could not be downloaded ${failureNote(err)}`);
		}
	}

	const doc = input.document;
	if (doc) {
		const name = inboxSafeName(doc.fileName ?? 'file');
		const type = doc.mimeType ?? '';
		if (isPromptImageMediaType(type)) {
			try {
				const { bytes } = await input.load(doc.fileId);
				images.push({ mediaType: type, data: bytes.toString('base64'), name });
			} catch (err) {
				notes.push(`image "${name}" could not be downloaded ${failureNote(err)}`);
			}
		} else {
			let oversized = typeof doc.fileSize === 'number' && doc.fileSize > TELEGRAM_FILE_CAP_BYTES;
			let bytes: Buffer | null = null;
			if (!oversized) {
				try {
					const loaded = await input.load(doc.fileId);
					bytes = loaded.bytes;
					oversized =
						loaded.size > TELEGRAM_FILE_CAP_BYTES || loaded.bytes.length > TELEGRAM_FILE_CAP_BYTES;
				} catch (err) {
					notes.push(`"${name}" could not be downloaded ${failureNote(err)}`);
				}
			}
			if (oversized) {
				notes.push(`"${name}" is over 20 MB — not attached`);
			} else if (bytes) {
				files.push({
					name,
					mediaType: type.length > 0 ? type : 'application/octet-stream',
					data: bytes.toString('base64')
				});
			}
		}
	}

	return { images, files, notes, voiceLines, voice };
}

/** Land pre-downloaded Telegram files into a session; rethrows DSI missing-session errors so recoverStaleSession heals once (ADR-0123 D2/D3). */
export async function landTelegramMedia(
	downloaded: DownloadedTelegramMedia,
	caption: string,
	client: Pick<DsiClient, 'file'>,
	sessionId: string
): Promise<ShapedPrompt> {
	const landed: string[] = [];
	const notes = [...downloaded.notes];
	for (const f of downloaded.files) {
		try {
			const out = await client.file(sessionId, { name: f.name, mediaType: f.mediaType, data: f.data });
			landed.push(out.path);
		} catch (err) {
			if (isSessionNotFound(err)) throw err;
			notes.push(`"${f.name}" could not be landed ${failureNote(err)}`);
		}
	}

	let text = caption;
	// ADR-0126 D3: the voice line comes first, then the caption.
	if (downloaded.voiceLines.length > 0) text = `${downloaded.voiceLines.join('\n')}${text.length > 0 ? '\n' + text : ''}`;
	if (landed.length > 0) {
		text = `Attached files:\n${landed.map((p) => `- ${p}`).join('\n')}\n\n${text}`;
	}
	if (notes.length > 0) {
		text = `${text}${text.length > 0 ? '\n\n' : ''}${notes.join('\n')}`;
	}
	return { images: downloaded.images, text, voice: downloaded.voice };
}

/** Backwards-compatible one-step media download + landing helper. */
export async function shapeAttachments(input: ShapeInput): Promise<ShapedPrompt> {
	const downloaded = await downloadTelegramMedia({ photo: input.photo, document: input.document, voice: input.voice, transcribe: input.transcribe, load: input.load });
	return landTelegramMedia(downloaded, input.caption, input.client, input.sessionId);
}
