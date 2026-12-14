import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	BROWSE_CALL_TIMEOUT_MS,
	__resetBrowseClientForTests,
	callBrowse,
	resolveBrowseCommand,
	type BrowseClientDeps,
	type BrowseClientLike,
	type BrowseToolResult,
	type BrowseTransportLike
} from '$lib/server/mcp/browse-client';

/** The image block must survive byte-identical (A3). */
const IMAGE_BLOCK = {
	type: 'image',
	data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	mimeType: 'image/png'
} as const;

interface FakeChild {
	client: BrowseClientLike;
	transport: BrowseTransportLike;
	server: Server;
	stderr: PassThrough;
	/** Simulate the OS-level process exit: transport closes + stderr flush. */
	exit(stderr?: string): void;
}

/** Minimal `Transport` the production code attaches lifecycle hooks to. */
class FakeTransport extends EventEmitter implements BrowseTransportLike {
	stderr: PassThrough | null = new PassThrough();
	onclose?: () => void;
	onerror?: (error: Error) => void;
	send(): Promise<void> {
		return Promise.resolve();
	}
	close(): Promise<void> {
		this.stderr?.end();
		return Promise.resolve();
	}
	start(): Promise<void> {
		return Promise.resolve();
	}
}

/**
 * Build a fake `browse mcp` child: the SDK's real `Server` over
 * `InMemoryTransport.createLinkedPair()`. No real binary, no network.
 * `behaviour` lets a case override tool handlers / make a tool hang.
 */
async function makeFakeChild(
	behaviour: { tools?: Record<string, () => unknown>; hangTools?: Set<string> } = {}
): Promise<FakeChild> {
	const server = new Server({ name: 'fake-browse', version: '0.0.0' }, { capabilities: { tools: {} } });
	// Always advertise the real public contract; `behaviour.tools` only overrides handlers.
	const toolNames = ['status', 'tabs', 'execute', ...Object.keys(behaviour.tools ?? {})];
	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: [...new Set(toolNames)].map((name) => ({
			name,
			description: `fake ${name}`,
			inputSchema: { type: 'object' as const, properties: {} }
		}))
	}));
	server.setRequestHandler(CallToolRequestSchema, async (request) => {
		const name = request.params.name;
		if (behaviour.hangTools?.has(name)) {
 			return (await new Promise<never>(() => {
				/* never resolves — simulates a stuck browse */
 			})) as unknown as CallToolResult;
		}
		const custom = behaviour.tools?.[name];
 		if (custom) return custom() as CallToolResult;
		return {
			content: [{ type: 'text', text: `${name}:ok` }],
			structuredContent: { echo: name }
 		} satisfies CallToolResult;
	});
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	// The fake's "stderr" is what the production code reads for the tail.
	const stderr = new PassThrough();
	const transport = new FakeTransport();
	transport.stderr = stderr;
	await server.connect(serverSide);
	const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
	const client = new Client({ name: 'test-door', version: '0.0.0' });
	await client.connect(clientSide);
	return {
		client,
		transport,
		server,
		stderr,
		exit(extra?: string) {
			if (extra) stderr.write(extra);
			server.close();
			// The SDK Client observes the peer closing as an `onclose` on ITS transport,
			// not on ours. Fire the production hook directly, exactly like
			// StdioClientTransport does when the child's stdio streams end.
			transport.onclose?.();
		}
	};
}

function depsWithChild(child: FakeChild, overrides: Partial<BrowseClientDeps> = {}): BrowseClientDeps {
	return {
		resolveCommand: () => ({ command: '/fake/browse', args: ['mcp'] }),
		connect: vi.fn(async () => ({ client: child.client, transport: child.transport })),
		...overrides
	};
}

describe('browse-client — Face-side `browse mcp` child owner (ADR-0124)', () => {
	beforeEach(async () => {
		await __resetBrowseClientForTests();
	});
	afterEach(async () => {
		await __resetBrowseClientForTests();
	});

	it('case (1): ten concurrent first calls spawn exactly ONE child and all ten get answers (A4)', async () => {
		const child = await makeFakeChild();
		const connect = vi.fn(async () => ({ client: child.client, transport: child.transport }));
		const deps: BrowseClientDeps = {
			resolveCommand: () => ({ command: '/fake/browse', args: ['mcp'] }),
			connect
		};
		const results = await Promise.all(
			Array.from({ length: 10 }, (_, i) => callBrowse({ tool: 'status', args: { i } }, deps))
		);
		expect(connect).toHaveBeenCalledTimes(1);
		expect(results).toHaveLength(10);
		for (const r of results) {
			expect(r.isError).toBeUndefined();
			expect(r.content).toEqual([{ type: 'text', text: 'status:ok' }]);
		}
	});

	it('case (2): an unknown tool returns isError listing the LIVE tool names (A6)', async () => {
		const child = await makeFakeChild();
		const r = await callBrowse({ tool: 'nope' }, depsWithChild(child));
		expect(r.isError).toBe(true);
		const text = (r.content[0] as { text: string }).text;
		expect(text).toContain('unknown tool "nope"');
		for (const name of ['status', 'tabs', 'execute']) expect(text).toContain(name);
	});

	it('case (3): child exit → in-flight call gets isError with the stderr tail; the NEXT call respawns (A5)', async () => {
		const first = await makeFakeChild();
		const second = await makeFakeChild();
		const children = [first, second];
		const connect = vi.fn(async () => {
			const child = children.shift() ?? second;
			return { client: child.client, transport: child.transport };
		});
		const deps: BrowseClientDeps = {
			resolveCommand: () => ({ command: '/fake/browse', args: ['mcp'] }),
			connect
		};

		// 1st call brings the child up.
		await callBrowse({ tool: 'status' }, deps);
		expect(connect).toHaveBeenCalledTimes(1);

		// The in-flight call is rejected the moment the child exits, carrying the tail.
		first.stderr.write('Error: relay socket hung up\n');
		const inFlight = callBrowse({ tool: 'execute', args: { code: '1' } }, deps);
		first.exit('Fatal: extension disconnected\n');
		const exited = await inFlight;
		expect(exited.isError).toBe(true);
		const text = (exited.content[0] as { text: string }).text;
		expect(text).toContain('extension disconnected');
		expect(text).toContain('relay socket hung up');

		// The NEXT call finds `dead` and respawns (connect count → 2).
		const after = await callBrowse({ tool: 'status' }, deps);
		expect(connect).toHaveBeenCalledTimes(2);
		expect(after.isError).toBeUndefined();
		expect(after.content).toEqual([{ type: 'text', text: 'status:ok' }]);
	});

	it('case (4): resolveBrowseCommand order — BROWSE_BIN (absolute+exists) → ~/.local/bin/browse → PATH → null; null → isError naming dsi-browse-setup (A7)', async () => {
		const exists = vi.fn((p: string) => p === '/opt/browse' || p.endsWith('/.local/bin/browse'));
		const which = vi.fn(() => null);
		// BROWSE_BIN wins when absolute + exists.
		expect(resolveBrowseCommand({ BROWSE_BIN: '/opt/browse', HOME: '/home/x' }, { exists, which })).toEqual({
			command: '/opt/browse',
			args: ['mcp']
		});
		// Relative BROWSE_BIN is ignored → falls through to ~/.local/bin/browse.
		expect(resolveBrowseCommand({ BROWSE_BIN: './browse', HOME: '/home/x' }, { exists, which })?.command).toBe(
			'/home/x/.local/bin/browse'
		);
		// Neither → PATH.
		expect(resolveBrowseCommand({ HOME: '/home/x' }, { exists: () => false, which: () => '/usr/local/bin/browse' })?.command).toBe(
			'/usr/local/bin/browse'
		);
		// Nothing anywhere → null.
		expect(resolveBrowseCommand({ HOME: '/home/x' }, { exists: () => false, which: () => null })).toBeNull();

		// null → honest isError.
		const r = await callBrowse(
			{ tool: 'status' },
			{ resolveCommand: () => null, connect: vi.fn() }
		);
		expect(r.isError).toBe(true);
		expect((r.content[0] as { text: string }).text).toContain('dsi-browse-setup on the Face');
	});

	it('case (5): an image block arrives byte-identical; structuredContent and isError preserved as-is (A3)', async () => {
		const child = await makeFakeChild({
			tools: {
				execute: () => ({ content: [{ type: 'text', text: 'shot' }, IMAGE_BLOCK], structuredContent: { w: 1200, h: 800 } })
			}
		});
		const r = await callBrowse({ tool: 'execute', args: { code: 'screenshot' } }, depsWithChild(child));
		expect(r.isError).toBeUndefined();
		expect(r.content[1]).toEqual(IMAGE_BLOCK);
		expect((r.content[1] as { data: string }).data).toBe(IMAGE_BLOCK.data);
		expect(r.structuredContent).toEqual({ w: 1200, h: 800 });

		// isError from the child is preserved too (browse reports refusals this way).
		// The first child is still the live singleton — reset so the refusing one is spawned.
		await __resetBrowseClientForTests();
		const refusing = await makeFakeChild({
			tools: { status: () => ({ content: [{ type: 'text', text: 'paired-offline' }], isError: true }) }
		});
		const err = await callBrowse({ tool: 'status' }, depsWithChild(refusing));
		expect(err.isError).toBe(true);
		expect(err.structuredContent).toBeUndefined();
		expect(err.content).toEqual([{ type: 'text', text: 'paired-offline' }]);
	});

	it('case (6): a tool that never answers resolves isError mentioning `timed out` once the injected timeout fires', async () => {
		const child = await makeFakeChild({ hangTools: new Set(['execute']) });
		const r = await callBrowse({ tool: 'execute', args: {} }, depsWithChild(child, { timeoutMs: 30 }));
		expect(r.isError).toBe(true);
		expect((r.content[0] as { text: string }).text).toMatch(/timed out/);
		expect(BROWSE_CALL_TIMEOUT_MS).toBe(240_000);
		expect(BROWSE_CALL_TIMEOUT_MS).toBeLessThan(300_000);
	});

	it('case (7): __resetBrowseClientForTests() between tests leaves no singleton leakage', async () => {
		const child = await makeFakeChild();
		const connect = vi.fn(async () => ({ client: child.client, transport: child.transport }));
		const deps: BrowseClientDeps = {
			resolveCommand: () => ({ command: '/fake/browse', args: ['mcp'] }),
			connect
		};
		await callBrowse({ tool: 'status' }, deps);
		await __resetBrowseClientForTests();
		await callBrowse({ tool: 'status' }, deps);
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it('edge: empty `tool` string → isError; `args` omitted → child receives `{}`', async () => {
		const empty = await callBrowse({ tool: '' }, { resolveCommand: () => null });
		expect(empty.isError).toBe(true);

		const child = await makeFakeChild();
		const seen: Array<Record<string, unknown>> = [];
		const orig = child.client.callTool.bind(child.client);
		child.client.callTool = (params) => {
			seen.push(params.arguments ?? { __none: true });
			return orig(params);
		};
		await callBrowse({ tool: 'status' }, depsWithChild(child));
		expect(seen).toEqual([{}]);
	});
});
