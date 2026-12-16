// @vitest-environment node
/**
 * hooks.server.ts branch gaps (coverage mop 2026-12-16) — the two arms the
 * sibling suites never reach:
 * - `handle`: the MCP boot wake-up gate. Under vitest `process.env.VITEST` is
 *   always 'true', so hooks-locale.test.ts only ever exercises the SKIP arm;
 *   here the wake seam is mocked and the env stubbed per case (non-/api/mcp
 *   path → wake fires; /api/mcp → skipped; VITEST=true → skipped).
 * - `init`: the catch arm — ensureDsiHome rejecting with an Error (message
 *   path) and with a non-Error (String path) never throws out of init.
 * Node env is REQUIRED (see hooks-locale.test.ts): happy-dom strips the
 * forbidden `cookie` header from Request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Handle } from '@sveltejs/kit';

vi.mock('$lib/server/settings-document', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/settings-document')>()),
	readSettingsDocument: vi.fn(),
	ensureDsiHome: vi.fn()
}));
vi.mock('$lib/server/mcp/wake', () => ({
	wakeDsiMcpOnce: vi.fn(async () => true)
}));

import { ensureDsiHome, readSettingsDocument } from '$lib/server/settings-document';
import { wakeDsiMcpOnce } from '$lib/server/mcp/wake';
import { handle, init } from '../../src/hooks.server';

const mockedRead = vi.mocked(readSettingsDocument);
const mockedEnsureHome = vi.mocked(ensureDsiHome);
const mockedWake = vi.mocked(wakeDsiMcpOnce);

let root: string;
let savedConfigPath: string | undefined;

beforeEach(() => {
	savedConfigPath = process.env.DSI_CONFIG_PATH;
	root = mkdtempSync(join(tmpdir(), 'dsi-hooks-server-'));
	mockedRead.mockReset();
	mockedRead.mockReturnValue({ text: '', missing: true } as ReturnType<typeof readSettingsDocument>);
	mockedEnsureHome.mockReset();
	mockedWake.mockClear();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	if (savedConfigPath === undefined) delete process.env.DSI_CONFIG_PATH;
	else process.env.DSI_CONFIG_PATH = savedConfigPath;
	rmSync(root, { recursive: true, force: true });
});

/** init is a synchronous ServerInit: it never throws and returns undefined. */
function runInit(): void {
	init();
}/** Drive handle() with a bare kit event; resolve() is a no-op. */
async function runHandle(url: URL): Promise<{ cookieSet: ReturnType<typeof vi.fn> }> {
	const cookieSet = vi.fn();
	const event = { request: new Request(url), url, cookies: { set: cookieSet } };
	await handle({ event, resolve: async () => '<html lang="en">' } as unknown as Parameters<Handle>[0]);
	return { cookieSet };
}

describe('hooks.server.ts handle — DSI MCP boot wake-up gate', () => {
	it('fires wakeDsiMcpOnce (fire-and-forget, no args) on an ordinary path outside vitest', async () => {
		vi.stubEnv('VITEST', 'false');
		await runHandle(new URL('http://localhost/'));
		expect(mockedWake).toHaveBeenCalledTimes(1);
		expect(mockedWake).toHaveBeenCalledWith();
	});

	it('skips the wake on /api/mcp even outside vitest', async () => {
		vi.stubEnv('VITEST', 'false');
		await runHandle(new URL('http://localhost/api/mcp'));
		expect(mockedWake).not.toHaveBeenCalled();
	});

	it('skips the wake under vitest (VITEST=true) on an ordinary path', async () => {
		expect(process.env.VITEST).toBe('true');
		await runHandle(new URL('http://localhost/'));
		expect(mockedWake).not.toHaveBeenCalled();
	});

	it('still resolves the request and mirrors the yaml locale cookie as secure on an https origin', async () => {
		vi.stubEnv('VITEST', 'false');
		mockedRead.mockReturnValue({
			text: JSON.stringify({ ui: { locale: 'id' } }),
			missing: false
		} as ReturnType<typeof readSettingsDocument>);
		const { cookieSet } = await runHandle(new URL('https://localhost/'));
		expect(cookieSet).toHaveBeenCalledWith(
			'dsi.locale',
			'id',
			expect.objectContaining({ path: '/', httpOnly: false, secure: true })
		);
		expect(mockedWake).toHaveBeenCalledTimes(1);
	});
});

describe('hooks.server.ts init — dsitoken seeding catch arm', () => {
	it('logs and swallows an Error from ensureDsiHome (message path), never throwing out of init', async () => {
		process.env.DSI_CONFIG_PATH = join(root, 'home', 'settings.yaml');
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		mockedEnsureHome.mockImplementationOnce(() => {
			throw new Error('EACCES: permission denied, mkdir');
		});

		runInit();

		expect(mockedEnsureHome).toHaveBeenCalledWith(join(root, 'home'));
		expect(errorSpy).toHaveBeenCalledTimes(1);
		expect(errorSpy).toHaveBeenCalledWith('dsi server: dsitoken init skipped: EACCES: permission denied, mkdir');
		expect(logSpy).not.toHaveBeenCalled();
	});

	it('logs and swallows a non-Error rejection from ensureDsiHome (String path)', async () => {
		process.env.DSI_CONFIG_PATH = join(root, 'home', 'settings.yaml');
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mockedEnsureHome.mockImplementationOnce(() => {
			throw 'raw failure string';
		});

		runInit();

		expect(errorSpy).toHaveBeenCalledTimes(1);
		expect(errorSpy).toHaveBeenCalledWith('dsi server: dsitoken init skipped: raw failure string');
	});
});

