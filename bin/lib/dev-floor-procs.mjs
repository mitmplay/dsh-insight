/**
 * dev-floor-procs — the restart chain's eyes on the process table (ADR-0019,
 * The Thin Batch R4 lane B, wave 1): the four `ps` readers the plugin-rack
 * bounce uses to find THIS checkout's vite dev floor, read its launch argv
 * and read its env. Pure reads — nothing here kills, spawns or locks. The
 * decisions they feed (resolveBounceMode, floorUiPort, parseInspectArgsFromEnv,
 * parseDevFloorPids) already live in dev-mode.mjs / plugin-chain.mjs; the
 * launcher keeps the order in which they are read (mode BEFORE the sweep).
 */
import { spawnSync } from 'node:child_process';

import { parseDevFloorPids } from './plugin-chain.mjs';

/** True when a vite dev server of THIS checkout is alive. Only the
 *  checkout's own vite matches — a foreign project's dev server never
 *  carries the deepseek-insight path segment. ADR-0025 Wave 3 (2026-10-14):
 *  the probe rides devFloorPid's ps -eo discovery — pgrep -f went blind to
 *  the vite process on the live floor, so this boolean read false-negative
 *  and the bounce chain swept floors it could have host-bounced. */
export function isDevFloorAlive() {
	return devFloorPid() !== null;
}

/** The alive dev floor's vite pid (first match), or null. Same match rule
 *  as isDevFloorAlive — the pid feeds the D6 mode read (ps -E). */
export function devFloorPid() {

	// ADR-0025 Wave 3 gate finding (2026-10-14): pgrep -f went BLIND to the
	// vite process on the live floor (exit 1 while ps listed it), so the
	// chain misread the floor as absent and swept a bounceable in-process
	// floor. ps -eo pid,command sees what pgrep does not; the parse is the
	// pure parseDevFloorPids twin in plugin-chain.mjs.
	const probe = spawnSync('ps', ['-eo', 'pid=,command='], { stdio: 'pipe', timeout: 5000 });
	if ((probe.status ?? 1) !== 0) return null;
	const first = parseDevFloorPids(probe.stdout?.toString() || '')[0];
	return first ?? null;
}

/** The floor process's command line (ps -o command), or '' on any failure -
 *  feeds floorUiPort's --port arm (the launcher passes the vite port as an
 *  argument, not as env). */
export function floorCommand(pid) {
	if (!pid) return '';
	try {
		const ps = spawnSync('ps', ['-o', 'command', '-p', String(pid)], { stdio: 'pipe', timeout: 5000 });
		if (ps.status !== 0) return '';
		const lines = (ps.stdout?.toString() || '').split('\n').filter(Boolean);
		return lines.length > 1 ? lines.slice(1).join('\n') : '';
	} catch {
		return '';
	}
}

/** The floor's DSI_DEV_MODE via ps -E (macOS: own processes only). Returns
 *  '' when the read fails for any reason — resolveBounceMode then falls back
 *  to the boolean arms, the pre-D6 behavior, never a wrong restore. */
export function readFloorEnv(pid) {
	if (!pid) return '';
	try {
		const ps = spawnSync('ps', ['-E', '-p', String(pid)], { stdio: 'pipe', timeout: 5000 });
		return ps.status === 0 ? ps.stdout?.toString() || '' : '';
	} catch {
		return '';
	}
}
