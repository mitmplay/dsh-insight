/**
 * DSI Face MCP Server (ADR-0122 D1).
 *
 * Stateless Streamable-HTTP MCP server mounted at `/api/mcp` on the Face DSI
 * process. Uses low-level `Server` + `WebStandardStreamableHTTPServerTransport`
 * with plain JSON Schema (zero `zod` import) and instantiates a fresh server +
 * transport per request so concurrent calls never collide.
 *
 * Module boundary: MUST NOT import `node:child_process` or `node:fs` directly;
 * all bot CLI execution delegates to `../bots/floor-runner`, and the Face's
 * `browse mcp` child is owned by `./browse-client` (ADR-0124) — THIS file only
 * forwards `{tool, args}` to it and returns the child's result verbatim.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { callBrowse } from './browse-client';
import { runBotFloorCli, type BotCliResult, type BotFace } from '../bots/floor-runner';
// ADR-0133 Amendment 2 (D14): the cadence args' rules are the CLI's own — one regex for both doors into the bot.
import { CHAT_ID_RE, EVERY_RE } from '@deepseek-insight/chat-bridge/floor-plan.js';
// ADR-0137 D3: the browse pin reads this Face's own floor stamp through the one decoder (ADR-0138 D1).
import { peekSlotFromStamp } from '@deepseek-insight/chat-bridge/slot.js';

export const DSI_FACE_SERVER_INFO = {
	name: 'dsi-face',
	version: '1.0.0'
} as const;

export const DSI_MCP_TOOLS: readonly Tool[] = [
	{
		name: 'whatsapp',
		description:
			'Inspect or manage WhatsApp bots on this DSI Face machine (reads/edits Face ~/.dsi/settings.yaml, probes Face status ports, and opens Face Chrome /pair) AND the notebook clock of their chats (ADR-0133 Amendment 2). Use it when the user asks for a repeating task in plain words ("every hour, do X"): ARM it with verb cadence; READ the clock and the context load with verb ctx (it prints the /ctx line); STOP the repeating run when the user says "stop the hourly run" or "every off", with verb cadence and every "off". cadence needs bot (the declared bot name) and chat (the chat id /id answers, or the chat STATE.md Facts).',
		inputSchema: {
			type: 'object',
			properties: {
				verb: {
					type: 'string',
					enum: ['status', 'probe', 'on', 'off', 'pair', 'unpair', 'cadence', 'ctx'],
					description:
						'Floor CLI verb to execute (defaults to status). cadence: arm the notebook cadence when the user asks for a repeating task ("every hour, do X"), or clear it with every "off". ctx: read the notebook status of a chat — the same line /ctx prints (context load, cadence, next beat) — when the user or you need to check the clock.'
				},
				bot: {
					type: 'string',
					pattern: '^[a-z][a-z0-9-]{0,31}$',
					description: 'Declared WhatsApp bot name (required for pair/unpair; optional for status/probe/on/off).'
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
				},
			chat: {
				type: 'string',
				pattern: CHAT_ID_RE.source,
				description: 'Chat id as the bot keys it — digits on Telegram (/id answers it), a jid on WhatsApp. Required for cadence and ctx.'
			},
			every: {
				type: 'string',
				pattern: EVERY_RE.source,
				description: 'Cadence interval <Nm|Nh> (5m minimum) or "off" to clear it. Required for cadence and ctx.'
			},
			task: {
				type: 'string',
				description: 'The repeating task in the user\'s words ("every hour, reply with the word PING only" → task "reply with the word PING only"). Required to arm the notebook cadence; omit for off.'
			}
			},
			additionalProperties: false
		}
	},
	{
		name: 'telegram',
		description:
			'Inspect or manage Telegram bots on this DSI Face machine (reads Face ~/.dsi/settings.yaml and probes/starts/stops Face Telegram bots) AND the notebook clock of their chats (ADR-0133 Amendment 2). Use it when the user asks for a repeating task in plain words ("every hour, do X"): ARM it with verb cadence; READ the clock and the context load with verb ctx (it prints the /ctx line); STOP the repeating run when the user says "stop the hourly run" or "every off", with verb cadence and every "off". cadence needs bot (the declared bot name) and chat (the chat id /id answers, or the chat STATE.md Facts).',
		inputSchema: {
			type: 'object',
			properties: {
				verb: {
					type: 'string',
					enum: ['status', 'probe', 'on', 'off', 'cadence', 'ctx'],
					description:
						'Floor CLI verb to execute (defaults to status). probe: whether each bot\'s blueprint is listed, flagged broken by the host, and which copy is mounted. cadence: arm the notebook cadence when the user asks for a repeating task ("every hour, do X"), or clear it with every "off". ctx: read the notebook status of a chat — the same line /ctx prints (context load, cadence, next beat) — when the user or you need to check the clock.'
				},
				bot: {
					type: 'string',
					pattern: '^[a-z][a-z0-9-]{0,31}$',
					description: 'Declared Telegram bot name (required for on/off; optional for status/probe).'
				},
				slot: {
					type: 'integer',
					minimum: 1,
					maximum: 9,
					description: 'Optional DSI floor slot (1..9) when targeting another floor on the same Face.'
				},
			chat: {
				type: 'string',
				pattern: CHAT_ID_RE.source,
				description: 'Chat id as the bot keys it — digits on Telegram (/id answers it), a jid on WhatsApp. Required for cadence and ctx.'
			},
			every: {
				type: 'string',
				pattern: EVERY_RE.source,
				description: 'Cadence interval <Nm|Nh> (5m minimum) or "off" to clear it. Required for cadence and ctx.'
			},
			task: {
				type: 'string',
				description: 'The repeating task in the user\'s words ("every hour, reply with the word PING only" → task "reply with the word PING only"). Required to arm the notebook cadence; omit for off.'
			}
			},
			additionalProperties: false
			}
		},
		{
			name: 'browse',
			description:
				'Drives the Chrome on this DSI Face machine through @opencode/browse (tools: status, tabs, execute). Use when this session holds no mcp__browse__* of its own — the Brain and the Face are different machines. Results pass through verbatim, images included. Carried by floor 1\'s door `dsi` only (ADR-0137 D3): on a dsi-k door it answers isError and names that door.',
			inputSchema: {
				type: 'object',
				properties: {
					tool: {
						type: 'string',
						description: 'A tool name from the Face browse child (status, tabs, execute).'
					},
					args: {
						type: 'object',
						description: 'Arguments forwarded unchanged as the tool call arguments.',
						additionalProperties: true
					}
				},
				required: ['tool'],
				additionalProperties: false
			}
		}
	];

/** ADR-0137 D3: the Chrome is ONE per machine (ADR-0124 fact 4), so `browse` is
 *  pinned to floor 1's door. This Face's floor comes from its own `DSI_UI` stamp;
 *  unset or not a stamp means the bare floor (today's default) — never a guess. */
export const BROWSE_PINNED_DOOR = 'dsi';
export const BROWSE_PINNED_TEXT = `browse lives on floor 1's door — mcp__${BROWSE_PINNED_DOOR}__load_tools([browse])`;

export function browseIsPinnedHere(env: Record<string, string | undefined> = process.env): boolean {
	const own = peekSlotFromStamp(env.DSI_UI);
	return own === null || own.slot === 1;
}

export interface DsiFaceServerDeps {
	runBot?: (face: BotFace, input: unknown) => Promise<BotCliResult>;
	/** ADR-0124: seam over the Face `browse mcp` child; tests inject a spy. */
	callBrowse?: typeof callBrowse;
}

function isBotFace(name: string): name is BotFace {
	return name === 'whatsapp' || name === 'telegram';
}

/** Construct a stateless DSI Face MCP `Server` with injectable bot runner seam. */
export function createDsiFaceServer(deps: DsiFaceServerDeps = {}): Server {
	const runBot = deps.runBot ?? ((face, input) => runBotFloorCli(face, input));
	const browse = deps.callBrowse ?? callBrowse;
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
		// ADR-0124: the Face door to the Mac's Chrome. Sits BEFORE the bot-face
		// check so `browse` never falls into the CLI path. The result is returned
		// AS-IS — content (text + image blocks), structuredContent, isError.
		if (name === 'browse') {
			// ADR-0137 D3: a dsi-k door never drives the one Chrome — honest isError, naming the door that does.
			if (!browseIsPinnedHere()) {
				return { content: [{ type: 'text', text: BROWSE_PINNED_TEXT }], isError: true };
			}
 			const result = await browse(args ?? {});
 			// Same wire shape as the SDK's CallToolResult; the handler's declared
 			// union is narrower about `_meta` than the verbatim child result is.
 			return result as CallToolResult;
		}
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
