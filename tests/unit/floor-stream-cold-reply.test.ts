/**
 * ADR-0088 D2 — Wave 1 task 1.2-T: the cold request/reply wire frame.
 * Pins: the reply's load shape equals the current fetchColdFromWire build
 * (entries, lastSeq, running, hasMore, pending/settled answers, permission,
 * imageLimits, knobEvents, deliverables + the three null session-row
 * fields); an unknown session answers load:null; a failing tail answers
 * load:null and the wire survives (a later request still resolves).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const holder = vi.hoisted(() => ({ conn: null as unknown }));

vi.mock('$lib/server/dsh-connection.js', () => ({
	getDshConnection: () => holder.conn
}));

import { answerColdRequest, openFloorSubscriptions } from '../../src/lib/services/floor/stream-hub.server.js';

function makeConn(overrides: Partial<Record<string, unknown>> = {}) {
	return {
		history: vi.fn(async () => ({
			// page.events is the LEDGER's HistoryEntry[] — { event, view? } wrappers
			// (historyToEvents unwraps .event) — the route serves the same shape.
			events: [
				{ event: { type: 'user/message', seq: 1, time: 1, data: { id: 'm1', content: [{ type: 'text', text: 'hi' }] } } },
				{ event: { type: 'assistant/message', seq: 2, time: 2, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'hello' }] } } } }
			],
			projections: { values: { permissions: { currentValue: 'default' } } }
		})),
		isRunning: () => true,
		liveAssistantStream: () => null,
		pendingFor: () => [{ rpcId: 'r1' }],
		settlementsFor: () => [{ rpcId: 'r0' }],
		projectionValue: (_id: string, key: string) => (key === 'sessionStats' ? { turns: 2 } : null),
		historyPage: vi.fn(async () => ({ events: [], hasMore: true })),
		...overrides
	};
}

/** Subscribe a cold-reply sink, run the request, collect until the reply
 *  frame lands, return it plus the teardown-held sink count. */
async function requestCold(requestId: string, sessionId: string) {
	const frames: Array<{ channel: string; data: unknown }> = [];
	let notify: (() => void) | null = null;
	const done = new Promise<void>((resolve) => {
		notify = resolve;
	});
	const off = openFloorSubscriptions([{ channel: 'cold-reply' }], (frame) => {
		frames.push(frame);
		if (frames.length >= 2) notify?.();
	});
	await answerColdRequest(requestId, sessionId);
	await done;
	off();
	const reply = frames[1].data as {
		requestId: string;
		sessionId: string;
		load: Record<string, unknown> | null;
		failure: { kind: string; code?: string; message: string } | null;
	};
	return { reply, frames };
}

beforeEach(() => {
	holder.conn = makeConn();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('floor cold-reply wire frame (ADR-0088 D2, 1.2-T)', () => {
	it('the reply carries the full fetchColdFromWire build, field for field', async () => {
		const { reply } = await requestCold('req-1', 'sess-1');
		expect(reply.requestId).toBe('req-1');
		expect(reply.sessionId).toBe('sess-1');
		const load = reply.load as Record<string, unknown>;
		expect(Object.keys(load).sort()).toEqual(
			[
				'agentPreset',
				'deliverables',
				'entries',
				'hasMore',
				'imageLimits',
				'knobEvents',
				'lastSeq',
				'permission',
				'pendingAnswers',
				'running',
				'settledAnswers',
				'title',
				'workspace'
			].sort()
		);
		// the dual fetch's session-row nulls
		expect(load.title).toBeNull();
		expect(load.workspace).toBeNull();
		expect(load.agentPreset).toBeNull();
		// the tail facts
		expect(load.lastSeq).toBe(2);
		expect(load.running).toBe(true);
		expect(load.hasMore).toBe(true); // the /history leg's probe
		expect((load.entries as unknown[]).length).toBe(2); // merged render list
		expect(load.pendingAnswers).toEqual([{ rpcId: 'r1' }]);
		expect(load.settledAnswers).toEqual([{ rpcId: 'r0' }]);
		expect(load.permission).toMatchObject({ current: 'default' }); // PermissionSelection ingest
		expect(reply.failure).toBeNull(); // exactly-one invariant: success carries no failure
		// the hasMore probe anchored just under the tail (lastSeq + 1)
		expect((holder.conn as { historyPage: ReturnType<typeof vi.fn> }).historyPage).toHaveBeenCalledWith('sess-1', 3);
	});

	it('an unknown session answers load:null (never a hung loader)', async () => {
		holder.conn = makeConn({ history: vi.fn(async () => { throw new Error('NO_SESSION'); }) });
		const { reply } = await requestCold('req-2', 'ghost');
		expect(reply.requestId).toBe('req-2');
		expect(reply.load).toBeNull();
		// ADR-0145 D3: the null now names itself — an unclassified throw
		// through the real tail build is an honest tail-failed.
		expect(reply.failure).toEqual({ kind: 'tail-failed', message: 'NO_SESSION' });
	});

	it('a failing tail answers null AND the wire survives — the next request resolves', async () => {
		const history = vi.fn()
			.mockImplementationOnce(async () => {
				throw new Error('relay hiccup');
			})
			.mockImplementation(async () => ({ events: [{ event: { type: 'user/message', seq: 1, time: 1, data: { id: 'm1', content: [{ type: 'text', text: 'q' }] } } }], projections: null }));
		holder.conn = makeConn({ history });
		const { reply: dead } = await requestCold('req-3', 'sess-1');
		expect(dead.load).toBeNull();
		expect(dead.failure?.kind).toBe('tail-failed');
		const { reply: alive } = await requestCold('req-4', 'sess-1');
		expect(alive.load).not.toBeNull();
		expect(alive.failure).toBeNull();
		expect((alive.load as { lastSeq: number }).lastSeq).toBe(1);
	});

	it('a transport throw answers wire-lost — the lying-card scenario (ADR-0145 D3, 1.2-T)', async () => {
		holder.conn = makeConn({
			history: vi.fn(async () => {
				throw new Error('dsh-connection: transport failure for session/history: HTTP 503');
			})
		});
		const { reply } = await requestCold('req-5', 'sess-1');
		expect(reply.load).toBeNull();
		expect(reply.failure).toEqual({
			kind: 'wire-lost',
			message: 'dsh-connection: transport failure for session/history: HTTP 503'
		});
	});
});
