/**
 * status-listener — the bot's identity endpoint (ADR-0091 D2). node:http on
 * 127.0.0.1 ONLY; `GET /` answers who the bot is; every other path or method
 * is 404. It is a status endpoint, never a control channel: nothing can be
 * started, stopped or prompted through it.
 *
 * ONE exception (ADR-0133 Amendment 2, D14): `POST /cadence` arms or clears
 * the notebook cadence. The listener only PARSES the body with the router's own
 * `parseEveryArg` and hands it to the `onCadence` seam — the door owns the
 * write through the router's `setCadence`/`clearCadence`. This module never
 * imports chat-map or a door; without a seam the route does not exist (404).
 *
 * ONE READ route beside it (ADR-0133 Amendment 2, D17 — operator decision
 * 2026-12-19): `POST /ctx` {chatId} asks the door for a chat's `/ctx` line. The
 * listener only names the chat; the door answers the text. Read-only: nothing
 * is armed, cleared or prompted through it.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { parseEveryArg } from './cadence.ts';
import { NOTEBOOK_USAGE } from './notebook.ts';

/** ADR-0133 Amendment 2 (D14) — `POST /cadence`, parsed. `every: "off"` clears; an interval + task arms or replaces. */
export type CadenceRequest =
	| { readonly kind: 'clear'; readonly chatId: string }
	| { readonly kind: 'arm'; readonly chatId: string; readonly everyMs: number; readonly task: string };

/** What the door answers through the seam — the listener sends it back as the body (200, or 404 for an unknown chat). */
export type CadenceResult =
	| { readonly ok: true; readonly every: string; readonly nextAt: number; readonly task: string }
	| { readonly ok: true; readonly cleared: true }
	| { readonly ok: false; readonly error: 'unknown-chat' };

/** The seam between the route and the ONE writer (the door's `setCadence`/`clearCadence`/`save`). */
export type OnCadence = (req: CadenceRequest) => CadenceResult | Promise<CadenceResult>;

/** ADR-0133 Amendment 2 (D17) — what the door answers to `POST /ctx`: the chat's `/ctx` line, or `unknown-chat`. */
export type CtxResult = { readonly ok: true; readonly ctx: string } | { readonly ok: false; readonly error: 'unknown-chat' };

/** The seam between the read route and the door's `/ctx` computation (`contextLoad` + `loadLine`). */
export type OnCtx = (chatId: string) => CtxResult | Promise<CtxResult>;

/** `POST /ctx`'s body `{chatId}` → the id, or `null` when it is not a non-empty string. */
export function parseCtxBody(body: unknown): string | null {
	if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
	const chatId = (body as Record<string, unknown>)['chatId'];
	return typeof chatId === 'string' && chatId.length > 0 ? chatId : null;
}

/** The largest body the route reads; anything bigger is refused as usage. */
const MAX_BODY = 64 * 1024;

/**
 * `{chatId, every, task?}` → a request, or `usage`. The interval is parsed by
 * the router's own parser: the body is re-bound into the `every <Nm|Nh> <task>`
 * grammar, so there is no second grammar here (and arming needs a task, exactly
 * like `/notebook every`). `every: "off"` needs no task.
 */
export function parseCadenceBody(body: unknown): CadenceRequest | { usage: true } {
	if (typeof body !== 'object' || body === null || Array.isArray(body)) return { usage: true };
	const chatId = (body as Record<string, unknown>)['chatId'];
	const every = (body as Record<string, unknown>)['every'];
	const task = (body as Record<string, unknown>)['task'];
	if (typeof chatId !== 'string' || chatId.length === 0 || typeof every !== 'string') return { usage: true };
	if (every.trim().toLowerCase() === 'off') return { kind: 'clear', chatId };
	const parsed = parseEveryArg(`${every.trim()} ${typeof task === 'string' ? task.trim() : ''}`);
	if ('usage' in parsed) return { usage: true };
	return { kind: 'arm', chatId, everyMs: parsed.everyMs, task: parsed.task };
}

function readJson(req: IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		let text = '';
		req.setEncoding('utf8');
		req.on('data', (chunk: string) => {
			text += chunk;
		});
		req.on('end', () => {
			if (text.length > MAX_BODY) return resolve(undefined);
			try {
				resolve(JSON.parse(text) as unknown);
			} catch {
				resolve(undefined);
			}
		});
		req.on('error', reject);
	});
}

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
	const text = JSON.stringify(payload);
	res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
	res.end(text);
}

/** What the bot says about itself. `ok: true` is added by the listener. */
export interface BotStatus {
	/** The floor's slot from DSI_SLOT — reported verbatim, null when absent. */
	slot: number | null;
	pid: number;
	/** The DSI this bot serves = the DSI_UI stamp it was spawned with. */
	upstream: string;
	startedAt: string;
	allowCount: number;
	/**
	 * The digits of the WhatsApp number this bot is paired to (ADR-0105 D7) — null
	 * until paired. Optional: a face without numbers (Telegram) never sets it.
	 */
	number?: string | null;
}

/** The fields a setStatus patch may touch — nothing outside BotStatus is ever added to the body. */
const STATUS_KEYS = ['slot', 'pid', 'upstream', 'startedAt', 'allowCount', 'number'] as const;

export interface StatusListener {
	/** null when no listener runs (port 0/unset). */
	port: number | null;
	/** Merge into the live status; the next GET answers it (ADR-0105 D7: `number` arrives after boot). */
	setStatus(patch: Partial<BotStatus>): void;
	close(): Promise<void>;
}

export interface StatusListenerOptions {
	/** 0, unset or non-finite → no listener (ADR-0090 bots run exactly as before). */
	port?: number | string | undefined;
	status: BotStatus;
	/**
	 * ADR-0133 Amendment 2 (D14): wires `POST /cadence`. Absent → the route does
	 * not exist and the listener is status-only, exactly as before.
	 */
	onCadence?: OnCadence | undefined;
	/** ADR-0133 Amendment 2 (D17): wires the READ route `POST /ctx`. Absent → 404, as before. */
	onCtx?: OnCtx | undefined;
	/** Seam for tests / the boot log. */
	log?: (line: string) => void;
	/** The `[<prefix>]` of the error line — the bot's name (default `bridge`). */
	logPrefix?: string;
}

export function startStatusListener(options: StatusListenerOptions): StatusListener {
	const logPrefix = options.logPrefix ?? 'bridge';
	const onCadence = options.onCadence;
	const onCtx = options.onCtx;
	const port = typeof options.port === 'string' ? Number(options.port) : (options.port ?? 0);
	if (!Number.isInteger(port) || port <= 0) {
		return { port: null, setStatus: () => {}, close: async () => {} };
	}

	// Serialized per request, never at boot: the status is what the bot is NOW (ADR-0105).
	const live: BotStatus = { ...options.status };
	const body = (): string => JSON.stringify({ ok: true, ...live });
	const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		if (req.method === 'GET' && req.url === '/') {
			const text = body();
			res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
			res.end(text);
			return;
		}
		if (req.method === 'POST' && req.url === '/cadence' && onCadence) {
			const parsed = parseCadenceBody(await readJson(req));
			if ('usage' in parsed) return sendJson(res, 400, { ok: false, error: 'usage', usage: NOTEBOOK_USAGE });
			const result = await onCadence(parsed);
			return sendJson(res, result.ok ? 200 : 404, result);
		}
		if (req.method === 'POST' && req.url === '/ctx' && onCtx) {
			const chatId = parseCtxBody(await readJson(req));
			if (chatId === null) return sendJson(res, 400, { ok: false, error: 'bad-request' });
			const result = await onCtx(chatId);
			return sendJson(res, result.ok ? 200 : 404, result);
		}
		// No other route exists — status only, no control (D2).
		res.writeHead(404, { 'content-type': 'text/plain' });
		res.end('not found');
	};
	let server: Server | undefined;
	server = createServer((req, res) => {
		void handle(req, res).catch(() => {
			if (res.headersSent) return res.end();
			sendJson(res, 500, { ok: false, error: 'internal' });
		});
	});
	server.on('error', (err) => {
		(options.log ?? console.error)(`[${logPrefix}] status listener on 127.0.0.1:${port} failed: ${err instanceof Error ? err.message : String(err)}`);
	});
	server.listen(port, '127.0.0.1');

	return {
		port,
		setStatus: (patch) => {
			for (const key of STATUS_KEYS) {
				if (!(key in patch)) continue;
				const value = patch[key];
				if (value !== undefined) Object.assign(live, { [key]: value });
			}
		},
		close: () =>
			new Promise<void>((resolve) => {
				if (!server) return resolve();
				server.close(() => resolve());
				server.closeAllConnections();
				server = undefined;
			})
	};
}
