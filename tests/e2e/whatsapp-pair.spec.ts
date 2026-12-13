/**
 * E2E: Live WhatsApp /pair screen (ADR-0117 D1, D3, Task 3.2).
 *
 * Drives the real built SvelteKit preview server (playwright.config.ts, port 5176).
 * Seeds dsitoken into the run disposable process.env.DSI_CONFIG_PATH (never touches ~/.dsi).
 */
import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

const PAIR_TOKEN = 'e2e-pair-secret';

function makeGrid(n: number, pattern: 0 | 1): string[] {
	return Array.from({ length: n }, (_, r) =>
		Array.from({ length: n }, (__, c) => ((r + c + pattern) % 2 === 0 ? '1' : '0')).join('')
	);
}

let configBefore: string | null = null;

test.beforeAll(() => {
	const settingsPath = process.env.DSI_CONFIG_PATH;
	if (!settingsPath) throw new Error('DSI_CONFIG_PATH must be pinned by playwright.config.ts');
	configBefore = readFileSync(settingsPath, 'utf-8');
	const withoutToken = configBefore
		.split('\n')
		.filter((line) => !/^\s*dsitoken\s*:/.test(line))
		.join('\n')
		.trimEnd();
	const next = `${withoutToken}\ndsitoken: ${PAIR_TOKEN}\n`;
	writeFileSync(settingsPath, next, 'utf-8');
});

test.afterAll(() => {
	const settingsPath = process.env.DSI_CONFIG_PATH;
	if (settingsPath && configBefore !== null) {
		writeFileSync(settingsPath, configBefore, 'utf-8');
	}
});

test('unauthenticated POST /api/dsh/whatsapp/pair fails closed with 401', async ({ request }) => {
	const res = await request.post('/api/dsh/whatsapp/pair', {
		data: { bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: '2@unauth' }
	});
	expect(res.status()).toBe(401);
	const body = (await res.json()) as { ok: boolean; error: { code: string } };
	expect(body.ok).toBe(false);
	expect(body.error.code).toBe('unauthorized');
});

test('live /pair lifecycle: waiting -> QR v1 SVG -> QR v2 live refresh -> paired next steps & secret wipe', async ({ page, request }) => {
	await page.goto('/pair?bot=whatsapp-1');
	await expect(page.getByTestId('pair-waiting')).toBeVisible();

	const expiresAt = new Date(Date.now() + 180_000).toISOString();
	const postV1 = await request.post('/api/dsh/whatsapp/pair', {
		headers: { authorization: `Bearer ${PAIR_TOKEN}` },
		data: {
			bot: 'whatsapp-1',
			slot: 1,
			state: 'qr',
			version: 1,
			qr: '2@e2e-v1',
			modules: makeGrid(21, 0),
			expiresAt,
			allowCount: 0,
			privateMessage: 'mention',
			wakeupBot: '@'
		}
	});
	expect(postV1.status()).toBe(200);

	const svg = page.getByTestId('pair-qr-svg');
	await expect(svg).toBeVisible();
	await expect(page.getByTestId('pair-qr-version')).toContainText('v1');
	await expect(page.getByTestId('pair-qr-countdown')).toBeVisible();
	const surfaceBg = await page.getByTestId('pair-qr-surface').evaluate((el) => getComputedStyle(el).backgroundColor);
	expect(surfaceBg).toBe('rgb(255, 255, 255)');
	const pathV1 = await svg.locator('path').getAttribute('d');
	expect(pathV1 && pathV1.length > 20).toBe(true);

	// Rotate to QR v2 — page updates live via 1.5 s polling
	const postV2 = await request.post('/api/dsh/whatsapp/pair', {
		headers: { authorization: `Bearer ${PAIR_TOKEN}` },
		data: {
			bot: 'whatsapp-1',
			slot: 1,
			state: 'qr',
			version: 2,
			qr: '2@e2e-v2',
			modules: makeGrid(21, 1),
			expiresAt
		}
	});
	expect(postV2.status()).toBe(200);

	await expect(page.getByTestId('pair-qr-version')).toContainText('v2');
	const pathV2 = await svg.locator('path').getAttribute('d');
	expect(pathV2).not.toBe(pathV1);

	// Transition to paired -> secret wiped from GET and UI switches to NextStepsCard
	const postPaired = await request.post('/api/dsh/whatsapp/pair', {
		headers: { authorization: `Bearer ${PAIR_TOKEN}` },
		data: {
			bot: 'whatsapp-1',
			slot: 1,
			state: 'paired',
			number: '628123456789',
			allowCount: 0,
			privateMessage: 'mention',
			wakeupBot: '@'
		}
	});
	expect(postPaired.status()).toBe(200);

	const getSnap = await request.get('/api/dsh/whatsapp/pair?bot=whatsapp-1');
	expect(getSnap.status()).toBe(200);
	expect(getSnap.headers()['cache-control']).toBe('no-store');
	const snapBody = (await getSnap.json()) as { ok: true; record: { state: string; qr: null; modules: null } };
	expect(snapBody.record.state).toBe('paired');
	expect(snapBody.record.qr).toBeNull();
	expect(snapBody.record.modules).toBeNull();

	const pairedCard = page.getByTestId('pair-paired-card');
	await expect(pairedCard).toBeVisible();
	await expect(pairedCard).toContainText('628123456789');
	await expect(pairedCard).toContainText('/dsi-whatsapp');
	await expect(pairedCard).toContainText('/id');
	await expect(pairedCard).toContainText('allowJids');
	await expect(pairedCard).toContainText('@bot');
});

test('expired state shows recovery guidance with exact copyable re-pair command', async ({ page, request }) => {
	const postExpired = await request.post('/api/dsh/whatsapp/pair', {
		headers: { authorization: `Bearer ${PAIR_TOKEN}` },
		data: {
			bot: 'whatsapp-2',
			slot: 1,
			state: 'expired',
			reason: '[whatsapp-bot] no scan within 3 minutes — this bot is declared but not paired'
		}
	});
	expect(postExpired.status()).toBe(200);

	await page.goto('/pair?bot=whatsapp-2');
	const expiredCard = page.getByTestId('pair-expired-card');
	await expect(expiredCard).toBeVisible();
	await expect(expiredCard).toContainText('dsi-whatsapp pair --bot whatsapp-2');
	await expect(expiredCard).toContainText('/dsi-whatsapp --pair --bot whatsapp-2');
});

test('omitted modules degrades gracefully to copyable raw QR text box', async ({ page, request }) => {
	const postRawOnly = await request.post('/api/dsh/whatsapp/pair', {
		headers: { authorization: `Bearer ${PAIR_TOKEN}` },
		data: {
			bot: 'whatsapp-3',
			slot: 1,
			state: 'qr',
			version: 1,
			qr: '2@raw-fallback-payload'
		}
	});
	expect(postRawOnly.status()).toBe(200);

	await page.goto('/pair?bot=whatsapp-3');
	const rawCard = page.getByTestId('pair-qr-raw');
	await expect(rawCard).toBeVisible();
	await expect(rawCard).toContainText('2@raw-fallback-payload');
	await expect(page.getByTestId('pair-qr-svg')).toHaveCount(0);
});
