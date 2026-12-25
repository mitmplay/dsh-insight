/**
 * cold-failure — the cold-load seam's typed failure contract
 * (ADR-0145 D1/D5). Five kinds, one per root-cause class on the
 * cold-load path (ADR-0145 D2). Pure and browser-safe: no `$lib/server`
 * import, so the server (stream-hub's typed catch) and the browser
 * (the drag.svelte.ts fetchers) classify into the SAME vocabulary and
 * the card can never disagree with the wire. `null` is retired from
 * the seam: a failed cold load is a ColdFailure, never a bare null
 * (RCA "The Null That Meant Nine Things").
 */

/** One failure on the cold-load seam, classified where it was first
 *  seen. Exactly one of `load`/`failure` ever reaches the consumer. */
export type ColdFailure =
	| { kind: 'session-unknown'; message: string }
	| { kind: 'migration-required'; message: string }
	| { kind: 'host-refused'; code: string; message: string }
	| { kind: 'wire-lost'; message: string }
	| { kind: 'tail-failed'; message: string };

/**
 * Host refusal code → kind (ADR-0145 D3). `session/not-found` is the
 * ONLY kind allowed to say "reaped"; `session/migration-required` is
 * the open-in-DSH case; any other code is an honest refusal whose code
 * the card shows verbatim.
 */
export function failureFromHostCode(code: string, message: string): ColdFailure {
	if (code === 'session/not-found') return { kind: 'session-unknown', message };
	if (code === 'session/migration-required') return { kind: 'migration-required', message };
	return { kind: 'host-refused', code, message };
}

/** The channel itself failed — a refused/thrown POST, the reply timer
 *  winning, or the server's transport to the host dying. Transport
 *  trouble is never "reaped" (ADR-0145 D3's lying-card fix). */
export function wireLost(message: string): ColdFailure {
	return { kind: 'wire-lost', message };
}

/** The reply path answered but the tail build threw for an
 *  unclassified reason — the catch-all kind, carrying the message. */
export function tailFailed(message: string): ColdFailure {
	return { kind: 'tail-failed', message };
}
