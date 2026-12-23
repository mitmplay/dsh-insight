/**
 * home — The Home Slot (ADR-0136 D1–D3): the ONE resolver of the floor's
 * `~/.dsi`. A floor's home follows its digit — `~/.dsi` for a bare boot,
 * `~/.dsi-k` for `DSI_SLOT=k` — exposed as `DSI_HOME` by the slot sugar and
 * stamped into every child (D4). Typed wins: an operator who sets `DSI_HOME`
 * by hand keeps it. `DSI_HOME_DIR` (the settings explorer's old seam) stays
 * as a deprecated alias of the BASE dir, read only when `DSI_HOME` is unset.
 *
 * No module builds `join(homedir(), '.dsi', …)` itself — that literal is
 * what `tests/unit/dsi-home-guard.test.ts` refuses outside this file and
 * settings-home.ts. Plain Node only (no SvelteKit): imported as SOURCE by the
 * bots and as `home.js` by bin/ and the SvelteKit server (the slot.ts pattern).
 *
 * The HARNESS home too (ADR-0141 D2): `harnessHome()` / `harnessJoin()` below
 * are the ONLY builders of `~/.dsh` — the slot sugar writes `DSH_HOME` once at
 * boot (D1), everything else reads it here, per call (ADR-0140 D3: never a
 * module-scope constant). The guard is `tests/unit/dsh-home-guard.test.ts`.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/** The base dir (`~`): the deprecated `DSI_HOME_DIR` alias when set, else the given base. */
function baseDir(env: Record<string, string | undefined>, base: string): string {
	return env.DSI_HOME_DIR?.trim() || base;
}

/** The DSI home directory of THIS floor. */
export function dsiHome(env: Record<string, string | undefined> = process.env, base: string = homedir()): string {
	const b = baseDir(env, base);
	const typed = env.DSI_HOME?.trim();
	if (typed) return isAbsolute(typed) ? resolve(typed) : resolve(b, typed);
	return join(b, '.dsi');
}

/** `join(dsiHome(), …rel)` — every state path under the home goes through here or dsiHome(). */
export function dsiJoin(...rel: string[]): string {
	return join(dsiHome(), ...rel);
}

/** `join(dsiHome(env, base), …rel)` — for functions that already take the base dir (`~`) as a seam. */
export function dsiJoinIn(base: string, ...rel: string[]): string {
	return join(dsiHome(process.env, base), ...rel);
}

/**
 * The Harness home of THIS floor (ADR-0141 D2): typed `DSH_HOME` (absolute as-is,
 * `~` and other relative spellings against base — the slot sugar's resolveTypedHome
 * rule, Task 1.1-T), else `join(base, '.dsh')`. Per call, never a constant (ADR-0140 D3).
 */
export function harnessHome(env: Record<string, string | undefined> = process.env, base: string = homedir()): string {
	const typed = env.DSH_HOME?.trim();
	if (typed) {
		if (typed.startsWith('~')) return resolve(join(base, typed.slice(1)));
		return isAbsolute(typed) ? resolve(typed) : resolve(base, typed);
	}
	return join(base, '.dsh');
}

/** `join(harnessHome(env, base), …rel)` — for callers that already hold the env/base seam. */
export function harnessJoinIn(env: Record<string, string | undefined>, base: string, ...rel: string[]): string {
	return join(harnessHome(env, base), ...rel);
}

/** `join(harnessHome(), …rel)` — every `~/.dsh` path in bin/ and the server goes through here. */
export function harnessJoin(...rel: string[]): string {
	return join(harnessHome(), ...rel);
}

/**
 * A heavy read-only ASSET (ADR-0136 D3: `models/`, `bundles/`): looked up in
 * the floor's home first, then in the shared bare `~/.dsi`, and — absent in
 * both — the home path, so a first install still WRITES into the floor's own
 * home. State (settings, pairings, logs, sqlite) never falls back.
 */
export function resolveAsset(rel: string, env: Record<string, string | undefined> = process.env, base: string = homedir()): string {
	const b = baseDir(env, base);
	const own = join(dsiHome(env, b), rel);
	if (existsSync(own)) return own;
	const shared = join(b, '.dsi', rel);
	if (existsSync(shared)) return shared;
	return own;
}
