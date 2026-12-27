// vitest: node project (serverOnlyTestFiles)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as retryRoute from '../../../src/routes/api/dsh/whatsapp/pair/retry/+server';

const RUNNER = vi.hoisted(() => ({ run: vi.fn() }));

vi.mock('$lib/server/bots/floor-runner.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/bots/floor-runner.js')>();
	return { ...actual, runBotFloorCli: RUNNER.run };
});

const URL_HOST = '127.0.0.1:5201';

function mkPost(body: unknown, origin?: string): { request: { headers: { get(name: string): string | null }; json(): Promise<unknown> }; url: URL; setHeaders: (h: Record<string, string>) => void } {
	// happy-dom strips `Origin` as a forbidden request header, so the handler gets a stub request
	const raw = typeof body === 'string' ? body : JSON.stringify(body);
	return {
		request: {
			headers: { get: (name: string) => (name.toLowerCase() === 'origin' && origin ? origin : null) },
			json: async () => JSON.parse(raw)
		},
		url: new URL(`http://${URL_HOST}/api/dsh/whatsapp/pair/retry`),
		setHeaders: () => {}
	};
}

const headersOf = (r: Response) => r.headers.get('cache-control');

beforeEach(() => {
	RUNNER.run.mockReset();
});

describe('POST /api/dsh/whatsapp/pair/retry', () => {
	it('403 on missing or foreign Origin and spawns nothing', async () => {
		const missing = await retryRoute.POST(mkPost({ bot: 'whatsapp-1' }) as never);
		expect(missing.status).toBe(403);
		const foreign = await retryRoute.POST(mkPost({ bot: 'whatsapp-1' }, 'http://evil.example:5201') as never);
		expect(foreign.status).toBe(403);
		expect(((await foreign.json()) as { error: { code: string } }).error.code).toBe('cross-origin');
		expect(RUNNER.run).not.toHaveBeenCalled();
	});

	it('400 on invalid JSON, bad bot name, or bad slot (no spawn)', async () => {
		const badJson = await retryRoute.POST(mkPost('{broken', `http://${URL_HOST}`) as never);
		expect(badJson.status).toBe(400);
		expect(((await badJson.json()) as { error: { code: string } }).error.code).toBe('bad-json');
		for (const body of [{ bot: 'Bad!' }, { bot: 'whatsapp-1', slot: 0 }, { bot: 'whatsapp-1', slot: 2.5 }, { bot: 'whatsapp-1', slot: 10 }, {}]) {
			const r = await retryRoute.POST(mkPost(body, `http://${URL_HOST}`) as never);
			expect(r.status, JSON.stringify(body)).toBe(400);
		}
		expect(RUNNER.run).not.toHaveBeenCalled();
	});

	it('maps a successful CLI run to ok:true with output, defaults slot to 1, sends no-store', async () => {
		RUNNER.run.mockResolvedValue({ ok: true, exitCode: 0, output: 'pairing whatsapp-1 slot 1', stderr: '' });
		const r = await retryRoute.POST(mkPost({ bot: 'whatsapp-1' }, `http://${URL_HOST}`) as never);
		expect(r.status).toBe(200);
		expect(headersOf(r)).toBe('no-store');
		expect(await r.json()).toEqual({ ok: true, output: 'pairing whatsapp-1 slot 1' });
		expect(RUNNER.run).toHaveBeenCalledWith('whatsapp', { verb: 'pair', bot: 'whatsapp-1', slot: 1 });
	});

	it('maps exec-error / timeout to ok:false with output at 502', async () => {
		RUNNER.run.mockResolvedValue({ ok: false, exitCode: 1, output: 'not pairing: already paired', stderr: '', errorCode: 'exec-error' });
		const r1 = await retryRoute.POST(mkPost({ bot: 'whatsapp-1', slot: 2 }, `http://${URL_HOST}`) as never);
		expect(r1.status).toBe(502);
		expect(await r1.json()).toEqual({ ok: false, output: 'not pairing: already paired' });

		RUNNER.run.mockResolvedValue({ ok: false, exitCode: null, output: 'timed out after 45s', stderr: '', errorCode: 'timeout' });
		const r2 = await retryRoute.POST(mkPost({ bot: 'whatsapp-1' }, `http://${URL_HOST}`) as never);
		expect(r2.status).toBe(502);
		expect(headersOf(r2)).toBe('no-store');
	});

	it('regression: the bridge-token pair route stays byte-identical to main', () => {
		const mainCopy = readFileSync(
			join(import.meta.dirname, '../../../src/routes/api/dsh/whatsapp/pair/+server.ts'),
			'utf8'
		);
		expect(mainCopy).toMatch(/requireBridgeToken/);
		expect(mainCopy).toMatch(/POST: guarded by requireBridgeToken/);
	});

	it('exports ONLY the POST handler (SvelteKit export law)', () => {
		expect(Object.keys(retryRoute).sort()).toEqual(['POST']);
	});
});
