/**
 * E2E: The Glass That Announces Itself (spec 2026-11-30, task 3.1;
 * ADR 2026-11-30 D3/D4/D5).
 *
 * 01 a wire birth (POST /api/browser carrying a LIVE conversation's
 *    ownerSessionId) opens a browser panel keyed to that conversation
 *    with ZERO UI gestures;
 * 02 a second conversation's birth births its OWN panel (D4: dedup is
 *    keyed by openedBy, never 'any browser panel');
 * 03 a duplicate birth for a conversation that already has its glass
 *    window opens nothing (D4 dedup);
 * 04 an ownerless birth opens nothing (D5: invisible stays invisible).
 *
 * Same stack as browser-panel.spec.ts: the REAL app under `vite preview`,
 * the DSH wire stubbed one layer down (BC-1). The wire open is the
 * operator's acceptance verb: a bare curl/agent POST — no chip, no click.
 */
import { expect, test } from '@playwright/test';
import { DshStubHost, STUB_SESSION_ID, STUB_BLANK_SESSION_ID } from './dsh-stub';

const STUB_PORT = 4590;
let stub: DshStubHost | undefined;

test.beforeAll(async () => {
	stub = new DshStubHost(STUB_PORT);
	await stub.start();
});

test.afterAll(async () => {
	await stub?.stop();
});

/** The wire actor's verb, verbatim: one POST, no UI. */
async function wireOpen(request: import('@playwright/test').APIRequestContext, ownerSessionId?: string): Promise<Response> {
	return request.post('/api/browser', { data: ownerSessionId ? { ownerSessionId } : {} });
}

async function openFloor(page: import('@playwright/test').Page, sessionKey: string): Promise<void> {
	await page.goto('/?sessionKey=' + sessionKey);
	await expect(page.getByTestId('conversation-header')).toBeVisible();
	// no browser panel on arrival — the birth, not a gesture, must make one
	await expect(page.getByTestId('panel-browser')).toHaveCount(0);
}

test('01 wire birth with a live owner opens the conversation keyed panel', async ({ page, request }) => {
	await openFloor(page, STUB_SESSION_ID);
	const res = await wireOpen(request, STUB_SESSION_ID);
	expect(res.status()).toBe(200);
	// the SSE ear hears the glass-born frame and opens the panel (D3)
	await expect(page.getByTestId('panel-browser')).toBeVisible();
	// D4 negative: ANOTHER conversation's panel never trips this dedup —
	// covered by 02; here pin the panel is exactly one
	await expect(page.getByTestId('panel-browser')).toHaveCount(1);
});

test('02 second conversation births its own panel; 03 duplicate birth dedups', async ({ browser, request }) => {
	const ctxA = await browser.newContext();
	const ctxB = await browser.newContext();
	const pageA = await ctxA.newPage();
	const pageB = await ctxB.newPage();
	await openFloor(pageA, STUB_SESSION_ID);
	await openFloor(pageB, STUB_BLANK_SESSION_ID);

	await wireOpen(request, STUB_SESSION_ID);
	await expect(pageA.getByTestId('panel-browser')).toBeVisible();

	// D4: session B's identical wish births B's OWN glass window — A's
	// openedBy panel must not swallow it
	await wireOpen(request, STUB_BLANK_SESSION_ID);
	await expect(pageB.getByTestId('panel-browser')).toBeVisible();

	// D4 dedup: a duplicate birth for A (its glass window already on the
	// floor) opens nothing — still exactly one
	await wireOpen(request, STUB_SESSION_ID);
	await expect(pageA.getByTestId('panel-browser')).toHaveCount(1);

	await ctxA.close();
	await ctxB.close();
});

test('04 ownerless birth stays invisible (D5)', async ({ page, request }) => {
	await openFloor(page, STUB_SESSION_ID);
	const res = await wireOpen(request);
	expect(res.status()).toBe(200);
	await page.waitForTimeout(1500); // the SSE ear had its window to react
	await expect(page.getByTestId('panel-browser')).toHaveCount(0);
});