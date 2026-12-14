/**
 * DSI MCP boot wake-up coordinator (ADR-0122 D3).
 *
 * When VM `dsh web` boots before Mac `dsi web`, `dsh-mcp-client` can exhaust
 * its 10 startup reconnect attempts. On DSI attach, this coalesced waker fires
 * one best-effort `mcpManager/restart({ name: "dsi" })` RPC so DSH connects
 * immediately without blocking requests or failing hosts without `mcpManager`.
 */

import { getDshConnection } from '../dsh-connection';

export const DEFAULT_WAKE_COOLDOWN_MS = 10_000;
export const DEFAULT_WAKE_MAX_ATTEMPTS = 3;
export const DSI_MCP_SERVER_NAME = 'dsi';

export interface DsiMcpWakerOptions {
	restart: () => Promise<boolean>;
	now?: () => number;
	cooldownMs?: number;
	maxAttempts?: number;
}

export interface DsiMcpWaker {
	wake(): Promise<boolean>;
	isDone(): boolean;
	attempts(): number;
}

/** Create a coalesced, cooldown-paced, bounded MCP wake-up coordinator. */
export function createDsiMcpWaker(opts: DsiMcpWakerOptions): DsiMcpWaker {
	const now = opts.now ?? (() => Date.now());
	const cooldownMs = opts.cooldownMs ?? DEFAULT_WAKE_COOLDOWN_MS;
	const maxAttempts = opts.maxAttempts ?? DEFAULT_WAKE_MAX_ATTEMPTS;

	let done = false;
	let attemptCount = 0;
	let lastAttemptAt: number | null = null;
	let inFlight: Promise<boolean> | null = null;

	return {
		wake(): Promise<boolean> {
			if (done) return Promise.resolve(true);
			if (inFlight !== null) return inFlight;
			if (attemptCount >= maxAttempts) return Promise.resolve(false);
			const current = now();
			if (lastAttemptAt !== null && current - lastAttemptAt < cooldownMs) {
				return Promise.resolve(false);
			}
			attemptCount += 1;
			lastAttemptAt = current;
			inFlight = (async (): Promise<boolean> => {
				try {
					const ok = Boolean(await opts.restart());
					if (ok) done = true;
					return ok;
				} catch {
					return false;
				} finally {
					inFlight = null;
				}
			})();
			return inFlight;
		},
		isDone: () => done,
		attempts: () => attemptCount
	};
}

let processWaker: DsiMcpWaker | undefined;

/** Process-wide best-effort wake trigger used by `src/hooks.server.ts`. */
export function wakeDsiMcpOnce(): Promise<boolean> {
	processWaker ??= createDsiMcpWaker({
		restart: () => getDshConnection().restartMcpServer(DSI_MCP_SERVER_NAME)
	});
	return processWaker.wake();
}
