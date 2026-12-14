// vitest: node project (serverOnlyTestFiles) — ADR-0119 D5 host-ownership route fence.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rackEngineSpy = vi.fn(() => {
	throw new Error('rack engine must not run in attached mode');
});
const spawnRestartSpy = vi.fn(() => {
	throw new Error('restart chain must not spawn in attached mode');
});
const skillEngineSpy = vi.fn(() => {
	throw new Error('skill engine must not run in attached mode');
});

vi.mock('$lib/server/plugins/engine', () => ({
	getRackEngine: () => rackEngineSpy()
}));
vi.mock('$lib/server/plugins/restart-chain', () => ({
	spawnRestartChain: () => spawnRestartSpy()
}));
vi.mock('$lib/server/skills/engine', () => ({
	getEngine: () => skillEngineSpy()
}));

import { GET as settingsGET, PUT as settingsPUT } from '../../src/routes/api/settings/+server';
import { GET as settingsHomeTreeGET } from '../../src/routes/api/settings-home/tree/+server';
import { GET as settingsHomeFileGET } from '../../src/routes/api/settings-home/file/+server';
import { POST as settingsHomeFileWritePOST } from '../../src/routes/api/settings-home/file-write/+server';
import { GET as pluginsSnapshotGET } from '../../src/routes/api/plugins/snapshot/+server';
import { POST as pluginsReloadPOST } from '../../src/routes/api/plugins/reload/+server';
import { POST as pluginsApplyPOST } from '../../src/routes/api/plugins/apply/+server';
import { POST as floorRestartPOST } from '../../src/routes/api/floor/restart/+server';
import { POST as skillsInstallPOST } from '../../src/routes/api/skills/install/+server';
import { POST as skillsUninstallPOST } from '../../src/routes/api/skills/uninstall/+server';

const ENV_KEYS = [
	'DSI_HOST_OWNERSHIP',
	'DSI_CONFIG_PATH',
	'DSI_HOME_DIR',
	'DSH_SETTINGS_PATH',
	'DSI_TEMPLATE_PATH',
	'DSH_BASE_URL',
	'DSH_PORT'
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const key of ENV_KEYS) {
	savedEnv[key] = process.env[key];
}

function restoreEnv(): void {
	for (const key of ENV_KEYS) {
		const val = savedEnv[key];
		if (val === undefined) delete process.env[key];
		else process.env[key] = val;
	}
}

async function expectHostNotOwned(res: Response): Promise<void> {
	expect(res.status).toBe(409);
	const body = (await res.json()) as { ok: boolean; error?: { code?: string; message?: string } };
	expect(body.ok).toBe(false);
	expect(body.error?.code).toBe('host-not-owned');
	expect(typeof body.error?.message).toBe('string');
	expect(body.error?.message).toContain('dsh web');
}

function jsonReq(url: string, method: 'POST' | 'PUT', body: unknown): Request {
	return new Request(url, {
		method,
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

describe('host-ownership route fence (DSI_HOST_OWNERSHIP=attached)', () => {
	let tmpRoot = '';
	let dsiSettingsPath = '';
	let dshSettingsPath = '';

	beforeEach(() => {
		vi.clearAllMocks();
		tmpRoot = mkdtempSync(join(tmpdir(), 'dsi-host-ownership-routes-'));
		const dsiDir = join(tmpRoot, '.dsi');
		mkdirSync(dsiDir, { recursive: true });
		dsiSettingsPath = join(dsiDir, 'settings.yaml');
		writeFileSync(dsiSettingsPath, 'chat:\n  stream: true\n', 'utf-8');
		dshSettingsPath = join(tmpRoot, 'absent-dsh', 'settings.yaml');

		process.env.DSI_HOST_OWNERSHIP = 'attached';
		process.env.DSI_CONFIG_PATH = dsiSettingsPath;
		process.env.DSI_HOME_DIR = tmpRoot;
		process.env.DSH_SETTINGS_PATH = dshSettingsPath;
		process.env.DSI_TEMPLATE_PATH = join(tmpRoot, 'no-template');
		process.env.DSH_BASE_URL = 'http://10.0.0.5:3080';
	});

	afterEach(() => {
		restoreEnv();
		if (tmpRoot) {
			rmSync(tmpRoot, { recursive: true, force: true });
			tmpRoot = '';
		}
	});

	afterAll(() => {
		restoreEnv();
	});

	it('blocks GET and PUT /api/settings?target=dsh with 409 host-not-owned without touching disk', async () => {
		const getRes = await settingsGET({
			url: new URL('http://dsi/api/settings?target=dsh')
		} as never);
		await expectHostNotOwned(getRes);

		const putRes = await settingsPUT({
			url: new URL('http://dsi/api/settings?target=dsh'),
			request: jsonReq('http://dsi/api/settings?target=dsh', 'PUT', { text: 'a: 1\n' })
		} as never);
		await expectHostNotOwned(putRes);
		expect(existsSync(dshSettingsPath)).toBe(false);
	});

	it('blocks /api/settings-home/{tree,file,file-write} for home=dsh with 409 host-not-owned without touching disk', async () => {
		const treeRes = await settingsHomeTreeGET({
			url: new URL('http://dsi/api/settings-home/tree?home=dsh')
		} as never);
		await expectHostNotOwned(treeRes);

		const fileRes = await settingsHomeFileGET({
			url: new URL('http://dsi/api/settings-home/file?home=dsh&path=settings.yaml')
		} as never);
		await expectHostNotOwned(fileRes);

		const writeRes = await settingsHomeFileWritePOST({
			request: jsonReq('http://dsi/api/settings-home/file-write', 'POST', {
				home: 'dsh',
				path: 'settings.yaml',
				content: 'x'
			})
		} as never);
		await expectHostNotOwned(writeRes);
		expect(existsSync(join(tmpRoot, '.dsh'))).toBe(false);
	});

	it('blocks /api/plugins/{snapshot,reload,apply} with 409 host-not-owned and never leaves apply inFlight stuck', async () => {
		const snapRes = await pluginsSnapshotGET({} as never);
		await expectHostNotOwned(snapRes);

		const reloadRes = await pluginsReloadPOST({} as never);
		await expectHostNotOwned(reloadRes);

		// Call plugins/apply TWICE to prove requireOwnedHost runs before inFlight mutation.
		const applyRes1 = await pluginsApplyPOST({
			request: jsonReq('http://dsi/api/plugins/apply', 'POST', {
				action: 'install',
				targets: ['1']
			})
		} as never);
		await expectHostNotOwned(applyRes1);

		const applyRes2 = await pluginsApplyPOST({
			request: jsonReq('http://dsi/api/plugins/apply', 'POST', {
				action: 'install',
				targets: ['1']
			})
		} as never);
		await expectHostNotOwned(applyRes2);

		expect(rackEngineSpy).not.toHaveBeenCalled();
		expect(spawnRestartSpy).not.toHaveBeenCalled();
	});

	it('blocks POST /api/floor/restart with 409 host-not-owned without spawning restart chain', async () => {
		const res = await floorRestartPOST({} as never);
		await expectHostNotOwned(res);
		expect(spawnRestartSpy).not.toHaveBeenCalled();
	});

	it('blocks POST /api/skills/{install,uninstall} with 409 host-not-owned without calling skill engine', async () => {
		const installRes = await skillsInstallPOST({
			request: jsonReq('http://dsi/api/skills/install', 'POST', { targets: ['1'] })
		} as never);
		await expectHostNotOwned(installRes);

		const uninstallRes = await skillsUninstallPOST({
			request: jsonReq('http://dsi/api/skills/uninstall', 'POST', { ids: ['demo'] })
		} as never);
		await expectHostNotOwned(uninstallRes);

		expect(skillEngineSpy).not.toHaveBeenCalled();
	});

	it('keeps DSI-local settings routes (target=dsi / home=dsi) open in attached mode', async () => {
		const settingsRes = await settingsGET({
			url: new URL('http://dsi/api/settings?target=dsi')
		} as never);
		expect(settingsRes.status).toBe(200);
		const settingsBody = (await settingsRes.json()) as { ok: boolean; target: string; text: string };
		expect(settingsBody.ok).toBe(true);
		expect(settingsBody.target).toBe('dsi');
		expect(settingsBody.text).toContain('stream: true');

		const putDsiRes = await settingsPUT({
			url: new URL('http://dsi/api/settings?target=dsi'),
			request: jsonReq('http://dsi/api/settings?target=dsi', 'PUT', { text: 'chat:\n  stream: false\n' })
		} as never);
		expect(putDsiRes.status).toBe(200);

		const treeRes = await settingsHomeTreeGET({
			url: new URL('http://dsi/api/settings-home/tree?home=dsi')
		} as never);
		expect(treeRes.status).toBe(200);
		const treeBody = (await treeRes.json()) as { ok: boolean; listing: { entries: { name: string }[] } };
		expect(treeBody.ok).toBe(true);
		expect(treeBody.listing.entries.some((e) => e.name === 'settings.yaml')).toBe(true);

		const fileRes = await settingsHomeFileGET({
			url: new URL('http://dsi/api/settings-home/file?home=dsi&path=settings.yaml')
		} as never);
		expect(fileRes.status).toBe(200);

		const writeRes = await settingsHomeFileWritePOST({
			request: jsonReq('http://dsi/api/settings-home/file-write', 'POST', {
				home: 'dsi',
				path: 'settings.yaml',
				content: 'chat:\n  stream: true\n'
			})
		} as never);
		expect(writeRes.status).toBe(200);
	});
});
