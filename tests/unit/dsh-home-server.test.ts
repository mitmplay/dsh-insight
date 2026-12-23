import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readDshSessionsRootConfig } from '$lib/server/insight-config.js';
import { dshSettingsPath } from '$lib/server/settings-document.js';
import { settingsHomeDir } from '$lib/server/settings-home.js';

afterEach(() => {
	delete process.env.DSH_HOME;
	delete process.env.DSI_SESSIONS_ROOT;
	delete process.env.DSI_HOME;
	delete process.env.DSI_HOME_DIR;
});

/** ADR-0141 D2 (Task 2.4-T): the server's three `~/.dsh` readers follow DSH_HOME, per call. */
describe('server readers follow the harness home (ADR-0141 D2)', () => {
	it('readDshSessionsRootConfig: DSH_HOME=<tmp> → <tmp>/sessions; DSI_SESSIONS_ROOT still wins', () => {
		const home = mkdtempSync(join(tmpdir(), 'dsh-home-server-'));
		try {
			process.env.DSH_HOME = home;
			expect(readDshSessionsRootConfig()).toEqual({ sessionsRoot: join(home, 'sessions') });
			process.env.DSI_SESSIONS_ROOT = '/from/env';
			expect(readDshSessionsRootConfig()).toEqual({ sessionsRoot: '/from/env' });
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	it('dshSettingsPath() lands under the tmp home, re-read per call (a frozen constant would keep ~/.dsh)', () => {
		process.env.DSH_HOME = '/tmp/dsh-home-a';
		expect(dshSettingsPath()).toBe(join('/tmp/dsh-home-a', 'settings.yaml'));
		process.env.DSH_HOME = '/tmp/dsh-home-b';
		expect(dshSettingsPath()).toBe(join('/tmp/dsh-home-b', 'settings.yaml'));
	});

	it("settingsHomeDir('dsh') follows DSH_HOME while settingsHomeDir('dsi') still follows DSI_HOME", () => {
		process.env.DSH_HOME = '/tmp/dsh-home-a';
		process.env.DSI_HOME = '/tmp/dsi-home-a';
		expect(settingsHomeDir('dsh')).toBe('/tmp/dsh-home-a');
		expect(settingsHomeDir('dsi')).toBe('/tmp/dsi-home-a');
		delete process.env.DSH_HOME;
		process.env.DSI_HOME_DIR = '/tmp/seam';
		expect(settingsHomeDir('dsh')).toBe(join('/tmp/seam', '.dsh')); // the base seam stays
	});
});
