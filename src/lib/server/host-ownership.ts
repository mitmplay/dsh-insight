import { json } from '@sveltejs/kit';
import { dshBaseUrl } from '$lib/config';

/**
 * ADR-0119 D5 — Host-Ownership Fence.
 *
 * - `'owned'`: local paired floor (`dsi dsh --sync`, bare `pnpm dev`, tests)
 *   where DSI and DSH live on the same machine and local `~/.dsh` admin routes
 *   are allowed.
 * - `'attached'`: standalone `dsi web` attached over HTTP to an external DSH
 *   host (`DSI_HOST_OWNERSHIP=attached`). Local `~/.dsh`, plugin, skill-mutate,
 *   and floor-restart routes fail closed with HTTP 409 `host-not-owned`.
 */
export type HostOwnership = 'owned' | 'attached';

export function hostOwnership(): HostOwnership {
	return process.env.DSI_HOST_OWNERSHIP === 'attached' ? 'attached' : 'owned';
}

/**
 * Guard for routes that read/write local `~/.dsh`, mutate local `~/.agents/skills`,
 * or bounce a local DSH host. Returns `null` when owned, or an HTTP 409 JSON
 * response when attached.
 */
export function requireOwnedHost(action: string): Response | null {
	if (hostOwnership() === 'owned') return null;
	return json(
		{
			ok: false,
			error: {
				code: 'host-not-owned',
				message: `${action} requires a local paired floor (dsi dsh --sync) — this DSI instance is attached to an external DSH host (${dshBaseUrl()}); manage DSH settings, plugins, skills, and restarts on the machine running dsh web`
			}
		},
		{ status: 409 }
	);
}
