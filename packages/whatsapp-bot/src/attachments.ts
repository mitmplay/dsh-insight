/*
 * attachments — shape WhatsApp media into prompt parts (ADR-0098 D7, the Telegram split of ADR-0090 D5).
*  - imageMessage / an image document with a whitelisted mimetype → prompt.images[] as base64 (native sight)
 *  - audio → words, when a transcriber is injected (ADR-0126 D3): one `Voice note (N s): "…"` caption line, the
 *    bytes are never landed; without a transcriber audio is a file like any other
 *  - document / video (and audio without a transcriber) → the guarded file route; the prompt text is prefixed `Attached files:` + one
*    `- <path>` line per landing — the agent reads the file with its own tools
 *  - over the 20 MB cap → skipped with a `too large` line in the prompt text
 * Pure shaping + injected effects: the Baileys download is injected (index.ts), the landing goes through
 * dsi-client. R3 (recorded, not changed): the file route hard-codes its inbox to `<workspace>/.telegram-inbox/`
 * (`src/routes/api/dsh/session/[sessionId]/file/+server.ts:26`) — WhatsApp documents land there too.
 * The downloader is handed the WHOLE message (`key` + `message`), because that is the only shape Baileys opens
 * (ADR-0110 D1): handed the bare content it reads one level too deep and throws `No message present`.
 */
import { PROMPT_IMAGE_MEDIA_TYPES } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import type { DsiClient, PromptImageMediaType, PromptImagePart } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { isSessionNotFound } from '@deepseek-insight/chat-bridge/prompt-fallback.ts';
import { voiceNoteLine, type VoiceResult, type VoiceTranscriber } from '@deepseek-insight/chat-bridge/voice-note.ts';

export type { VoiceTranscriber };

/** The cap the Telegram door also applies (ADR-0090 D5); WhatsApp documents above it are not downloaded. */
export const WHATSAPP_FILE_CAP_BYTES = 20 * 1024 * 1024;

export type MediaKind = 'image' | 'document' | 'audio' | 'video';

/** One inbound media item, read structurally from the proto message (mimetype/fileName/fileLength/caption). */
export interface InboundMedia {
	kind: MediaKind;
	mimetype: string;
	fileName?: string;
	/** Declared length in bytes, when WhatsApp sent one. */
	fileLength?: number;
	caption?: string;
	/** The note's duration in seconds, when the proto carries a finite number (ADR-0126 D3). */
	seconds?: number;
}

/** The message that carries the media — Baileys' WAMessage, read structurally. */
export type MediaMessage = Record<string, unknown>;

/** Downloads one media item's bytes — owned by index.ts (`downloadMediaMessage`). */
export type MediaDownloader = (media: InboundMedia, message: MediaMessage) => Promise<Buffer>;

/** One failed download, with the diagnostics the log keeps (ADR-0110 D8) — never a prompt line. */
export interface MediaFailure {
	name: string;
	/** The status the error carries, when any — the KEY IS ABSENT when it carries none. */
	status?: number;
	/** The error's message. */
	message: string;
	/** The keys of the content the error was handed: `err.data.message`'s, else the whole message's. */
	keys: string[];
}

export interface ShapeDeps {
	downloadMediaMessage: MediaDownloader;
	/** The whole message as Baileys delivered it (`key` + `message`) — the downloader's second argument (ADR-0110 D1). */
	fullMessage: Record<string, unknown>;
	capBytes?: number;
	/** Seam for the generated fallback name's timestamp. */
	now?: () => number;
	/** The voice transcriber (ADR-0126 D3): present → `audio` becomes a prompt line instead of a file. */
	transcribe?: VoiceTranscriber;
}

export interface LandedFile {
	name: string;
	mediaType: string;
	/** base64 — the file route's body. */
	data: string;
}

export interface ShapedInbound {
	images: PromptImagePart[];
	files: LandedFile[];
	/** The captions, joined. */
	caption: string;
	/** One line per thing that did not make it (too large, download failed). */
	notes: string[];
	/** One entry per FAILED download — the log's record of the shape it was handed (ADR-0110 D8). */
	failures: MediaFailure[];
	/** One entry per transcribed voice note, ok or not (ADR-0126 D5: the failures become log lines in index.ts). */
	voice: VoiceResult[];
}

const MEDIA_KEYS: Record<string, MediaKind> = {
	imageMessage: 'image',
	documentMessage: 'document',
	audioMessage: 'audio',
	videoMessage: 'video'
};

/** proto stores fileLength as a number or a Long — read either. */
function lengthOf(v: unknown): number | undefined {
	if (typeof v === 'number' && Number.isFinite(v)) return v;
	if (v && typeof v === 'object' && typeof (v as { toNumber?: unknown }).toNumber === 'function') {
		const n = (v as { toNumber(): number }).toNumber();
		return Number.isFinite(n) ? n : undefined;
	}
	return undefined;
}

/** Every media item on the message, in a fixed order (image, document, audio, video). */
export function readInboundMedia(message: MediaMessage | undefined): InboundMedia[] {
	const out: InboundMedia[] = [];
	if (!message) return out;
	for (const [key, kind] of Object.entries(MEDIA_KEYS)) {
		const m = message[key] as { mimetype?: unknown; fileName?: unknown; fileLength?: unknown; caption?: unknown; seconds?: unknown } | undefined;
		if (!m || typeof m !== 'object') continue;
		const fileLength = lengthOf(m.fileLength);
		const seconds = lengthOf(m.seconds);
		out.push({
			kind,
			mimetype: typeof m.mimetype === 'string' ? m.mimetype : '',
			...(typeof m.fileName === 'string' && m.fileName.length > 0 ? { fileName: m.fileName } : {}),
			...(fileLength !== undefined ? { fileLength } : {}),
			...(seconds !== undefined ? { seconds } : {}),
			...(typeof m.caption === 'string' && m.caption.trim().length > 0 ? { caption: m.caption.trim() } : {})
		});
	}
	return out;
}

/** The inbox is flat (file route: basename only) — fold separators and `..` to `_`. */
export function inboxSafeName(name: string): string {
	const folded = name.replace(/\.\./g, '__').replace(/[/\\]/g, '_').replace(/\0/g, '');
	return folded.length === 0 || folded === '.' ? 'file' : folded;
}

/** `<kind>-<ts>.bin` — when WhatsApp sent no file name. */
export function fallbackName(kind: MediaKind, now: () => number = Date.now): string {
	return `${kind}-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.bin`;
}

function isPromptImageMediaType(value: string): value is PromptImageMediaType {
	return (PROMPT_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}

/** Shape the message's media: images as base64 parts, other media as files to land, captions joined, nothing downloaded over the cap. */
export async function shapeInbound(message: MediaMessage | undefined, deps: ShapeDeps): Promise<ShapedInbound> {
	const cap = deps.capBytes ?? WHATSAPP_FILE_CAP_BYTES;
	const now = deps.now ?? (() => Date.now());
	const shaped: ShapedInbound = { images: [], files: [], caption: '', notes: [], failures: [], voice: [] };
	const captions: string[] = [];
	for (const media of readInboundMedia(message)) {
		// ADR-0126 D3: with a transcriber the voice line comes FIRST, then the note's own caption (2.1-T(4)).
		const voiced = media.kind === 'audio' && deps.transcribe !== undefined;
		if (media.caption && !voiced) captions.push(media.caption);
		const name = inboxSafeName(media.fileName ?? fallbackName(media.kind, now));
		if (media.fileLength !== undefined && media.fileLength > cap) {
			shaped.notes.push(`"${name}" is too large (${Math.round(media.fileLength / 1_048_576)} MB, cap ${Math.round(cap / 1_048_576)} MB) — not attached`);
			continue;
		}
		let bytes: Buffer;
		try {
			bytes = await deps.downloadMediaMessage(media, deps.fullMessage);
		} catch (err) {
			shaped.notes.push(`"${name}" could not be downloaded (${err instanceof Error ? err.message : String(err)})`);
			shaped.failures.push(mediaFailure(name, err, deps.fullMessage));
			continue;
		}
		if (bytes.length > cap) {
			shaped.notes.push(`"${name}" is too large (${Math.round(bytes.length / 1_048_576)} MB, cap ${Math.round(cap / 1_048_576)} MB) — not attached`);
			continue;
		}
		if (voiced) {
			// ADR-0126 D3/D5: the transcript replaces the file; a failure (or a throw) is one line, never a failed turn.
			let r: VoiceResult;
			try {
				r = await deps.transcribe!(bytes, media.seconds);
			} catch (err) {
				r = { ok: false, ...(media.seconds !== undefined ? { seconds: media.seconds } : {}), reason: 'failed', detail: err instanceof Error ? err.message : String(err) };
			}
			shaped.voice.push(r);
			if (r.ok) captions.push(voiceNoteLine(r));
			else shaped.notes.push(voiceNoteLine(r));
			if (media.caption) captions.push(media.caption);
			continue;
		}
		const isImage = media.kind === 'image' || isPromptImageMediaType(media.mimetype);
		if (isImage) {
			shaped.images.push({ mediaType: isPromptImageMediaType(media.mimetype) ? media.mimetype : 'image/jpeg', data: bytes.toString('base64'), name });
		} else {
			shaped.files.push({ name, mediaType: media.mimetype.length > 0 ? media.mimetype : 'application/octet-stream', data: bytes.toString('base64') });
		}
	}
	shaped.caption = captions.join('\n');
	return shaped;
}

/** The log's record of a failed download: status, message, and the keys of the content the error was handed. */
function mediaFailure(name: string, err: unknown, wholeMessage: Record<string, unknown> | undefined): MediaFailure {
	const e = err as { output?: { statusCode?: unknown }; status?: unknown; data?: { message?: unknown } } | null | undefined;
	const status = e?.output?.statusCode ?? e?.status;
	const handed: unknown = e?.data?.message;
	const content = handed && typeof handed === 'object' ? handed : wholeMessage?.message;
	const keys = content && typeof content === 'object' ? Object.keys(content) : [];
	return {
		name,
		...(typeof status === 'number' ? { status } : {}),
		message: err instanceof Error ? err.message : String(err),
		keys
	};
}

/** Land every file through the guarded file route; a failure is one note, never a failed turn. */
export async function landFiles(
	files: readonly LandedFile[],
	client: Pick<DsiClient, 'file'>,
	sessionId: string
): Promise<{ landed: string[]; notes: string[] }> {
	const landed: string[] = [];
	const notes: string[] = [];
	for (const f of files) {
		try {
			const out = await client.file(sessionId, { name: f.name, mediaType: f.mediaType, data: f.data });
			landed.push(out.path);
		} catch (err) {
			// ADR-0123 D2/D3: let DSI missing-session errors escape to recoverStaleSession instead of hiding them in a note.
			if (isSessionNotFound(err)) throw err;
			notes.push(`"${f.name}" could not be landed (${err instanceof Error ? err.message : String(err)})`);
		}
	}
	return { landed, notes };
}

/** The prompt the agent receives: `Attached files:` lines, the caption, then the notes. */
export function composePrompt(shaped: ShapedInbound, landed: readonly string[] = [], extraNotes: readonly string[] = []): string {
	const parts: string[] = [];
	if (landed.length > 0) parts.push(`Attached files:\n${landed.map((p) => `- ${p}`).join('\n')}`);
	if (shaped.caption.length > 0) parts.push(shaped.caption);
	const notes = [...shaped.notes, ...extraNotes];
	if (notes.length > 0) parts.push(notes.join('\n'));
	return parts.join('\n\n');
}
