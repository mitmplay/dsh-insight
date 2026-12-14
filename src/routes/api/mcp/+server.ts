/**
 * DSI Face MCP Door — `/api/mcp` (ADR-0122 D1).
 *
 * Stateless Streamable-HTTP MCP endpoint serving Face-owned `~/.dsi` tools
 * (`whatsapp`, `telegram`). Deliberately omits `requireOwnedHost()` so both
 * `owned` (`dsi dsh --sync`) and `attached` (`dsi web`) modes serve MCP
 * identically across Setups 1-5.
 *
 * Module boundary: delegates exclusively to `$lib/server/mcp/dsi-face-server`.
 */

import type { RequestHandler } from './$types';
import { handleDsiMcpRequest } from '$lib/server/mcp/dsi-face-server';

async function dispatch(request: Request): Promise<Response> {
	const response = await handleDsiMcpRequest(request);
	const headers = new Headers(response.headers);
	headers.set('cache-control', 'no-store');
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

export const POST: RequestHandler = ({ request }) => dispatch(request);
export const GET: RequestHandler = ({ request }) => dispatch(request);
export const DELETE: RequestHandler = ({ request }) => dispatch(request);
