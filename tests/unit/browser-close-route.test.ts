/**
 * /api/browser/[id]/close route tests — the D8 owner-release endpoint
 * (src/routes/api/browser/[id]/close/+server.ts). Same pattern as
 * browser-tab-element-routes.test.ts: handler invoked directly with a plain
 * params object, registry mocked via a hoisted spy so params.id forwarding
 * and the { ok, alreadyClosed } body shape can be pinned exactly.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { POST } from '../../src/routes/api/browser/[id]/close/+server';

const spies = vi.hoisted(() => ({
	close: vi.fn()
}));

vi.mock('$lib/server/browser/registry.js', () => ({
	browserRegistry: {
		close: spies.close
	}
}));

describe('POST /api/browser/[id]/close', () => {
	beforeEach(() => spies.close.mockReset());

	it('forwards params.id to browserRegistry.close and returns 200 { ok: true, alreadyClosed: false } on a live session', async () => {
		// Pins +server.ts L11 (await browserRegistry.close(ctx.params.id)) and L12 happy path
		spies.close.mockResolvedValueOnce({ ok: true, alreadyClosed: false });

		const res = await POST({ params: { id: 'sid-live' } });

		expect(spies.close).toHaveBeenCalledTimes(1);
		expect(spies.close).toHaveBeenCalledWith('sid-live');
		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ ok: true, alreadyClosed: false });
	});

	it('is idempotent: closing a gone session still returns 200 with alreadyClosed: true', async () => {
		// Pins the L12 alreadyClosed:true arm — the route never 404s a gone session
		spies.close.mockResolvedValueOnce({ ok: true, alreadyClosed: true });

		const res = await POST({ params: { id: 'sid-gone' } });

		expect(spies.close).toHaveBeenCalledWith('sid-gone');
		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ ok: true, alreadyClosed: true });
	});

	it('passes an ok:false result through verbatim (no remap to an error status)', async () => {
		// Pins L12 field passthrough for ok:false — body keys and status stay 200
		spies.close.mockResolvedValueOnce({ ok: false, alreadyClosed: false });

		const res = await POST({ params: { id: 'sid-fail' } });

		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ ok: false, alreadyClosed: false });
	});

	it('sets the JSON content-type on the response', async () => {
		// Pins the json() wrapper on L12 — content-type must be application/json
		spies.close.mockResolvedValueOnce({ ok: true, alreadyClosed: false });

		const res = await POST({ params: { id: 'sid-ct' } });

		expect(res.headers.get('content-type')).toContain('application/json');
	});
});
