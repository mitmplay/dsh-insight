import { expect, test } from '@playwright/test';
import { DshStubHost, STUB_SESSION_ID } from '../e2e/dsh-stub';

/**
 * The Home Slot (ADR-0136 D1, Task 2.7): the settings explorer's root is the
 * FLOOR'S own home. Run with `--config playwright.floor.config.ts` against the
 * lane desk on :5275, started with `DSI_HOME=<home>/.dsi-2` (the env a
 * `DSI_SLOT=2` desk carries — typed wins, ADR-0136 D1) and attached to the e2e
 * stub host (the `/dsi-settings` gesture rides a session composer).
 *
 * Contract (read from source before writing selectors — Step 3.8): `/api/config`
 * → `settingsHomes.dsi` is `settingsHomeDir('dsi')` (insight-config.ts:475), the
 * one resolver's answer; the explorer header is a TITLE, so the root is read from
 * the config and from the toolbar's path readout once a file is open
 * (`SettingsHomeToolbar.svelte` renders `fullPath`; `SettingsHomeFile.svelte`
 * collapses the operator's homedir to `~` at the `/.dsi-k/` marker).
 */
const STUB_PORT = 4590;
let stub: DshStubHost | undefined;
test.beforeAll(async () => {
	stub = new DshStubHost(STUB_PORT);
	await stub.start();
});
test.afterAll(async () => {
	await stub?.stop();
});

test('the settings explorer roots at the floor\'s own ~/.dsi-2 (ADR-0136 D1)', async ({ page }) => {
	// (1) the server's homedir truth: the dsi root IS the typed floor home
	const config = (await (await page.request.get('/api/config')).json()) as { settingsHomes?: { dsi?: string; dsh?: string } };
	expect(config.settingsHomes?.dsi?.endsWith('/.dsi-2')).toBe(true);
	expect(config.settingsHomes?.dsh?.endsWith('/.dsh')).toBe(true); // the Brain's home never moves

	// (2) the explorer lists the FLOOR's own tree, and opening its settings.yaml reads
	//     out the floor root with the operator's homedir collapsed to `~`
	await fetch(`http://127.0.0.1:${STUB_PORT}/__e2e/state`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ listSessionId: STUB_SESSION_ID })
	});
	await page.goto(`/?sessionKey=${STUB_SESSION_ID}`);
	const input = page.getByTestId('prompt-textarea');
	await expect(input).toBeVisible();
	await expect(page).toHaveURL(/\/$/);
	await input.fill('/dsi-settings');
	await input.press('Enter');
	const explorer = page.getByTestId('workspace-explorer');
	await expect(explorer).toHaveCount(1);
	// the lane's own boot wrote a .bak beside settings.yaml (the dsitoken migration) — proof the desk writes into the floor home; pick the file exactly
	await explorer.getByRole('button', { name: 'settings.yaml', exact: true }).click();
	await expect(page.getByTestId('settings-home-editor')).toBeVisible();
	const readout = page.getByTestId('settings-home-file').locator('.bar .path');
	await expect(readout).toHaveText('~/.dsi-2/settings.yaml'); // the floor's root, never the real homedir
});
