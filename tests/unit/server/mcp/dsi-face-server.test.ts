import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSE_PINNED_TEXT, DSI_MCP_TOOLS, browseIsPinnedHere, handleDsiMcpRequest } from '$lib/server/mcp/dsi-face-server';
import type { BrowseToolResult } from '$lib/server/mcp/browse-client';
import type { BotCliResult, BotFace } from '$lib/server/bots/floor-runner';
import { CHAT_ID_RE, EVERY_RE } from '@deepseek-insight/chat-bridge/floor-plan.js';

function mcpPost(body: unknown): Request {
	return new Request('http://127.0.0.1:5201/api/mcp', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream'
		},
		body: JSON.stringify(body)
	});
}

describe('dsi-face-server — Stateless Streamable-HTTP MCP server (ADR-0122 D1)', () => {
	it('handles initialize and advertises serverInfo dsi-face with tools capability', async () => {
		const res = await handleDsiMcpRequest(
			mcpPost({
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: {
					protocolVersion: '2025-03-26',
					capabilities: {},
					clientInfo: { name: 'test-client', version: '0.1.0' }
				}
			})
		);
		expect(res.status).toBe(200);
		const json = (await res.json()) as { result: { serverInfo: { name: string }; capabilities: { tools?: unknown } } };
		expect(json.result.serverInfo.name).toBe('dsi-face');
		expect(json.result.capabilities.tools).toBeDefined();
	});

	it('handles tools/list returning whatsapp, telegram and browse schemas with expected verbs and properties', async () => {
		const res = await handleDsiMcpRequest(
			mcpPost({
				jsonrpc: '2.0',
				id: 2,
				method: 'tools/list',
				params: {}
			})
		);
		expect(res.status).toBe(200);
		const json = (await res.json()) as { result: { tools: typeof DSI_MCP_TOOLS } };
		expect(json.result.tools.map((t) => t.name)).toEqual(['whatsapp', 'telegram', 'browse']);
		const [wa, tg, browse] = json.result.tools;
		const waProps = wa.inputSchema.properties as Record<string, { enum?: string[]; description?: string }>;
		const tgProps = tg.inputSchema.properties as Record<string, { enum?: string[]; description?: string }>;
		expect(waProps.verb.enum).toEqual(['status', 'probe', 'on', 'off', 'pair', 'unpair', 'cadence', 'ctx']); // ADR-0132 D1: probe; Amendment 2 (D14/D17): cadence + ctx appended
		expect(Object.keys(waProps)).toEqual(expect.arrayContaining(['verb', 'bot', 'slot', 'allow', 'preset', 'chat', 'every', 'task']));
		expect(tgProps.verb.enum).toEqual(['status', 'probe', 'on', 'off', 'cadence', 'ctx']); // Amendment 2 (D14/D17): cadence + ctx appended
		expect(tgProps.verb.description).toContain('probe: whether each bot\'s blueprint is listed, flagged broken by the host, and which copy is mounted');
		expect(Object.keys(tgProps)).toEqual(expect.arrayContaining(['verb', 'bot', 'slot', 'chat', 'every', 'task']));

		// ADR-0124 Task 1.2: the browse tool's exact contract.
		expect(browse.description).toBe(
			'Drives the Chrome on this DSI Face machine through @opencode/browse (tools: status, tabs, execute). Use when this session holds no mcp__browse__* of its own — the Brain and the Face are different machines. Results pass through verbatim, images included. Carried by floor 1\'s door `dsi` only (ADR-0137 D3): on a dsi-k door it answers isError and names that door.'
		);
		expect(browse.inputSchema.required).toEqual(['tool']);
		expect(browse.inputSchema.additionalProperties).toBe(false);
		expect(Object.keys(browse.inputSchema.properties as Record<string, unknown>)).toEqual(['tool', 'args']);
	});

	it('ADR-0133 Amendment 2 (D14): both bot tools carry verb cadence with chat / every / task — described for the model, ruled by the CLI\'s own regexes', async () => {
		const res = await handleDsiMcpRequest(mcpPost({ jsonrpc: '2.0', id: 21, method: 'tools/list', params: {} }));
		const tools = ((await res.json()) as { result: { tools: typeof DSI_MCP_TOOLS } }).result.tools;
		for (const name of ['whatsapp', 'telegram'] as const) {
			const tool = tools.find((t) => t.name === name)!;
			const props = tool.inputSchema.properties as Record<string, { enum?: string[]; pattern?: string; description?: string }>;
			const before = name === 'whatsapp' ? ['status', 'probe', 'on', 'off', 'pair', 'unpair'] : ['status', 'probe', 'on', 'off'];
			expect(props.verb!.enum, name).toEqual([...before, 'cadence', 'ctx']); // the existing verbs keep their spelling and order
			expect(props.verb!.description, name).toMatch(/cadence: arm the notebook cadence when the user asks for a repeating task/);
			expect(props.chat!.pattern, name).toBe(CHAT_ID_RE.source); // the same rule the CLI parses --chat with
			expect(props.every!.pattern, name).toBe(EVERY_RE.source);
			for (const key of ['chat', 'every', 'task']) expect(props[key]!.description, `${name}.${key}`).toMatch(/cadence/i);
			expect(props.verb!.description, name).toMatch(/ctx: read the notebook status of a chat — the same line \/ctx prints/); // D17: the read is advertised too
		}
		// a cadence call reaches the runner with its three args untouched; the runner's refusal comes back as isError
		const runBot = vi.fn(async (): Promise<BotCliResult> => ({ ok: true, exitCode: 0, output: 'every 1h — next 15:51 · task: reply with the word PING only', stderr: '' }));
		const call = await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'telegram', arguments: { verb: 'cadence', bot: 'ops', chat: '7349902759', every: '1h', task: 'reply with the word PING only' } } }),
			{ runBot }
		);
		expect(runBot).toHaveBeenCalledWith('telegram', { verb: 'cadence', bot: 'ops', chat: '7349902759', every: '1h', task: 'reply with the word PING only' });
		expect(((await call.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]?.text).toBe('every 1h — next 15:51 · task: reply with the word PING only');
		const refused = await handleDsiMcpRequest(mcpPost({ jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'telegram', arguments: { verb: 'cadence', bot: 'ops', chat: '7' } } }));
		const refusedJson = (await refused.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
		expect(refusedJson.result.isError).toBe(true);
		expect(refusedJson.result.content[0]?.text).toBe('cadence needs every — <Nm|Nh>, or off'); // the spec's pin: a missing every is rejected
	});

	it('RCA 2026-12-19 (The Hand the Model Never Saw): a tool is chosen by its headline — both bot tools ADVERTISE the stop intent, the cadence verb and the read, in the user words', async () => {
		const res = await handleDsiMcpRequest(mcpPost({ jsonrpc: '2.0', id: 31, method: 'tools/list', params: {} }));
		const tools = ((await res.json()) as { result: { tools: typeof DSI_MCP_TOOLS } }).result.tools;
		for (const name of ['whatsapp', 'telegram'] as const) {
			const headline = tools.find((t) => t.name === name)!.description; // the one sentence shown BEFORE the tool is loaded
			expect(headline, name).toMatch(/stop the hourly run/); // the operator's sentence, verbatim
			expect(headline, name).toMatch(/repeating task/);
			expect(headline, name).toMatch(/verb cadence/);
			expect(headline, name).toMatch(/verb ctx/);
		}
	});

	it('dispatches tools/call whatsapp to runBot and returns verbatim text with falsy isError', async () => {
		const runBot = vi.fn(async (_face: BotFace, _input: unknown): Promise<BotCliResult> => ({
			ok: true,
			exitCode: 0,
			output: 'slot 2  whatsapp-1  paired  up  pid 32047  http://127.0.0.1:5274',
			stderr: ''
		}));
		const res = await handleDsiMcpRequest(
			mcpPost({
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/call',
				params: { name: 'whatsapp', arguments: { verb: 'status', slot: 2 } }
			}),
			{ runBot }
		);
		expect(res.status).toBe(200);
		expect(runBot).toHaveBeenCalledWith('whatsapp', { verb: 'status', slot: 2 });
		const json = (await res.json()) as { result: { content: Array<{ type: string; text: string }>; isError?: boolean } };
		expect(json.result.isError).toBeFalsy();
		expect(json.result.content).toEqual([
			{ type: 'text', text: 'slot 2  whatsapp-1  paired  up  pid 32047  http://127.0.0.1:5274' }
		]);
	});

	it('dispatches tools/call telegram to runBot', async () => {
		const runBot = vi.fn(async (): Promise<BotCliResult> => ({
			ok: true,
			exitCode: 0,
			output: 'slot 1  ops  up  pid 1234',
			stderr: ''
		}));
		const res = await handleDsiMcpRequest(
			mcpPost({
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: { name: 'telegram', arguments: { verb: 'on', bot: 'ops' } }
			}),
			{ runBot }
		);
		expect(res.status).toBe(200);
		expect(runBot).toHaveBeenCalledWith('telegram', { verb: 'on', bot: 'ops' });
		const json = (await res.json()) as { result: { content: Array<{ type: string; text: string }>; isError?: boolean } };
		expect(json.result.isError).toBeFalsy();
		expect(json.result.content[0]?.text).toBe('slot 1  ops  up  pid 1234');
	});

	it('ADR-0124: dispatches tools/call browse to callBrowse with {tool,args} and returns the child result VERBATIM (image block, structuredContent, isError)', async () => {
		const IMAGE = { type: 'image', data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png' } as const;
		const childResult: BrowseToolResult = {
			content: [{ type: 'text', text: 'shot' }, IMAGE],
			structuredContent: { tab: 7, w: 1200 },
			isError: undefined
		};
		const callBrowse = vi.fn(async (): Promise<BrowseToolResult> => childResult);

		// (a) status: args omitted → the seam receives exactly { tool: 'status' }.
		const status = await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'browse', arguments: { tool: 'status' } } }),
			{ callBrowse }
		);
		expect(callBrowse).toHaveBeenCalledWith({ tool: 'status' });
		const statusJson = (await status.json()) as { result: { isError?: boolean } };
		expect(statusJson.result.isError).toBeFalsy();

		// (b) execute: args forwarded unchanged; image block + structuredContent intact by deep equality.
		const execArgs = { tool: 'execute', args: { tab: 7, code: 'return document.title' } };
		const exec = await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'browse', arguments: execArgs } }),
			{ callBrowse }
		);
		expect(callBrowse).toHaveBeenLastCalledWith(execArgs);
		const execJson = (await exec.json()) as { result: BrowseToolResult };
		expect(execJson.result.content).toEqual([expect.objectContaining({ type: 'text', text: 'shot' }), IMAGE]);
		expect(execJson.result.content[1]).toEqual(IMAGE);
		expect(execJson.result.structuredContent).toEqual({ tab: 7, w: 1200 });

		// (c) isError from the child is preserved as-is (the door never masks it).
		callBrowse.mockResolvedValueOnce({ content: [{ type: 'text', text: 'browse is not installed on this DSI Face machine' }], isError: true });
		const err = await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'browse', arguments: { tool: 'status' } } }),
			{ callBrowse }
		);
		const errJson = (await err.json()) as { result: BrowseToolResult };
		expect(errJson.result.isError).toBe(true);
		expect(errJson.result.content).toEqual([{ type: 'text', text: 'browse is not installed on this DSI Face machine' }]);

		// (d) `browse` is NOT a bot face: runBot must never be touched for it.
		const runBot = vi.fn();
		await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'browse', arguments: { tool: 'status' } } }),
			{ runBot, callBrowse }
		);
		expect(runBot).not.toHaveBeenCalled();
	});

	describe('ADR-0137 D3 — browse is pinned to floor 1\'s door (the one Chrome per machine)', () => {
		const prev = process.env.DSI_UI;
		afterEach(() => {
			if (prev === undefined) delete process.env.DSI_UI; else process.env.DSI_UI = prev;
		});

		it('DSI_UI=:5275 (a floor-2 Face) → browse answers isError naming dsi, and the browse child is NEVER started', async () => {
			process.env.DSI_UI = 'http://127.0.0.1:5275';
			const callBrowse = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'should not run' }] }));
			const res = await handleDsiMcpRequest(mcpPost({ jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'browse', arguments: { tool: 'status' } } }), { callBrowse });
			expect(res.status).toBe(200);
			const json = (await res.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
			expect(json.result.isError).toBe(true);
			expect(json.result.content).toEqual([{ type: 'text', text: "browse lives on floor 1's door — mcp__dsi__load_tools([browse])" }]);
			expect(json.result.content[0]?.text).toContain('dsi');
			expect(callBrowse).not.toHaveBeenCalled();
		});

		it('DSI_UI=:5174 (the bare floor) → the browse child IS called; unset → called too (today\'s default)', async () => {
			for (const stamp of ['http://127.0.0.1:5174', undefined, 'http://127.0.0.1:5175/']) {
				if (stamp === undefined) delete process.env.DSI_UI; else process.env.DSI_UI = stamp;
				const callBrowse = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }));
				const res = await handleDsiMcpRequest(mcpPost({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'browse', arguments: { tool: 'status' } } }), { callBrowse });
				expect(((await res.json()) as { result: { isError?: boolean } }).result.isError).toBeFalsy();
				expect(callBrowse).toHaveBeenCalledTimes(1);
			}
		});

		it('the pin reads the stamp only: a non-stamp DSI_UI (host.internal) is the bare floor; slot 9 is refused', () => {
			expect(browseIsPinnedHere({ DSI_UI: 'http://host.internal:5174' })).toBe(true);
			expect(browseIsPinnedHere({ DSI_UI: 'http://127.0.0.1:5975' })).toBe(false);
			expect(browseIsPinnedHere({})).toBe(true);
			expect(BROWSE_PINNED_TEXT).toBe("browse lives on floor 1's door — mcp__dsi__load_tools([browse])");
		});
	});

	it('returns isError=true with verbatim text on CLI refusal, cli-missing, and unknown tool', async () => {
		const refusal = await handleDsiMcpRequest(
			mcpPost({
				jsonrpc: '2.0',
				id: 5,
				method: 'tools/call',
				params: { name: 'whatsapp', arguments: { verb: 'pair', bot: 'whatsapp-1' } }
			}),
			{
				runBot: async () => ({
					ok: false,
					exitCode: 1,
					output: 'not pairing: bot whatsapp-1 is already paired',
					stderr: '',
					errorCode: 'exec-error'
				})
			}
		);
		const refusalJson = (await refusal.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
		expect(refusalJson.result.isError).toBe(true);
		expect(refusalJson.result.content[0]?.text).toBe('not pairing: bot whatsapp-1 is already paired');

		const missing = await handleDsiMcpRequest(
			mcpPost({
				jsonrpc: '2.0',
				id: 6,
				method: 'tools/call',
				params: { name: 'whatsapp', arguments: { verb: 'status' } }
			}),
			{
				runBot: async () => ({
					ok: false,
					exitCode: null,
					output: 'dsi-whatsapp CLI not found on this Face machine.',
					stderr: '',
					errorCode: 'cli-missing'
				})
			}
		);
		const missingJson = (await missing.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
		expect(missingJson.result.isError).toBe(true);
		expect(missingJson.result.content[0]?.text).toContain('CLI not found');

		const unknown = await handleDsiMcpRequest(
			mcpPost({
				jsonrpc: '2.0',
				id: 7,
				method: 'tools/call',
				params: { name: 'slack', arguments: {} }
			})
		);
		const unknownJson = (await unknown.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
		expect(unknownJson.result.isError).toBe(true);
		expect(unknownJson.result.content[0]?.text).toContain('Unknown DSI Face tool: slack');
	});

	it('handles empty-output fallbacks and default runBotFloorCli validation rejection', async () => {
		const emptyOk = await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'whatsapp' } }),
			{ runBot: async () => ({ ok: true, exitCode: 0, output: '', stderr: '' }) }
		);
		const emptyOkJson = (await emptyOk.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
		expect(emptyOkJson.result.isError).toBeFalsy();
		expect(emptyOkJson.result.content[0]?.text).toBe('ok');

		const emptyErr = await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'telegram', arguments: { verb: 'status' } } }),
			{ runBot: async () => ({ ok: false, exitCode: 1, output: '', stderr: '' }) }
		);
		const emptyErrJson = (await emptyErr.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
		expect(emptyErrJson.result.isError).toBe(true);
		expect(emptyErrJson.result.content[0]?.text).toBe('dsi-telegram failed');

		// Default runBotFloorCli seam rejects invalid verb cleanly without touching OS
		const defaultRun = await handleDsiMcpRequest(
			mcpPost({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'telegram', arguments: { verb: 'pair', bot: 'ops' } } })
		);
		const defaultRunJson = (await defaultRun.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
		expect(defaultRunJson.result.isError).toBe(true);
		expect(defaultRunJson.result.content[0]?.text).toContain('invalid verb for telegram');
	});
});
