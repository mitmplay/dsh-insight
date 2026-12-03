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
async function wireOpen(request: import('@playwright/test').APIRequestContext, ownerSessionId?: string): Promise<import('@playwright/test').APIResponse> {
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
	// drain any delayed re-home announce a PRIOR test scheduled (this suite
	// reuses one stub conversation; production pages filter announces per
	// conversation via D5, so the delay cannot leak across conversations)
	await new Promise((resolve) => setTimeout(resolve, 1700));
	await openFloor(page, STUB_SESSION_ID);
	const res = await wireOpen(request);
	expect(res.status()).toBe(200);
	await page.waitForTimeout(1500); // the SSE ear had its window to react
	await expect(page.getByTestId('panel-browser')).toHaveCount(0);
});

test('05 the sentence end-to-end: resolve-owner → command "reuse tab:N <url>" navigates the NAMED tab (The Grammar\'s Third Door D1/D2)', async ({ page, request }) => {
	await openFloor(page, STUB_SESSION_ID);
	// no glass yet → wire-open composes it (the born ADR; D3)
	expect((await wireOpen(request, STUB_SESSION_ID)).status()).toBe(200);
	// resolve-owner (D2): THIS conversation addresses its OWN glass by ownership
	const lookup = await request.get('/api/browser?ownerSessionId=' + STUB_SESSION_ID);
	expect(lookup.status()).toBe(200);
	const { sessions } = (await lookup.json()) as { sessions: { id: string }[] };
	expect(sessions.length).toBeGreaterThan(0);
	const id = sessions[sessions.length - 1].id; // adopt the NEWEST entry
	// enumerate tabs once (mints the birth tab\'s registry ordinal), then
	// speak the grammar — the same text the omnibox speaks (the third door)
	const before = (await (await request.get(`/api/browser/${id}/tabs`)).json()) as { tabs: { tabId: number }[] };
	const n = before.tabs[0].tabId;
	const cmd = await request.post(`/api/browser/${id}/command`, {
		data: { input: `reuse tab:${n} data:text/html,third-door-landed` }
	});
	expect(cmd.status()).toBe(200);
	const landed = (await cmd.json()) as { tabId: number; url: string };
	expect(landed.tabId).toBe(n);
	expect(landed.url).toContain('third-door-landed');
	// the tabs list WITNESSES the URL in tab N
	const after = (await (await request.get(`/api/browser/${id}/tabs`)).json()) as { tabs: { tabId: number; url: string }[] };
	expect(after.tabs.find((t) => t.tabId === n)?.url).toContain('third-door-landed');
	// the floor shows it: the birth\'s keyed panel is up with zero gestures
	await expect(page.getByTestId('panel-browser')).toBeVisible();
});

// ── ADR-0087 — The Glass Must Be Watchable (the original repro, end to end) ──

/** A WIRE harness id that is NOT a conversation: a spawned subagent row whose
 *  parent chain lands on the live stub conversation (the repro's shape). */
const HARNESS_CHILD_ID = 'e2e-harness-child-born';
const UNRESOLVABLE_ID = 'session-e2e-nobody';

async function plantLineage(): Promise<void> {
	await fetch(`http://127.0.0.1:${STUB_PORT}/__e2e/state`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			lineageSessions: [
				{ sessionId: HARNESS_CHILD_ID, parentSessionId: STUB_SESSION_ID, title: 'Spawned wire actor', cwd: '/tmp' }
			]
		})
	});
}

async function clearLineage(): Promise<void> {
	await fetch(`http://127.0.0.1:${STUB_PORT}/__e2e/state`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ lineageSessions: [] })
	});
}

test('06 wire birth of a NON-conversation harness id opens the panel and the receipt says panelAttached:true', async ({ page, request }) => {
	await plantLineage();
	await openFloor(page, STUB_SESSION_ID);
	// a births collector beside the page's own ear — the frame itself is evidence
	await page.evaluate(() => {
		const w = window as { __bornFrames?: unknown[] };
		w.__bornFrames = [];
		const es = new EventSource('/api/browser/events?born=1');
		es.addEventListener('glass-born', (ev) => {
			(w.__bornFrames as unknown[]).push(JSON.parse((ev as MessageEvent).data as string));
		});
	});
	// THE original repro prompt's wire half: the actor speaks ITS harness id
	const res = await wireOpen(request, HARNESS_CHILD_ID);
	expect(res.status()).toBe(200);
	const body = (await res.json()) as { panelAttached?: boolean; visibility?: string };
	// D2 receipt + ADR-0088 D4: the id translated, the panel attached — and
	// the birth honestly says mirroring:start-page (a born glass has never
	// navigated; 'live' is earned later, from frames of the target page).
	expect(body.panelAttached).toBe(true);
	expect(body.visibility).toBe('mirroring:start-page');
	// the floor truth: the mirror panel of the repro — the birth, not a
	// gesture, opened it
	await expect(page.getByTestId('panel-browser')).toBeVisible();
	// the glass-born frame carries the conversation translation (D1)
	const frames = (await page.evaluate(() => (window as { __bornFrames?: { ownerSessionId?: string; conversationId?: string }[] }).__bornFrames)) ?? [];
	expect(frames.some((f) => f.ownerSessionId === HARNESS_CHILD_ID && f.conversationId === STUB_SESSION_ID)).toBe(true);
});

test('07 unresolvable harness id: no panel, the wire confesses visibility:"unverified"', async ({ page, request }) => {
	// Playwright's TestDetails carries tag/annotation only — a per-test timeout
	// is set from inside the body, not as a title-adjacent option
	test.setTimeout(120_000);
	// clean lane: 06 leaves live glasses + a planted lineage row behind; the
	// negative case needs a floor where NOTHING can answer for this id.
	await clearLineage();
	const live = (await (await request.get('/api/browser')).json()) as { sessions: { id: string }[] };
	for (const s of live.sessions) await request.post(`/api/browser/${s.id}/close`);
	await openFloor(page, STUB_SESSION_ID);
	const res = await wireOpen(request, UNRESOLVABLE_ID);
	expect(res.status()).toBe(200);
	const body = (await res.json()) as { panelAttached?: boolean; visibility?: string };
	expect(body.panelAttached).toBe(false);
	expect(body.visibility).toBe('unverified');
	await page.waitForTimeout(1500); // the SSE ear had its window to react
	await expect(page.getByTestId('panel-browser')).toHaveCount(0);
});
