/**
 * rpc-forwards — the stateless unary forwards as plain functions
 * (ADR-0096 lane A W4). Each test asserts the exact method + arg shape the
 * forward puts on the wire, with omitted-undefined fields staying omitted.
 */
import { describe, expect, it, vi } from 'vitest';
import * as forwards from '$lib/server/connection/rpc-forwards';
import type { DshConnection } from '$lib/server/dsh-connection';
import type { SessionDirectory } from '$lib/server/connection/session-directory';

function makeConn(answer: unknown = {}) {
	const calls: Array<[string, unknown]> = [];
	const conn = {
		rpc: vi.fn(async (method: string, payload: unknown) => {
			calls.push([method, payload]);
			return typeof answer === 'function' ? answer(method, payload) : answer;
		}),
		log: vi.fn(),
		rpcIdFactory: () => 'req-1',
		auth: { ensureCookie: vi.fn(async () => 'minted'), invalidate: vi.fn() },
		fetchFn: vi.fn(),
		baseUrl: 'http://host.test'
	} as unknown as DshConnection;
	return { conn, calls };
}

const last = (calls: Array<[string, unknown]>) => calls[calls.length - 1];

describe('rpc-forwards — argument shaping', () => {
	it('createSession: workspaceId beats cwd; cwd alone; neither sends an empty location; agentPreset optional', async () => {
		const { conn, calls } = makeConn({ sessionId: 's' });
		await forwards.createSession(conn, '/tmp', 'p', 'ws-1');
		await forwards.createSession(conn, '/tmp');
		await forwards.createSession(conn);
		await forwards.createSession(conn, undefined, undefined, undefined);
		// DSH_ARGS.create wraps the location in { request } — omitted-undefined fields stay omitted.
		expect(calls.map(([, p]) => (p as { request: unknown }).request)).toEqual([
			{ workspaceId: 'ws-1', agentPreset: 'p' },
			{ cwd: '/tmp' },
			{},
			{}
		]);
	});

	it('forkSession omits atSeq entirely when undefined', async () => {
		const { conn, calls } = makeConn({ sessionId: 'child' });
		await forwards.forkSession(conn, 'parent');
		await forwards.forkSession(conn, 'parent', 42);
		expect(calls.map(([, p]) => (p as { request: unknown }).request)).toEqual([{ sessionId: 'parent' }, { sessionId: 'parent', atSeq: 42 }]);
	});

	it('selectModel omits reasoningEffort when undefined and normalizes a garbage selection to null', async () => {
		const { conn, calls } = makeConn({ selected: 'garbage' });
		await expect(forwards.selectModel(conn, 's', 'prov', 'm')).resolves.toBeNull();
		await forwards.selectModel(conn, 's', 'prov', 'm', 'high');
		expect(calls.map(([, p]) => (p as { request: unknown }).request)).toEqual([
			{ sessionId: 's', provider: 'prov', model: 'm' },
			{ sessionId: 's', provider: 'prov', model: 'm', reasoningEffort: 'high' }
		]);
	});

	it('prompt wraps a string payload as one text part and passes a content array verbatim', async () => {
		const { conn, calls } = makeConn({ accepted: true });
		await forwards.prompt(conn, 's', 'hello');
		const content = [{ type: 'text', text: 'hi' }] as const;
		await forwards.prompt(conn, 's', content, 'steer');
		const a = last(calls)[1] as { request: { mode: string; content: unknown; clientTimeZone: string } };
		expect(a.request.mode).toBe('steer');
		expect(a.request.content).toBe(content);
		expect((calls[0][1] as { request: { content: unknown[]; mode: string } }).request.content).toEqual([{ type: 'text', text: 'hello' }]);
		expect((calls[0][1] as { request: { mode: string } }).request.mode).toBe('queue');
		expect(typeof a.request.clientTimeZone).toBe('string');
	});
});

describe('rpc-forwards — conservative normalize', () => {
	it('listDirectory drops garbage rows, coerces hidden, and empties non-array collections', async () => {
		const { conn } = makeConn({
			path: '/w', home: '/h', crumbs: 'nope', truncated: true,
			entries: [{ name: 'a', path: '/w/a', hidden: true }, { name: 1 }, null, { name: 'b', path: '/w/b' }]
		});
		await expect(forwards.listDirectory(conn, '/w')).resolves.toEqual({
			path: '/w', home: '/h', crumbs: [], truncated: true,
			entries: [{ name: 'a', path: '/w/a', hidden: true }, { name: 'b', path: '/w/b', hidden: false }]
		});
	});

	it('listScheduledTasks skips junk rows and empties a non-array page', async () => {
		const ok = { id: 't1', status: 'active', title: 'T' };
		const { conn } = makeConn({ items: [ok, { id: '', status: 'active' }, 'junk'] });
		await expect(forwards.listScheduledTasks(conn)).resolves.toEqual([expect.objectContaining({ id: 't1', title: 'T' })]);
		const b = makeConn({ items: 'nope' });
		await expect(forwards.listScheduledTasks(b.conn)).resolves.toEqual([]);
	});

	it('viewScheduledTask: the not-found body code and a non-object both normalize to null', async () => {
		const a = makeConn({ id: 'x', code: 'schedule_not_found' });
		await expect(forwards.viewScheduledTask(a.conn, 'x')).resolves.toBeNull();
		const b = makeConn('nope');
		await expect(forwards.viewScheduledTask(b.conn, 'x')).resolves.toBeNull();
	});

	it('pickDirectory reads a bare non-empty string, anything else is a cancel', async () => {
		const a = makeConn('/picked/abs');
		await expect(forwards.pickDirectory(a.conn)).resolves.toEqual({ path: '/picked/abs' });
		const b = makeConn({ path: '/ignored' });
		await expect(forwards.pickDirectory(b.conn)).resolves.toEqual({ path: null });
	});
});

describe('rpc-forwards — the directory-reading page forwards', () => {
	it('history addresses through the directory and pages through the follow buffer cursor', async () => {
		const { conn, calls } = makeConn({ records: [], hasMore: false });
		(conn as unknown as { sessions: { bufferFor: (s: string) => { lastSeq: number } } }).sessions = { bufferFor: () => ({ lastSeq: 77 }) };
		const addressFor = vi.fn(() => ({ kind: 'session', sessionId: 's' }));
		await forwards.history(conn, { addressFor } as unknown as SessionDirectory, 's');
		expect(addressFor).toHaveBeenCalledWith('s');
		// dsh 0.4.0-alpha.1 deleted `session/page`; the page forward dials
		// `session/events` (DSH_METHODS.page, dsh-rpc.ts) with the same envelope.
		expect(last(calls)[0]).toBe('session/events');
		expect(last(calls)[1]).toMatchObject({ request: { address: { kind: 'session', sessionId: 's' }, throughSeq: 77 } });
	});

	it('historyPage sends beforeSeq and passes a projections block through', async () => {
		const projections = { permissions: { mode: 'default' } };
		const { conn, calls } = makeConn({ records: [], hasMore: true, projections });
		(conn as unknown as { sessions: { bufferFor: (s: string) => { lastSeq: number } } }).sessions = { bufferFor: () => ({ lastSeq: 5 }) };
		const page = await forwards.historyPage(conn, { addressFor: () => ({ kind: 'session', sessionId: 's' }) } as unknown as SessionDirectory, 's', 12);
		expect(page).toEqual({ events: [], hasMore: true, projections });
		expect(last(calls)[1]).toMatchObject({ request: { throughSeq: 5, beforeSeq: 12 } });
	});
});
