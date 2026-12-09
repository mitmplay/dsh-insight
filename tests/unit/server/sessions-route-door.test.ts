// @vitest-environment node
/**
 * POST /api/dsh/sessions — the `door` field (ADR-0104 D1). The page's own
 * create (no door) writes nothing; each door writes one record; any other
 * door is a 400 `bad-door` before any host call; a failing append still
 * returns the created session.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let fake: { createSession: (cwd?: string, agentPreset?: string) => Promise<unknown> };
let home: string;
let registry: string;

async function importRouteFresh() {
	vi.resetModules();
	const conn = await import('$lib/server/dsh-connection');
	vi.spyOn(conn, 'getDshConnection').mockImplementation(() => fake as never);
	return (await import('../../../src/routes/api/dsh/sessions/+server')).POST;
}

function post(body: unknown): Promise<Response> {
	return importRouteFresh().then((handler) =>
		handler({ request: new Request('http://dsi/sessions', { method: 'POST', body: JSON.stringify(body) }) } as never)
	) as Promise<Response>;
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'birth-route-'));
	registry = join(home, 'session-births.json');
	process.env.DSI_CONFIG_PATH = join(home, 'settings.yaml');
	fake = { createSession: vi.fn(async () => ({ sessionId: 's-born' })) };
});

afterEach(() => {
	vi.restoreAllMocks();
	delete process.env.DSI_CONFIG_PATH;
});

describe('POST /api/dsh/sessions — door', () => {
	it('no door → the registry file is not written and the body is {ok, sessionId, agentPreset}', async () => {
		const res = await post({ cwd: '/w/proj' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, sessionId: 's-born', agentPreset: null });
		expect(existsSync(registry)).toBe(false);
	});

	it("door 'telegram' → one record with that door", async () => {
		const res = await post({ cwd: '/w/proj', door: 'telegram' });
		expect(res.status).toBe(200);
		const records = JSON.parse(readFileSync(registry, 'utf-8')) as { sessionId: string; door: string }[];
		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ sessionId: 's-born', door: 'telegram' });
	});

	it("door 'whatsapp' → one record with that door", async () => {
		const res = await post({ cwd: '/w/proj', door: 'whatsapp' });
		expect(res.status).toBe(200);
		const records = JSON.parse(readFileSync(registry, 'utf-8')) as { door: string }[];
		expect(records.map((r) => r.door)).toEqual(['whatsapp']);
	});

	it.each(['side', 'subagent', 'bot', 1, null, ''])("door %j → 400 bad-door, createSession not called", async (door) => {
		const res = await post({ cwd: '/w/proj', door });
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad-door');
		expect(fake.createSession).not.toHaveBeenCalled();
		expect(existsSync(registry)).toBe(false);
	});

	it('a failing append still returns 200 with the sessionId', async () => {
		// A directory where the file belongs: load and rename both fail.
		mkdirSync(registry);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const res = await post({ cwd: '/w/proj', door: 'telegram' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, sessionId: 's-born', agentPreset: null });
		expect(warn).toHaveBeenCalled();
	});
});
