import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { describe, expect, it } from 'vitest';

import { startStatusListener, type BotStatus } from '../src/status-listener.ts';

const status: BotStatus = { slot: 1, pid: 4242, upstream: 'http://127.0.0.1:5175', startedAt: '2026-12-02T00:00:00.000Z', allowCount: 2 };

/** Ask the OS for a free TCP port on loopback. */
function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const s = createServer();
		s.once('error', reject);
		s.listen(0, '127.0.0.1', () => {
			const addr = s.address();
			const port = typeof addr === 'object' && addr ? addr.port : 0;
			s.close(() => resolve(port));
		});
	});
}

describe('startStatusListener — 127.0.0.1 only, GET / only (ADR-0091 D2)', () => {
	it('GET / → 200 with the identity shape; GET /x and POST / → 404; close frees the port', async () => {
		const port = await freePort();
		const l = startStatusListener({ port, status });
		expect(l.port).toBe(port);
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('listener never opened')), 2000);
			const tick = (): void => {
				fetch(`http://127.0.0.1:${port}/`)
					.then((r) => {
						clearTimeout(timer);
						resolve();
					})
					.catch(() => setTimeout(tick, 10));
			};
			tick();
		});

		const ok = await fetch(`http://127.0.0.1:${port}/`);
		expect(ok.status).toBe(200);
		expect(ok.headers.get('content-type')).toBe('application/json');
		expect(await ok.json()).toEqual({ ok: true, ...status });

		expect((await fetch(`http://127.0.0.1:${port}/x`)).status).toBe(404);
		expect((await fetch(`http://127.0.0.1:${port}/off`)).status).toBe(404);
		expect((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status).toBe(404);
		expect((await fetch(`http://127.0.0.1:${port}/`, { method: 'DELETE' })).status).toBe(404);

		await l.close();
		await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
	});

	it('binds 127.0.0.1 only — nothing on the LAN address', async () => {
		const port = await freePort();
		const l = startStatusListener({ port, status });
		await new Promise<void>((resolve) => {
			const tick = (): void => {
				void fetch(`http://127.0.0.1:${port}/`).then(
					() => resolve(),
					() => {
						setTimeout(tick, 10);
					}
				);
			};
			tick();
		});
		// A listener bound to 0.0.0.0 also answers on the non-loopback address; 127.0.0.1-only does not.
		const nonLoop = Object.values(networkInterfaces())
			.flat()
			.find((a) => a && a.family === 'IPv4' && !a.internal);
		if (nonLoop) {
			await expect(fetch(`http://${nonLoop.address}:${port}/`, { signal: AbortSignal.timeout(1500) })).rejects.toThrow();
		}
		await l.close();
	});

	it('a server error is logged with the logPrefix (default bridge, the bot name when given)', async () => {
		const taken = await freePort();
		const holder = startStatusListener({ port: taken, status });
		await new Promise<void>((resolve) => {
			const tick = (): void => void fetch(`http://127.0.0.1:${taken}/`).then(() => resolve(), () => setTimeout(tick, 10));
			tick();
		});
		const lines: string[] = [];
		try {
			// The same port again → EADDRINUSE → the error line goes to the log seam.
			startStatusListener({ port: taken, status, log: (l) => lines.push(l), logPrefix: 'whatsapp-bot' });
			await new Promise<void>((r) => setTimeout(r, 200));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatch(/^\[whatsapp-bot\] status listener on 127\.0\.0\.1:\d+ failed: /);
			startStatusListener({ port: taken, status, log: (l) => lines.push(l) });
			await new Promise<void>((r) => setTimeout(r, 200));
			expect(lines[1]).toMatch(/^\[bridge\] status listener on 127\.0\.0\.1:\d+ failed: /);
		} finally {
			await holder.close();
		}
	});

	it('port 0 / unset / junk → {port:null}, nothing listens', async () => {
		for (const port of [0, undefined, 'x', -1, Number.NaN] as const) {
			const l = startStatusListener({ ...(port === undefined ? {} : { port }), status });
			expect(l.port).toBeNull();
			await l.close();
		}
	});
});
