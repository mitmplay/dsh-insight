import { describe, expect, it, vi } from 'vitest';
import { DSI_MCP_TOOLS, handleDsiMcpRequest } from '$lib/server/mcp/dsi-face-server';
import type { BotCliResult, BotFace } from '$lib/server/bots/floor-runner';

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

	it('handles tools/list returning whatsapp and telegram schemas with expected verbs and properties', async () => {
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
		expect(json.result.tools.map((t) => t.name)).toEqual(['whatsapp', 'telegram']);
		const [wa, tg] = json.result.tools;
		const waProps = wa.inputSchema.properties as Record<string, { enum?: string[] }>;
		const tgProps = tg.inputSchema.properties as Record<string, { enum?: string[] }>;
		expect(waProps.verb.enum).toEqual(['status', 'on', 'off', 'pair', 'unpair']);
		expect(Object.keys(waProps)).toEqual(expect.arrayContaining(['verb', 'bot', 'slot', 'allow', 'preset']));
		expect(tgProps.verb.enum).toEqual(['status', 'on', 'off']);
		expect(Object.keys(tgProps)).toEqual(expect.arrayContaining(['verb', 'bot', 'slot']));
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
