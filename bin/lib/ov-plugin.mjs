/**
 * ov-plugin — `dsi dsh --ov` / `--ov`: install the OpenViking memory plugin
 * into the active dsh profile (ADR-0019, The Thin Batch R4 lane B, wave 3).
 * One command, moved whole out of bin/dsi.mjs: idempotent through the
 * profile manifest, delegating to the same dsh launcher `--sync` uses. The
 * only lib-to-lib edge this batch adds — dshWebVersion rides from
 * host-launch.mjs, where it moved in wave 2 (it was a sibling function).
 * Client side only: it never starts openviking-server.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { harnessJoin } from '@deepseek-insight/chat-bridge/home.js';

import { dshWebVersion } from './host-launch.mjs';

/** The one definition of "this profile mounts <pkg>" (ADR-0111, shared
 *  layer): the dependency AND the bundle entry, both recorded by dsh. A
 *  profile manifest without either mark does not mount it. */
/** @param {unknown} manifest @param {string} pkg @returns {boolean} */
export function profileHasBundle(manifest, pkg) {
	const profile = /** @type {{ dependencies?: Record<string, unknown>, dsh?: { profile?: { bundles?: unknown[] } } } } */ (manifest);
	const deps = profile?.dependencies ?? {};
	const bundles = profile?.dsh?.profile?.bundles ?? [];
	return deps[pkg] !== undefined && bundles.includes(pkg);
}

/** The OpenViking memory plugin DSI's host profile wants. Client-side only:
 *  it never starts openviking-server — it reconnects on its own once the
 *  server is healthy (KB 2026-09-16 §2). */
export const OV_PLUGIN = '@openviking/dsh-memory-plugin';
/** Install the OpenViking memory plugin into the active dsh profile by
 *  delegating to `dsh plugin --profile <profile> add` — the same dsh
 *  launcher `dsi dsh --sync` uses (DSH_WEB_CMD override, else the published
 *  pin via npx). dsh's own reconcilePlugins appends the package to
 *  dsh.profile.bundles (it declares a dsh.bundle), so nothing is hand-edited
 *  here. Idempotent: a profile that already has the dependency AND the bundle
 *  entry skips the pnpm round-trip. Fail-loud: a nonzero child exit (or a
 *  missing pnpm — dsh exits 127 for it) propagates. */
export function runOvPlugin() {
	const profile = process.env.DSH_PROFILE ?? 'web';
	// ADR-0141 D2 — the profile manifest lives under the slot's ~/.dsh-k.
	const manifestPath = harnessJoin('profiles', profile, 'package.json');
	if (existsSync(manifestPath)) {
		try {
			const manifest = /** @type {unknown} */ (JSON.parse(readFileSync(manifestPath, 'utf-8')));
			if (profileHasBundle(manifest, OV_PLUGIN)) {
				console.log(`dsi dsh: ${OV_PLUGIN} already installed in the ${profile} profile — nothing to do`);
				return;
			}
		} catch (error) {
			console.error(`dsi dsh: cannot parse ${manifestPath}: ${/** @type {{ message?: string }} */ (error)?.message ?? String(error)}`);
			process.exit(65);
		}
	}
	const cmd = process.env.DSH_WEB_CMD
		? `${process.env.DSH_WEB_CMD} plugin --profile ${profile} add ${OV_PLUGIN}`
		: `npx --yes @deepseek-ai/dsh@${dshWebVersion()} plugin --profile ${profile} add ${OV_PLUGIN}`;
	console.log(`dsi dsh: installing ${OV_PLUGIN} into the ${profile} profile (${cmd})`);
	const result = spawnSync('/bin/sh', ['-c', cmd], { stdio: 'inherit' });
	if (result.error !== undefined) throw result.error;
	const code = result.status ?? 1;
	if (code !== 0) {
		console.error(`dsi dsh: plugin install failed (exit ${code}) — pnpm on PATH is required; fix the cause above, then re-run`);
		process.exit(code);
	}
	console.log(`dsi dsh: ${OV_PLUGIN} installed — it connects on its own once openviking-server answers (see the dsi-ov-setup skill for the server side)`);
}
