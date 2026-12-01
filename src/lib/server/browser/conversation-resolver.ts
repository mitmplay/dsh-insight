/**
 * conversation-resolver — ADR-0087 D1, "The Glass Must Be Watchable".
 *
 * A wire actor speaks the glass wire with ITS harness session id (the
 * DSH_SESSION_ID of an agent/child session), but the floor's D5 liveness
 * check and D4 dedup key run on CONVERSATION session ids. This module
 * translates at birth: walk the parentSessionId chain (session.list rows,
 * the rpc-relay.ts:440-483 precedent) from the harness id and return the
 * first ancestor that is a live conversation session. A conversation id
 * given directly resolves to itself with no walk.
 *
 * Failure law (ADR-0087 D2): the resolver NEVER throws to its caller — a
 * listing failure or a miss resolves to null and the open's receipt
 * confesses visibility:"unverified". Cache entries die with the process.
 */

/** The one row shape the walk needs (subset of session.list rows). */
export interface SessionRowLike {
	sessionId: string;
	parentSessionId?: string | null;
	/** 'subagent' marks spawned sessions — never a conversation. */
	origin?: string | null;
}

/** Injected session-listing fetch (testability — spec task 1.1). */
export type SessionListing = () => Promise<readonly SessionRowLike[]>;

/** Bounded walk — a huge or cyclic lineage cannot spin the open (risk register). */
const MAX_DEPTH = 10;

/** Process-lifetime memo (never persisted). A null (unresolved) answer is
 *  cached only briefly: a BRAND-NEW session's first wire-open can race the
 *  relay's session.list (ADR-0088 DoD, 2026-12-01 — the glass was born
 *  ownerless and D5 kept its panel invisible forever). Positives stay
 *  cached for the process lifetime; negatives re-walk after the TTL. */
const NEGATIVE_TTL_MS = 10_000;
const cache = new Map<string, string>();
const negativeAt = new Map<string, number>();

function isConversationSession(row: SessionRowLike): boolean {
	return row.origin !== 'subagent';
}

/** Default listing: the live DSH connection's relay session.list. */
const defaultListing: SessionListing = async () => {
	const { getDshConnection } = await import('../dsh-connection.js');
	const { items } = await getDshConnection().relay.listSessions();
	return items;
};

export async function resolveConversationId(
	harnessSessionId: string,
	listSessions: SessionListing = defaultListing
): Promise<string | null> {
	if (cache.has(harnessSessionId)) return cache.get(harnessSessionId) ?? null;
	const negAt = negativeAt.get(harnessSessionId);
	if (negAt !== undefined && Date.now() - negAt < NEGATIVE_TTL_MS) return null;
	negativeAt.delete(harnessSessionId);
	let rows: readonly SessionRowLike[];
	try {
		rows = await listSessions();
	} catch {
		negativeAt.set(harnessSessionId, Date.now());
		return null;
	}
	const byId = new Map(rows.map((r) => [r.sessionId, r] as const));
	const seen = new Set<string>();
	let cursor = harnessSessionId;
	let resolved: string | null = null;
	for (let depth = 0; depth <= MAX_DEPTH; depth += 1) {
		if (seen.has(cursor)) break; // cycle guard
		seen.add(cursor);
		const row = byId.get(cursor);
		if (row && isConversationSession(row)) {
			resolved = cursor;
			break;
		}
		const parent = row?.parentSessionId;
		if (typeof parent !== 'string' || parent === '' || parent === cursor) break;
		cursor = parent;
	}
	if (resolved !== null) {
		cache.set(harnessSessionId, resolved);
	} else {
		// ADR-0088 DoD: a miss may be a brand-new session racing the listing —
		// cache the negative briefly, never for the process lifetime.
		negativeAt.set(harnessSessionId, Date.now());
	}
	return resolved;
}

/** The ADR-0087 D2 receipt for one resolution outcome. */
export function visibilityReceipt(conversationId: string | null): {
	panelAttached: boolean;
	visibility: 'live' | 'unverified';
} {
	const panelAttached = conversationId !== null;
	return { panelAttached, visibility: panelAttached ? 'live' : 'unverified' };
}

/** Test-only: clear the memo (file isolation). */
export function resetConversationResolverForTests(): void {
	cache.clear();
	negativeAt.clear();
}
/** ── ADR-0088 D4 — visibility is claimed from mirror frames ──────────
 *  The receipt's visibility may only report live when the attached mirror
 *  is delivering frames of the target page; a glass still on its start
 *  page reports mirroring:start-page; a glass with no mirror frame
 *  reports unattached; an unresolved owner keeps ADR-0087's unverified
 *  default. panelAttached keeps its ADR-0087 semantics byte-for-byte
 *  (the owner resolved to a live conversation). */
export type GlassVisibility = 'live' | 'mirroring:start-page' | 'unattached' | 'unverified';

/** The mirror-side witness the registry computes per call (its own relay
 *  is the only honest source — the resolver never guesses pixels). */
export interface MirrorWitness {
	/** The owner's conversation resolution (null = unknown → unverified). */
	conversationId: string | null;
	/** The relay delivered at least one mirror frame. */
	hasFrame: boolean;
	/** The active target's url, best-effort (null = unknown). */
	targetUrl: string | null;
	/** The target still shows the glass's own start page. */
	isStartPage: boolean;
	/** Mirror frames ARRIVED since the previous receipt computation. */
	framesAdvancing: boolean;
}

/** The ADR-0087 receipt shape, visibility widened by D4. */
export interface GlassReceipt {
	panelAttached: boolean;
	visibility: GlassVisibility;
}

/**
 * The D4 receipt for one mirror witness. Computed PER CALL by the
 * registry (a stale receipt is a lie about pixels); never throws.
 */
export function glassVisibilityReceipt(witness: MirrorWitness): GlassReceipt {
	if (witness.conversationId === null) {
		// ADR-0087 D2, unchanged: the owner never resolved — unknown, not lying
		return { panelAttached: false, visibility: 'unverified' };
	}
	if (!witness.hasFrame) {
		// attached to a live conversation but the mirror never painted
		return { panelAttached: true, visibility: 'unattached' };
	}
	if (witness.isStartPage) {
		// the glass was born but never (successfully) navigated — the
		// placeholder the operator watches is the mirror's own start page
		return { panelAttached: true, visibility: 'mirroring:start-page' };
	}
	if (witness.targetUrl !== null && witness.framesAdvancing) {
		// frames of the target page, still arriving — the operator IS seeing it
		return { panelAttached: true, visibility: 'live' };
	}
	// a frame exists but it is stale or its url is unknown — honest doubt
	return { panelAttached: true, visibility: 'unverified' };
}

