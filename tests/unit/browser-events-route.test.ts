/**
 * The Glass That Announces Itself (ADR 2026-11-30 D2, task 1.2-T): the
 * births-only SSE route. Headers carry the verbatim SSE_HEADERS (the
 * content-encoding: identity starvation fix is NOT optional); one
 * 'glass-born' frame per registry birth with the JSON payload; cancel
 * drops the listener; no id params — an empty stream is legal and a
 * malformed/absent query (?born=1) still streams.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import { browserRegistry } from '$lib/server/browser/registry.js';
import { GET } from '../../src/routes/api/browser/events/+server';

let port = 9561;
const opened: string[] = [];

function get(url = 'http://localhost/api/browser/events?born=1'): { res: Response; read: () => Promise<string> } {
	const res = GET({ url: new URL(url) });
	const reader = (res.body as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder();
	const read = async (): Promise<string> => decoder.decode(await reader.read().then((r) => r.value ?? new Uint8Array()));
	return { res, read };
}

afterEach(async () => {
	while (opened.length) await browserRegistry.close(opened.pop() as string);
}, 120_000);

describe('events route (Glass That Announces Itself D2)', () => {
	it('headers carry content-encoding: identity and text/event-stream', () => {
		const { res } = get();
		expect(res.headers.get('content-type')).toBe('text/event-stream');
		expect(res.headers.get('content-encoding')).toBe('identity');
		expect(res.headers.get('cache-control')).toBe('no-store');
		expect(res.headers.get('x-accel-buffering')).toBe('no');
	});

	it('a registry birth enqueues one glass-born frame with the JSON payload', async () => {
		const { read } = get();
		const info = await browserRegistry.open({ spawnMcp: false, headless: true, port: port++, ownerSessionId: 'route-owner' });
		opened.push(info.id);
		const frame = await read();
		expect(frame).toBe("event: glass-born\ndata: " + JSON.stringify({ id: info.id, ownerSessionId: 'route-owner', headless: true }) + "\n\n");
	}, 120_000);

	it('cancel detaches the listener (source pin: cancel arm drops onBirth)', () => {
		const src = readFileSync('src/routes/api/browser/events/+server.ts', 'utf8');
		expect(src).toContain("browserRegistry.onBirth");
		expect(src).toMatch(/cancel\(\)\s*\{[\s\S]*?off\?\.\(\)/);
		// no id params, no 400 arms — empty is legal
		expect(src).not.toContain('ctx.params');
		expect(src).not.toContain('status: 400');
	});

	it('a malformed/absent query still streams (born=1 default)', async () => {
		const { res, read } = get('http://localhost/api/browser/events');
		expect(res.status).toBe(200);
		const info = await browserRegistry.open({ spawnMcp: false, headless: true, port: port++ });
		opened.push(info.id);
		const frame = await read();
		expect(frame).toContain('event: glass-born');
	});
});
