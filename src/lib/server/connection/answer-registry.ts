/**
 * connection/answer-registry — the Answer Registry machine (POC-3 W1;
 * ADR-0019 move-whole, ADR-0096 lane A W3): the pending-answer and
 * settlement registries with their replay reap, and the respond arm that
 * sends a `$events/result` answer under the current generation and retries
 * once after a generation rebuild. It moved whole out of RpcRelay — state
 * and its one wire arm together; the relay's answer methods are now
 * one-line delegations here. All bytes via dsh-rpc helpers.
 */
import { REMOTE_EVENT_RESULT_ENDPOINT, DshRpcError } from '$lib/server/dsh-rpc';
import type { RespondReceipt } from '$lib/server/dsh-rpc';
import type { DshConnection } from '$lib/server/dsh-connection';

/**
 * POC-3 W1 — an answerable frame awaiting a human (registry value).
 *
 * Transient CONTROL state, never a ledger entry (BC-E): requested frames are
 * replayed by the host on mux open; audit events stay in the ledger. The
 * rpcId is the wire-stable correlation for the respond carrier.
 */
export interface PendingAnswerFrame {
	rpcId: string;
	sessionId: string;
	kind: 'approval' | 'question';
	/** approval/requested carries {approvalId, toolName, callId?, reason?}; question/requested carries {questions:[…]} (verbatim wire payloads). */
	body: Record<string, unknown>;
	/** Monotonic arrival time (ms) — ordering for the UI, not wire truth. */
	receivedAt: number;
	/**
	 * DSI mux generation whose $events delivery last (re)registered this
	 * entry. The host replays every still-pending waterfall into each new
	 * generation, so an entry no newer generation confirms is finished —
	 * reaped when the generation's ready frame lands (see
	 * reapUnconfirmedPending).
	 */
	deliveredGen: number;
}

/** A settlement outcome for one rpcId (approval or question). */
export interface AnswerSettlement {
	rpcId: string;
	sessionId: string;
	kind: 'approval' | 'question';
	/** approval: 'allowed-once'|'rejected'|'cancelled'|… · question: 'answered'|'cancelled'. */
	outcome: string;
	settledAt: number;
}

export class AnswerRegistry {
	private answerReapTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly answerReapGraceMs: number;
	private readonly staleGenerationRetryMs: number;
	constructor(
		private readonly conn: DshConnection,
		opts: { answerReapGraceMs: number; staleGenerationRetryMs: number }
	) {
		this.answerReapGraceMs = opts.answerReapGraceMs;
		this.staleGenerationRetryMs = opts.staleGenerationRetryMs;
	}
	/**
	 * POC-3 W1 — answerable frames arrive as ServerRequest pushes with a
	 * stable rpcId. Mux-open REPLAYS still-pending requested frames with the
	 * same rpcId (api-proxy.ts replay loop), so the registry must be
	 * idempotent by rpcId (BC-C): a replay overwrites, never duplicates.
	 */
	private pendingAnswers = new Map<string, PendingAnswerFrame>();
	/** Settlement ring: last outcome per rpcId, delivered-then-pruned. */
	private settledAnswers = new Map<string, AnswerSettlement>();

	/** approval/requested | question/requested → registry (idempotent by rpcId). */
	registerPending(frame: Record<string, unknown>, rpcId?: string): void {
		const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : '';
		if (!sessionId) {
			// Orphan frame (no session context) — log and ignore; never crash the poll path.
			this.conn.log('dsh-connection: answerable frame without sessionId — ignored', frame?.type);
			return;
		}
		if (typeof rpcId !== 'string' || rpcId.length === 0) {
			this.conn.log('dsh-connection: answerable frame without rpcId — ignored', frame?.type);
			return;
		}
		const kind = frame.type === 'approval/requested' ? 'approval' : 'question';
		// Idempotent: mux-open replay re-delivers the SAME rpcId — set (replace)
		// never duplicates; receivedAt refreshes on replay (host says: still pending).
		this.pendingAnswers.set(rpcId, {
			rpcId,
			sessionId,
			kind,
			body: frame as Record<string, unknown>,
			receivedAt: Date.now(),
			deliveredGen: this.conn.downlinks.generation
		});
		this.conn.log(`dsh-connection: pending ${kind} registered (${rpcId}) for ${sessionId}`);
	}

	/**
	 * Withdraw one pending answer (0.1.2 $events settle/cancel): remove the
	 * registry entry and record the outcome in the settlement ring. Unknown
	 * ids settle nothing (answered before we subscribed — honest no-op).
	 */
	withdrawPending(eventId: string, outcome?: string): void {
		const pending = this.pendingAnswers.get(eventId);
		if (pending === undefined) {
			this.conn.log(`dsh-connection: settlement with no matching pending (${eventId}) — ignored`);
			return;
		}
		this.pendingAnswers.delete(eventId);
		this.settledAnswers.set(eventId, {
			rpcId: eventId,
			sessionId: pending.sessionId,
			kind: pending.kind,
			outcome: outcome ?? 'cancelled',
			settledAt: Date.now()
		});
		this.conn.log(`dsh-connection: ${pending.kind} settled (${eventId}) outcome=${outcome ?? 'cancelled'}`);
	}

	/**
	 * Schedule the still-pending replay reap for this generation (ready
	 * frame just arrived). The host replays every still-pending waterfall
	 * into the new generation, but the ready frame can hit the wire before
	 * the replayed frames drain, so the check runs after a short grace —
	 * entries an older generation registered and the replay did NOT
	 * re-confirm finished while we were disconnected (answered, cancelled,
	 * or aborted); keeping them pending resurrects zombie answer cards the
	 * user can answer forever with no effect.
	 */
	armAnswerReap(): void {
		clearTimeout(this.answerReapTimer);
		this.answerReapTimer = setTimeout(() => this.reapUnconfirmedPending(), this.answerReapGraceMs);
	}

	/** Withdraw every pending answer not re-delivered by the current generation. */
	private reapUnconfirmedPending(): void {
		for (const [eventId, pending] of [...this.pendingAnswers]) {
			if (pending.deliveredGen >= this.conn.downlinks.generation) continue;
			this.conn.log(
				`dsh-connection: reap unconfirmed pending (${eventId}) from generation ${pending.deliveredGen} — not in generation ${this.conn.downlinks.generation} replay`
			);
			this.withdrawPending(eventId);
		}
	}

	/**
	 * After OUR answer was accepted the question is done — withdraw the
	 * registry entry with the outcome we sent instead of waiting for the
	 * host's settle broadcast, which races generation rebuilds and can be
	 * lost entirely (the answered card would resurrect on the next page
	 * load from a stale pendingAnswers).
	 */
	private forgetAnswered(rpcId: string, value: unknown): void {
		this.withdrawPending(rpcId, typeof value === 'string' ? value : 'answered');
	}

	/** approval/resolved | question/resolved → pending removed, settlement recorded. */
	registerSettlement(frame: Record<string, unknown>): void {
		const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : '';
		if (!sessionId) {
			this.conn.log('dsh-connection: settlement frame without sessionId — ignored', frame?.type);
			return;
		}
		// approval/resolved keys by approvalId; question/resolved by questionRpcId —
		// both resolve back to the pending entry's rpcId via the registry.
		const kind = frame.type === 'approval/resolved' ? 'approval' : 'question';
		const outcome = typeof frame.outcome === 'string' ? frame.outcome : 'unknown';
		let rpcId: string | undefined;
		if (kind === 'approval' && typeof frame.approvalId === 'string') {
			rpcId = [...this.pendingAnswers.values()].find(
				(p) => p.sessionId === sessionId && p.body.approvalId === frame.approvalId
			)?.rpcId;
		} else if (kind === 'question' && typeof frame.questionRpcId === 'string') {
			// question/resolved names the ORIGINAL request's rpcId (api-proxy claimQuestion).
			rpcId = frame.questionRpcId;
		}
		if (rpcId) {
			this.pendingAnswers.delete(rpcId);
			this.settledAnswers.set(rpcId, {
				rpcId,
				sessionId,
				kind,
				outcome,
				settledAt: Date.now()
			});
			this.conn.log(`dsh-connection: ${kind} settled (${rpcId}) outcome=${outcome}`);
		} else {
			// Settlement for an unknown/foreign request (e.g. answered before we
			// subscribed, or another UI raced) — nothing pending to withdraw.
			this.conn.log(`dsh-connection: settlement with no matching pending (${frame?.type}) — ignored`);
		}
	}

	/** Pending answers for a session (for the PollResponse extension). */
	pendingFor(sessionId: string): PendingAnswerFrame[] {
		return [...this.pendingAnswers.values()].filter((p) => p.sessionId === sessionId);
	}

	/** Recent settlements for a session (ring: delivered-then-pruned). */
	settlementsFor(sessionId: string): AnswerSettlement[] {
		return [...this.settledAnswers.values()].filter((s) => s.sessionId === sessionId);
	}

	/** Delivery hook: drop settlements the client has already seen (ring prune). */
	pruneSettlements(sessionId: string, seenRpcIds: string[]): void {
		for (const id of seenRpcIds) {
			const s = this.settledAnswers.get(id);
			if (s && s.sessionId === sessionId) this.settledAnswers.delete(id);
		}
	}

	/**
	 * POC-3 W1 — answer a pending approval/question via the dedicated
	 * client-response carrier (POST /api/respond). NOT a unary method: no
	 * DSH_METHODS entry, no rpcId minted here — the rpcId is the REQUEST's
	 * stable id (registry key), echoed in the envelope. Receipt is a union,
	 * not ok/error: {accepted:false, reason} is a SUCCESSFUL exchange (BC-B
	 * upstream maps it to 200 + settle-elsewhere). Transport failure still
	 * throws (route maps to 503 — card stays answerable, lock released).
	 */
	/**
	 * POC-3 W1 → 0.1.2: an answer is a `$events/result` unary RPC
	 * {clientId, eventId, outcome} returning to the SAME generation whose
	 * $events stream delivered the waterfall (rpcId = the eventId DSI
	 * registered the card under). The outcome's `value` is the waterfall
	 * listener's RETURN VALUE, and the host consumes it verbatim — a
	 * question's value must BE the AskUserQuestionAnswer `{answers:[…]}`
	 * (the live host crashes the tool on any other shape, losing the
	 * answer); an approval's value is the outcome string. The panel's
	 * legacy `{sessionId, answer:{answers}}` wrapper is unwrapped here so
	 * the wire carries the host's contract, not the panel's convenience.
	 */
	async respond(rpcId: string, payload: Record<string, unknown>): Promise<RespondReceipt> {
		if (this.conn.downlinks.eventClientId === null) {
			throw new Error('dsh-connection: no $events generation to answer through yet');
		}
		// Legacy payloads carried {sessionId, outcome|answers}; the panel
		// sends questions as {sessionId, answer:{answers}}. All three arms
		// normalize to what the host's answerer waterfall must resolve with.
		const { sessionId, ...rest } = payload;
		void sessionId;
		const value =
			rest.outcome !== undefined
				? rest.outcome
				: rest.answer !== undefined
					? rest.answer
					: rest.answers !== undefined
						? { answers: rest.answers }
						: rest;
		try {
			await this.sendEventResult(rpcId, value);
			this.forgetAnswered(rpcId, value);
		} catch (err) {
			// 0.1.2-alpha.2+ wire truth: a LOST RACE is an idempotent no-op —
			// the gateway answers ok:true and swallows a result for an event
			// that already settled (or a delivery that is no longer ours), so
			// this arm cannot fire on current hosts. It stays for hosts that
			// still refuse through the answer door; the "answered elsewhere"
			// verdict now arrives as the settlement broadcast, not a receipt.
			if (err instanceof DshRpcError && err.code === 'not-pending') {
				return { accepted: false, reason: 'not-pending' };
			}
			// The gateway rejects answers naming a generation that already
			// ended (the mux rebuilt since the question was delivered — the
			// first click after such a rebuild always failed this way).
			// Self-heal: rebuild NOW and retry once; the host replays
			// still-pending waterfalls into the new generation, so the same
			// eventId stays answerable there. (0.1.2-alpha.2 renamed the
			// gateway's assembly failures from `internal` to `gateway/internal`
			// — the message text is unchanged.)
			if (
				err instanceof DshRpcError
				&& err.code === 'gateway/internal'
				&& err.message.includes('no active event stream')
			) {
				const previous = this.conn.downlinks.eventClientId;
				if (previous !== null && (await this.refreshEventGeneration(previous))) {
					await this.sendEventResult(rpcId, value);
					this.forgetAnswered(rpcId, value);
					return { accepted: true };
				}
			}
			throw err;
		}
		return { accepted: true };
	}

	/** One $events/result answer under the CURRENT generation's clientId. */
	private sendEventResult(rpcId: string, value: unknown): Promise<void> {
		return this.conn.rpc(
			REMOTE_EVENT_RESULT_ENDPOINT,
			{
				clientId: this.conn.downlinks.eventClientId,
				eventId: rpcId,
				outcome: { kind: 'result', value }
			} as unknown as Record<string, unknown>
		).then(() => undefined);
	}

	/**
	 * Rebuild the mux generation immediately (bypassing the reconnect
	 * ladder) and wait until a NEW $events ready frame lands or the deadline
	 * expires. Returns true only when a fresh clientId was observed — the
	 * caller may retry an answer against it.
	 */
	private async refreshEventGeneration(previousClientId: string): Promise<boolean> {
		this.conn.log('dsh-connection: $events generation stale — rebuilding for the answer retry');
		this.conn.downlinks.cancelReconnect();
		this.conn.downlinks.teardownSockets();
		this.conn.downlinks.ensureDownlinks();
		const deadline = Date.now() + this.staleGenerationRetryMs;
		while (!this.conn.disposed && this.conn.downlinks.eventClientId === previousClientId && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		return this.conn.downlinks.eventClientId !== previousClientId && this.conn.downlinks.eventClientId !== null;
	}

	/** Teardown hook: transient registries never leak entries. */
	dispose(): void {
		clearTimeout(this.answerReapTimer);
		this.pendingAnswers.clear();
		this.settledAnswers.clear();
	}
}
