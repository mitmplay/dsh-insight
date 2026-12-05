/**
 * presence — the typing signal that replaces Telegram's edit loop (ADR-0098 D4).
 * WhatsApp rate-limits edits, so the reply is ONE final message; while the agent works the
 * operator sees `composing…`, refreshed every ~8 s (the client's presence window).
 * Best-effort by contract: a failed presence update is swallowed with one log line, never
 * a rejected promise (ADR-0098 fact 12). Pure over an injected sender and injected timers.
 */

export type SendPresenceUpdate = (type: 'composing', jid: string) => Promise<unknown>;

export interface PresenceOptions {
	intervalMs?: number;
	setInterval?: typeof globalThis.setInterval;
	clearInterval?: typeof globalThis.clearInterval;
	log?: (line: string) => void;
	logPrefix?: string;
}

export interface PresenceHandle {
	/** Idempotent: stops the loop and clears the timer. */
	stop(): void;
}

/**
 * Start `composing` to `jid`: fires once immediately, then every `intervalMs` (default 8 s).
 * Returns `{ stop() }`. Errors are swallowed; the FIRST failure logs one line.
 */
export function startComposing(sendPresenceUpdate: SendPresenceUpdate, jid: string, options: PresenceOptions = {}): PresenceHandle {
	const intervalMs = options.intervalMs ?? 8_000;
	const set = options.setInterval ?? globalThis.setInterval;
	const clear = options.clearInterval ?? globalThis.clearInterval;
	const logPrefix = options.logPrefix ?? '[whatsapp-bot]';
	let warned = false;
	let timer: ReturnType<typeof globalThis.setInterval> | undefined;

	const tick = (): void => {
		Promise.resolve()
			.then(() => sendPresenceUpdate('composing', jid))
			.catch((err: unknown) => {
				if (warned) return;
				warned = true;
				;(options.log ?? console.error)(`${logPrefix} presence update failed (typing… not shown): ${err instanceof Error ? err.message : String(err)}`);
			});
	};

	tick();
	timer = set(tick, intervalMs);

	return {
		stop() {
			if (timer !== undefined) clear(timer);
			timer = undefined;
		}
	};
}
