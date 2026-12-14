import { describe, expect, it, vi } from 'vitest';
import { DshConnection } from '$lib/server/dsh-connection';
import { createDsiMcpWaker, wakeDsiMcpOnce } from '$lib/server/mcp/wake';

describe('DshConnection.restartMcpServer (ADR-0122 D3)', () => {
	it('sends POST /api/mcpManager/restart with { args: { name } } and returns true on ok', async () => {
		const seen: Array<{ url: string; body: unknown }> = [];
		const fetchFn: typeof fetch = async (input, init) => {
			const url = String(input);
			const body = JSON.parse(String(init?.body ?? '{}')) as { rpcId: string; method: string; payload: unknown };
			seen.push({ url, body });
			return new Response(
				JSON.stringify({
					type: 'server-response',
					rpcId: body.rpcId,
					result: { ok: true, value: { restarted: true } }
				}),
				{ status: 200 }
			);
		};
		const conn = new DshConnection({
			baseUrl: 'http://127.0.0.1:3080',
			fetchFn,
			rpcIdFactory: () => 'rpc-mcp-1'
		});

		const ok = await conn.restartMcpServer('dsi');
		expect(ok).toBe(true);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.url).toBe('http://127.0.0.1:3080/api/mcpManager/restart');
		expect(seen[0]?.body).toEqual({
			type: 'client-request',
			rpcId: 'rpc-mcp-1',
			method: 'mcpManager/restart',
			payload: { args: { name: 'dsi' } }
		});
		conn.dispose();
	});

	it('returns false without throwing on HTTP 500 or DshRpcError', async () => {
		const http500 = new DshConnection({
			baseUrl: 'http://127.0.0.1:3080',
			fetchFn: async () => new Response('boom', { status: 500 }),
			rpcIdFactory: () => 'rpc-mcp-2'
		});
		expect(await http500.restartMcpServer('dsi')).toBe(false);
		http500.dispose();

		const rpcErr = new DshConnection({
			baseUrl: 'http://127.0.0.1:3080',
			fetchFn: async (_input, init) => {
				const body = JSON.parse(String(init?.body ?? '{}')) as { rpcId: string };
				return new Response(
					JSON.stringify({
						type: 'server-response',
						rpcId: body.rpcId,
						result: { ok: false, error: { code: 'mcp/not-found', message: 'no server dsi' } }
					}),
					{ status: 200 }
				);
			},
			rpcIdFactory: () => 'rpc-mcp-3'
		});
		expect(await rpcErr.restartMcpServer('dsi')).toBe(false);
		rpcErr.dispose();
	});
});

describe('createDsiMcpWaker (ADR-0122 D3)', () => {
	it('latches done on first success and skips subsequent calls', async () => {
		const restart = vi.fn(async () => true);
		const waker = createDsiMcpWaker({ restart });

		expect(await waker.wake()).toBe(true);
		expect(waker.isDone()).toBe(true);
		expect(await waker.wake()).toBe(true);
		expect(restart).toHaveBeenCalledTimes(1);
		expect(waker.attempts()).toBe(1);
	});

	it('coalesces simultaneous concurrent calls into one RPC', async () => {
		let release!: (ok: boolean) => void;
		const restart = vi.fn(
			() =>
				new Promise<boolean>((resolve) => {
					release = resolve;
				})
		);
		const waker = createDsiMcpWaker({ restart });

		const p1 = waker.wake();
		const p2 = waker.wake();
		const p3 = waker.wake();
		expect(restart).toHaveBeenCalledTimes(1);
		release(true);
		expect(await Promise.all([p1, p2, p3])).toEqual([true, true, true]);
		expect(restart).toHaveBeenCalledTimes(1);
	});

	it('retries transient failures only after cooldown and latches once succeeded', async () => {
		let clock = 1_000;
		const restart = vi.fn<() => Promise<boolean>>()
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(true);
		const waker = createDsiMcpWaker({
			restart,
			now: () => clock,
			cooldownMs: 10_000,
			maxAttempts: 3
		});

		expect(await waker.wake()).toBe(false);
		expect(restart).toHaveBeenCalledTimes(1);

		// Inside cooldown window -> skipped without firing RPC
		clock += 5_000;
		expect(await waker.wake()).toBe(false);
		expect(restart).toHaveBeenCalledTimes(1);

		// Past cooldown -> retries and latches
		clock += 5_000;
		expect(await waker.wake()).toBe(true);
		expect(waker.isDone()).toBe(true);
		expect(restart).toHaveBeenCalledTimes(2);

		clock += 60_000;
		expect(await waker.wake()).toBe(true);
		expect(restart).toHaveBeenCalledTimes(2);
	});

	it('stops retrying after maxAttempts and catches thrown errors cleanly', async () => {
		let clock = 0;
		const restart = vi.fn(async () => {
			throw new Error('network down');
		});
		const waker = createDsiMcpWaker({
			restart,
			now: () => clock,
			cooldownMs: 1_000,
			maxAttempts: 3
		});

		for (let i = 0; i < 5; i += 1) {
			clock += 5_000;
			expect(await waker.wake()).toBe(false);
		}
		expect(restart).toHaveBeenCalledTimes(3);
		expect(waker.attempts()).toBe(3);
		expect(waker.isDone()).toBe(false);
	});

	it('wakeDsiMcpOnce delegates to DshConnection.restartMcpServer("dsi") and latches', async () => {
		const spy = vi.spyOn(DshConnection.prototype, 'restartMcpServer').mockResolvedValueOnce(true);
		try {
			expect(await wakeDsiMcpOnce()).toBe(true);
			expect(await wakeDsiMcpOnce()).toBe(true);
			expect(spy).toHaveBeenCalledTimes(1);
			expect(spy).toHaveBeenCalledWith('dsi');
		} finally {
			spy.mockRestore();
		}
	});
});
