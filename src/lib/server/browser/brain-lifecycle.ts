/**
 * ADR-0095 D1/D2 — the brain, the reaper, the traffic counters and the close
 * ladder (ADR-0029 D7/D8, ADR-0030, ADR-0037, ADR-0061 A6, ADR-0088). Free
 * functions over the shared entry; never imports a birth module.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';

import { readBrowserConfig } from '$lib/server/insight-config.js';
import { state, peekEntry, type RegistryEntry } from './entry-state.js';

/** The MCP brain version — PINNED (spec W3 3.1; the ADR-0029 D7 ledger: the
 *  package pins its own playwright copy, never float it). */
export const PLAYWRIGHT_MCP_PIN = '0.0.83';

/** The in-process brain's STABLE listener port — the static preset entry
 *  (dsh-app-dev-preset's mcp-client instance) points here, so the URL never
 *  moves. One brain at a time (the browser panel is a floor singleton). */
export const MCP_BRAIN_PORT = Number(process.env.GLASS_PORT ?? 8115);

/** The reaper's ONLY test — pure: a session is reaper-eligible when nobody
 *  watches its stream AND its last MCP tool traffic is older than idleMs.
 *  An active agent (traffic younger than idleMs) is NEVER eligible (D2). */
export function reaperEligible(
	e: Pick<RegistryEntry, 'streamSubscribers' | 'lastMcpActivity'>,
	idleMs: number,
	now: number
): boolean {
	if (e.streamSubscribers > 0) return false;
	return now - e.lastMcpActivity >= idleMs;
}

/** Brain re-homing (BUGFIX 2026-10-25): release the stable brain port
 *  from any OTHER live session so the NEWEST glass binds it. The DSH
 *  preset's brain URL is static (8115, ADR-0134 D1) — without this, the agent keeps
 *  driving an older glass while the operator watches the new one. The
 *  evicted glass mirrors fine; its status strip honestly reports the
 *  brain down (ADR-0029 D7: the mirror never depends on the brain). */
export function evictBrainPort(brainPort: number, exceptId: string): void {
	for (const e of state().entries.values()) {
		if (e.id === exceptId || !e.mcpInProcess || e.mcpInProcess.port !== brainPort) continue;
		const brain = e.mcpInProcess as {
			connection?: { close?: () => Promise<void> };
			httpServer?: { closeAllConnections?: () => void; close?: (cb?: () => unknown) => unknown };
		};
		void (async () => {
			try {
				await new Promise<void>((res) => {
					brain.httpServer?.closeAllConnections?.();
					brain.httpServer?.close?.(() => res());
					setTimeout(res, 1500);
				});
				await brain.connection?.close?.();
			} catch {
				// eviction is best-effort — the port scan then frees the seat
			}
		})();
		e.mcpInProcess?.release?.(); // A6 D7e: drop the process-level guard with the brain
		e.mcpInProcess = null;
		e.mcpHealth = 'down';
		e.mcpError = 'brain re-homed to a newer glass';
	}
}

/** A6 D7e — the built floor now carries the brain, so a LATE failure must
 *  demote the brain, never kill the floor. Two guards per brain:
 *  1. an 'error' listener on the sibling http listener (node's default for a
 *     stray server error event is a process exit — that default is fatal to a
 *     production floor);
 *  2. a scoped unhandledRejection guard for the brain's lifetime, filtering
 *     to brain-sourced rejections (playwright/mcp or MCP-SDK frames in the
 *     stack) so unrelated crashes still surface loudly. release() removes the
 *     process-level guard at teardown (evict + D8 close call it). */
export function attachBrainGuards(entry: RegistryEntry): void {
	const brain = entry.mcpInProcess;
	if (!brain) return;
	const demote = (what: string, err: unknown): void => {
		entry.mcpHealth = 'down'; // the mirror keeps working — graceful (D7 fallback)
		entry.mcpError = what + ': ' + (err instanceof Error ? err.message : String(err));
		entry.mcpInProcess = null;
		release();
	};
	const isBrainSourced = (reason: unknown): boolean => {
		const stack = reason instanceof Error ? (reason.stack ?? '') : String(reason);
		return stack.includes('@playwright/mcp') || stack.includes('modelcontextprotocol') || stack.includes('startInProcessMcp');
	};
	const rejectionGuard = (reason: unknown): void => {
		if (entry.mcpInProcess !== brain) return; // the brain was already released
		if (isBrainSourced(reason)) demote('unhandled rejection', reason);
	};
	const release = (): void => {
		process.off('unhandledRejection', rejectionGuard);
		if (entry.mcpInProcess === brain) brain.release = undefined;
	};
	// PREPEND: a host (vitest, a supervisor) may register its own
	// unhandledRejection handler that rethrows — registering first keeps the
	// demotion deterministic even when a later handler throws.
	process.prependListener('unhandledRejection', rejectionGuard);
	brain.release = release;
	(brain.httpServer as { on?: (ev: string, cb: (e: unknown) => void) => void }).on?.('error', (e) => demote('brain listener', e));
}

/** The in-process brain (D7): createConnection attached to the SAME headed
 *  browser via cdpEndpoint, served over a SIBLING http listener (SSE +
 *  messages endpoints) so a streamable-http MCP client (the DSH agent) can
 *  reach it without a child process. Port = session port + 100 (9501...):
 *  unique per session, out of the debug-port range. */
export async function startInProcessMcp(browserPort: number, brainPort: number, onTraffic?: () => void): Promise<{ connection: unknown; httpServer: unknown; port: number }> {
	const [{ createConnection }, { StreamableHTTPServerTransport }, http] = await Promise.all([
		import('@playwright/mcp'),
		import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
		import('node:http')
	]);
	const connection = await createConnection({
		browser: { cdpEndpoint: 'http://127.0.0.1:' + browserPort }
	});
	// STREAMABLE-HTTP (not the legacy SSE pair): the DSH mcp-client speaks
	// StreamableHTTPClientTransport — ONE endpoint, POST initialize/tools,
	// JSON responses. Stateless (no session id): each POST carries its own
	// initialize per the SDK's stateless mode; the connection+browser are
	// shared, only the transport lifecycle is per-request.
	const transport = new StreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true
	});
	await connection.connect(transport);
	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (url.pathname !== '/sse') {
			res.statusCode = 404;
			res.end();
			return;
		}
		// SDK 1.25.x unified API: handleRequest dispatches on req.method
		// (the old handlePost/Get/DeleteRequest trio does not exist and its
		// absence threw inside the handler → empty 200s — the operator's bug)
		// Every request is MCP tool traffic — the reaper's idle clock
		// resets here, so an agent mid-task is NEVER reaped (ADR-0030 D2).
		onTraffic?.();
		try {
			await transport.handleRequest(req, res);
		} catch {
			if (!res.writableEnded) res.end();
		}
	});
	// ALL brain ports live in ONE per-slot range (8k15..8k75, ADR-0134 D1): the stable primary is
	// the singleton floor brain; additional concurrent brains scan upward.
	// Never the debug-port neighborhood — a live floor's brains would
	// collide with unit tests and other sessions binding +100.
	let port: number;
	try {
		port = await listen(server, brainPort);
	} catch {
		let lastErr: unknown = null;
		port = 0;
		for (let p = brainPort + 1; p <= brainPort + 60; p++) {
			try {
				port = await listen(server, p);
				break;
			} catch (e) {
				lastErr = e;
			}
		}
		if (port === 0) throw lastErr ?? new Error('no free brain port in ' + brainPort + '+ range');
	}
	return { connection, httpServer: server, port };
}

const listen = (server: import('node:http').Server, port: number): Promise<number> =>
	new Promise((res, rej) => {
		const onError = (): void => {
			server.off('listening', onListen);
			rej(new Error('EADDRINUSE ' + port));
		};
		const onListen = (): void => {
			server.off('error', onError);
			const a = server.address();
			res(typeof a === 'object' && a ? a.port : port);
		};
		server.once('error', onError);
		server.once('listening', onListen);
		server.listen(port, '127.0.0.1');
	});

/** The brain's live SSE URL — the ACTUAL bound port (stable 8115 in the
 *  common case, session-relative in the rare fallback). */
export function mcpBrainUrl(id: string): string {
	const e = peekEntry(id);
	const port = e.mcpInProcess?.port ?? e.brainPort;
	return 'http://127.0.0.1:' + port + '/sse';
}

/** Reaper inputs — the routes call these so the registry never imports a
 *  route (the wiring-point rule stays one-directional). */
export function noteStreamOpen(id: string): void {
	const e = state().entries.get(id);
	if (e) e.streamSubscribers += 1;
}

export function noteStreamClose(id: string): void {
	const e = state().entries.get(id);
	if (e) e.streamSubscribers = Math.max(0, e.streamSubscribers - 1);
}

export function noteMcpTraffic(id: string): void {
	const e = state().entries.get(id);
	if (e) e.lastMcpActivity = Date.now();
}

/** The idle reaper (ADR-0030 D2): a SAFETY NET, never the owner. A
 *  session with zero stream subscribers and no MCP tool traffic for
 *  `browser.idleMs` is closed through the SAME idempotent close(id) the
 *  panel-close click uses. Headless-default makes this a correctness
 *  requirement: an invisible browser must not outlive its last driver. */
export function ensureReaper(idleMs: number): void {
	const s = state() as { reaperTimer?: ReturnType<typeof setInterval> };
	if (s.reaperTimer) return;
	s.reaperTimer = setInterval(
		() => {
			const now = Date.now();
			for (const e of state().entries.values()) {
				if (!reaperEligible(e, idleMs, now)) continue;
				void closeEntry(e, 'reaped').catch(() => undefined);
			}
		},
		Math.min(idleMs / 2, 30_000)
	);
	s.reaperTimer.unref?.();
}

/** Wave 3 (3.1) owns the real arg matrix; Wave 1 wires the spawn so close
 *  ordering (mcp child → cdp → browser) is pinned from day one. */
export function spawnMcpChild(entry: RegistryEntry, mcpPin: string): void {
	const child = spawn(
		'npx',
		['@playwright/mcp@' + mcpPin, '--cdp-endpoint', 'http://127.0.0.1:' + entry.port],
		{ stdio: 'ignore', detached: false }
	);
	entry.mcpChild = child;
	child.on('error', (e) => {
		entry.mcpHealth = 'down'; // mirror still works — graceful (D7 fallback)
		entry.mcpError = String(e);
	});
	child.on('exit', (code) => {
		if (entry.mcpChild === child) {
			entry.mcpHealth = 'down';
			entry.mcpError = 'mcp child exited code ' + code;
		}
	});
}

/** D8 owner-release over the entry itself (the reaper holds the entry, not the id).
 *  Idempotent: closing a closed id resolves cleanly. */
export async function closeEntry(entry: RegistryEntry, reason = 'closed'): Promise<{ ok: boolean; alreadyClosed: boolean }> {
	const id = entry.id;
	if (entry.closed) {
		state().entries.delete(id);
		return { ok: true, alreadyClosed: true };
	}
	entry.closed = true;
	state().closed.add(id);
	// Ghost Glass Fix 2 (RCA 2026-10-31): a death decided server-side is a
	// death nobody believes until it is ANNOUNCED. Fire the death broadcast
	// FIRST — before any teardown — so the stream route can deliver one
	// honest 'died' SSE event to the operator's panel. A listener bomb
	// must never break the close path.
	for (const cb of entry.deathListeners ?? []) {
		try {
			cb(reason);
		} catch {
			// the broadcast is best-effort; the teardown below is not optional
		}
	}
	// Amendment 4: the browser-level birth watcher dies with the session
	// (best-effort — the browser itself is about to close anyway).
	await entry.browserCdp?.detach().catch(() => undefined);
	if (state().closed.size > 256) state().closed.delete(state().closed.values().next().value as string);
	const errs: unknown[] = [];
	// D8 close ORDER: brain first (it holds the cdpEndpoint), then the
	// mirror, then the browser
	if (entry.mcpInProcess) {
		try {
			const brain = entry.mcpInProcess as {
				connection?: { close?: () => Promise<void> };
				httpServer?: { closeAllConnections?: () => void; close?: (cb?: () => unknown) => unknown };
				release?: () => void;
			};
			// OUR listener first, connections force-dropped (an open SSE
			// client would hold server.close() forever), then the brain
			await new Promise<void>((res) => {
				brain.httpServer?.closeAllConnections?.();
				brain.httpServer?.close?.(() => res());
				setTimeout(res, 2000); // never let teardown wedge the close
			});
			await brain.connection?.close?.();
			brain.release?.(); // A6 D7e: drop the process-level guard with the brain
			entry.mcpInProcess = null;
		} catch (e) {
			errs.push(e);
		}
	}
	if (entry.mcpChild?.pid) {
		try {
			entry.mcpChild.kill('SIGTERM');
		} catch (e) {
			errs.push(e);
		}
	}
	try {
		// every tab handle dies with the session (ADR-0040: tabs live inside
		// ONE context — the kill ladder is unchanged)
		for (const h of entry.tabs.values()) h.relay.stop();
		entry.tabs.clear();
	} catch (e) {
		errs.push(e);
	}
	try {
		await entry.context.close();
	} catch (e) {
		errs.push(e);
	}
	// ADR-0054: a chassis-born glass dies ON THE HOST — the companion
	// kills the browser and removes the host-side disposable profile.
	// (The rm guard below correctly skips the host-side path; this arm
	// is the owner-release across the machine boundary. Best-effort: a
	// dead companion leaves the glass to the pid/profileDir close contract.)
	if (entry.chassisUrl) {
		try {
			await fetch(entry.chassisUrl.replace(/\/+$/, '') + '/close', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: entry.id })
			});
		} catch (e) {
			errs.push(e);
		}
	}
	// profile cleanup (operator report 2026-10-20): the isolated
	// --user-data-dir (D5) is session-scoped — closed means GONE, or
	// ~/.dsi/browser-profiles fills with leftovers.
	// DATA-LOSS GUARD (RCA 2026-11-05, the borrowed wipe): rmSync is
	// ONLY legal inside the disposable profile root — the guard is a
	// PATH check, not a flag, so no entry shape can ever point it home.
	try {
		const disposableRoot = readBrowserConfig().profileRoot;
		if (entry.profileDir.startsWith(disposableRoot)) {
			rmSync(entry.profileDir, { recursive: true, force: true });
		} else {
			// The guard is a NO-OP skip, not a close failure: since the Headed
			// Downgrade (ADR-0047 amendment) open() only ever creates dirs
			// under the disposable root, so this arm is reachable only for
			// stale/foreign entries — refuse the delete, log, and let the
			// close succeed (an intentional safety skip is not a teardown
			// error; pushing it here flipped every clean-close pin to ok:false).
			console.warn('profile cleanup skipped - dir outside disposable root: ' + entry.profileDir);
		}
	} catch (e) {
		errs.push(e);
	}
	state().entries.delete(id);
	return { ok: errs.length === 0, alreadyClosed: false };
}

/** D8 owner-release by id — resolves the entry, then hands it to closeEntry. Idempotent: closing a closed id resolves cleanly. */
export async function closeById(id: string, reason = 'closed'): Promise<{ ok: boolean; alreadyClosed: boolean }> {
	const entry = state().entries.get(id);
	if (!entry) return { ok: true, alreadyClosed: true };
	return closeEntry(entry, reason);
}
