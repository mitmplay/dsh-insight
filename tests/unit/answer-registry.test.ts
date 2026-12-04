/**
 * AnswerRegistry — the pending-answer/settlement machine as a plain module
 * (POC-3 W1; ADR-0096 lane A W3). Constructed directly with the branches-b
 * stub shape: no RpcRelay, no downlinks beyond what the registry reads.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnswerRegistry } from '$lib/server/connection/answer-registry';
import { DshRpcError } from '$lib/server/dsh-rpc';
import type { DshConnection } from '$lib/server/dsh-connection';

function makeRegistry(opts: { eventClientId?: string | null; reapGraceMs?: number } = {}) {
	const logs: unknown[][] = [];
	const rpcCalls: Array<[string, unknown]> = [];
	const conn = {
		log: (...a: unknown[]) => logs.push(a),
		rpc: vi.fn(async (method: string, payload: unknown): Promise<unknown> => {
			rpcCalls.push([method, payload]);
			return {};
		}),
		disposed: false,
		downlinks: {
			generation: 2,
			eventClientId: opts.eventClientId === undefined ? ('gen-1' as string | null) : opts.eventClientId,
			cancelReconnect: vi.fn(),
			teardownSockets: vi.fn(),
			ensureDownlinks: vi.fn()
		}
	} as unknown as DshConnection;
	const registry = new AnswerRegistry(conn, {
		answerReapGraceMs: opts.reapGraceMs ?? 1_000,
		staleGenerationRetryMs: 60
	});
	return { registry, logs, rpcCalls, conn };
}

const approval = (sessionId: string, approvalId: string) => ({
	type: 'approval/requested', sessionId, approvalId, toolName: 'bash'
});

afterEach(() => vi.useRealTimers());

describe('AnswerRegistry — registering', () => {
	it('a replay of the same rpcId replaces, never duplicates, and refreshes receivedAt', () => {
		const { registry } = makeRegistry();
		registry.registerPending(approval('s1', 'a-1'), 'r-1');
		const first = registry.pendingFor('s1')[0].receivedAt;
		registry.registerPending(approval('s1', 'a-1'), 'r-1');
		const pending = registry.pendingFor('s1');
		expect(pending).toHaveLength(1);
		expect(pending[0].rpcId).toBe('r-1');
		expect(pending[0].kind).toBe('approval');
		expect(pending[0].deliveredGen).toBe(2);
		expect(pending[0].receivedAt).toBeGreaterThanOrEqual(first);
	});

	it('a question frame registers as kind question', () => {
		const { registry } = makeRegistry();
		registry.registerPending({ type: 'question/requested', sessionId: 's1', questions: [] }, 'q-1');
		expect(registry.pendingFor('s1')[0].kind).toBe('question');
	});

	it('orphan frames — no sessionId, or no rpcId — are logged and ignored', () => {
		const { registry, logs } = makeRegistry();
		registry.registerPending({ type: 'approval/requested', approvalId: 'a' }, 'r-1');
		registry.registerPending(approval('s1', 'a'), '');
		registry.registerPending(approval('s1', 'a'));
		expect(registry.pendingFor('s1')).toEqual([]);
		expect(logs.map((l) => l[0])).toEqual([
			'dsh-connection: answerable frame without sessionId — ignored',
			'dsh-connection: answerable frame without rpcId — ignored',
			'dsh-connection: answerable frame without rpcId — ignored'
		]);
	});
});

describe('AnswerRegistry — settling', () => {
	it('withdrawPending removes the entry and records the outcome; unknown ids settle nothing', () => {
		const { registry, logs } = makeRegistry();
		registry.registerPending(approval('s1', 'a-1'), 'r-1');
		registry.withdrawPending('nope');
		registry.withdrawPending('r-1');
		expect(registry.pendingFor('s1')).toEqual([]);
		expect(registry.settlementsFor('s1')).toEqual([
			expect.objectContaining({ rpcId: 'r-1', sessionId: 's1', kind: 'approval', outcome: 'cancelled' })
		]);
		expect(logs.some((l) => l[0] === 'dsh-connection: settlement with no matching pending (nope) — ignored')).toBe(true);
	});

	it('registerSettlement resolves approvals by approvalId and questions by questionRpcId', () => {
		const { registry } = makeRegistry();
		registry.registerPending(approval('s1', 'a-1'), 'r-1');
		registry.registerPending({ type: 'question/requested', sessionId: 's1' }, 'q-1');
		registry.registerSettlement({ type: 'approval/resolved', sessionId: 's1', approvalId: 'a-1', outcome: 'allowed-once' });
		registry.registerSettlement({ type: 'question/resolved', sessionId: 's1', questionRpcId: 'q-1', outcome: 'answered' });
		expect(registry.pendingFor('s1')).toEqual([]);
		expect(registry.settlementsFor('s1').map((s) => [s.rpcId, s.outcome]).sort()).toEqual([
			['q-1', 'answered'],
			['r-1', 'allowed-once']
		]);
	});

	it('a settlement with no readable id, or without sessionId, is ignored', () => {
		const { registry } = makeRegistry();
		registry.registerSettlement({ type: 'approval/resolved', approvalId: 'a' });
		registry.registerSettlement({ type: 'approval/resolved', sessionId: 's1' });
		expect(registry.settlementsFor('s1')).toEqual([]);
	});

	it('pruneSettlements drops only the named ids of that session', () => {
		const { registry } = makeRegistry();
		registry.registerPending(approval('s1', 'a'), 'r-1');
		registry.registerPending(approval('s2', 'b'), 'r-2');
		registry.withdrawPending('r-1');
		registry.withdrawPending('r-2');
		registry.pruneSettlements('s1', ['r-1', 'r-2']);
		expect(registry.settlementsFor('s1')).toEqual([]);
		expect(registry.settlementsFor('s2')).toHaveLength(1);
	});
});

describe('AnswerRegistry — the replay reap', () => {
	it('armAnswerReap withdraws, after the grace, only entries an older generation delivered', () => {
		vi.useFakeTimers();
		const { registry, conn } = makeRegistry({ reapGraceMs: 50 });
		registry.registerPending(approval('old', 'a'), 'r-old');
		(conn.downlinks as unknown as { generation: number }).generation = 3;
		registry.registerPending(approval('new', 'b'), 'r-new');
		registry.armAnswerReap();
		expect(registry.pendingFor('old')).toHaveLength(1);
		vi.advanceTimersByTime(50);
		expect(registry.pendingFor('old')).toEqual([]);
		expect(registry.settlementsFor('old')[0]?.outcome).toBe('cancelled');
		expect(registry.pendingFor('new')).toHaveLength(1);
	});
});

describe('AnswerRegistry — respond, the wire arm', () => {
	it('throws honestly when no $events generation exists', async () => {
		const { registry } = makeRegistry({ eventClientId: null });
		await expect(registry.respond('r-1', { outcome: 'allowed-once' })).rejects.toThrow(/no \$events generation/);
	});

	it.each([
		['outcome arm', { sessionId: 's1', outcome: 'allowed-once' }, 'allowed-once'],
		['answer arm', { sessionId: 's1', answer: { answers: [1] } }, { answers: [1] }],
		['answers arm', { sessionId: 's1', answers: [2] }, { answers: [2] }],
		['fallback arm', { foo: 'bar' }, { foo: 'bar' }]
	])('%s sends the normalized value under the current clientId and withdraws the pending', async (_n, payload, value) => {
		const { registry, rpcCalls } = makeRegistry();
		registry.registerPending(approval('s1', 'a'), 'r-1');
		const receipt = await registry.respond('r-1', payload);
		expect(receipt).toEqual({ accepted: true });
		expect(rpcCalls[0][0]).toBe('$events/result');
		expect(rpcCalls[0][1]).toEqual({ clientId: 'gen-1', eventId: 'r-1', outcome: { kind: 'result', value } });
		expect(registry.pendingFor('s1')).toEqual([]);
		// forgetAnswered: a string value is the outcome; any other value settles as 'answered'.
		expect(registry.settlementsFor('s1')[0]?.outcome).toBe(typeof value === 'string' ? value : 'answered');
	});

	it('not-pending is an idempotent no-op receipt, not a throw', async () => {
		const { registry } = makeRegistry();
		const c = makeRegistry();
		vi.mocked(c.conn.rpc).mockRejectedValueOnce(new DshRpcError('not-pending', 'gone'));
		await expect(c.registry.respond('r-1', { outcome: 'x' })).resolves.toEqual({ accepted: false, reason: 'not-pending' });
		void registry;
	});

	it('gateway/internal with a dead stream rebuilds the generation once and retries', async () => {
		const { registry, conn, rpcCalls } = makeRegistry();
		const rpc = vi.mocked(conn.rpc);
		rpc.mockImplementationOnce(async () => {
			throw new DshRpcError('gateway/internal', 'no active event stream');
		});
		// The REBUILD is what mints the new clientId — the retry's rpc call only happens after it.
		vi.mocked(conn.downlinks.ensureDownlinks).mockImplementationOnce(() => {
			(conn.downlinks as unknown as { eventClientId: string | null }).eventClientId = 'gen-2';
		});
		await expect(registry.respond('r-1', { outcome: 'ok' })).resolves.toEqual({ accepted: true });
		expect(conn.downlinks.cancelReconnect).toHaveBeenCalledTimes(1);
		expect(conn.downlinks.teardownSockets).toHaveBeenCalledTimes(1);
		expect(conn.downlinks.ensureDownlinks).toHaveBeenCalledTimes(1);
		expect(rpc).toHaveBeenCalledTimes(2); // the throwing first call bypasses the recorder
	});

	it('a stalled rebuild rethrows after the deadline; a non-DshRpcError failure rethrows untouched', async () => {
		const a = makeRegistry();
		vi.mocked(a.conn.rpc).mockRejectedValueOnce(new DshRpcError('gateway/internal', 'no active event stream'));
		await expect(a.registry.respond('r-1', { outcome: 'ok' })).rejects.toThrow(/no active event stream/);
		const b = makeRegistry();
		vi.mocked(b.conn.rpc).mockRejectedValueOnce(new TypeError('wire cut'));
		await expect(b.registry.respond('r-1', { outcome: 'ok' })).rejects.toThrow('wire cut');
	});
});

describe('AnswerRegistry — teardown', () => {
	it('dispose clears pending and settled registries and the reap timer', () => {
		vi.useFakeTimers();
		const { registry } = makeRegistry();
		registry.registerPending(approval('s1', 'a'), 'r-1');
		registry.withdrawPending('r-1');
		registry.armAnswerReap();
		expect(vi.getTimerCount()).toBe(1);
		registry.dispose();
		expect(vi.getTimerCount()).toBe(0);
		expect(registry.pendingFor('s1')).toEqual([]);
		expect(registry.settlementsFor('s1')).toEqual([]);
	});
});
