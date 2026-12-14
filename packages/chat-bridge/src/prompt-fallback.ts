/*
 * prompt-fallback — what a chat door does with a REFUSED prompt (ADR-0110 D4–D7).
 *  - D4 classifyPromptError: the host's refusal, read by its own words. Busy means busy — only `session/agent-busy`
 *    says busy. `session/attachment-invalid` is about the model only when details.reason is
 *    `MODEL_DOES_NOT_SUPPORT_IMAGES`. Everything else is `null` and stays the door's to throw.
 *  - D5/D6 imagesToLandings / withLandedPaths: on the model refusal the photo is kept as a FILE and the prompt is
 *    asked once more with its path — the retry carries text only, never pixels.
 *  - D7 noImagesLine: the one line the user reads. Every wording contains `model can't read images`;
 *    none advises sending the photo as a document (an image-typed document takes the image road anyway).
 * Shared by both doors; the only bridge module it reads is dsi-client.ts.
 */
import { DsiClientError, type DsiClient, type PromptImagePart } from './dsi-client.ts';

export type PromptRefusal = { kind: 'busy' } | { kind: 'model-no-images' } | null;

/** The host's one reason for a model that cannot look at pictures (dsh-api-session-controller commands.js:359-365). */
export const MODEL_NO_IMAGES_REASON = 'MODEL_DOES_NOT_SUPPORT_IMAGES';

/** Busy iff `session/agent-busy`; a model refusal iff `session/attachment-invalid` + the exact reason; else `null`. */
export function classifyPromptError(err: unknown): PromptRefusal {
	if (!(err instanceof DsiClientError)) return null;
	if (err.code === 'session/agent-busy') return { kind: 'busy' };
	if (err.code === 'session/attachment-invalid') {
		const details = err.details;
		const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : undefined;
		if (reason === MODEL_NO_IMAGES_REASON) return { kind: 'model-no-images' };
	}
	return null;
}

/** One image on its way to the file route — the file route's body. */
export interface ImageLanding {
	name: string;
	mediaType: string;
	data: string;
}

/** One landing per image, fields copied; an image with no name lands as `image.jpg`. */
export function imagesToLandings(images: readonly PromptImagePart[]): ImageLanding[] {
	return images.map((image) => ({ name: image.name || 'image.jpg', mediaType: image.mediaType, data: image.data }));
}

const LINE_HEAD = "The model can't read images";

/** The D7 line — five wordings, by how many of the images were saved. */
export function noImagesLine(saved: number, total: number): string {
	if (saved === 0) {
		return total > 1
			? `${LINE_HEAD}, and saving them as files failed — they could not be passed on.`
			: `${LINE_HEAD}, and saving the photo as a file failed — it could not be passed on.`;
	}
	if (saved < total) return `${LINE_HEAD}, so I've attached ${saved} of ${total} as files for the agent instead.`;
	return total > 1
		? `${LINE_HEAD}, so I've attached them as files for the agent instead.`
		: `${LINE_HEAD}, so I've attached the photo as a file for the agent instead.`;
}

const BLOCK_HEAD = 'Attached files:';

/**
 * Join the saved paths into the text's LEADING `Attached files:` block (the shape both shapers write first),
 * or prepend one. An empty `landed` returns the text unchanged (ADR-0110 D6).
 */
export function withLandedPaths(text: string, landed: readonly string[]): string {
	if (landed.length === 0) return text;
	const lines = landed.map((p) => `- ${p}`).join('\n');
	if (text.startsWith(BLOCK_HEAD + '\n')) {
		const rest = text.slice(BLOCK_HEAD.length + 1);
		const end = rest.indexOf('\n\n');
		const block = end === -1 ? rest : rest.slice(0, end);
		const tail = end === -1 ? '' : rest.slice(end);
		return `${BLOCK_HEAD}\n${block.length > 0 ? block + '\n' : ''}${lines}${tail}`;
	}
	return text.length === 0 ? `${BLOCK_HEAD}\n${lines}` : `${BLOCK_HEAD}\n${lines}\n\n${text}`;
}

/** Both DSI spellings for a missing session: DSH RPC `session/not-found` (502) and file-landing `session-not-found` (404) (ADR-0123 D2). */
export function isSessionNotFound(err: unknown): boolean {
	return err instanceof DsiClientError && (err.code === 'session/not-found' || err.code === 'session-not-found');
}

/** Verify against DSH's session ledger (events?since=-1&full=1) that a session is truly absent (ADR-0123 D2). */
export async function confirmSessionMissing(client: Pick<DsiClient, 'events'>, sessionId: string): Promise<boolean> {
	try {
		await client.events(sessionId, -1, { full: true });
		return false;
	} catch (err) {
		return isSessionNotFound(err);
	}
}

export interface RecoverStaleSessionOptions<T> {
	sessionId: string;
	client: Pick<DsiClient, 'events'>;
	run: (sessionId: string) => Promise<T>;
	recreate: () => Promise<string>;
	log?: (line: string) => void;
}

/** Verified one-shot recovery on confirmed stale sessions (ADR-0123 D2): never wipes on unconfirmed/transient errors, never loops. */
export async function recoverStaleSession<T>(opts: RecoverStaleSessionOptions<T>): Promise<T> {
	try {
		return await opts.run(opts.sessionId);
	} catch (err) {
		if (!isSessionNotFound(err)) throw err;
		const missing = await confirmSessionMissing(opts.client, opts.sessionId);
		if (!missing) throw err;
		const freshId = await opts.recreate();
		opts.log?.(`stale session ${opts.sessionId} not found — recreated ${freshId}`);
		return await opts.run(freshId);
	}
}
