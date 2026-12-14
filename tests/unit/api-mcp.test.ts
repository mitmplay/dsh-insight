import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DELETE, GET, POST } from '../../src/routes/api/mcp/+server';

const savedOwnership = process.env.DSI_HOST_OWNERSHIP;

afterEach(() => {
	if (savedOwnership === undefined) delete process.env.DSI_HOST_OWNERSHIP;
	else process.env.DSI_HOST_OWNERSHIP = savedOwnership;
});

function makeEvent(request: Request): Parameters<typeof POST>[0] {
	return { request } as unknown as Parameters<typeof POST>[0];
}

function mcpPostReq(body: unknown): Request {
	return new Request('http://127.0.0.1:5201/api/mcp', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream'
		},
		body: JSON.stringify(body)
	});
}

describe('/api/mcp route (ADR-0122 D1/D5)', () => {
	for (const mode of ['owned', 'attached'] as const) {
		it(`serves initialize and tools/list with 200 and Cache-Control: no-store in ${mode} mode`, async () => {
			if (mode === 'owned') delete process.env.DSI_HOST_OWNERSHIP;
			else process.env.DSI_HOST_OWNERSHIP = 'attached';

			const initRes = await POST(
				makeEvent(
					mcpPostReq({
						jsonrpc: '2.0',
						id: 1,
						method: 'initialize',
						params: {
							protocolVersion: '2025-03-26',
							capabilities: {},
							clientInfo: { name: 'api-mcp-test', version: '0.1.0' }
						}
					})
				)
			);
			expect(initRes.status).toBe(200);
			expect(initRes.headers.get('cache-control')).toBe('no-store');
			const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
			expect(initJson.result.serverInfo.name).toBe('dsi-face');

			const listRes = await POST(
				makeEvent(
					mcpPostReq({
						jsonrpc: '2.0',
						id: 2,
						method: 'tools/list',
						params: {}
					})
				)
			);
			expect(listRes.status).toBe(200);
			expect(listRes.headers.get('cache-control')).toBe('no-store');
			const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
			// ADR-0124: the Face door advertises `browse` beside the two bot tools.
			// No `browse` CALL is made through the route here — that would spawn a real
			// child on this machine (Risk R4); the call path is covered by dsi-face-server.test.ts.
			expect(listJson.result.tools.map((t) => t.name)).toEqual(['whatsapp', 'telegram', 'browse']);
		});
	}

	it('handles GET and DELETE cleanly in stateless mode without 500s', async () => {
		const getNoAccept = await GET(
			makeEvent(new Request('http://127.0.0.1:5201/api/mcp', { method: 'GET' }))
		);
		expect(getNoAccept.status).toBeLessThan(500);
		expect(getNoAccept.headers.get('cache-control')).toBe('no-store');

		const getSse = await GET(
			makeEvent(
				new Request('http://127.0.0.1:5201/api/mcp', {
					method: 'GET',
					headers: { accept: 'text/event-stream' }
				})
			)
		);
		expect(getSse.status).toBeLessThan(500);
		expect(getSse.headers.get('cache-control')).toBe('no-store');

		const delRes = await DELETE(
			makeEvent(new Request('http://127.0.0.1:5201/api/mcp', { method: 'DELETE' }))
		);
		expect(delRes.status).toBeLessThan(500);
		expect(delRes.headers.get('cache-control')).toBe('no-store');
	});

	it('allows host.internal and host.orb.internal in vite.config.ts without boolean allowedHosts: true', () => {
		const viteText = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8')
			.replace(/\/\/.*$/gm, '');
		expect(viteText).not.toMatch(/allowedHosts\s*:\s*true/);
		const match = viteText.match(/allowedHosts\s*:\s*\[([^\]]+)\]/);
		expect(match).not.toBeNull();
		const hosts = (match?.[1] ?? '').match(/['"]([^'"]+)['"]/g)?.map((s) => s.slice(1, -1)) ?? [];
		expect(hosts).toContain('host.internal');
		expect(hosts).toContain('host.orb.internal');
	});
});
