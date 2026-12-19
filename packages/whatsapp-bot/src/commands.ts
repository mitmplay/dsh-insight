/**
 * commands — THE command list of the WhatsApp door (ADR-0098 D5: the Telegram vocabulary minus the
 * menu, '/skills' exactly as ADR-0092 D4 wrote it). One owner, three readers, zero typists: the
 * router's branches (pinned: every row is routed), the 'unknown command' hint, the README table
 * (pinned by tests/commands.test.ts). Pure — nothing here knows Baileys.
 */

export interface CommandRow {
	command: string;
	description: string;
}

/** README order. '/1' stands for the /N pattern — the hint and README keep the '/N' spelling. */
export const COMMANDS: readonly CommandRow[] = [
	{ command: '/id', description: 'print the chat id and your WhatsApp id' },
	{ command: '/new', description: "fresh session in the chat's current cwd (--coder: build it from bot-coder)" },
	{ command: '/ws', description: 'set the cwd for the next /new (never moves a live session)' },
	{ command: '/status', description: 'is the agent running?' },
	{ command: '/cancel', description: 'stop the running turn' },
	{ command: '/skills', description: "list the host's skills for this chat's session, or run one: /skills <name> [args] (ADR-0092)" },
	{ command: '/ctx', description: 'context load of this session; /ctx rotate starts a fresh one' },
	{ command: '/notebook', description: 'on/off/every <Nm|Nh> <task>: GOAL.md + STATE.md, rotate at threshold, bot-owned beat (ADR-0133)' },
	{ command: '/1', description: 'answer the pending question with option 1 (/2, /3 …)' }
];

export const PATTERN_COMMAND = '/N';

/**
 * `/new [--coder]` (ADR-0104 D5 on this door too, ADR-0105 D10). The WhatsApp face's own copy
 * of three small exports — the bot packages ship alone and cannot import each other; this
 * is the accepted cost of the second door (ADR-0105 D10). Mirrors telegram-bot/src/index.ts.
 */
export const NEW_USAGE = 'usage: /new [--coder]';
export const CODER_PRESET = 'bot-coder';

export function parseNewArg(arg: string): { preset: string | undefined } | { usage: string } {
	if (arg.length === 0) return { preset: undefined };
	if (arg === '--coder') return { preset: CODER_PRESET };
	return { usage: NEW_USAGE };
}


/** 'unknown command — /id /new … /N /skills' — derived, never typed (ADR-0092 D2). */
export function unknownCommandHint(): string {
	const names = COMMANDS.map((c) => c.command).filter((c) => c !== '/1');
	return 'unknown command — ' + [...names, PATTERN_COMMAND].join(' '); // ADR-0133: /N closes the line
}

export type Classified =
	| { kind: 'command'; name: string; arg: string }
	| { kind: 'pattern'; option: number; arg: string }
	| { kind: 'unknown'; name: string }
	| { kind: 'prompt' };

const COMMAND_NAMES = new Set(COMMANDS.map((c) => c.command));

/**
 * text → what it is. A leading '/word' is a command (or the /N pattern, or unknown — ADR-0092 D4:
 * a slash word that is not a command is NEVER a prompt); everything else is a prompt, verbatim.
 */
export function classify(text: string): Classified {
	const trimmed = text.trim();
	const m = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
	if (!m) return { kind: 'prompt' };
	const name = '/' + (m[1] ?? '');
	const arg = (m[2] ?? '').trim();
	if (COMMAND_NAMES.has(name)) return { kind: 'command', name, arg };
	const n = /^\/([1-9]\d*)$/.exec(name);
	if (n?.[1]) return { kind: 'pattern', option: Number(n[1]), arg };
	return { kind: 'unknown', name };
}
