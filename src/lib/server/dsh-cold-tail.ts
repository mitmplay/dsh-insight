/**
 * dsh-cold-tail — the ledger-tail builder EXTRACTED from
 * /api/dsh/session/[id]/events?full=1 (ADR-0088 D2: the floor stream's
 * cold-reply frame must resolve the session tail through the SAME code
 * path the HTTP compat route serves — extract, never duplicate).
 *
 * Consumers: the events route (HTTP compat surface, unchanged wire) and
 * the floor stream hub's cold-reply channel (the wire frame).
 */
import { getDshConnection } from './dsh-connection.js';
import { eventsToEntries, historyToEvents } from '$lib/services/conversation/dsh-events.js';
import { filterKnobEvents, permissionFromProjection } from '$lib/services/conversation/permission-state.js';
import { imageLimitsFromProjection } from '$lib/services/conversation/image-limits.js';
import { todosFromProjection } from '$lib/services/conversation/todo-projection.js';
import { planFromProjection } from '$lib/services/conversation/plan-projection.js';
import { goalFromProjection } from '$lib/services/conversation/goal-projection.js';
import { ledgerStatsFromProjections } from '$lib/services/conversation/ledger-stats.js';
import { deliverablesFromEvents } from '$lib/services/conversation/deliverables.js';

/** The full=1 ledger-tail payload, field-for-field as the route served it. */
export interface DshColdTail {
	entries: ReturnType<typeof eventsToEntries>;
	lastSeq: number;
	running: boolean;
	liveStream: ReturnType<ReturnType<typeof getDshConnection>['liveAssistantStream']>;
	pendingAnswers: ReturnType<ReturnType<typeof getDshConnection>['pendingFor']>;
	settledAnswers: ReturnType<ReturnType<typeof getDshConnection>['settlementsFor']>;
	// Wire contract is `| null` (never undefined): the client's poll merger
	// (store.svelte.ts seedPermission) reads undefined as "field absent" and
	// null as "known: no permission" — the ?? null below is intentional.
	permission: NonNullable<ReturnType<typeof permissionFromProjection>> | null;
	imageLimits: ReturnType<typeof imageLimitsFromProjection>;
	todos: ReturnType<typeof todosFromProjection>;
	plan: ReturnType<typeof planFromProjection>;
	goal: ReturnType<typeof goalFromProjection>;
	ledgerStats: ReturnType<typeof ledgerStatsFromProjections>;
	knobEvents: ReturnType<typeof filterKnobEvents>;
	deliverables: ReturnType<typeof deliverablesFromEvents>;
}

/**
 * Build the LEDGER tail (BC-4 truth) for a session — the exact body the
 * events route's full=1 branch returned. Callers own the ack-prune (the
 * route prunes ?acked= BEFORE calling this, preserving the read order)
 * and the catch (a failed tail throws — the route maps it, the floor
 * hub answers null).
 */
export async function buildColdTail(sessionId: string): Promise<DshColdTail> {
	const conn = getDshConnection();
	const page = await conn.history(sessionId);
	const ledgerEvents = historyToEvents(page.events);
	// Ledger tail → MERGED render list (chunk fragments fold into one
	// bubble id): same rules as the cold load — a raw per-event map would
	// emit duplicate keyed entries and crash the page's each.
	const entries = eventsToEntries(ledgerEvents);
	const lastSeq = ledgerEvents.at(-1)?.seq ?? -1;
	return {
		entries,
		lastSeq,
		running: conn.isRunning(sessionId),
		liveStream: conn.liveAssistantStream(sessionId),
		pendingAnswers: conn.pendingFor(sessionId),
		settledAnswers: conn.settlementsFor(sessionId),
		permission: permissionFromProjection(page.projections?.values?.['permissions']) ?? null,
		// W4 (task 4.2): the tail's admission numbers ride the same resync
		// payload — runtime-added panels pre-flight with the host's limits.
		imageLimits: imageLimitsFromProjection(page.projections?.values?.['imageLimits']),
		todos: todosFromProjection(page.projections?.values?.['todos']),
		plan: planFromProjection(page.projections?.values?.['plan']),
		goal: goalFromProjection(page.projections?.values?.['goal']),
		// Whole-log ledger stats (statsBar 'full-ledger').
		ledgerStats: ledgerStatsFromProjections(
			conn.projectionValue(sessionId, 'sessionStats'),
			conn.projectionValue(sessionId, 'tokenUsage')
		),
		knobEvents: filterKnobEvents(ledgerEvents),
		// ADR-0027f D1: the full presented-file inventory rides the resync
		// beside todos — derived from RAW events because the entries lane
		// drops the (silent) type server-side.
		deliverables: deliverablesFromEvents(ledgerEvents)
	};
}

/**
 * The hasMore probe (the /history?beforeSeq=N leg of the cold load,
 * server-side): an older page anchor just under the tail — the page's
 * own hasMore flag is the answer (the route served exactly this flag).
 * A failed probe is NOT fatal: no older page proven means hasMore false
 * (the client's history fetch failure semantics, preserved).
 */
export async function probeColdHasMore(sessionId: string, beforeSeq: number): Promise<boolean> {
	try {
		const page = await getDshConnection().historyPage(sessionId, beforeSeq);
		return page.hasMore === true;
	} catch {
		return false;
	}
}