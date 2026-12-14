// vitest: node project (serverOnlyTestFiles) — server-only route seams.
/**
 * Bridge route tests (Task 1.3-T, ADR-0090 D2/D3) with a FakeApi in the
 * api-dsh-route-edges shape.
 *
 * POST session/:id/file — 401 without token (host never asked); 400 bad
 * name (slash, backslash, '..', empty) / bad data / bad json; 404 unknown
 * session; 409 null workspace; 503 when the host is unreachable; 200 writes
 * the decoded bytes under <workspace>/.telegram-inbox/<ts>/ (real fs, tmp
 * dir) with the workspace taken from the host row — never from the body.
 * GET session/:id/turn — 401; idle → immediate running:false; busy → held
 * open and running:true at the 25 s timeout; busy-then-idle → running:false.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DshRpcError as TDshRpcError } from '$lib/server/dsh-rpc';

const TOKEN = 'bridge-token';

/** The connection members these two routes touch. */
interface FakeApi {
	ensureDownlinks: () => void;
	subscribe: (id: string) => void;
	isRunning: (id: string) => boolean;
	listSessions: () => Promise<unknown>;
}

let fake: FakeApi;
let DshRpcError: typeof TDshRpcError;
let settingsPath: string;
let workspace: string;

function mkEvent(e: Record<string, unknown>): never {
	return { setHeaders: () => {}, ...e } as never;
}

function post(body: unknown, authorization?: string): Request {
	return new Request('http://dsi/api/dsh/session/s1/file', {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
}

const auth = { authorization: 'Bearer ' + TOKEN };

async function importRoutesFresh() {
	vi.resetModules();
	const conn = await import('$lib/server/dsh-connection');
	vi.spyOn(conn, 'getDshConnection').mockImplementation(() => fake as never);
	DshRpcError = (await import('$lib/server/dsh-rpc')).DshRpcError;
	const file = await import('../../src/routes/api/dsh/session/[sessionId]/file/+server');
	const turn = await import('../../src/routes/api/dsh/session/[sessionId]/turn/+server');
	return { file, turn };
}

beforeEach(() => {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-bridge-routes-'));
	settingsPath = join(dir, 'settings.yaml');
	workspace = join(dir, 'ws');
	mkdirSync(workspace, { recursive: true });
	writeFileSync(settingsPath, 'dsitoken: ' + TOKEN + '\n');
	process.env.DSI_CONFIG_PATH = settingsPath;
	fake = {
		ensureDownlinks: () => {},
		subscribe: () => {},
		isRunning: () => false,
		listSessions: async () => ({ items: [{ sessionId: 's1', workspace }] })
	};
});

afterEach(() => {
	vi.useRealTimers();
	delete process.env.DSI_CONFIG_PATH;
	vi.restoreAllMocks();
});

describe('POST session/:id/file', () => {
	it('401 without a token — and the host is never asked', async () => {
		const listSessions = vi.fn(fake.listSessions);
		fake.listSessions = listSessions;
		const { file } = await importRoutesFresh();
		const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }) } as never);
		expect(res.status).toBe(401);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unauthorized');
		expect(listSessions).not.toHaveBeenCalled();
	});

	it('400 on invalid JSON', async () => {
		const { file } = await importRoutesFresh();
		const res = await file.POST({ params: { sessionId: 's1' }, request: post('{nope', 'Bearer ' + TOKEN) } as never);
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad-json');
	});

	it('400 bad-name for separators, traversal and empty names', async () => {
		const { file } = await importRoutesFresh();
		for (const name of ['a/b', 'a\\b', '..', '.', '', 'a\0b']) {
			const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name, mediaType: 'text/plain', data: 'aGk=' }, auth.authorization) } as never);
			expect(res.status, JSON.stringify(name)).toBe(400);
			expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad-name');
		}
	});

	it('400 bad-data / bad-media-type', async () => {
		const { file } = await importRoutesFresh();
		for (const data of ['', 'not base64!', 'aGk=z']) {
			const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data }, auth.authorization) } as never);
			expect(res.status, data).toBe(400);
			expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad-data');
		}
		const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', data: 'aGk=' }, auth.authorization) } as never);
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad-media-type');
	});

	it('404 session-not-found when the session list lacks the id', async () => {
		fake.listSessions = async () => ({ items: [{ sessionId: 'other', workspace }] });
		const { file } = await importRoutesFresh();
		const res = await file.POST({ params: { sessionId: 'ghost' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }, auth.authorization) } as never);
		expect(res.status).toBe(404);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('session-not-found');
	});

	it('409 no-workspace when the row has no workspace', async () => {
		fake.listSessions = async () => ({ items: [{ sessionId: 's1', workspace: null }] });
		const { file } = await importRoutesFresh();
		const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }, auth.authorization) } as never);
		expect(res.status).toBe(409);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('no-workspace');
	});

	it('422 workspace-not-local when the host session workspace does not exist on the DSI host (writes nothing)', async () => {
		const remoteWorkspace = '/nonexistent-vm-home/work';
		fake.listSessions = async () => ({ items: [{ sessionId: 's1', workspace: remoteWorkspace }] });
		const { file } = await importRoutesFresh();
		const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'report.pdf', mediaType: 'application/pdf', data: 'aGk=' }, auth.authorization) } as never);
		expect(res.status).toBe(422);
		const body = (await res.json()) as { ok: boolean; error: { code: string; message: string } };
		expect(body.ok).toBe(false);
		expect(body.error.code).toBe('workspace-not-local');
		expect(body.error.message).toContain('images still work over RPC');
		expect(existsSync(remoteWorkspace)).toBe(false);
	});

	it('422 workspace-not-local when the workspace is not writable (EACCES)', async () => {
		if (process.getuid?.() === 0) return;
		chmodSync(workspace, 0o555);
		try {
			const { file } = await importRoutesFresh();
			const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }, auth.authorization) } as never);
			expect(res.status).toBe(422);
			const body = (await res.json()) as { ok: boolean; error: { code: string } };
			expect(body.ok).toBe(false);
			expect(body.error.code).toBe('workspace-not-local');
			expect(existsSync(join(workspace, '.telegram-inbox'))).toBe(false);
		} finally {
			chmodSync(workspace, 0o755);
		}
	});

	it('503 host-unreachable when listSessions throws a transport error', async () => {
		fake.listSessions = async () => { throw new Error('ECONNREFUSED'); };
		const { file } = await importRoutesFresh();
		const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }, auth.authorization) } as never);
		expect(res.status).toBe(503);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('host-unreachable');
	});

	it('502 with the host code on a DshRpcError', async () => {
		fake.listSessions = async () => { throw new DshRpcError('host/down', 'nope'); };
		const { file } = await importRoutesFresh();
		const res = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }, auth.authorization) } as never);
		expect(res.status).toBe(502);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('host/down');
	});

	it('200 lands the decoded bytes under <workspace>/.telegram-inbox/<ts>/<name> — workspace from the host row, never the body', async () => {
		const { file } = await importRoutesFresh();
		const body = {
			name: 'notes.txt',
			mediaType: 'text/plain',
			data: Buffer.from('hello from telegram').toString('base64'),
			// An attempted smuggle: the body's workspace must be ignored.
			workspace: '/tmp/evil'
		};
		const res = await file.POST({ params: { sessionId: 's1' }, request: post(body, auth.authorization) } as never);
		expect(res.status).toBe(200);
		const out = (await res.json()) as { ok: boolean; path: string };
		expect(out.ok).toBe(true);
		const inboxRoot = join(workspace, '.telegram-inbox');
		expect(out.path.startsWith(inboxRoot + '/')).toBe(true);
		expect(out.path.endsWith('/notes.txt')).toBe(true);
		expect(readFileSync(out.path, 'utf-8')).toBe('hello from telegram');
		const stamp = readdirSync(inboxRoot);
		expect(stamp).toHaveLength(1);
		expect(stamp[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/);
	});
});

describe('GET session/:id/turn', () => {
	it('401 without a token — isRunning never consulted', async () => {
		fake.isRunning = vi.fn(() => false);
		const { turn } = await importRoutesFresh();
		const res = await turn.GET(mkEvent({ params: { sessionId: 's1' }, request: new Request('http://dsi/api/dsh/session/s1/turn') }));
		expect(res.status).toBe(401);
		expect(fake.isRunning).not.toHaveBeenCalled();
	});

	it('401 when settings only carry legacy telegram.token (ADR-0116 D1 clean cut)', async () => {
		writeFileSync(settingsPath, 'telegram:\n  token: ' + TOKEN + '\n');
		const { file, turn } = await importRoutesFresh();
		const r1 = await turn.GET(mkEvent({ params: { sessionId: 's1' }, request: new Request('http://dsi/api/dsh/session/s1/turn', { headers: auth }) }));
		expect(r1.status).toBe(401);
		const r2 = await file.POST({ params: { sessionId: 's1' }, request: post({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }, auth.authorization) } as never);
		expect(r2.status).toBe(401);
	});

	it('idle → {ok:true, running:false} immediately (one flag read, no timer)', async () => {
		const isRunning = vi.fn(() => false);
		fake.isRunning = isRunning;
		vi.useFakeTimers();
		const { turn } = await importRoutesFresh();
		const res = await turn.GET(mkEvent({ params: { sessionId: 's1' }, request: new Request('http://dsi/api/dsh/session/s1/turn', { headers: auth }) }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, running: false });
		expect(isRunning).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('busy → held open, re-polled every 250 ms, running:true at the 25 s timeout', async () => {
		const isRunning = vi.fn(() => true);
		fake.isRunning = isRunning;
		vi.useFakeTimers();
		const { turn } = await importRoutesFresh();
		const pending = turn.GET(mkEvent({ params: { sessionId: 's1' }, request: new Request('http://dsi/api/dsh/session/s1/turn', { headers: auth }) }));
		let settled = false;
		void Promise.resolve(pending).then(() => {
			settled = true;
		});
		await vi.advanceTimersByTimeAsync(24_000);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1_500);
		const res = await pending;
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, running: true });
		// 1 immediate read + ~100 polls at 250 ms inside the 25 s window (pins both constants).
		expect(isRunning.mock.calls.length).toBeGreaterThanOrEqual(100);
		expect(isRunning.mock.calls.length).toBeLessThanOrEqual(102);
	});

	it('busy then idle after two polls → running:false without waiting out the timeout', async () => {
		let polls = 0;
		fake.isRunning = () => ++polls <= 2;
		vi.useFakeTimers();
		const { turn } = await importRoutesFresh();
		const pending = turn.GET(mkEvent({ params: { sessionId: 's1' }, request: new Request('http://dsi/api/dsh/session/s1/turn', { headers: auth }) }));
		await vi.advanceTimersByTimeAsync(600);
		const res = await pending;
		expect(await res.json()).toEqual({ ok: true, running: false });
		expect(polls).toBe(3);
	});
});
