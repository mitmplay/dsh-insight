/**
 * Face bot CLI runner (ADR-0122 D2).
 *
 * Pure Node boundary executing the Face machine's own `dsi-whatsapp` /
 * `dsi-telegram` floor CLI with strict allow-list validation, shell-free
 * `execFile`, deterministic binary resolution (`PATH` -> repo dist fallback),
 * and Face-local `DSI_UI` + `DSI_CONFIG_PATH` env stamping.
 *
 * Module boundary: MUST NOT import `@sveltejs/kit` or `@modelcontextprotocol/sdk`.
 */

import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// ADR-0133 Amendment 2 (D14): the cadence args' rules are the CLI's own — one regex for both doors into the bot.
import { CHAT_ID_RE, EVERY_RE, TASK_MAX } from '@deepseek-insight/chat-bridge/floor-plan.js';
import { dsiSettingsPath } from '../settings-document';
import { dsiHome } from '../settings-home';

export type BotFace = 'whatsapp' | 'telegram';
export type BotVerb = 'status' | 'probe' | 'on' | 'off' | 'pair' | 'unpair' | 'cadence' | 'ctx';
export type BotRunnerErrorCode = 'invalid-args' | 'cli-missing' | 'timeout' | 'exec-error';

export const BOT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const ALLOW_NUM_RE = /^[1-9][0-9]{3,19}$/;
export const BOT_CLI_TIMEOUT_MS = 45_000;
export const BOT_CLI_MAX_BUFFER = 256 * 1024;

// ADR-0132 D1: `probe` is allowed on both faces — a report (preset list + profile mounts), it opens no session and spawns nothing.
// ADR-0133 Amendment 2 (D14): `cadence` — the model's hand; the bot's own writer does the write.
// Amendment 2 (D17): `ctx` — the read beside the write: a chat's /ctx line.
const WHATSAPP_VERBS: readonly BotVerb[] = ['status', 'probe', 'on', 'off', 'pair', 'unpair', 'cadence', 'ctx'];
const TELEGRAM_VERBS: readonly BotVerb[] = ['status', 'probe', 'on', 'off', 'cadence', 'ctx'];

export interface ValidatedBotRequest {
	face: BotFace;
	verb: BotVerb;
	bot?: string;
	slot?: number;
	allow?: string[];
	preset?: string;
	/** cadence only (ADR-0133 Amendment 2, D14): the chat id as the bot keys it. */
	chat?: string;
	/** cadence only: `<Nm|Nh>` or `off` (lower-cased); the bot's parser judges the interval. */
	every?: string;
	/** cadence only: the task in the user's words. */
	task?: string;
}

export type ValidateBotResult =
	| { ok: true; value: ValidatedBotRequest }
	| { ok: false; error: string };

export interface ResolvedBotCli {
	command: string;
	prefixArgs: string[];
}

export interface ResolveBotCliSeams {
	which?: (bin: string) => string | null;
	exists?: (path: string) => boolean;
	cwd?: string;
	execPath?: string;
}

export interface ExecBotOptions {
	env: Record<string, string | undefined>;
	timeout: number;
	maxBuffer: number;
}

export interface ExecBotResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut?: boolean;
	errorMessage?: string;
}

export interface RunBotSeams extends ResolveBotCliSeams {
	env?: Record<string, string | undefined>;
	settingsPath?: string;
	exec?: (command: string, args: string[], opts: ExecBotOptions) => Promise<ExecBotResult>;
}

export interface BotCliResult {
	ok: boolean;
	exitCode: number | null;
	output: string;
	stderr: string;
	errorCode?: BotRunnerErrorCode;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate face + tool input strictly against the allow-list before touching the OS. */
export function validateBotRequest(face: unknown, input: unknown): ValidateBotResult {
	if (face !== 'whatsapp' && face !== 'telegram') {
		return { ok: false, error: `unsupported bot face: ${String(face)} (expected whatsapp or telegram)` };
	}
	if (input !== undefined && input !== null && !isPlainRecord(input)) {
		return { ok: false, error: 'invalid arguments: expected an object' };
	}
	const raw: Record<string, unknown> = isPlainRecord(input) ? input : {};

	const verbRaw = raw.verb === undefined ? 'status' : raw.verb;
	const allowedVerbs = face === 'whatsapp' ? WHATSAPP_VERBS : TELEGRAM_VERBS;
	if (typeof verbRaw !== 'string' || !allowedVerbs.includes(verbRaw as BotVerb)) {
		return {
			ok: false,
			error: `invalid verb for ${face}: ${String(verbRaw)} (allowed: ${allowedVerbs.join(', ')})`
		};
	}
	const verb = verbRaw as BotVerb;

	const value: ValidatedBotRequest = { face, verb };

	if (raw.bot !== undefined) {
		if (typeof raw.bot !== 'string' || !BOT_NAME_RE.test(raw.bot)) {
			return {
				ok: false,
				error: `invalid bot name "${String(raw.bot)}" (must match ${BOT_NAME_RE.source})`
			};
		}
		value.bot = raw.bot;
	}

	if (raw.slot !== undefined) {
		if (typeof raw.slot !== 'number' || !Number.isInteger(raw.slot) || raw.slot < 1 || raw.slot > 9) {
			return { ok: false, error: `invalid slot "${String(raw.slot)}" (must be an integer 1..9)` };
		}
		value.slot = raw.slot;
	}

	// ADR-0133 Amendment 2 (D14/D17): --chat belongs to `cadence` and `ctx`, --every / --task to `cadence` only.
	for (const key of ['every', 'task'] as const) {
		if (raw[key] !== undefined && verb !== 'cadence') {
			return { ok: false, error: `\`${key}\` is only supported for ${face} cadence` };
		}
	}
	if (verb === 'cadence') {
		if (value.bot === undefined) return { ok: false, error: 'cadence needs bot — the declared bot name' };
		if (raw.chat === undefined) return { ok: false, error: 'cadence needs chat — the chat id /id answers in that chat' };
		if (raw.every === undefined) return { ok: false, error: 'cadence needs every — <Nm|Nh>, or off' };
	}
	if (raw.chat !== undefined && verb !== 'cadence' && verb !== 'ctx') {
		return { ok: false, error: `\`chat\` is only supported for ${face} cadence and ctx` };
	}
	if (verb === 'ctx') {
		// Amendment 2 (D17): the read needs the bot and the chat, nothing else.
		if (value.bot === undefined) return { ok: false, error: 'ctx needs bot — the declared bot name' };
		if (raw.chat === undefined) return { ok: false, error: 'ctx needs chat — the chat id /id answers in that chat' };
	}
	if (raw.chat !== undefined) {
		if (typeof raw.chat !== 'string' || !CHAT_ID_RE.test(raw.chat)) {
			return {
				ok: false,
				error: `invalid chat "${String(raw.chat)}" (digits on Telegram, a jid like 1@s.whatsapp.net on WhatsApp; matching ${CHAT_ID_RE.source})`
			};
		}
		value.chat = raw.chat;
	}
	if (raw.every !== undefined) {
		if (typeof raw.every !== 'string' || !EVERY_RE.test(raw.every)) {
			return { ok: false, error: `invalid every "${String(raw.every)}" (must be <Nm|Nh> or off, e.g. 5m, 1h)` };
		}
		value.every = raw.every.toLowerCase();
	}
	if (raw.task !== undefined) {
		if (typeof raw.task !== 'string' || raw.task.trim().length === 0 || raw.task.length > TASK_MAX) {
			return { ok: false, error: `invalid task (1–${TASK_MAX} characters)` };
		}
		value.task = raw.task.trim();
	}

	if (raw.allow !== undefined) {
		if (face !== 'whatsapp' || verb !== 'pair') {
			return { ok: false, error: '`allow` is only supported for whatsapp pair' };
		}
		if (!Array.isArray(raw.allow)) {
			return { ok: false, error: 'invalid allow: expected an array of phone numbers (digits only)' };
		}
		const allow: string[] = [];
		for (const item of raw.allow) {
			if (typeof item !== 'string' || !ALLOW_NUM_RE.test(item)) {
				return {
					ok: false,
					error: `invalid allow number "${String(item)}" (digits only, no +, matching ${ALLOW_NUM_RE.source})`
				};
			}
			allow.push(item);
		}
		if (allow.length > 0) value.allow = allow;
	}

	if (raw.preset !== undefined) {
		if (face !== 'whatsapp' || verb !== 'pair') {
			return { ok: false, error: '`preset` is only supported for whatsapp pair' };
		}
		if (typeof raw.preset !== 'string' || !BOT_NAME_RE.test(raw.preset)) {
			return {
				ok: false,
				error: `invalid preset "${String(raw.preset)}" (must match ${BOT_NAME_RE.source})`
			};
		}
		value.preset = raw.preset;
	}

	return { ok: true, value };
}

/** Build the clean argv array for `dsi-<face>` / `floor-cli.js` (never a shell string). */
export function buildBotCliArgs(req: ValidatedBotRequest): string[] {
	const args: string[] = [req.verb];
	if (req.bot !== undefined) args.push('--bot', req.bot);
	if (req.chat !== undefined) args.push('--chat', req.chat);
	if (req.every !== undefined) args.push('--every', req.every);
	if (req.task !== undefined) args.push('--task', req.task);
	if (req.allow !== undefined) {
		for (const num of req.allow) {
			args.push('--allow', num);
		}
	}
	if (req.preset !== undefined) args.push('--preset', req.preset);
	if (req.slot !== undefined) args.push('--slot', String(req.slot));
	return args;
}

/** Stamp Face-local `DSI_UI`, `DSI_CONFIG_PATH` and `DSI_HOME` (ADR-0136 D4) so bots always dial this Face loopback and write into this floor's home. */
export function faceLocalEnv(
	env: Record<string, string | undefined> = process.env,
	settingsPath: string = dsiSettingsPath()
): Record<string, string | undefined> {
	const port = env.PORT?.trim() || '5174';
	const dsiUi = env.DSI_UI?.trim() || `http://127.0.0.1:${port}`;
	return {
		...env,
		DSI_UI: dsiUi,
		DSI_CONFIG_PATH: settingsPath,
		DSI_HOME: env.DSI_HOME ?? dsiHome()
	};
}

function defaultWhich(bin: string): string | null {
	try {
		const finder = process.platform === 'win32' ? 'where' : 'which';
		const raw = execFileSync(finder, [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
		const first = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0);
		return first ?? null;
	} catch {
		return null;
	}
}

/** Resolve `dsi-<face>` on PATH first, then repo `packages/<face>-bot/dist/floor-cli.js`. */
export function resolveBotCli(face: BotFace, seams: ResolveBotCliSeams = {}): ResolvedBotCli | null {
	const whichFn = seams.which ?? defaultWhich;
	const bin = `dsi-${face}`;
	const onPath = whichFn(bin)?.trim();
	if (onPath) {
		return { command: onPath, prefixArgs: [] };
	}
	const cwd = seams.cwd ?? process.cwd();
	const existsFn = seams.exists ?? existsSync;
	const fallback = join(cwd, 'packages', `${face}-bot`, 'dist', 'floor-cli.js');
	if (existsFn(fallback)) {
		return { command: seams.execPath ?? process.execPath, prefixArgs: [fallback] };
	}
	return null;
}

function defaultExec(command: string, args: string[], opts: ExecBotOptions): Promise<ExecBotResult> {
	return new Promise((resolve) => {
		execFile(
			command,
			args,
			{
				env: opts.env,
				timeout: opts.timeout,
				maxBuffer: opts.maxBuffer,
				shell: false,
				encoding: 'utf8'
			},
			(err, stdout, stderr) => {
				const out = typeof stdout === 'string' ? stdout : '';
				const errOut = typeof stderr === 'string' ? stderr : '';
				if (!err) {
					resolve({ exitCode: 0, stdout: out, stderr: errOut });
					return;
				}
				const timedOut = err.killed === true || err.code === 'ETIMEDOUT';
				const exitCode = typeof err.code === 'number' ? err.code : null;
				resolve({
					exitCode,
					stdout: out,
					stderr: errOut,
					timedOut,
					errorMessage: err.message
				});
			}
		);
	});
}

function cliMissingHint(face: BotFace): string {
	const flag = face === 'whatsapp' ? '--wa' : '--tg';
	return `dsi-${face} CLI not found on this Face machine. Launch DSI with \`dsi web ${flag}\` or install \`@deepseek-insight/${face}-bot\` on the Face machine.`;
}

/** Validate, resolve, and execute the Face bot floor CLI without a shell. */
export async function runBotFloorCli(
	face: BotFace,
	input: unknown,
	seams: RunBotSeams = {}
): Promise<BotCliResult> {
	const validated = validateBotRequest(face, input);
	if (!validated.ok) {
		return {
			ok: false,
			exitCode: null,
			output: validated.error,
			stderr: '',
			errorCode: 'invalid-args'
		};
	}
	const resolved = resolveBotCli(validated.value.face, seams);
	if (resolved === null) {
		return {
			ok: false,
			exitCode: null,
			output: cliMissingHint(validated.value.face),
			stderr: '',
			errorCode: 'cli-missing'
		};
	}
	const args = [...resolved.prefixArgs, ...buildBotCliArgs(validated.value)];
	const env = faceLocalEnv(seams.env ?? process.env, seams.settingsPath ?? dsiSettingsPath());
	const execFn = seams.exec ?? defaultExec;
	const res = await execFn(resolved.command, args, {
		env,
		timeout: BOT_CLI_TIMEOUT_MS,
		maxBuffer: BOT_CLI_MAX_BUFFER
	});
	const stdout = res.stdout.trimEnd();
	const stderr = res.stderr.trimEnd();
	if (res.timedOut) {
		const detail = [
			`dsi-${validated.value.face} ${validated.value.verb} timed out after ${BOT_CLI_TIMEOUT_MS / 1000}s`,
			stdout,
			stderr
		].filter(Boolean).join('\n');
		return {
			ok: false,
			exitCode: null,
			output: detail,
			stderr,
			errorCode: 'timeout'
		};
	}
	if (res.exitCode === 0) {
		return {
			ok: true,
			exitCode: 0,
			output: stdout || stderr,
			stderr
		};
	}
	const combined = [stdout, stderr].filter(Boolean).join('\n');
	return {
		ok: false,
		exitCode: res.exitCode,
		output: combined || res.errorMessage || `dsi-${validated.value.face} exited with code ${String(res.exitCode)}`,
		stderr,
		errorCode: 'exec-error'
	};
}
