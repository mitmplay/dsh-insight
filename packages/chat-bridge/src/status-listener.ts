/**
 * status-listener — the bot's identity endpoint (ADR-0091 D2). node:http on
 * 127.0.0.1 ONLY; `GET /` answers who the bot is; every other path or method
 * is 404. It is a status endpoint, never a control channel: nothing can be
 * started, stopped or prompted through it.
 */
import { createServer, type Server } from 'node:http';

/** What the bot says about itself. `ok: true` is added by the listener. */
export interface BotStatus {
	/** The floor's slot from DSI_SLOT — reported verbatim, null when absent. */
	slot: number | null;
	pid: number;
	/** The DSI this bot serves = the DSI_UI stamp it was spawned with. */
	upstream: string;
	startedAt: string;
	allowCount: number;
}

export interface StatusListener {
	/** null when no listener runs (port 0/unset). */
	port: number | null;
	close(): Promise<void>;
}

export interface StatusListenerOptions {
	/** 0, unset or non-finite → no listener (ADR-0090 bots run exactly as before). */
	port?: number | string | undefined;
	status: BotStatus;
	/** Seam for tests / the boot log. */
	log?: (line: string) => void;
	/** The `[<prefix>]` of the error line — the bot's name (default `bridge`). */
	logPrefix?: string;
}

export function startStatusListener(options: StatusListenerOptions): StatusListener {
	const logPrefix = options.logPrefix ?? 'bridge';
	const port = typeof options.port === 'string' ? Number(options.port) : (options.port ?? 0);
	if (!Number.isInteger(port) || port <= 0) {
		return { port: null, close: async () => {} };
	}

	const body = JSON.stringify({ ok: true, ...options.status });
	let server: Server | undefined;
	server = createServer((req, res) => {
		if (req.method === 'GET' && req.url === '/') {
			res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
			res.end(body);
			return;
		}
		// No other route exists — status only, no control (D2).
		res.writeHead(404, { 'content-type': 'text/plain' });
		res.end('not found');
	});
	server.on('error', (err) => {
		(options.log ?? console.error)(`[${logPrefix}] status listener on 127.0.0.1:${port} failed: ${err instanceof Error ? err.message : String(err)}`);
	});
	server.listen(port, '127.0.0.1');

	return {
		port,
		close: () =>
			new Promise<void>((resolve) => {
				if (!server) return resolve();
				server.close(() => resolve());
				server.closeAllConnections();
				server = undefined;
			})
	};
}
