/*
 * E2E: Composer Prompt Recall (ADR-0099, Tasks.md 4.1) — the operator's
 * first journey against the stub DSH host: with an EMPTY box in a session
 * that already holds prompts, ArrowUp lists THIS conversation's prompts
 * oldest → newest with the newest lit at the bottom; ArrowUp moves the
 * highlight up; Tab COPIES the lit row into the box with the caret at its
 * end and sends NOTHING; the operator's own Enter is press 2.
 *
 * Row filter pinned on the wire shape too (BC-13): the stub's injected
 * context entries (runtime-context, instructions, skill-catalog…) are
 * meta-bearing user-messages — they never appear as rows.
 *
 * Depth (P5): the list covers the LOADED ledger window — the journey
 * loads the older page first so the session holds two known prompts, and
 * asserts their relative ORDER, never an exact count (R7).
 *
 * Selectors verified in component source (Step 3.8): prompt-textarea
 * (PromptInputText), prompt-history (HistoryMenu listbox), its
 * [role=option] rows carrying the full prompt in `title`,
 * message-bubble[data-role=user] (transcript), transcript scroll area.
 */

import { expect, test } from '@playwright/test';
import {
	DshStubHost,
	STUB_OLDER_USER_TEXT,
	STUB_SESSION_ID,
	STUB_INJECTIONS,
	STUB_USER_HELLO
} from './dsh-stub';

// All spec files share the webServer's DSH_BASE_URL port (4590); workers:1
// serializes files, so beforeAll owns the port for this file.
const STUB_PORT = 4590;
const stubCtl = `http://127.0.0.1:${STUB_PORT}/__e2e/state`;

let stub: DshStubHost | undefined;

test.beforeAll(async () => {
	stub = new DshStubHost(STUB_PORT);
	await stub.start();
});

test.afterAll(async () => {
	await stub?.stop();
});

async function resetState(): Promise<void> {
	await fetch(stubCtl, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ promptCalls: [], permissionCalls: [], lastSeq: 1_000_000 })
	});
}

async function stubPromptCalls(): Promise<Array<{ text: string }>> {
	const res = await fetch(stubCtl);
	return ((await res.json()) as { promptCalls: Array<{ text: string }> }).promptCalls;
}

/** Open the stub session with an empty box and the older ledger page
 *  loaded (so two known prompts are in the LOADED window, P5). */
async function openSessionWithHistory(page: import('@playwright/test').Page): Promise<void> {
	await page.goto(`/?sessionKey=${STUB_SESSION_ID}`);
	const box = page.getByTestId('prompt-textarea');
	await expect(box).toBeVisible();
	await expect(box).toHaveValue('');
	const transcript = page.getByTestId('transcript');
	await expect(transcript).toBeVisible();
	// The stub tail reports hasMore → rolling to the top makes the page
	// load the older page itself (conversation.spec.ts's pattern).
	await transcript.evaluate((el) => el.scrollTo({ top: 0 }));
	await expect(
		transcript.locator('[data-testid="message-bubble"][data-role="user"]', {
			hasText: STUB_OLDER_USER_TEXT
		})
	).toBeVisible({ timeout: 10_000 });
	// Let the ledger SETTLE before any key: the older page ends at the head
	// (hasMore:false → the sentinel hides, conversation.spec.ts's signal).
	// Pressing ArrowUp while a page is still prepending would open the list
	// against a half-loaded window (R7).
	await expect(page.getByTestId('load-older-sentinel')).toHaveCount(0, { timeout: 10_000 });
}

test('01 · journey — ArrowUp lists the session prompts, Tab copies without sending, Enter sends (PRD §8 1–3)', async ({
	page
}) => {
	await resetState();
	await openSessionWithHistory(page);
	const box = page.getByTestId('prompt-textarea');
	const list = page.getByTestId('prompt-history');
	const opts = list.locator('[role="option"]');
	await expect(list).toHaveCount(0);
	await box.focus();
	const callsBefore = (await stubPromptCalls()).length;

	// ↑ on the empty box → the list, oldest → newest, the NEWEST lit.
	await box.press('ArrowUp');
	await expect(list).toBeVisible();
	await expect(list).toHaveAttribute('role', 'listbox');
	expect(await opts.count()).toBeGreaterThanOrEqual(2);
	const texts = await opts.evaluateAll((els) => els.map((e) => e.getAttribute('title') ?? ''));
	const olderAt = texts.indexOf(STUB_OLDER_USER_TEXT);
	const helloAt = texts.indexOf(STUB_USER_HELLO);
	expect(olderAt).toBeGreaterThanOrEqual(0);
	expect(helloAt).toBeGreaterThan(olderAt); // order: older ABOVE newest
	// Injected context is not an operator input (BC-13).
	for (const injected of Object.values(STUB_INJECTIONS)) {
		expect(texts).not.toContain(injected.text);
	}
	// The NEWEST prompt (the last row) is lit; neither known older prompt is.
	await expect(opts.last()).toHaveAttribute('aria-selected', 'true');
	await expect(opts.nth(olderAt)).toHaveAttribute('aria-selected', 'false');
	await expect(opts.nth(helloAt)).toHaveAttribute('aria-selected', 'false');

	// ↑ again → the highlight moves up exactly one row: the row immediately
	// ABOVE the newest. Re-read here (R7: relative order, never a count
	// assumed from an earlier read).
	await box.press('ArrowUp');
	await expect(opts.last()).toHaveAttribute('aria-selected', 'false');
	await expect(opts.nth((await opts.count()) - 2)).toHaveAttribute('aria-selected', 'true');
	const lit = list.locator('[role="option"][aria-selected="true"]');
	await expect(lit).toHaveCount(1);
	const picked = (await lit.getAttribute('title')) ?? '';
	expect(picked.length).toBeGreaterThan(0);
	expect(picked).not.toBe(texts[texts.length - 1]);

	// Tab → press 1: COPIES the lit row, caret at the end, list gone,
	// the stub host received NOTHING (BC-3). One evaluate for the DOM read.
	await box.press('Tab');
	await expect(list).toHaveCount(0);
	const snap = await box.evaluate((node) => {
		const el = node as HTMLTextAreaElement;
		return {
			value: el.value,
			selStart: el.selectionStart,
			selEnd: el.selectionEnd,
			focused: document.activeElement === el
		};
	});
	expect(snap.value).toBe(picked);
	expect(snap.selStart).toBe(picked.length);
	expect(snap.selEnd).toBe(picked.length);
	expect(snap.focused).toBe(true);
	expect((await stubPromptCalls()).length).toBe(callsBefore);

	// Enter → press 2: sends exactly once, with the picked text.
	await box.press('Enter');
	await expect
		.poll(async () => (await stubPromptCalls()).map((p) => p.text))
		.toContain(picked);
	expect((await stubPromptCalls()).length).toBe(callsBefore + 1);
	await expect(box).toHaveValue('');
});

test('02 · regression — text in the box keeps ArrowUp ordinary; Esc dismisses; ↓ on the newest stays put', async ({
	page
}) => {
	await resetState();
	await page.goto(`/?sessionKey=${STUB_SESSION_ID}`);
	const box = page.getByTestId('prompt-textarea');
	const list = page.getByTestId('prompt-history');
	await expect(box).toBeVisible();

	// With text present, ArrowUp shows no list and the draft is intact.
	await box.fill('typing something');
	await box.press('ArrowUp');
	await expect(list).toHaveCount(0);
	await expect(box).toHaveValue('typing something');

	// Empty again → ArrowUp opens; ↓ on the newest stays put (no wrap, no
	// close); Esc dismisses and the box stays empty.
	await box.fill('');
	await box.press('ArrowUp');
	await expect(list).toBeVisible();
	const opts = list.locator('[role="option"]');
	await expect(opts.last()).toHaveAttribute('aria-selected', 'true');
	await box.press('ArrowDown');
	await expect(opts.last()).toHaveAttribute('aria-selected', 'true');
	await expect(list).toBeVisible();
	await box.press('Escape');
	await expect(list).toHaveCount(0);
	await expect(box).toHaveValue('');
	expect((await stubPromptCalls()).length).toBe(0);
});
