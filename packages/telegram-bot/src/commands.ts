/**
 * commands — THE command list (ADR-0092 D2). One owner, five readers, zero
 * typists: the Telegram menu (pushed at boot by index.ts pushCommandMenu),
 * the `unknown command` hint, the /start + /help greeting (ADR-0130 D2), the README
 * table (pinned by tests/commands.test.ts) and the router's `switch` (pinned: every
 * entry is routed). Pure — no grammy runtime, no side effects; nothing here knows
 * Telegram's API beyond BotCommand's shape.
 */
import type { BotCommand } from 'grammy/types';

export interface CommandRow {
	command: string;
	description: string;
}

/** README order. `/1` stands for the /N pattern (D3) — the hint and README keep the `/N` spelling. */
export const COMMANDS: readonly CommandRow[] = [
	{ command: '/id', description: 'print the chat id and your user id' },
	{ command: '/new', description: "fresh session in the chat's current cwd (--coder: build it from bot-coder)" },
	{ command: '/ws', description: 'set the cwd for the next /new (never moves a live session)' },
	{ command: '/status', description: 'is the agent running?' },
	{ command: '/cancel', description: 'stop the running turn' },
	{ command: '/skills', description: "list the host's skills for this chat's session, or run one: /skills <name> [args] (ADR-0092)" },
	{ command: '/ctx', description: "context load of this session; /ctx rotate starts a fresh one" },
	{ command: '/notebook', description: 'on/off/every <Nm|Nh> <task>: GOAL.md + STATE.md, rotate at threshold, bot-owned beat' },
	{ command: '/1', description: 'answer the pending question with option 1 (/2, /3 …)' }
];

export const PATTERN_COMMAND = '/N';

/** The rows as Telegram's setMyCommands takes them: the command without its slash (D1). */
export function menuCommands(): BotCommand[] {
	return COMMANDS.map((c) => ({ command: c.command.slice(1), description: c.description }));
}

/** `unknown command — /id /new … /N /skills` — derived, never typed (D2). */
export function unknownCommandHint(): string {
	const names = COMMANDS.map((c) => c.command).filter((c) => c !== '/1');
	return `unknown command — ${[...names, PATTERN_COMMAND].join(' ')}`; // ADR-0133: /N closes the line
}

/** The first line of the greeting — the only typed text on that path (ADR-0130 D2). */
export const START_HEAD = 'hello — this chat is bridged to your DSI floor. send a message to talk to the agent, or type a command:';

/** The greeting `/start` and `/help` answer (ADR-0130 D2) — derived from COMMANDS, never typed. */
export function startGreeting(): string {
	return [START_HEAD, ...COMMANDS.map((c) => `${c.command === '/1' ? PATTERN_COMMAND : c.command} — ${c.description}`)].join('\n');
}
