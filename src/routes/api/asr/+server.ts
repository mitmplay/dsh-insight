/*
 * POST /api/asr?seconds=<n> — the desk's one transcription route (ADR-0158 D1).
 *
 * Thin HTTP over `transcribeDesk`: the body is the recording, the status code is
 * `httpStatusFor`, and a rejected transcriber becomes a 500 — no logic lives here.
 * BC-1: the browser's only origin — the audio goes to the engine on this host, nowhere else.
 */
import { json } from '@sveltejs/kit';
import { DESK_BODY_LIMIT, httpStatusFor, transcribeDesk } from '$lib/server/desk-asr';
import { parseYamlSettings, readSettingsDocument } from '$lib/server/settings-document';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, url }) => {
	const seconds = Number(url.searchParams.get('seconds'));
	const s = Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
	const len = Number(request.headers.get('content-length') ?? 0);
	if (len > DESK_BODY_LIMIT) return json({ ok: false, reason: 'too-long', detail: 'body over the desk limit' }, { status: 413 });
	const bytes = await request.arrayBuffer();
	if (bytes.byteLength > DESK_BODY_LIMIT) return json({ ok: false, reason: 'too-long', detail: 'body over the desk limit' }, { status: 413 });
	const { text } = readSettingsDocument('dsi');
	const doc = parseYamlSettings(text) ?? {};
	try {
		const r = await transcribeDesk(Buffer.from(bytes), s, doc);
		return r.ok
			? json({ ok: true, text: r.text, seconds: r.seconds }, { status: 200 })
			: json({ ok: false, reason: r.reason, detail: r.detail }, { status: httpStatusFor(r) });
	} catch (err) {
		return json({ ok: false, reason: 'failed', detail: String(err instanceof Error ? err.message : err).slice(-200) }, { status: 500 });
	}
};
