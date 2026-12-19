import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { describe, expect, it } from 'vitest';

import { startStatusListener, type BotStatus, type CadenceRequest, type OnCadence } from '../src/status-listener.ts';
import { MIN_EVERY_MS } from '../src/cadence.ts';
import { NOTEBOOK_USAGE } from '../src/notebook.ts';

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

// ─── ADR-0105 D7 — the body answers the port as it is NOW ─────────────────────
async function waitFor(port: number): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('listener never opened')), 2000);
		const tick = (): void => {
			fetch(`http://127.0.0.1:${port}/`).then(() => { clearTimeout(timer); resolve(); }).catch(() => setTimeout(tick, 10));
		};
		tick();
	});
}

describe('setStatus — the number arrives after boot (ADR-0105 D7)', () => {
	it('a listener started with {number: null} answers null; after setStatus({number}) the next GET answers it with the same pid and startedAt', async () => {
		const port = await freePort();
		const l = startStatusListener({ port, status: { ...status, number: null } });
		await waitFor(port);
		expect(await (await fetch(`http://127.0.0.1:${port}/`)).json()).toEqual({ ok: true, ...status, number: null });
		l.setStatus({ number: '6281' });
		expect(await (await fetch(`http://127.0.0.1:${port}/`)).json()).toEqual({ ok: true, ...status, number: '6281' });
		l.setStatus({ number: null });
		expect(await (await fetch(`http://127.0.0.1:${port}/`)).json()).toEqual({ ok: true, ...status, number: null });
		await l.close();
	});

	it('a listener started without number (Telegram’s shape) answers a body with no number key, and stays so', async () => {
		const port = await freePort();
		const l = startStatusListener({ port, status });
		await waitFor(port);
		const first = await (await fetch(`http://127.0.0.1:${port}/`)).json() as Record<string, unknown>;
		expect(first).toEqual({ ok: true, ...status });
		expect('number' in first).toBe(false);
		l.setStatus({ allowCount: 3 });
		const second = await (await fetch(`http://127.0.0.1:${port}/`)).json() as Record<string, unknown>;
		expect(second).toEqual({ ok: true, ...status, allowCount: 3 });
		expect('number' in second).toBe(false);
		await l.close();
	});

	it('setStatus adds no field outside BotStatus: an unknown key or an undefined value is ignored', async () => {
		const port = await freePort();
		const l = startStatusListener({ port, status });
		await waitFor(port);
		// the type forbids this at compile time; the runtime check keeps the body the identity shape anyway
		l.setStatus({ nope: 1, pid: undefined } as unknown as Partial<BotStatus>);
		expect(await (await fetch(`http://127.0.0.1:${port}/`)).json()).toEqual({ ok: true, ...status });
		await l.close();
		const off = startStatusListener({ port: 0, status });
		expect(off.port).toBeNull();
		expect(() => off.setStatus({ number: '1' })).not.toThrow();
	});
});

// ─── ADR-0133 Amendment 2 (D14) — the ONE write route ───────────────────────
describe('POST /cadence — the one write route, parsed here and written by the seam (ADR-0133 Amendment 2, D14)', () => {
	const NEXT_AT = new Date(2026, 11, 19, 16, 51).getTime();
	const armed = { ok: true as const, every: '1h', nextAt: NEXT_AT, task: 'reply with the word PING only' };
	const post = (port: number, path: string, body?: string, method = 'POST') =>
		fetch(`http://127.0.0.1:${port}${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body }) });

	/** A listener with a recording seam; `answer` is what the door would answer. */
	async function withSeam(answer: OnCadence = () => armed): Promise<{ port: number; close: () => Promise<void>; calls: CadenceRequest[] }> {
		const port = await freePort();
		const calls: CadenceRequest[] = [];
		const l = startStatusListener({ port, status, onCadence: (req) => {
			calls.push(req);
			return answer(req);
		} });
		await waitFor(port);
		return { port, close: () => l.close(), calls };
	}

	it('arms: the body is parsed with the router\'s grammar and handed to onCadence; 200 carries the door\'s answer', async () => {
		const { port, close, calls } = await withSeam(async () => armed);
		try {
			const r = await post(port, '/cadence', JSON.stringify({ chatId: '7349902759', every: '1h', task: 'reply with the word PING only' }));
			expect(r.status).toBe(200);
			expect(r.headers.get('content-type')).toBe('application/json');
			expect(await r.json()).toEqual({ ok: true, every: '1h', nextAt: NEXT_AT, task: 'reply with the word PING only' });
			expect(calls).toEqual([{ kind: 'arm', chatId: '7349902759', everyMs: 3_600_000, task: 'reply with the word PING only' }]);
			// a 5m body parses to MIN_EVERY_MS — the same floor as /notebook every
			expect((await post(port, '/cadence', JSON.stringify({ chatId: '7349902759', every: '5m', task: 'PING' }))).status).toBe(200);
			expect(calls[1]).toEqual({ kind: 'arm', chatId: '7349902759', everyMs: MIN_EVERY_MS, task: 'PING' });
		} finally {
			await close();
		}
	});

	it('every off → the seam gets a clear request (no task needed); 200 {ok:true, cleared:true}', async () => {
		const { port, close, calls } = await withSeam(() => ({ ok: true, cleared: true }));
		try {
			const r = await post(port, '/cadence', JSON.stringify({ chatId: '7349902759', every: 'off' }));
			expect(r.status).toBe(200);
			expect(await r.json()).toEqual({ ok: true, cleared: true });
			expect(calls).toEqual([{ kind: 'clear', chatId: '7349902759' }]);
		} finally {
			await close();
		}
	});

	it('a bad interval, a missing task or an unreadable body → 400 with NOTEBOOK_USAGE; the seam is never called', async () => {
		const { port, close, calls } = await withSeam();
		try {
			for (const body of [
				JSON.stringify({ chatId: '7349902759', every: 'soon', task: 'PING' }),
				JSON.stringify({ chatId: '7349902759', every: '2m', task: 'PING' }),
				JSON.stringify({ chatId: '7349902759', every: '1h' }),
				JSON.stringify({ chatId: '7349902759', every: 3600000, task: 'PING' }),
				JSON.stringify({ every: '1h', task: 'PING' }),
				'not json',
				''
			]) {
				const r = await post(port, '/cadence', body);
				expect(r.status, body).toBe(400);
				expect(await r.json(), body).toEqual({ ok: false, error: 'usage', usage: NOTEBOOK_USAGE });
			}
			expect(calls).toEqual([]);
		} finally {
			await close();
		}
	});

	it('an unknown chat → the seam\'s {ok:false, error:"unknown-chat"} is answered as 404', async () => {
		const { port, close } = await withSeam(() => ({ ok: false, error: 'unknown-chat' }));
		try {
			const r = await post(port, '/cadence', JSON.stringify({ chatId: '123456', every: '1h', task: 'PING' }));
			expect(r.status).toBe(404);
			expect(await r.json()).toEqual({ ok: false, error: 'unknown-chat' });
		} finally {
			await close();
		}
	});

	it('everything else stays 404 "not found": POST /, GET /cadence, DELETE /cadence, POST /off, and /cadence without a seam', async () => {
		const { port, close, calls } = await withSeam();
		const bare = startStatusListener({ port: await freePort(), status });
		try {
			await waitFor(bare.port ?? 0);
			expect((await post(port, '/', JSON.stringify({ chatId: '7349902759', every: '1h', task: 'PING' }))).status).toBe(404);
			expect((await post(port, '/cadence', undefined, 'GET')).status).toBe(404);
			expect((await post(port, '/cadence', JSON.stringify({ chatId: '7349902759', every: '1h', task: 'PING' }), 'DELETE')).status).toBe(404);
			expect((await post(port, '/off', JSON.stringify({ chatId: '7349902759', every: 'off' }))).status).toBe(404);
			expect(await (await post(port, '/cadence?x=1', JSON.stringify({ chatId: '7349902759', every: '1h', task: 'PING' }))).text()).toBe('not found');
			// status-only listener (no onCadence): the route does not exist — ADR-0091 D2 as before
			const barePort = bare.port ?? 0;
			expect((await post(barePort, '/cadence', JSON.stringify({ chatId: '7349902759', every: '1h', task: 'PING' }))).status).toBe(404);
			expect((await fetch(`http://127.0.0.1:${barePort}/`)).status).toBe(200);
			expect(calls).toEqual([]);
		} finally {
			await close();
			await bare.close();
		}
	});
});

// ─── ADR-0133 Amendment 2 (D17) — the ONE read route ─────────────────────────
describe('POST /ctx — the read route: the listener names the chat, the seam answers the line (ADR-0133 Amendment 2, D17)', () => {
	const LINE = 'context: 251k of 1000k (25.1%) — notebook on — every 1h · next 15:51 · beats 3';
	const ctxPost = (port: number, body: string, method = 'POST') =>
		fetch(`http://127.0.0.1:${port}/ctx`, { method, headers: { 'content-type': 'application/json' }, body });

	it('answers the seam line for {chatId} — the seam gets the id verbatim (a jid included)', async () => {
		const port = await freePort();
		const calls: string[] = [];
		const l = startStatusListener({ port, status, onCtx: async (chatId) => {
			calls.push(chatId);
			return { ok: true, ctx: LINE };
		} });
		await waitFor(port);
		try {
			const r = await ctxPost(port, JSON.stringify({ chatId: '7349902759' }));
			expect(r.status).toBe(200);
			expect(r.headers.get('content-type')).toBe('application/json');
			expect(await r.json()).toEqual({ ok: true, ctx: LINE });
			expect((await ctxPost(port, JSON.stringify({ chatId: '6281123456@s.whatsapp.net' }))).status).toBe(200);
			expect(calls).toEqual(['7349902759', '6281123456@s.whatsapp.net']);
		} finally {
			await l.close();
		}
	});

	it('unknown chat → 404; no chatId → 400; GET /ctx → 404; without the seam → 404; the two routes are wired independently', async () => {
		const port = await freePort();
		const l = startStatusListener({ port, status, onCtx: (chatId) => (chatId === '7' ? { ok: true, ctx: 'no session yet — send a message or /new' } : { ok: false, error: 'unknown-chat' }) });
		await waitFor(port);
		try {
			const unknown = await ctxPost(port, JSON.stringify({ chatId: '123456789' }));
			expect(unknown.status).toBe(404);
			expect(await unknown.json()).toEqual({ ok: false, error: 'unknown-chat' });
			for (const body of [JSON.stringify({}), JSON.stringify({ chatId: 7 }), JSON.stringify({ chatId: '' }), 'not json', '']) {
				const r = await ctxPost(port, body);
				expect(r.status, body).toBe(400);
				expect(await r.json(), body).toEqual({ ok: false, error: 'bad-request' });
			}
			expect((await fetch(`http://127.0.0.1:${port}/ctx`, { method: 'GET' })).status).toBe(404); // fetch sends no body with GET
			expect((await ctxPost(port, JSON.stringify({ chatId: '7' }), 'DELETE')).status).toBe(404);
expect((await fetch(`http://127.0.0.1:${port}/cadence`, { method: 'POST', body: JSON.stringify({ chatId: '7', every: '1h', task: 'x' }) })).status).toBe(404);
			expect((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status).toBe(404);
		} finally {
			await l.close();
		}
		const other = await freePort();
		const w = startStatusListener({ port: other, status, onCadence: () => ({ ok: true, cleared: true }) });
		await waitFor(other);
		try {
			expect((await ctxPost(other, JSON.stringify({ chatId: '7' }))).status).toBe(404);
		} finally {
			await w.close();
		}
	});
});
