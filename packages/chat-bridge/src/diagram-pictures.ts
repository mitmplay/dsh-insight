/*
 * diagram-pictures — the picture hook of a reply (ADR-0103 D5/D6/D7, lifted into
 * chat-bridge by ADR-0125 D1). The ONE implementation both doors use; a door
 * brings only its `sendPhoto` seam and its log prefix.
 *
 * The `beforeFinal` hook renders every mermaid source of the FINAL text (never a
 * streamed edit) and answers whether the text may point at pictures: only when
 * ALL of them rendered — all-or-nothing, so a pointer can never dangle. A failed
 * diagram logs exactly one line and its source stays in the text. The PNGs that
 * DID render are kept (the work is done) and sent after the text resolves, in
 * document order; a failed send logs exactly one line and never fails the turn —
 * the text is already delivered.
 *
 * Platform-neutral by construction: this module names no platform library (no
 * grammy, no baileys, no playwright) — it sees the door only through `out.sendPhoto`.
 */
import { mermaidSources } from './mermaid-sources.ts';
import { renderMermaidImage } from './mermaid-image.ts';

export interface PictureOut {
	/** The door's one media seam: a PNG for this chat. A rejection is logged by `send()`, never rethrown. */
	sendPhoto(photo: Uint8Array): Promise<unknown>;
}

export interface DiagramPicturesDeps {
	out: PictureOut;
	/** Seam for tests; defaults to the real Chrome render. */
	renderImage?: typeof renderMermaidImage;
	/** One line per failure; defaults to console.error. */
	log?: (line: string) => void;
	/** The door's log prefix, so the lines stay the door's own; defaults to '[door]'. */
	prefix?: string;
}

/** One line for a log: the library's own description when it has one, else the message. */
export function describeError(err: unknown): string {
	if (err !== null && typeof err === 'object') {
		const e = err as { description?: unknown; message?: unknown };
		if (typeof e.description === 'string' && e.description.length > 0) return e.description;
		if (typeof e.message === 'string' && e.message.length > 0) return e.message;
	}
	return String(err);
}

/** Diagram pictures for one reply: the `beforeFinal` hook and the `send()` that follows the text. */
export function diagramPictures(deps: DiagramPicturesDeps): {
	beforeFinal: (finalText: string) => Promise<{ picturePointers: boolean }>;
	send: () => Promise<void>;
} {
	const render = deps.renderImage ?? renderMermaidImage;
	const log = deps.log ?? console.error;
	const prefix = deps.prefix ?? '[door]';
	const pictures: Uint8Array[] = [];
	return {
		beforeFinal: async (finalText) => {
			const sources = mermaidSources(finalText);
			if (sources.length === 0) return { picturePointers: false };
			let rendered = 0;
			for (const source of sources) {
				try {
					pictures.push(await render(source));
					rendered += 1;
				} catch (err) {
					log(`${prefix} diagram not rendered, source sent as text (${describeError(err)})`);
				}
			}
			return { picturePointers: rendered === sources.length };
		},
		send: async () => {
			for (const png of pictures) {
				try {
					await deps.out.sendPhoto(png);
				} catch (err) {
					// The never-fail-a-turn rule (ADR-0097): the text is already delivered.
					log(`${prefix} diagram picture not sent (${describeError(err)})`);
				}
			}
		}
	};
}
