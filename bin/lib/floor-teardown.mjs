// floor-teardown.mjs — ADR-0082 (The Loud Floor) D1: no child exit dies
// silently. Every child exit prints one line — role (host or ui), pid, and
// exit code or signal — BEFORE the sibling is killed, so a co-tenant's kill
// of the vite child reads on the floor's own transcript instead of costing
// an afternoon of ps and lsof (evidence: dev/kb/rca/2026-11/2026-11-20 - RCA — The
// Floor That Died Quietly.md). Our own SIGINT/SIGTERM forward speaks too.
// Exit code stays 1 for any child exit or signal (existing semantics).
//
// D3 (ADR-0082, amended by the live gate 2026-12-23 FAIL-2, ADR-0141): the
// host is addressed BY OWNERSHIP — the spawned child's whole descendant chain.
// The sync script pipes `npx … web` (scripts/dsh-web-synced.sh:95, no exec), so
// the first-run shape is sh → npm exec → sh → node dsh web; signalling the sh
// pid alone left the node host alive on the port with ppid 1. The chain is
// walked from the ps table BEFORE any signal (a dead parent orphans its
// children and the walk can no longer find them), SIGTERMed by pid, waited on
// by PORT (the one fact that matters to the successor), escalated to SIGKILL,
// and a survivor is ONE loud line naming the pid. A port held by a process
// outside the chain is never killed — only named.
//
// Pure wiring with injectable edges (log, exitProcess, signal registration, the
// process table, terminate, the port probe) so the unit tests drive REAL stub
// child processes and assert the spoken line's ORDER against the sibling's death.
//
// ADR-0158 D7 (2027-01-02): Caddy is a THIRD child, the `tls` edge — it speaks and dies
// with the pair exactly like host and ui, and its own descendants are walked by ownership
// as the host's are (ADR-0082 D3). The module takes named edges, not a role list; a role is
// its edge's name.

import { parseProcs } from './floor-sweep.mjs';

/** @typedef {{ pid?: number | undefined, on?: (event: string, listener: (code: number | null, signal: NodeJS.Signals | null) => void) => unknown, kill?: (signal?: NodeJS.Signals) => unknown }} SpokenChild */

/**
 * The descendants of `pid` in a process table (children first, breadth-first,
 * no duplicates, never the root twice) — the chain a kill must reach.
 * @param {number} pid
 * @param {{ pid: number, ppid: number }[]} rows
 * @returns {number[]}
 */
export function descendantsOf(pid, rows) {
	const out = [];
	const seen = new Set([pid]);
	const queue = [pid];
	while (queue.length > 0) {
		const parent = queue.shift();
		for (const row of rows) {
			if (row.ppid === parent && !seen.has(row.pid)) {
				seen.add(row.pid);
				out.push(row.pid);
				queue.push(row.pid);
			}
		}
	}
	return out;
}

/**
 * The host chain as pids: the spawned child and every descendant it has now.
 * Empty when there is no host (in-process) or no table edge.
 * @param {SpokenChild | null | undefined} host
 * @param {(() => { pid: number, ppid: number }[]) | undefined} listProcs
 * @returns {number[]}
 */
export function hostChain(host, listProcs) {
	if (!host?.pid || typeof listProcs !== 'function') return [];
	let rows;
	try { rows = listProcs(); } catch { return [host.pid]; } // no ps: signal the child alone, as before
	return [host.pid, ...descendantsOf(host.pid, rows)];
}

/**
 * Signal every pid of the chain, wait for the host port to free, escalate to
 * SIGKILL for whatever is still alive, and report. Never touches a pid outside
 * `chain`. Returns what happened so the caller can speak it.
 * @param {{ chain: number[], hostPort: number, terminate: (pid: number, signal: NodeJS.Signals) => void, listProcs: () => { pid: number, ppid: number }[], listListeners?: (port: number) => number[], portFree: (port: number) => Promise<boolean>, sleep?: (ms: number) => Promise<void>, now?: () => number, budgetMs?: number }} edges
 * @returns {Promise<{ chain: number[], signalled: NodeJS.Signals[], leftover: number[], portFree: boolean, holder: number[] }>}
 */
export async function killHostChain({ chain, hostPort, terminate, listProcs, listListeners, portFree, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, budgetMs = 8000 }) {
	/** @param {number[]} pids @param {NodeJS.Signals} sig */
	const signal = (pids, sig) => {
		for (const pid of pids) {
			try { terminate(pid, sig); } catch { /* already gone — the wait decides */ }
		}
	};
	const stillAlive = () => {
		try { const live = new Set(listProcs().map((r) => r.pid)); return chain.filter((p) => live.has(p)); } catch { return []; }
	};
	/** @type {NodeJS.Signals[]} */ const signalled = [];
	// Settled = the port is free AND nothing of the chain is left; the budget ends the wait either way.
	/** @param {number} budget */
	const waitSettled = async (budget) => {
		const deadline = now() + budget;
		for (;;) {
			const free = await portFree(hostPort);
			const alive = stillAlive();
			if ((free && alive.length === 0) || now() >= deadline) return { free, alive };
			await sleep(100);
		}
	};
	if (chain.length > 0) {
		signal(chain, 'SIGTERM');
		signalled.push('SIGTERM');
	}
	let state = await waitSettled(budgetMs);
	if (state.alive.length > 0) {
			signal(state.alive, 'SIGKILL'); // the npx layer eats SIGTERM; the port is the contract
		signalled.push('SIGKILL');
		state = await waitSettled(budgetMs);
	}
	const holder = state.free ? [] : safeListeners(/** @type {((port: number) => number[]) | undefined} */ (listListeners), hostPort);
	return { chain, signalled, leftover: state.alive, portFree: state.free, holder };
}

/** @param {((port: number) => number[]) | undefined} listListeners @param {number} port */
const safeListeners = (listListeners, port) => {
	if (typeof listListeners !== 'function') return [];
	try { return listListeners(port); } catch { return []; }
};

/**
 * The teardown's chain edges: the real ps table, the real kill, the real port
 * probe. Supplied by the launcher (bin/dsi.mjs owns lsof/portInUse).
 * @typedef {{ listProcs: () => { pid: number, ppid: number }[], terminate: (pid: number, signal: NodeJS.Signals) => void, listListeners?: (port: number) => number[], portFree: (port: number) => Promise<boolean>, hostPort: number, sleep?: (ms: number) => Promise<void>, now?: () => number, budgetMs?: number }} ChainEdges */

/**
 * One loud summary of a chain kill (ADR-0082 D1 applied to D3): what was
 * signalled, whether the host port is free, and — never silent — a leftover.
 * @param {{ chain: number[], signalled: string[], leftover: number[], portFree: boolean, holder: number[] }} result
 * @param {number} hostPort
 * @returns {string[]}
 */
export function chainLines(result, hostPort) {
	const lines = [];
	if (result.chain.length > 0) {
		lines.push(`dsi dsh: host chain ${result.chain.join(' → ')} signalled ${result.signalled.join(' then ') || 'nothing'}`);
	}
	if (result.portFree && result.leftover.length === 0) {
		lines.push(`dsi dsh: host port ${hostPort} is free`);
		return lines;
	}
	if (result.leftover.length > 0) {
		lines.push(`dsi dsh: LEFTOVER — host chain pid ${result.leftover.join(', ')} still alive${result.portFree ? ' (not holding the port)' : ` and holding port ${hostPort}`} after ${result.signalled.join('+') || 'no signal'} — stop ${result.leftover.length === 1 ? 'it' : 'them'} yourself (dsi dsh --sync-kills), then re-run`);
	}
	if (!result.portFree) {
		if (result.holder.length > 0) {
			lines.push(`dsi dsh: host port ${hostPort} is still held by pid ${result.holder.join(', ')} — not in this floor's host chain, so not killed; stop its owner yourself`);
		} else {
			lines.push(`dsi dsh: host port ${hostPort} is still not free after the chain was signalled — no listener named; stop its holder yourself, then re-run`);
		}
	}
	return lines;
}

/**
 * @param {number | null} [code]
 * @param {NodeJS.Signals | null} [signal]
 * @returns {string}
 */
const describeCause = (code, signal) =>
	signal ? `signalled with ${signal}` : `exited with code ${code ?? 'null'}`;

/**
 * @param {{ host?: SpokenChild | null, ui?: SpokenChild | null, tls?: SpokenChild | null, signals?: NodeJS.Signals[], log?: (line: string) => void, exitProcess?: (code: number) => void, onSignal?: ((signal: NodeJS.Signals, forward?: (signal: NodeJS.Signals) => void) => void) | null, chain?: ChainEdges }} [edges] With `chain` (optional, ADR-0082 D3) the forward and a host death also kill the host's descendant chain and verify the host port before exiting. `tls` (ADR-0158 D7) is the third child, Caddy.
 * @returns {{ forward: (signal: NodeJS.Signals) => void }}
 */
export function wireFloorTeardown({
	host,
	ui,
	tls,
	// SIGHUP too (ADR-0158 D7, amended 2027-01-02): a closed terminal kills the launcher with SIGHUP —
	// the floor must still be torn down, or a child that outlives the hangup is orphaned (leftover caddy pid 32062).
	signals = ['SIGINT', 'SIGTERM', 'SIGHUP'],
	log = (line) => console.log(line),
	exitProcess = (code) => process.exit(code),
	onSignal,
	chain
} = {}) {
	const spoken = new Set();
	let chainPids = /** @type {number[]} */ ([]); // snapshotted BEFORE any signal — a dead parent orphans its children
	const hasChain = typeof chain?.listProcs === 'function';
	/** The tls child's descendants (ADR-0158 D7): empty without a tls child or a table edge. @returns {number[]} */
	const tlsChain = () => {
		if (!tls?.pid || !hasChain) return [];
		try { return [tls.pid, ...descendantsOf(tls.pid, chain.listProcs())]; } catch { return [tls.pid]; } // no ps: the child alone
	};
	const snapshotChain = () => {
		if (!hasChain) return;
		// caddy ITSELF and its descendants die with the pair: a caddy that eats the forwarded signal is
		// SIGKILLed by the chain's escalation (2027-01-02: the 13:06 floor's caddy outlived its launcher as pid 32062).
		chainPids = [...hostChain(host, chain.listProcs), ...tlsChain()];
	};
	/**
	 * @param {string} role
	 * @param {SpokenChild} child
	 * @param {number | null} code
	 * @param {NodeJS.Signals | null} signal
	 */
	const speakExit = (role, child, code, signal) => {
		if (!child || spoken.has(child)) return;
		spoken.add(child);
		log(`dsi dsh: ${role} child (pid ${child.pid}) ${describeCause(code, signal)}`);
	};

	/** Kill the snapshotted chain, verify the host port, speak, exit. */
	const finish = async () => {
		if (chain) {
			for (const line of chainLines(await killHostChain({ ...chain, chain: chainPids }), chain.hostPort)) log(line);
		}
		exitProcess(1);
	};

	/** @type {(SpokenChild | null | undefined)[]} */
	const others = [host, ui, tls].filter(Boolean);
	/**
	 * @param {string} role
	 * @param {SpokenChild} dying
	 * @returns {(code: number | null, signal: NodeJS.Signals | null) => void}
	 */
	const handle = (role, dying) => (code, signal) => {
		// SPEAK FIRST: the cause lands on stdout before the siblings die and
		// before this process exits (D1 — the line must survive the teardown).
		speakExit(role, dying, code, signal);
		// The host is still alive here when another child died: its chain is intact —
		// snapshot it before the sibling kill re-parents whatever outlives it.
		snapshotChain();
		for (const sibling of others) {
			if (sibling !== dying) { try { sibling?.kill?.('SIGTERM'); } catch { /* sibling already gone */ } }
		}
		if (role === 'tls') {
			// the tls child's own descendants are ours by ownership (ADR-0158 D7, the ADR-0082 D3 rule)
			for (const pid of tlsChain().slice(1)) { try { chain?.terminate?.(pid, 'SIGTERM'); } catch { /* already gone */ } }
		}
		if (role === 'host') {
			// The host died on its own: its children may already be re-parented, so
			// the chain we can still name is whatever was snapshotted — verify the
			// port regardless and name a holder loudly.
			void finish();
		} else {
			exitProcess(1);
		}
	};
	if (host?.on) host.on('exit', handle('host', host));
	if (ui?.on) ui.on('exit', handle('ui', ui));
	if (tls?.on) tls.on('exit', handle('tls', tls));

	/** @param {NodeJS.Signals} signal */
	const forward = (signal) => {
		snapshotChain();
		log(`dsi dsh: ${signal} received — tearing down floor (host pid ${host?.pid ?? 'none'}, ui pid ${ui?.pid ?? 'none'}${tls ? `, tls pid ${tls.pid}` : ''})`);
		try { host?.kill?.(signal); } catch { /* already gone */ }
		try { ui?.kill?.(signal); } catch { /* already gone */ }
		try { tls?.kill?.(signal); } catch { /* already gone */ }
		// Tests pass onSignal to receive the forward instead of touching the real
		// signal table; the chain kill still runs when chain edges are supplied.
		if (onSignal) onSignal(signal);
		if (!chain) return;
		void finish();
	};
	for (const signal of signals) {
		// Tests pass onSignal to receive the forward instead of touching the
		// test process's real signal table.
		if (onSignal) onSignal(signal, forward);
		else process.on(signal, () => forward(signal));
	}
	return { forward };
}
