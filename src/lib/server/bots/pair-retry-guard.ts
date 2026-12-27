/**
 * Same-origin guard for POST /api/dsh/whatsapp/pair/retry (ADR: The Refresh That Re-Pairs, D3).
 *
 * The /pair page is a public browser surface holding no dsitoken, so the retry
 * endpoint authenticates by origin instead of a bearer token: the request's
 * Origin host must equal the request host. A same-host process can always run
 * the CLI directly — this guard targets cross-origin browser pages, not local
 * processes (accepted give-up, ADR D3).
 */

/**
 * Decide whether a browser POST may spawn the pair CLI.
 *
 * @param originHeader the raw `Origin` header, or null/undefined when absent
 * @param requestHost the host (host[:port]) the server received the request on
 * @returns true only when the Origin host matches the request host (case-insensitive, scheme-insensitive); missing Origin fails closed
 */
export function isSameOrigin(originHeader: string | null | undefined, requestHost: string): boolean {
	if (typeof originHeader !== 'string' || originHeader.length === 0) return false;
	let host: string;
	try {
		host = new URL(originHeader).host;
	} catch {
		return false;
	}
	return host.toLowerCase() === requestHost.toLowerCase();
}
