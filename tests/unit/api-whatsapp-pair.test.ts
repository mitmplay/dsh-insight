// vitest: node project (serverOnlyTestFiles)
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getWhatsAppPairRegistry } from '$lib/server/whatsapp-pair-registry.js';
import * as pairRoute from '../../src/routes/api/dsh/whatsapp/pair/+server';

const TOKEN = 'pair-route-secret';

function mkPost(body: unknown, authorization?: string): Request {
	return new Request('http://127.0.0.1:5174/api/dsh/whatsapp/pair', {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
}

function squareGrid(n: number): string[] {
	return Array.from({ length: n }, (_, i) => (i % 2 === 0 ? '1' : '0').repeat(n));
}

let settingsPath: string;

beforeEach(() => {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-pair-route-'));
	settingsPath = join(dir, 'settings.yaml');
	writeFileSync(settingsPath, 'dsitoken: ' + TOKEN + '\n');
	process.env.DSI_CONFIG_PATH = settingsPath;
	getWhatsAppPairRegistry().clear();
});

afterEach(() => {
	delete process.env.DSI_CONFIG_PATH;
	getWhatsAppPairRegistry().clear();
});

describe('/api/dsh/whatsapp/pair route (ADR-0117 D1)', () => {
	it('exports ONLY HTTP handlers GET and POST (SvelteKit export law)', () => {
		expect(Object.keys(pairRoute).sort()).toEqual(['GET', 'POST']);
	});

	it('POST returns 401 without token or with wrong token (fail-closed)', async () => {
		const r1 = await pairRoute.POST({
			request: mkPost({ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: '2@abc' }),
			setHeaders: () => {}
		} as never);
		expect(r1.status).toBe(401);
		expect(((await r1.json()) as { error: { code: string } }).error.code).toBe('unauthorized');

		const r2 = await pairRoute.POST({
			request: mkPost({ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: '2@abc' }, 'Bearer wrong-token'),
			setHeaders: () => {}
		} as never);
		expect(r2.status).toBe(401);
	});

	it('POST returns 400 on invalid JSON or invalid payload', async () => {
		const badJson = await pairRoute.POST({
			request: mkPost('{broken', 'Bearer ' + TOKEN),
			setHeaders: () => {}
		} as never);
		expect(badJson.status).toBe(400);
		expect(((await badJson.json()) as { error: { code: string } }).error.code).toBe('bad-json');

		const badPayload = await pairRoute.POST({
			request: mkPost({ bot: 'Bad!', slot: 1, state: 'qr', version: 1, qr: 'x' }, 'Bearer ' + TOKEN),
			setHeaders: () => {}
		} as never);
		expect(badPayload.status).toBe(400);
		expect(((await badPayload.json()) as { error: { code: string } }).error.code).toBe('bad-payload');
	});

	it('POST stores QR and unauthenticated GET serves no-store snapshot; POST paired wipes QR secret', async () => {
		const postQr = await pairRoute.POST({
			request: mkPost(
				{
					bot: 'whatsapp-1',
					slot: 1,
					state: 'qr',
					version: 1,
					qr: '2@secret',
					modules: squareGrid(21),
					allowCount: 0,
					privateMessage: 'mention',
					wakeupBot: '@'
				},
				'Bearer ' + TOKEN
			),
			setHeaders: () => {}
		} as never);
		expect(postQr.status).toBe(200);

		const setHeadersCalls: Record<string, string>[] = [];
		const getSingle = await pairRoute.GET({
			url: new URL('http://127.0.0.1:5174/api/dsh/whatsapp/pair?bot=whatsapp-1'),
			setHeaders: (h: Record<string, string>) => setHeadersCalls.push(h)
		} as never);
		expect(getSingle.status).toBe(200);
		expect(getSingle.headers.get('cache-control')).toBe('no-store');
		expect(setHeadersCalls[0]?.['cache-control']).toBe('no-store');
		const singleBody = (await getSingle.json()) as { ok: true; record: { bot: string; state: string; version: number; qr: string; modules: string[] } };
		expect(singleBody.ok).toBe(true);
		expect(singleBody.record.bot).toBe('whatsapp-1');
		expect(singleBody.record.state).toBe('qr');
		expect(singleBody.record.version).toBe(1);
		expect(singleBody.record.qr).toBe('2@secret');
		expect(singleBody.record.modules).toHaveLength(21);

		const getList = await pairRoute.GET({
			url: new URL('http://127.0.0.1:5174/api/dsh/whatsapp/pair'),
			setHeaders: () => {}
		} as never);
		expect(getList.status).toBe(200);
		const listBody = (await getList.json()) as { ok: true; records: Array<{ bot: string }> };
		expect(listBody.records.map((r) => r.bot)).toEqual(['whatsapp-1']);

		// POST paired wipes qr & modules immediately
		const postPaired = await pairRoute.POST({
			request: mkPost(
				{
					bot: 'whatsapp-1',
					slot: 1,
					state: 'paired',
					number: '628123456789',
					allowCount: 0,
					privateMessage: 'mention',
					wakeupBot: '@'
				},
				'Bearer ' + TOKEN
			),
			setHeaders: () => {}
		} as never);
		expect(postPaired.status).toBe(200);

		const afterPair = await pairRoute.GET({
			url: new URL('http://127.0.0.1:5174/api/dsh/whatsapp/pair?bot=whatsapp-1'),
			setHeaders: () => {}
		} as never);
		const pairedBody = (await afterPair.json()) as { ok: true; record: { state: string; number: string; qr: null; modules: null } };
		expect(pairedBody.record.state).toBe('paired');
		expect(pairedBody.record.number).toBe('628123456789');
		expect(pairedBody.record.qr).toBeNull();
		expect(pairedBody.record.modules).toBeNull();
	});

	it('GET returns 400 on invalid ?bot= name and null record for unknown valid bot', async () => {
		const bad = await pairRoute.GET({
			url: new URL('http://127.0.0.1:5174/api/dsh/whatsapp/pair?bot=Bad_Bot'),
			setHeaders: () => {}
		} as never);
		expect(bad.status).toBe(400);

		const missing = await pairRoute.GET({
			url: new URL('http://127.0.0.1:5174/api/dsh/whatsapp/pair?bot=whatsapp-9'),
			setHeaders: () => {}
		} as never);
		expect(missing.status).toBe(200);
		expect(await missing.json()).toEqual({ ok: true, record: null });
	});
});
