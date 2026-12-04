/**
 * connection/rpc-relay — the RPC relay FACADE (ADR-0022 W4; ADR-0019
 * move-whole, ADR-0096 lane A): RpcRelay keeps the public surface every
 * importer, sibling and suite calls, and delegates — one line each — to the
 * machines that moved whole (JobRosterMirror, SessionDirectory,
 * AnswerRegistry) and to the stateless unary forwards (rpc-forwards.ts).
 * What stays here is shell wiring: the catalog-invalidation listener set,
 * the lazy job-follow relay, resyncFromLedger (it writes conn.sessions
 * buffers), and dispose.
 */
import { JobFollowRelay, type FollowSink } from '$lib/server/jobs/follow-relay';
import { JobRosterMirror, type JobRosterListener } from './job-roster-mirror';
import { AnswerRegistry, type PendingAnswerFrame, type AnswerSettlement } from './answer-registry';
import { SessionDirectory } from './session-directory';
import * as forwards from './rpc-forwards';
import type { DshAttachmentValue, DshCommandReceipt, DshCommandRow, DshPromptContent, DshSkillList, DshWorkspaceDirectoryListing, DshWorkspaceFileBytes, DshWorkspaceFileText, RespondReceipt } from '$lib/server/dsh-rpc';
import type { DshConnection, DshHistoryPage, DshWorkspaceCreateResult, DshSessionEvent, RawSessionRow, RenameResult } from '$lib/server/dsh-connection';
import type { DsiDirectoryListing, DsiJobKillResult, DsiJobView, DsiModelDirectory, DsiModelSelection, DsiScheduledTask } from '$lib/types';
import type { DshPreset, ListResult } from './normalize';
export type { JobRosterListener } from './job-roster-mirror';
export type { PendingAnswerFrame, AnswerSettlement } from './answer-registry';
export { normalizeScheduledEntry } from './rpc-forwards';

/**
 * Catalog-invalidation listener (Slash Menu W1, task 1.3): the connection
 * fires these from the two $events emit arms + the socket-reset path —
 * 'all' when any session's vocabulary moved (commands/change, mux reset),
 * one sessionId when a preset switch retargeted it (agent-preset/selected).
 */
export type CatalogInvalidationListener = (scope: string | 'all') => void;

export class RpcRelay {
	/** The Answer Registry machine (POC-3 W1) — assigned in the constructor. */
	private readonly answers: AnswerRegistry;
	constructor(
		private readonly conn: DshConnection,
		private readonly ringCapacity: () => number,
		opts: { answerReapGraceMs: number; staleGenerationRetryMs: number }
	) {
		this.answers = new AnswerRegistry(conn, opts);
		this.jobRoster = new JobRosterMirror(conn);
		this.directory = new SessionDirectory(conn);
	}
	private catalogInvalidated: Set<CatalogInvalidationListener> = new Set();
	/** The Job Roster Mirror machine (ADR 2026-10-17) — moved whole, W1. */
	private readonly jobRoster: JobRosterMirror;
	/** The mirror's own listener Set (pinned by path by jobs-roster-stream-route). */
	private get jobRosterListeners(): Set<JobRosterListener> {
		return this.jobRoster.jobRosterListeners;
	}
	/** Grace before an unpolled session's stream closes (tests shrink it). */
	get jobRosterGraceMs(): number {
		return this.jobRoster.jobRosterGraceMs;
	}
	set jobRosterGraceMs(value: number) {
		this.jobRoster.jobRosterGraceMs = value;
	}
	/** The session directory machine (ADR-0019 W2) — assigned in the constructor. */
	private readonly directory: SessionDirectory;
	/** Parent-address hints for subagent-origin sessions — the directory's own Map. */
	get subagentHints(): Map<string, { parentSessionId: string; mode: 'one-shot' | 'continuable' }> {
		return this.directory.subagentHints;
	}
	/** Session-ids whose hint absence was already probed — the directory's own Set. */
	get hintProbed(): Set<string> {
		return this.directory.hintProbed;
	}

	/** Subscribe to catalog invalidations ($events arms + socket reset). */
	onCatalogInvalidated(listener: CatalogInvalidationListener): () => void {
		this.catalogInvalidated.add(listener);
		return () => this.catalogInvalidated.delete(listener);
		}

	fireCatalogInvalidated(scope: string | 'all'): void {
		for (const listener of this.catalogInvalidated) listener(scope);
	}

	/** approval/requested | question/requested → registry (idempotent by rpcId). */
	registerPending(frame: Record<string, unknown>, rpcId?: string): void {
		this.answers.registerPending(frame, rpcId);
	}

	/** Withdraw one pending answer; unknown ids settle nothing. */
	withdrawPending(eventId: string, outcome?: string): void {
		this.answers.withdrawPending(eventId, outcome);
	}

	/** Schedule the still-pending replay reap for this generation. */
	armAnswerReap(): void {
		this.answers.armAnswerReap();
	}

	/** approval/resolved | question/resolved → pending removed, settlement recorded. */
	registerSettlement(frame: Record<string, unknown>): void {
		this.answers.registerSettlement(frame);
	}

	/** Pending answers for a session (for the PollResponse extension). */
	pendingFor(sessionId: string): PendingAnswerFrame[] {
		return this.answers.pendingFor(sessionId);
	}

	/** Recent settlements for a session (ring: delivered-then-pruned). */
	settlementsFor(sessionId: string): AnswerSettlement[] {
		return this.answers.settlementsFor(sessionId);
	}

	/** Delivery hook: drop settlements the client has already seen (ring prune). */
	pruneSettlements(sessionId: string, seenRpcIds: string[]): void {
		this.answers.pruneSettlements(sessionId, seenRpcIds);
	}

	async listSessions(): Promise<ListResult> {
		return this.directory.listSessions();
	}

	async workspaceOwnerSessionId(sessionId: string): Promise<string> {
		return this.directory.workspaceOwnerSessionId(sessionId);
	}

	/** Raw session/list rows (0.1.2) — projections.asOfSeq drives page calls. */
	async rawListSessions(): Promise<RawSessionRow[]> {
		return this.directory.rawListSessions();
	}

	addressFor(sessionId: string): Record<string, unknown> {
		return this.directory.addressFor(sessionId);
	}

	/** Adapt a 0.1.2 SessionPage {records,hasMore} to the DshHistoryPage shape (pinned by path by dsh-connection-gaps). */
	private pageAsHistory(raw: unknown): DshHistoryPage {
		return forwards.pageAsHistory(raw);
	}

	async history(sessionId: string): Promise<DshHistoryPage> {
		return forwards.history(this.conn, this.directory, sessionId);
	}

	async createWorkspace(path: string): Promise<DshWorkspaceCreateResult> {
		return forwards.createWorkspace(this.conn, path);
	}

	async renameWorkspace(workspaceId: string, title: string): Promise<DshWorkspaceCreateResult> {
		return forwards.renameWorkspace(this.conn, workspaceId, title);
	}

	async deleteWorkspace(workspaceId: string): Promise<{ workspaceId: string }> {
		return forwards.deleteWorkspace(this.conn, workspaceId);
	}

	async readWorkspaceFile(sessionId: string, path: string, range?: { offset?: number; limit?: number }): Promise<DshWorkspaceFileText> {
		return forwards.readWorkspaceFile(this.conn, sessionId, path, range);
	}

	async readWorkspaceFileBytes(sessionId: string, path: string, range?: { offset?: number; length?: number }): Promise<DshWorkspaceFileBytes> {
		return forwards.readWorkspaceFileBytes(this.conn, sessionId, path, range);
	}

	async listWorkspaceDirectory(sessionId: string, path: string): Promise<DshWorkspaceDirectoryListing> {
		return forwards.listWorkspaceDirectory(this.conn, sessionId, path);
	}

	async listDirectory(path?: string): Promise<DsiDirectoryListing> {
		return forwards.listDirectory(this.conn, path);
	}

	async readAttachment(sessionId: string, ref: Record<string, unknown>): Promise<DshAttachmentValue> {
		return forwards.readAttachment(this.conn, sessionId, ref);
	}

	async pickDirectory(signal?: AbortSignal): Promise<{ path: string | null }> {
		return forwards.pickDirectory(this.conn, signal);
	}

	async historyPage(sessionId: string, beforeSeq: number): Promise<DshHistoryPage> {
		return forwards.historyPage(this.conn, this.directory, sessionId, beforeSeq);
	}

	async createSession(cwd?: string, agentPreset?: string, workspaceId?: string): Promise<{ sessionId: string; agentPreset?: string }> {
		return forwards.createSession(this.conn, cwd, agentPreset, workspaceId);
	}

	async forkSession(sessionId: string, atSeq?: number): Promise<{ sessionId: string }> {
		return forwards.forkSession(this.conn, sessionId, atSeq);
	}

	async listPresets(): Promise<{ presets: DshPreset[] }> {
		return forwards.listPresets(this.conn);
	}

	async prompt(sessionId: string, payload: string | readonly DshPromptContent[], mode: 'queue' | 'steer' = 'queue'): Promise<{ accepted: boolean }> {
		return forwards.prompt(this.conn, sessionId, payload, mode);
	}

	async executeCommand(sessionId: string, line: string): Promise<DshCommandReceipt | null> {
		return forwards.executeCommand(this.conn, sessionId, line);
	}

	async listCommands(sessionId: string): Promise<DshCommandRow[]> {
		return forwards.listCommands(this.conn, sessionId);
	}

	async listSkills(sessionId: string): Promise<DshSkillList> {
		return forwards.listSkills(this.conn, sessionId);
	}

	async cancel(sessionId: string): Promise<{ accepted: boolean }> {
		return forwards.cancel(this.conn, sessionId);
	}

	// ── Scheduler Shelf (ADR-0058 D1/D4, W2 task 2.1) ───────────────────

	async listScheduledTasks(): Promise<DsiScheduledTask[]> {
		return forwards.listScheduledTasks(this.conn);
	}

	async viewScheduledTask(id: string): Promise<DsiScheduledTask | null> {
		return forwards.viewScheduledTask(this.conn, id);
	}

	// ── Jobs (ADR-0026 D2/D3, Job Badge Wave 1) ──────────────────────────

	/**
	 * Subscribe to per-session job roster pushes (mux frame fan-out). Returns
	 * the unsubscribe — the roster store's unwatch MUST call it, or the
	 * listener outlives its row (ADR give-up: streams are refcounted).
	 */
	onJobRoster(listener: JobRosterListener): () => void {
		return this.jobRoster.onJobRoster(listener);
	}
 
	dispatchJobRoster(sessionId: string, jobs: readonly DsiJobView[]): void {
		this.jobRoster.dispatchJobRoster(sessionId, jobs);
	}

	// ── Jobs — the Follow Relay (ADR-0035 D4) ────────────────────────────

	/** Lazy singleton: one relay over the downlink job/follow transport. */
	private jobFollowRelay: JobFollowRelay | null = null;

	private ensureJobFollowRelay(): JobFollowRelay {
		if (this.jobFollowRelay === null) {
			const downlinks = this.conn.downlinks;
			this.jobFollowRelay = new JobFollowRelay({
				open: (owner, jobId) => downlinks.openJobFollowStream(owner, jobId),
				close: (owner, jobId) => downlinks.closeJobFollowStream(owner, jobId)
			});
		}
		return this.jobFollowRelay;
	}

	/** Subscribe one browser sink to a job's follow stream (SSE route). */
	subscribeJobFollow(owner: string, jobId: string, sink: FollowSink): () => void {
		return this.ensureJobFollowRelay().subscribe(owner, jobId, sink);
	}

	/** The owners with at least one live follow (mux generation reopen). */
	jobFollowOwners(): string[] {
		return this.jobFollowRelay === null ? [] : this.jobFollowRelay.owners();
	}

	/** The job ids one owner follows live (mux generation reopen). */
	jobFollowJobsOf(owner: string): string[] {
		return this.jobFollowRelay === null ? [] : this.jobFollowRelay.jobsOf(owner);
	}

	/** Mux demux path: one jobfollow item to the relay's sinks. */
	onJobFollowItem(owner: string, jobId: string, value: unknown): void {
		this.jobFollowRelay?.onFrame(owner, jobId, value);
	}

	/** Mux demux path: one jobfollow stream error to the relay's sinks. */
	onJobFollowStreamError(owner: string, jobId: string, code?: string, message?: string): void {
		this.jobFollowRelay?.onError(owner, jobId, code, message);
	}

	// ── Jobs — the Roster Mirror (ADR 2026-10-17 D1–D3) ──────────────────

	/** Wire the open/close transports (called once by DshConnection). */
	wireJobRosterTransport(transport: {
		open: (sessionId: string) => void;
		close: (sessionId: string) => void;
	}): void {
		this.jobRoster.wireJobRosterTransport(transport);
	}
 
	touchJobRoster(sessionId: string): void {
		this.jobRoster.touchJobRoster(sessionId);
	}
 
	reapJobRosters(now = Date.now()): void {
		this.jobRoster.reapJobRosters(now);
	}
 
	onJobRosterItem(sessionId: string, value: unknown): void {
		this.jobRoster.onJobRosterItem(sessionId, value);
	}
 
	onJobRosterStreamError(sessionId: string, code: string | undefined, message: string | undefined): void {
		this.jobRoster.onJobRosterStreamError(sessionId, code, message);
	}
 
	jobRosterSnapshot(sessionId: string): { jobs: DsiJobView[]; pending: boolean } {
		return this.jobRoster.jobRosterSnapshot(sessionId);
	}

	async jobKill(sessionId: string, jobId: string): Promise<DsiJobKillResult> {
		return forwards.jobKill(this.conn, sessionId, jobId);
	}

	async renameSession(sessionId: string, title: string): Promise<RenameResult> {
		return forwards.renameSession(this.conn, sessionId, title);
	}

	async listModels(sessionId: string): Promise<DsiModelDirectory> {
		return forwards.listModels(this.conn, this.directory, sessionId);
	}

	async selectModel(sessionId: string, provider: string, model: string, reasoningEffort?: string): Promise<DsiModelSelection | null> {
		return forwards.selectModel(this.conn, sessionId, provider, model, reasoningEffort);
	}

	/** Answer a pending approval/question via `$events/result` (the registry's own wire arm). */
	async respond(rpcId: string, payload: Record<string, unknown>): Promise<RespondReceipt> {
		return this.answers.respond(rpcId, payload);
	}

	async fetchHostPath(path: string, signal?: AbortSignal): Promise<Response> {
		return forwards.fetchHostPath(this.conn, path, signal);
	}

	/**
	 * Resync: replace the ring buffer with the ledger's tail page (BC-4).
	 * Returns the fresh entries so callers can hand them to the store.
	 */
	async resyncFromLedger(sessionId: string): Promise<DshSessionEvent[]> {
		const page = await this.history(sessionId);
		const events = (page.events ?? []).map((h) => h.event);
		const buf = this.conn.sessions.bufferFor(sessionId);
		buf.entries = [...events].slice(-this.ringCapacity());
		buf.lastSeq = events.length > 0 ? events[events.length - 1].seq : -1;
		// After a ledger replace the buffer is contiguous from its first entry
		// again (the ledger page is the truth; no hole below the tail).
		buf.coverageFloor = buf.entries[0]?.seq ?? buf.lastSeq;
		return buf.entries;
	}

	/** Teardown hook: transient registries never leak entries. */
	dispose(): void {
		this.answers.dispose();
		this.catalogInvalidated.clear();
	}
}