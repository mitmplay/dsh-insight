import { expect, test } from '@playwright/test';
import { DshStubHost, STUB_SESSION_ID } from './dsh-stub';
let stub: DshStubHost | undefined;
test.beforeAll(async () => { stub = new DshStubHost(4590); await stub.start(); });
test.afterAll(async () => { await stub?.stop(); });
test('sse delivery probe', async ({ browser, request }) => {
	const ctx = await browser.newContext();
	const page = await ctx.newPage();
	await page.goto('/?sessionKey=' + STUB_SESSION_ID);
	const r1 = await request.post('/api/browser', { data: { ownerSessionId: STUB_SESSION_ID } });
	await expect(page.getByTestId('panel-browser')).toBeVisible();
	console.log('FRESH_BIRTH_DELIVERED');
	const ctx2 = await browser.newContext();
	const page2 = await ctx2.newPage();
	await page2.goto('/?sessionKey=' + STUB_SESSION_ID);
	await expect(page2.getByTestId('conversation-header')).toBeVisible();
	// raw SSE listener INSIDE page2, independent of the app's own hub
	await page2.evaluate(() => {
		const w = window as unknown as { __sse: string[] };
		w.__sse = [];
		const es = new EventSource('/api/floor/stream?subs=' + encodeURIComponent(JSON.stringify([{ channel: 'glass-born' }])));
		es.onmessage = (m) => w.__sse.push(m.data);
	});
	await page2.waitForTimeout(1500); // subscription established
	const r3 = await request.post('/api/browser', { data: { ownerSessionId: STUB_SESSION_ID } });
	console.log('R3_rehomed', (await r3.json()).rehomed);
	await page2.waitForTimeout(2500);
	const sse = await page2.evaluate(() => (window as unknown as { __sse: string[] }).__sse);
	console.log('SSE_FRAMES_ON_PAGE2', JSON.stringify(sse));
	console.log('APP_PANEL_ON_PAGE2', await page2.getByTestId('panel-browser').count());
});
