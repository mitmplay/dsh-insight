/**
 * E2E: The Birth Mark badge (ADR-0104 D2, task 3.3) — same stub-host
 * harness as subagent-parent-badge.spec.ts (no live dsh web needed):
 *   the REAL app (vite preview of this lane's build) + the DSH stub, with
 *   DSI_CONFIG_PATH pinned to the run's disposable dir (playwright.config).
 * Contract (ADR-0104 D2 — the badge reads the birth registry, never the preset):
 *   1. two seeded rows — OPS built from `bot-ops` AND in the registry (door
 *      telegram), CODER built from `bot-coder` with NO registry entry (the
 *      hand-started anti-goal) → exactly ONE badge on the page, on OPS;
 *   2. opening OPS shows the badge in the open-session header;
 *   3. opening CODER (hand-started bot-coder) shows none in the header.
 * The registry file is written beside the run's settings.yaml (the path the
 * create route derives from insightConfigPath) and restored afterwards.
 * Selectors read from component source: data-testid sidebar-session-card
 * (RowSessionItem), birth-door-badge (BirthDoorBadge),
 * sidebar-panel-group-title (SidebarSessionOpenHeader).
 */
import { expect, test } from '@playwright/test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DshStubHost } from './dsh-stub';

const STUB_PORT = 4590;
const OPS = 'e2e-birth-ops';
const CODER = 'e2e-birth-coder';
const VANTAGE = 'e2e-birth-vantage';

let stub: DshStubHost | undefined;
let registry: string | null = null;
let registryBefore: string | null = null;

test.beforeAll(async () => {
	const settingsPath = process.env.DSI_CONFIG_PATH;
	if (!settingsPath) throw new Error('DSI_CONFIG_PATH must be pinned by playwright.config.ts (disposable run dir)');
	registry = join(dirname(settingsPath), 'session-births.json');
	registryBefore = existsSync(registry) ? readFileSync(registry, 'utf-8') : null;
	// OPS was born through the Telegram door; CODER has no entry.
	writeFileSync(registry, JSON.stringify([{ sessionId: OPS, door: 'telegram', createdAt: new Date().toISOString() }]), 'utf-8');
	stub = new DshStubHost(STUB_PORT);
	await stub.start();
});

test.afterAll(async () => {
	await stub?.stop();
	if (registry) {
		if (registryBefore === null) rmSync(registry, { force: true });
		else writeFileSync(registry, registryBefore, 'utf-8');
	}
});

const turn = [
	{ event: { type: 'turn/start', seq: 21, time: 1787212000011, data: {} } },
	{ event: { type: 'turn/end', seq: 22, time: 1787212000012, data: {} } }
];

async function seed(): Promise<void> {
	await fetch(`http://127.0.0.1:${STUB_PORT}/__e2e/state`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			extraSessions: [
				{ sessionId: OPS, title: 'Ops over Telegram', agentPreset: 'bot-ops', cwd: '/tmp', ledger: turn, ageMs: 10 * 60_000 },
				{ sessionId: CODER, title: 'Coder by hand', agentPreset: 'bot-coder', cwd: '/tmp', ledger: turn, ageMs: 20 * 60_000 },
				{ sessionId: VANTAGE, title: 'Birth mark vantage', agentPreset: 'main', cwd: '/tmp', ledger: turn, ageMs: 30 * 60_000 }
			]
		})
	});
}

function spineCard(page: import('@playwright/test').Page, sessionId: string) {
	return page.locator(`[data-testid="sidebar-session-card"][data-session-id="${sessionId}"]`);
}

test('the bot-born bot-ops row wears bot, in the spine and in the header; a hand-started bot-coder row wears none', async ({ page }) => {
	await seed();
	await page.goto(`/?sessionKey=${VANTAGE}`);
	await expect(page.getByTestId('app-sidebar')).toBeVisible();

	// 1. Exactly one badge on the page, on the OPS row, which is the first row.
	const ops = spineCard(page, OPS);
	await expect(ops).toBeVisible();
	await expect(spineCard(page, CODER)).toBeVisible();
	await expect(page.getByTestId('birth-door-badge')).toHaveCount(1);
	await expect(ops.getByTestId('birth-door-badge')).toHaveText('bot');
	await expect(ops.getByTestId('birth-door-badge')).toHaveAttribute('data-door', 'telegram');
	// "First row" among the two sessions under test (the stub host's own
	// built-in conversation always sorts first and is no part of the fixture).
	const cardIds = await page.locator('[data-testid="sidebar-session-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-session-id')));
	expect(cardIds.indexOf(OPS)).toBeGreaterThanOrEqual(0);
	expect(cardIds.indexOf(OPS)).toBeLessThan(cardIds.indexOf(CODER));
	await expect(spineCard(page, CODER).getByTestId('birth-door-badge')).toHaveCount(0); // built from bot-coder, started by hand → no badge (D2)

	// 2. Open OPS → the header names it and wears the badge.
	await ops.click();
	const header = page.getByTestId('sidebar-panel-group-title');
	await expect(header).toContainText('Ops over Telegram');
	await expect(header.getByTestId('birth-door-badge')).toHaveText('bot');

	// 3. Open CODER (hand-started bot-coder) → the header names it and shows NO badge.
	await spineCard(page, CODER).click();
	await expect(header).toContainText('Coder by hand');
	await expect(header.getByTestId('birth-door-badge')).toHaveCount(0);
});
