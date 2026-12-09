/**
 * connection/session-directory — the session directory machine (ADR-0019
 * move-whole, ADR-0096 lane A W2): the subagent parent-address hints folded
 * from session.list rows, the fork-child title heal, the normalized session
 * list, and the address form every page/follow call uses. It moved whole out
 * of RpcRelay; the relay's directory methods are now one-line delegations here.
 */
import { birthRegistryPath, loadBirthRegistry } from '$lib/server/birth-registry';
import type { BirthRecord } from '$lib/server/birth-registry';
import { DSH_ARGS, DSH_METHODS } from '$lib/server/dsh-rpc';
import type {
	DshConnection,
	DshHistoryPage,
	RawSessionRow,
} from '$lib/server/dsh-connection';
import { normalizeSessionRow } from './normalize';
import { insightConfigPath } from '$lib/server/insight-config.js';
import type { ListResult } from './normalize';

/**
 * Parent-address facts for one subagent-origin session, folded from its
 * session.list row: the host requires spawned sessions to be addressed with
 * the subagent form (parentSessionId, childSessionId, mode) and rejects the
 * plain session form with 'agent-busy'. 'mode' must equal the child
 * descriptor's lifecycle mode exactly.
 */
interface SubagentAddressHint {
	parentSessionId: string;
	mode: 'one-shot' | 'continuable';
}

export class SessionDirectory {
	constructor(private readonly conn: DshConnection) {}
	/**
	 * Parent-address hints for subagent-origin sessions (SubagentAddressHint),
	 * folded from session.list rows by rawListSessions.
	 */
	subagentHints = new Map<string, SubagentAddressHint>();
	/** Session-ids whose hint absence was already probed with a list pass
	 *  (one probe per session lifetime — ordinary sessions never re-probe). */
	hintProbed = new Set<string>();
	/**
	 * Fork-child display titles healed off the wire (2026-09-14, host gap
	 * DSI-side): the host's session.list serves NO projections column for a
	 * cold seeded (fork child) row — session-controller list.ts
	 * projectionsFor short-circuits isSeeded headers because the projection
	 * cache is keyed by the inherited cut a listed header does not carry.
	 * The real title (what the panel shows once the session attaches) lives
	 * in the child's ledger: a child that ran its own turns carries a NEW
	 * session/title event near the tail, so ONE bounded tail-page read per
	 * untitled fork row recovers it. The result caches for the process
	 * lifetime (a retitle lands through the normal rename/live paths, which
	 * serve the title directly). The parent row's title is the FALLBACK for
	 * children the tail page shows never retitled — the inherited title IS
	 * the parent's at fork time; stale only when the parent was renamed
	 * after the fork. Absent hints and absent parents leave the row
	 * honestly untitled.
	 */
	private forkTitleHints = new Map<string, string>();
	private forkTitleInFlight = new Set<string>();

	async listSessions(): Promise<ListResult> {
		const items = (await this.rawListSessions()).map(normalizeSessionRow);
		const titleById = new Map(items.map((s) => [s.sessionId, s.title] as const));
		for (const row of items) {
			if (row.title !== null) continue;
			if (row.parentSessionId === null || row.origin === 'subagent') continue;
			const hint = this.forkTitleHints.get(row.sessionId);
			if (hint !== undefined) {
				row.title = hint;
				continue;
			}
			if (!this.forkTitleInFlight.has(row.sessionId)) {
				this.forkTitleInFlight.add(row.sessionId);
				void this.healForkTitle(row.sessionId);
			}
			const parentTitle = titleById.get(row.parentSessionId);
			if (typeof parentTitle === 'string' && parentTitle.length > 0) row.title = parentTitle;
		}
		// The Birth Mark (ADR-0104 D1) — the ONE join: every row's birthDoor comes
		// from the registry and nothing else (never agentPreset). One read per
		// call; fail-soft — a registry read failure leaves every door null.
		const born = this.loadBirthDoors();
		for (const row of items) row.birthDoor = born.get(row.sessionId) ?? null;
		return { items };
	}

	private loadBirthDoors(): Map<string, BirthRecord['door']> {
		try {
			const records = loadBirthRegistry(birthRegistryPath(insightConfigPath()));
			return new Map(records.map((r) => [r.sessionId, r.door] as const));
		} catch (error) {
			console.warn(`session-directory: birth registry read failed (${String(error)})`);
			return new Map();
		}
	}

	/**
	 * The child's REAL title via its follow snapshot (2026-09-14): opening
	 * the session/follow stream makes the host read the child's FULL ledger
	 * and answer a snapshot whose projections block carries the folded
	 * title — exactly what the panel shows once the session attaches. This
	 * deliberately replaces an earlier session/page walk: paginate's window
	 * is min(throughSeq+1, beforeSeq) and throughSeq -1 names NO seq, so
	 * every page combination for a cold child whose cursor is unknown comes
	 * back empty — the page RPC simply cannot serve this read without a
	 * known through seq. Subscribing is heavier than one unary call but
	 * bounded (ring capacity per child) and idempotent with every other
	 * follow consumer. Fail-soft: any failure leaves the row on the parent
	 * fallback.
	 */
	private async healForkTitle(sessionId: string): Promise<void> {
		try {
			const block = await this.conn.downlinks.waitForProjections(sessionId);
			const title = block?.values?.['title'];
			if (typeof title === 'string' && title.length > 0) this.forkTitleHints.set(sessionId, title);
		} catch (error) {
			this.conn.log('dsh-connection: fork-title follow-baseline read failed for ' + sessionId, error);
		} finally {
			this.forkTitleInFlight.delete(sessionId);
		}
	}

	/**
	 * The workspace-RPC OWNER for a session (2026-09-10): the host keys
	 * workspaceFiles by the OWNING agent session and refuses sub-agent ids
	 * (session/not-found / agent-busy — a sub-agent session is not an RPC
	 * address). A sub-agent's workspace IS its root ancestor's, so walk the
	 * parentSessionId chain (session.list) to the root; a root session
	 * resolves to itself. Cycles guard themselves.
	 */
	async workspaceOwnerSessionId(sessionId: string): Promise<string> {
		const { items } = await this.listSessions();
		const parentOf = new Map(
			items.map((s) => [s.sessionId, (s as { parentSessionId?: string | null }).parentSessionId ?? null])
		);
		let cursor = sessionId;
		const seen = new Set<string>();
		while (!seen.has(cursor)) {
			seen.add(cursor);
			const parent = parentOf.get(cursor);
			if (!parent || parent === cursor) break;
			cursor = parent;
		}
		return cursor;
	}

	/** Raw session/list rows (0.1.2) — projections.asOfSeq drives page calls. */
	async rawListSessions(): Promise<RawSessionRow[]> {
		const raw = (await this.conn.rpc(DSH_METHODS.list, DSH_ARGS.list())) as { items?: RawSessionRow[] };
		const rows = Array.isArray(raw?.items) ? raw.items : [];
		for (const row of rows) this.foldSubagentHint(row);
		return rows;
	}

	/**
	 * Fold one list row's subagent identity into the hint cache. Only rows
	 * the host stamps `origin:'subagent'` with a readable parent and a
	 * descriptor lifecycle mode land here; a half-readable row keeps no hint
	 * so the host's own rejection (surfaced honestly downstream) names the
	 * truth instead of DSI guessing a mode.
	 */
	private foldSubagentHint(row: RawSessionRow): void {
		if (row.origin !== 'subagent') return;
		if (typeof row.parentSessionId !== 'string' || row.parentSessionId === '') return;
		const identity = row.projections?.values?.['subagent'];
		const mode =
			identity !== null && typeof identity === 'object'
				? (identity as { mode?: unknown }).mode
				: undefined;
		if (mode !== 'one-shot' && mode !== 'continuable') return;
		this.subagentHints.set(row.sessionId, { parentSessionId: row.parentSessionId, mode });
	}

	/**
	 * The session/page + session/follow address for one session id: the
	 * parent-addressed subagent form when a hint is folded, else the plain
	 * session form. Subagent child ids are bare UUIDs (the spawner mints
	 * `SessionId(randomUUID())`) — the id's SHAPE is never a discriminator;
	 * only the host row's origin is.
	 */
	addressFor(sessionId: string): Record<string, unknown> {
		const hint = this.subagentHints.get(sessionId);
		if (hint === undefined) return { kind: 'session', sessionId };
		return {
			kind: 'subagent',
			parentSessionId: hint.parentSessionId,
			childSessionId: sessionId,
			mode: hint.mode
		};
	}
}
