/** TEMP SPEC — File Link Intent Wave 2 acceptance (headed, operator-visible):
 *  1. open the seeded session; click the workspace chip -> the explorer opens;
 *  2. click the assistant markdown file link [plain.txt](notes/plain.txt);
 *  3. expect the explorer panel to open the file in a tab (stub text visible),
 *     and NO navigation away (the server never sees a plain-path GET). */
import { expect, test } from '@playwright/test';
import { DshStubHost } from './dsh-stub';

const STUB_PORT = 4590;
const stubCtl = `http://127.0.0.1:${STUB_PORT}/__e2e/state`;
const SID = 'e2e-flink-session';
const MISSING_WORKTREE_PATH = 'deepseek-insight/.worktrees/the-split-floor/Completion-Notes.md';
/** ADR-0155: a DIRECTORY link — the stub lists every level, the chain is never read. */
const FOLDER_PATH = 'dev/specs/2026-12/2026-12-29 - The CRID Base';
const FOLDER_NAME = '2026-12-29 - The CRID Base';

let stub: DshStubHost | undefined;

test.beforeAll(async () => {
	stub = new DshStubHost(STUB_PORT);
	await stub.start();
	const state = (await (await fetch(stubCtl)).json()) as { extraSessions: unknown[] };
	await fetch(stubCtl, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			extraSessions: [
				...state.extraSessions,
				{
					sessionId: SID,
					title: 'file link seed',
					agentPreset: null,
					cwd: '/tmp',
					ledger: [
						{ event: { type: 'turn/start', seq: 100, time: 1787212000001, data: {} } },
						{
								event: {
									type: 'assistant/message',
									seq: 101,
									time: 1787212000002,
									data: {
										turn: 1,
										step: 1,
										message: {
											content: [
												{
													type: 'text',
													text: [
														'Open [plain.txt](notes/plain.txt) here.',
														`Deleted worktree: [Completion Notes.md](${MISSING_WORKTREE_PATH})`,
														'Root file: [README.md](README.md)',
														'Bare subfolder file: [bare plain.txt](plain.txt)',
										'Encoded link: [spaced](notes/space%20name.txt)',
										`Spec folder: [the spec folder](<${FOLDER_PATH}>)`
													].join('\n\n')
												}
											]
										}
									}
								}
							},
						{ event: { type: 'turn/end', seq: 102, time: 1787212000003, data: {} } }
					]
				}
			]
		})
	});
});

test.afterAll(async () => {
	await stub?.stop();
});

test('clicking a markdown file link opens the explorer file tab', async ({ page }) => {
	test.setTimeout(45_000);
	await page.goto(`/?sessionKey=${SID}`);
	await expect(page.getByText('Open', { exact: false }).first()).toBeVisible();

	// 1. the header workspace chip opens the explorer panel
	const chip = page.getByRole('banner').getByRole('button', { name: 'file link seed' });
	await expect(chip).toBeVisible();
	await chip.click();
	await page.waitForTimeout(800);

	// 2. the markdown file link
	const link = page.locator('a[href="notes/plain.txt"]').first();
	await expect(link).toBeVisible();
	const navStarted = page
		.waitForURL('**/notes/plain.txt**', { timeout: 2500 })
		.then(() => true)
		.catch(() => false);

	await link.click();
	await page.waitForTimeout(1500);
	expect(await navStarted).toBe(false); // no navigation — client intent

	// 3. the file tab opened inside the explorer (stub text visible)
	await expect(page.getByText('plain fixture line 1').first()).toBeVisible();
	const body = await page.evaluate(() => document.body.textContent || '');
	console.log('FLINK EVIDENCE:', JSON.stringify({ hasFixtureText: body.includes('plain fixture line 2'), hasIdeamd: body.includes('plain.txt') }));
});

test('clicking a deleted worktree file link shows missing-file toast and dismisses cleanly (ADR-0120)', async ({
	page
}) => {
	test.setTimeout(45_000);
	await page.goto(`/?sessionKey=${SID}`);
	const link = page.locator(`a[href="${MISSING_WORKTREE_PATH}"]`).first();
	await expect(link).toBeVisible();
	// Wait for client hydration (MarkdownContent $effect attaches click handler + .flink-icon)
	await expect(link.locator('.flink-icon')).toBeVisible();

	const urlBefore = page.url();
	const navStarted = page
		.waitForURL('**/Completion-Notes.md**', { timeout: 1500 })
		.then(() => true)
		.catch(() => false);

	await link.click();
	const toast = page.getByTestId('floor-toast');
	await expect(toast).toBeVisible();
	await expect(page.getByTestId('floor-toast-message')).toHaveText(
		'File not found — it may have been moved or deleted'
	);
	await expect(page.getByTestId('floor-toast-path')).toHaveText(MISSING_WORKTREE_PATH);
	expect(await navStarted).toBe(false);
	expect(page.url()).toBe(urlBefore);
	await expect(page.getByTestId('workspace-explorer')).toHaveCount(0);

	// Dismiss via close button
	await page.getByTestId('floor-toast-dismiss').click();
	await expect(toast).toHaveCount(0);

	// Re-trigger and dismiss via Escape
	await link.click();
	await expect(toast).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(toast).toHaveCount(0);
});

test('clicking a root-level README.md link resolves via path=. with no toast (ADR-0120)', async ({ page }) => {
	test.setTimeout(45_000);
	await page.goto(`/?sessionKey=${SID}`);
	const link = page.locator('a[href="README.md"]').first();
	await expect(link).toBeVisible();
	await expect(link.locator('.flink-icon')).toBeVisible();

	await link.click();
	await expect(page.getByTestId('workspace-file-tab-README.md')).toBeVisible();
	await expect(page.getByText('Fixture text for the workspace explorer e2e.').first()).toBeVisible();
	await expect(page.getByTestId('floor-toast')).toHaveCount(0);
});

test('clicking a bare subfolder link resolves via workspaceRootDirs (type=directory) with no toast (ADR-0120)', async ({
	page
}) => {
	test.setTimeout(45_000);
	await page.goto(`/?sessionKey=${SID}`);
	const link = page.locator('a[href="plain.txt"]').first();
	await expect(link).toBeVisible();
	await expect(link.locator('.flink-icon')).toBeVisible();

	await link.click();
	await expect(page.getByTestId('workspace-file-tab-notes/plain.txt')).toBeVisible();
	await expect(page.getByText('plain fixture line 1').first()).toBeVisible();
	await expect(page.getByTestId('floor-toast')).toHaveCount(0);
});

test('clicking a percent-encoded file link opens the decoded file with no toast (ADR-0151)', async ({
	page
}) => {
	test.setTimeout(45_000);
	await page.goto(`/?sessionKey=${SID}`);
	const link = page.locator('a[href="notes/space%20name.txt"]').first();
	await expect(link).toBeVisible();
	await expect(link.locator('.flink-icon')).toBeVisible();

	const urlBefore = page.url();
	const navStarted = page
		.waitForURL('**/space%20name.txt**', { timeout: 2500 })
		.then(() => true)
		.catch(() => false);

	await link.click();
	// the decoded path is what opens — the tab id carries the real space
	await expect(page.getByTestId('workspace-file-tab-notes/space name.txt')).toBeVisible();
	await expect(page.getByText('spaced fixture line 1').first()).toBeVisible();
	await expect(page.getByTestId('floor-toast')).toHaveCount(0);
	expect(await navStarted).toBe(false);
	expect(page.url()).toBe(urlBefore);
});

test('clicking a FOLDER link reveals the tree — Explorer tab, ancestors expanded, row highlighted, no file tab, no read, survives F5 (ADR-0155)', async ({
	page
}) => {
	test.setTimeout(45_000);
	const workspaceFileRequests: string[] = [];
	page.on('request', (r) => {
		if (r.url().includes('workspace-file?')) workspaceFileRequests.push(r.url());
	});
	await page.goto(`/?sessionKey=${SID}`);
	const link = page.getByRole('link', { name: 'the spec folder' }).first();
	await expect(link).toBeVisible();
	await expect(link.locator('.flink-icon')).toBeVisible();

	await link.click();
	const explorer = page.getByTestId('workspace-explorer');
	await expect(explorer).toBeVisible();
	// the folder row renders once its own level has landed, highlighted
	// the DIRECT row button names the entry — an ancestor li also contains the nested text
	const folderRow = explorer.locator(`li[role="treeitem"]:has(> button .entry-name:text-is("${FOLDER_NAME}"))`);
	await expect(folderRow.first()).toBeVisible({ timeout: 10_000 });
	await page.waitForTimeout(800);

	const snap = await page.evaluate(() => {
		const root = document.querySelector('[data-testid="workspace-explorer"]');
		if (!root) return null;
		const rows = [...root.querySelectorAll('li[role="treeitem"]')];
		// the DIRECT row button names the entry; nested levels live in a child <ul>
		const rowByName = (name: string) =>
			rows.find((li) => li.querySelector(':scope > button .entry-name')?.textContent?.trim() === name) ?? null;
		const folder = rowByName('2026-12-29 - The CRID Base');
		return {
			dataActiveFile: root.querySelector('ul.tree')?.getAttribute('data-active-file'),
			activeTab: root
				.querySelector('[data-testid="explorer-tabs"] [role="tab"][aria-selected="true"]')
				?.textContent?.trim(),
			ancestors: ['dev', 'specs', '2026-12'].map((n) => ({
				name: n,
				expanded: rowByName(n)?.getAttribute('aria-expanded') ?? 'MISSING'
			})),
			folder: folder && {
				active: folder.classList.contains('active'),
				selected: folder.getAttribute('aria-selected'),
				expanded: folder.getAttribute('aria-expanded')
			},
			filePanels: document.querySelectorAll('[data-testid="workspace-file-panel"]').length
		};
	});
	console.log('FOLDER REVEAL EVIDENCE:', JSON.stringify(snap));
	expect(snap?.dataActiveFile).toBe(FOLDER_PATH);
	expect(snap?.activeTab).toBe('Explorer');
	expect(snap?.ancestors).toEqual([
		{ name: 'dev', expanded: 'true' },
		{ name: 'specs', expanded: 'true' },
		{ name: '2026-12', expanded: 'true' }
	]);
	expect(snap?.folder).toEqual({ active: true, selected: 'true', expanded: 'true' });
	await expect(page.locator('[data-testid="workspace-file-panel"]')).toHaveCount(0);
	await expect(page.getByTestId('floor-toast')).toHaveCount(0);
	expect(workspaceFileRequests.filter((u) => u.includes('CRID'))).toEqual([]);

	// F5: the revealed folder is PERSISTED — the highlight survives a hard reload
	await page.reload();
	const restored = page.locator(
		`[data-testid="workspace-explorer"] li[role="treeitem"].active[aria-selected="true"]:has(> button .entry-name:text-is("${FOLDER_NAME}"))`
	);
	await expect(restored).toBeVisible({ timeout: 10_000 });
	await expect(restored).toHaveAttribute('aria-selected', 'true');
	await expect(page.locator('[data-testid="workspace-file-panel"]')).toHaveCount(0);
});
