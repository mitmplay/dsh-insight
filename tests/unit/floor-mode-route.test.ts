import { describe, it, expect, beforeEach, afterAll } from 'vitest';

// GET /api/floor/mode — the dev gate the RestartButton reads (2026-10-13):
// dev=true only when the launcher-stamped DSI_DEV=1 marker is in the env.
import { GET } from '../../src/routes/api/floor/mode/+server.ts';

describe('GET /api/floor/mode', () => {
	const saved = {
		dev: process.env.DSI_DEV,
		mode: process.env.DSI_DEV_MODE,
		ownership: process.env.DSI_HOST_OWNERSHIP
	};
	beforeEach(() => {
		if (saved.dev === undefined) delete process.env.DSI_DEV;
		else process.env.DSI_DEV = saved.dev;
		if (saved.mode === undefined) delete process.env.DSI_DEV_MODE;
		else process.env.DSI_DEV_MODE = saved.mode;
		delete process.env.DSI_HOST_OWNERSHIP;
	});
	afterAll(() => {
		if (saved.dev === undefined) delete process.env.DSI_DEV;
		else process.env.DSI_DEV = saved.dev;
		if (saved.mode === undefined) delete process.env.DSI_DEV_MODE;
		else process.env.DSI_DEV_MODE = saved.mode;
		if (saved.ownership === undefined) delete process.env.DSI_HOST_OWNERSHIP;
		else process.env.DSI_HOST_OWNERSHIP = saved.ownership;
	});

	it('a dev floor answers { dev: true, mode } from the launcher marker', async () => {
		process.env.DSI_DEV = '1';
		process.env.DSI_DEV_MODE = 'in-process';
		const res = await GET({} as never);
		expect(await res.json()).toEqual({ dev: true, mode: 'in-process', hostOwnership: 'owned' });
	});

	it('a dev floor without a mode enum falls back to "dev"', async () => {
		process.env.DSI_DEV = '1';
		delete process.env.DSI_DEV_MODE;
		const res = await GET({} as never);
		expect(await res.json()).toEqual({ dev: true, mode: 'dev', hostOwnership: 'owned' });
	});

	it('a build floor (no marker) answers { dev: false, mode: "build" }', async () => {
		delete process.env.DSI_DEV;
		const res = await GET({} as never);
		expect(await res.json()).toEqual({ dev: false, mode: 'build', hostOwnership: 'owned' });
	});

	it('answers hostOwnership: "attached" when DSI_HOST_OWNERSHIP=attached', async () => {
		delete process.env.DSI_DEV;
		process.env.DSI_HOST_OWNERSHIP = 'attached';
		const res = await GET({} as never);
		expect(await res.json()).toEqual({ dev: false, mode: 'build', hostOwnership: 'attached' });
	});
});
