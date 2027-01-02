/*
 * GET /api/asr/status — the desk's microphone status (ADR-0158 D1).
 *
 * One transcriber: the desk reports the SAME engine the bots installed, through
 * `deskAsrStatus`. 200 always — off is a state the Mic shows, not an error.
 * BC-1: the browser's only origin — it never reaches DSH for this.
 */
import { json } from '@sveltejs/kit';
import { deskAsrStatus } from '$lib/server/desk-asr';
import { parseYamlSettings, readSettingsDocument } from '$lib/server/settings-document';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
	const { text } = readSettingsDocument('dsi');
	return json(deskAsrStatus(parseYamlSettings(text) ?? {}));
};
