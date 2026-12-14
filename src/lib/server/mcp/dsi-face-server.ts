/**
 * DSI Face MCP Server (ADR-0122 D1).
 *
 * Stateless Streamable-HTTP MCP server mounted at `/api/mcp` on the Face DSI
 * process. Uses low-level `Server` + `WebStandardStreamableHTTPServerTransport`
 * with plain JSON Schema (zero `zod` import) and instantiates a fresh server +
 * transport per request so concurrent calls never collide.
 *
 * Module boundary: MUST NOT import `node:child_process` or `node:fs` directly;
 * all bot CLI execution delegates to `../bots/floor-runner`.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';

import { runBotFloorCli, type BotCliResult, type BotFace } from '../bots/floor-runner';

export const DSI_FACE_SERVER_INFO = {
	name: 'dsi-face',
	version: '1.0.0'
} as const;

export const DSI_MCP_TOOLS: readonly Tool[] = [
	{
		name: 'whatsapp',
		description:
			'Inspect or manage WhatsApp bots on this DSI Face machine (reads/edits Face ~/.dsi/settings.yaml, probes Face status ports, and opens Face Chrome /pair).',
		inputSchema: {
			type: 'object',
			properties: {
				verb: {
					type: 'string',
					enum: ['status', 'on', 'off', 'pair', 'unpair'],
					description: 'Floor CLI verb to execute (defaults to status).'
				},
				bot: {
					type: 'string',
					pattern: '^[a-z][a-z0-9-]{0,31}$',
					description: 'Declared WhatsApp bot name (required for pair/unpair; optional for status/on/off).'
				},
				slot: {
					type: 'integer',
					minimum: 1,
					maximum: 9,
					description: 'Optional DSI floor slot (1..9) when targeting another floor on the same Face.'
				},
				allow: {
					type: 'array',
					items: { type: 'string', pattern: '^[1-9][0-9]{3,19}$' },
					description: 'Allowed phone numbers (digits only, no +) — supported on WhatsApp pair only.'
				},
				preset: {
					type: 'string',
					pattern: '^[a-z][a-z0-9-]{0,31}$',
					description: 'Agent preset name (e.g. bot-ops, bot-std) — supported on WhatsApp pair only.'
				}
			},
			additionalProperties: false
		}
	},
	{
		name: 'telegram',
		description:
			'Inspect or manage Telegram bots on this DSI Face machine (reads Face ~/.dsi/settings.yaml and probes/starts/stops Face Telegram bots).',
		inputSchema: {
			type: 'object',
			properties: {
				verb: {
					type: 'string',
					enum: ['status', 'on', 'off'],
					description: 'Floor CLI verb to execute (defaults to status).'
				},
				bot: {
					type: 'string',
					pattern: '^[a-z][a-z0-9-]{0,31}$',
					description: 'Declared Telegram bot name (required for on/off; optional for status).'
				},
				slot: {
					type: 'integer',
					minimum: 1,
					maximum: 9,
					description: 'Optional DSI floor slot (1..9) when targeting another floor on the same Face.'
				}
			},
			additionalProperties: false
		}
	}
];

export interface DsiFaceServerDeps {
	runBot?: (face: BotFace, input: unknown) => Promise<BotCliResult>;
}

function isBotFace(name: string): name is BotFace {
	return name === 'whatsapp' || name === 'telegram';
}

/** Construct a stateless DSI Face MCP `Server` with injectable bot runner seam. */
export function createDsiFaceServer(deps: DsiFaceServerDeps = {}): Server {
	const runBot = deps.runBot ?? ((face, input) => runBotFloorCli(face, input));
	const server = new Server(DSI_FACE_SERVER_INFO, {
		capabilities: {
			tools: {}
		}
	});

	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: [...DSI_MCP_TOOLS]
	}));

	server.setRequestHandler(CallToolRequestSchema, async (request) => {
		const { name, arguments: args } = request.params;
		if (!isBotFace(name)) {
			return {
				content: [{ type: 'text', text: `Unknown DSI Face tool: ${name}` }],
				isError: true
			};
		}
		const result = await runBot(name, args ?? {});
		const text = result.output || result.stderr || (result.ok ? 'ok' : `dsi-${name} failed`);
		if (!result.ok) {
			return {
				content: [{ type: 'text', text }],
				isError: true
			};
		}
		return {
			content: [{ type: 'text', text }]
		};
	});

	return server;
}

/** Handle one Web Standard HTTP request through a fresh stateless MCP Server + transport. */
export async function handleDsiMcpRequest(
	request: Request,
	deps: DsiFaceServerDeps = {}
): Promise<Response> {
	const server = createDsiFaceServer(deps);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true
	});
	try {
		await server.connect(transport);
		return await transport.handleRequest(request);
	} finally {
		await Promise.allSettled([transport.close(), server.close()]);
	}
}
