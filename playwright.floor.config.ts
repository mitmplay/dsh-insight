import { defineConfig } from '@playwright/test';

/**
 * The Home Slot lane config (ADR-0136, Task 2.7). Points Playwright at the FLOOR
 * ITSELF — the lane desk on :5275 (`DSI_SLOT=2`, `DSI_HOME=<home>/.dsi-2`,
 * `DSH_BASE_URL` → the e2e stub host on :4590) — with NO webServer: the desk under
 * test is the one the operator would touch, already running.
 *
 * A standalone sibling of playwright.live.config.ts, NOT a spread of it: the base
 * config copies `template/.dsi` at import time, and that folder exists in no
 * checkout (ENOENT on `--list`, 2026-12-22) — the base is dead on a fresh tree,
 * which is a pre-existing environment fact this config does not depend on.
 */
export default defineConfig({
	testDir: '.',
	// SCOPED to the surface this lane touches: the floor-root spec (2.7) and the settings explorer's own
	// e2e journeys (the tilde readout changed for floor homes). Nothing else is collected — and never the
	// two VITEST files that live in tests/live (error-codes/wire-spike, DSH_LIVE-gated).
	testMatch: ['tests/live/settings-home-root.spec.ts', 'tests/e2e/settings-home.spec.ts', 'tests/live/desk-mic.spec.ts'],
	timeout: 30_000,
	expect: { timeout: 5_000 },
	fullyParallel: false,
	workers: 1,
	retries: 0,
	reporter: [['list']],
	use: {
		// the floor under test — a lane overrides with DSI_FLOOR_URL (the desk-mic lane runs on :5202)
		baseURL: process.env.DSI_FLOOR_URL ?? 'http://127.0.0.1:5275',
		trace: 'retain-on-failure'
	}
});
