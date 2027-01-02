import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { DshStubHost, STUB_SESSION_ID } from '../e2e/dsh-stub';

/**
 * desk-mic (ADR-0158 D3, Task 2.4): the desk's microphone against the FLOOR itself, with
 * Chromium's fake microphone playing the committed smoke clip. Click Mic, wait, click stop,
 * and the transcript sits in the draft — nothing is sent.
 *
 * Run with the floor config against a lane desk that has whisper-cli on PATH and is
 * attached to the e2e stub host (DSH_BASE_URL=http://127.0.0.1:4590, DSI_AUTH_TOKEN=e2e-stub-launch-token —
 * the env playwright.live.config.ts gives its desk):
 *   DSI_FLOOR_URL=http://127.0.0.1:5202 npx playwright test --config playwright.floor.config.ts tests/live/desk-mic.spec.ts
 * Selectors read from source (dsi-task Step 3.8): `prompt-textarea` (PromptInputText.svelte:101),
 * `send-button` (Composer.svelte:829), the Mic's `aria-label` = the catalog's micIdle / micRecording
 * (MicButton.svelte), user turns as `[data-role="user"]` (the house selector).
 */

const messages = JSON.parse(readFileSync(resolve('messages/en.json'), 'utf8')) as Record<string, string>;
const STUB_PORT = 4590;
let stub: DshStubHost | undefined;

// The ONE allowed skip in this spec (AC19): no engine on PATH, or the floor is unreachable.
test.beforeAll(async ({ baseURL }, testInfo) => {
	try {
		execSync('which whisper-cli', { stdio: 'ignore' });
	} catch {
		testInfo.annotations.push({ type: 'skip', description: 'whisper-cli is not on PATH — dsi dsh --voice installs it' });
		test.skip(true, 'whisper-cli is not on PATH — dsi dsh --voice installs it');
		return;
	}
	try {
		const res = await fetch(baseURL ?? '', { signal: AbortSignal.timeout(5_000) });
		if (!res.ok) throw new Error(`floor answered ${res.status}`);
	} catch (err) {
		test.skip(true, `floor unreachable at ${baseURL}: ${err instanceof Error ? err.message : String(err)}`);
		return;
	}
	stub = new DshStubHost(STUB_PORT);
	await stub.start();
});
test.afterAll(async () => {
	await stub?.stop();
});

// Chromium's fake microphone: auto-grant, fake device, the smoke clip as the capture file.
test.use({
	launchOptions: {
		args: [
			'--use-fake-ui-for-media-stream',
			'--use-fake-device-for-media-stream',
			'--use-file-for-fake-audio-capture=' + resolve('bin/lib/assets/voice-smoke.wav')
		]
	}
});

test('the Mic dictates into the draft at the cursor and nothing is sent (AC19)', async ({ page }) => {
	await page.goto(`/?sessionKey=${STUB_SESSION_ID}`);
	const input = page.getByTestId('prompt-textarea');
	await expect(input).toBeVisible();
	await input.click();
	const userTurnsBefore = await page.locator('[data-role="user"]').count();

	const mic = page.getByRole('button', { name: messages.micIdle!, exact: true });
	await expect(mic).toBeEnabled();
	await mic.click();
	const stop = page.getByRole('button', { name: messages.micRecording!, exact: true });
	await expect(stop).toBeVisible();
	await page.waitForTimeout(2_500);
	await stop.click();

	// the transcript lands in the textarea within 20 s (the engine runs on the floor's host)
	await expect(async () => {
		const v = await input.inputValue();
		expect(v).toMatch(/[a-zA-Z]/);
	}).toPass({ timeout: 20_000 });

	// nothing was sent: the draft still holds the text, Send is still enabled, no new user turn
	await expect(page.getByTestId('send-button')).toBeEnabled();
	expect(await page.locator('[data-role="user"]').count()).toBe(userTurnsBefore);
});
