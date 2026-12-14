/**
 * api-dsh — POST /api/dsh/session/[sessionId]/file  (ADR-0090 D2, NEW)
 *
 * Land a NON-image attachment inside the session's workspace so the agent
 * can read it with its own tools (the host has no write-file RPC).
 * Body {name, mediaType, data(base64)} → {ok:true, path}.
 *
 * Guarded (requireBridgeToken, fail closed). The destination directory is
 * resolved from the HOST's session row (`workspace`, types.ts:401) — never
 * from the body; `name` is basename-only (no separators, no '..'). Bytes
 * only ever land under <workspace>/.telegram-inbox/<ts>/<name>.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { json } from '@sveltejs/kit';
import { getDshConnection } from '$lib/server/dsh-connection';
import { mapRpcFailure, statusFor } from '$lib/server/dsh-rpc';
import { requireBridgeToken } from '$lib/server/bridge-guard.js';

import type { RequestHandler } from './$types';

// +server.ts may export ONLY handlers (SvelteKit validates every other name at
// request time — observed live 2026-12-02: a helper export 500s the route).
// Helpers below stay module-private; tests pin them through behaviour.
const TELEGRAM_INBOX_DIR = '.telegram-inbox';

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const WORKSPACE_NOT_LOCAL_CODES = new Set(['EACCES', 'EROFS', 'ENOENT', 'EPERM']);
const WORKSPACE_NOT_LOCAL_MSG =
	'session workspace is not accessible on the DSI host — non-image file uploads need a local or shared workspace path (images still work over RPC)';

function bad(code: string, message: string, status = 400): Response {
	return json({ ok: false, error: { code, message } }, { status });
}

/** Flat inbox: a bare file name — no separators (either kind), no NUL, no traversal. */
function isInboxSafeName(name: string): boolean {
	return (
		name.length > 0 &&
		name !== '.' &&
		name !== '..' &&
		!name.includes('/') &&
		!name.includes('\\') &&
		!name.includes('\0')
	);
}

/** <ts> folder name for this landing — ISO time with path-hostile chars folded. */
function inboxStamp(now = new Date()): string {
	return now.toISOString().replace(/[:.]/g, '-');
}

export const POST: RequestHandler = async ({ params, request }) => {
	const denied = requireBridgeToken(request);
	if (denied) return denied;

	const sessionId = params.sessionId;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return bad('bad-json', 'request body is not valid JSON');
	}
	const rec = (body ?? {}) as { name?: unknown; mediaType?: unknown; data?: unknown };
	if (typeof rec.name !== 'string' || !isInboxSafeName(rec.name)) {
		return bad('bad-name', 'name must be a bare file name (no path separators, no ..)');
	}
	if (typeof rec.mediaType !== 'string' || rec.mediaType.length === 0) {
		return bad('bad-media-type', 'mediaType must be a non-empty string');
	}
	if (typeof rec.data !== 'string' || rec.data.length === 0 || !BASE64_RE.test(rec.data)) {
		return bad('bad-data', 'data must be non-empty base64');
	}

	// Destination from the HOST's row, never from the request body.
	let workspace: string | null | undefined;
	try {
		const list = await getDshConnection().listSessions();
		workspace = list.items.find((row) => row.sessionId === sessionId)?.workspace;
	} catch (err) {
		return json(mapRpcFailure(err), { status: statusFor(err) });
	}
	if (workspace === undefined) {
		return bad('session-not-found', 'no session ' + sessionId, 404);
	}
	if (typeof workspace !== 'string' || !isAbsolute(workspace)) {
		return bad('no-workspace', 'session ' + sessionId + ' has no workspace', 409);
	}
	if (!existsSync(workspace)) {
		return bad('workspace-not-local', WORKSPACE_NOT_LOCAL_MSG, 422);
	}

	const inboxRoot = join(workspace, TELEGRAM_INBOX_DIR);
	const dir = join(inboxRoot, inboxStamp());
	const target = join(dir, rec.name);
	// Belt and braces: the resolved target must stay under the inbox root.
	if (!target.startsWith(inboxRoot + sep)) {
		return bad('bad-name', 'refusing to write outside the inbox');
	}
	try {
		mkdirSync(dir, { recursive: true });
		writeFileSync(target, Buffer.from(rec.data, 'base64'));
	} catch (err) {
		const code = (err as NodeJS.ErrnoException)?.code;
		if (code && WORKSPACE_NOT_LOCAL_CODES.has(code)) {
			return bad('workspace-not-local', WORKSPACE_NOT_LOCAL_MSG, 422);
		}
		throw err;
	}
	return json({ ok: true, path: target });
};
