import { afterEach, describe, expect, it } from 'vitest';
import { hostOwnership, requireOwnedHost } from '$lib/server/host-ownership';

describe('host-ownership (ADR-0119 D5)', () => {
	afterEach(() => {
		delete process.env.DSI_HOST_OWNERSHIP;
		delete process.env.DSH_BASE_URL;
		delete process.env.DSH_PORT;
	});

	it('treats unset, owned, and unknown values as owned', () => {
		delete process.env.DSI_HOST_OWNERSHIP;
		expect(hostOwnership()).toBe('owned');
		process.env.DSI_HOST_OWNERSHIP = 'owned';
		expect(hostOwnership()).toBe('owned');
		process.env.DSI_HOST_OWNERSHIP = 'something-else';
		expect(hostOwnership()).toBe('owned');
	});

	it('returns attached only when DSI_HOST_OWNERSHIP === attached', () => {
		process.env.DSI_HOST_OWNERSHIP = 'attached';
		expect(hostOwnership()).toBe('attached');
	});

	it('requireOwnedHost returns null when owned', () => {
		delete process.env.DSI_HOST_OWNERSHIP;
		expect(requireOwnedHost('DSH settings')).toBeNull();
	});

	it('requireOwnedHost returns HTTP 409 host-not-owned naming action and dshBaseUrl when attached', async () => {
		process.env.DSI_HOST_OWNERSHIP = 'attached';
		process.env.DSH_PORT = '3080';
		const res = requireOwnedHost('DSH settings');
		expect(res).not.toBeNull();
		expect(res!.status).toBe(409);
		const body = await res!.json();
		expect(body.ok).toBe(false);
		expect(body.error.code).toBe('host-not-owned');
		expect(body.error.message).toContain('DSH settings');
		expect(body.error.message).toContain('http://127.0.0.1:3080');
		expect(body.error.message).toContain('dsh web');
	});
});
