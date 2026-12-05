/**
 * telegram-bot entry (ADR-0090 D3/D4) — grammY long-poll, allow-list gate,
 * command router. The ONLY module that knows grammY. `routeUpdate` is pure
 * over injected deps so the behaviour is testable without Telegram.
 *
 * The command vocabulary lives in commands.ts (ADR-0092 D2 — the one list,
 * pushed to Telegram at boot and mirrored by the README table):
 *   /id /new /ws /status /cancel /N   as before (ADR-0090 D4/D8)
 *   /skills [name [args]]             the skill door: bare lists the host catalog; with a
 *                                     name it forwards /name args as a prompt (ADR-0092 D4-D8)
 *   any other slash                    the unknown-command hint
 *   anything else                     a prompt (text, photo, document)
 * Replies go out through telegram-out's seam (ADR-0097 D5): every command reply
 * stays plain one-argument text; only streamReply attaches rendered HTML.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bot, type Context } from 'grammy';
import type { BotCommand } from 'grammy/types';
import YAML from 'yaml';

import { chatMapPathFor, DEFAULT_BOT_NAME, parseBots, selectBot, type BotSpec } from '@deepseek-insight/chat-bridge/bots-config.ts';

import { shapeAttachments, TELEGRAM_FILE_CAP_BYTES, type TelegramMediaLoader } from './attachments.ts';
import { get, keyOf, loadChatMap, saveChatMap, setCwd, setSession, type ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { createDsiClient, DsiClientError, type DsiClient, type DsiSkillRow } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { peekSlotFromStamp } from '@deepseek-insight/chat-bridge/slot.ts';
import { startStatusListener, type BotStatus } from '@deepseek-insight/chat-bridge/status-listener.ts';

import { menuCommands, unknownCommandHint } from './commands.ts';
import { splitMessage, streamReply, type TelegramOut } from './reply-stream.ts';
import { createTelegramOut } from './telegram-out.ts';

/**
 * The telegram: section of ~/.dsi/settings.yaml. `bots` is every declared bot
 * (ADR-0100 D1); `token` is the ONE bridge token, shared by every bot and both
 * faces. `botToken` / `allowUserIds` are the flat view of the `default` bot —
 * the shape DSI's telegram-config.ts reads, unchanged for a single-bot install.
 */
export interface TelegramSettings {
	botToken: string;
	allowUserIds: number[];
	token: string;
	bots: BotSpec[];
	/** The blueprint of the bot this process is (ADR-0100 D3); absent = the host's default. */
	agentPreset?: string;
}

/** The per-bot view a router needs: this bot's token, ITS allow-list and its blueprint. */
export type BotSettings = Pick<TelegramSettings, 'botToken' | 'allowUserIds' | 'token' | 'agentPreset'>;

export const DEFAULT_SETTINGS_PATH = join(homedir(), '.dsi', 'settings.yaml');
/** The default bot's chat map — the path is the face's, the file format chat-bridge's (ADR-0098 D1). A named bot's is chatMapPathFor(name). */
export const CHAT_MAP_PATH = chatMapPathFor(DEFAULT_BOT_NAME, homedir());
/**
 * No default DSI_URL (ADR-0091 D3): the stamp names the floor — a bot without
 * one is a bot guessing. This line is the boot error when DSI_URL is missing.
 */
export const MISSING_DSI_URL_LINE =
	'[telegram-bot] not starting: DSI_URL is unset — your floor stamps every session with DSI_UI (http://127.0.0.1:5x75 dev / 5x74 build); start the bot with the dsi-telegram skill (--on), or pass DSI_URL=<DSI_UI> explicitly';
export const NOT_AUTHORIZED = 'Not authorized.';
export const NOTHING_TO_ANSWER = 'nothing to answer';

/**
 * Missing file / unparseable YAML → empty defaults; the boot step owns the clear
 * error. The bots themselves come from chat-bridge's one reader (ADR-0100 D1):
 * a flat block is the `default` alias, parsed exactly as the old reader did
 * (numeric-string ids coerced, the rest dropped) — a malformed `bots[]` throws
 * BotsConfigError naming the bot, so `floor on` dies loud too.
 */
export function readTelegramSettings(path = DEFAULT_SETTINGS_PATH): TelegramSettings {
	let doc: Record<string, unknown> = {};
	try {
		doc = (YAML.parse(readFileUtf8(path)) ?? {}) as Record<string, unknown>;
	} catch {
		doc = {};
	}
	const rec = (doc['telegram'] ?? {}) as Record<string, unknown>;
	const bots = parseBots(doc, 'telegram', 'telegram-bot');
	const flat = bots.find((b) => b.name === DEFAULT_BOT_NAME) ?? bots[0]!;
	return {
		botToken: flat.botToken,
		allowUserIds: flat.allowUserIds,
		token: typeof rec['token'] === 'string' ? rec['token'] : '',
		bots
	};
}

/** `--bot <name>` or `--bot=<name>` from the process argv (ADR-0100 D2); absent = the default bot. */
export function botNameFromArgv(argv: readonly string[]): string {
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === '--bot') return argv[i + 1] ?? '';
		if (a.startsWith('--bot=')) return a.slice('--bot='.length);
	}
	return DEFAULT_BOT_NAME;
}

/** Everything that makes THIS process one particular bot (ADR-0100 D1/D2). */
export interface BootIdentity {
	name: string;
	spec: BotSpec;
	chatMapPath: string;
	/** DSI_TELEGRAM_PORT verbatim; 0/unset → no listener. */
	port: string | undefined;
	status: BotStatus & { bot: string };
	/** The boot log line's bracket: `(bot: ops; …)`. */
	label: string;
}

/**
 * Which bot this process is: the named entry of `bots[]` (dies loud naming it
 * when it is not declared), ITS chat map, ITS status port and the status body
 * the listener answers with. Pure over its inputs — boot.test.ts reads it
 * without booting Telegram.
 */
export function bootIdentity(argv: readonly string[], env: NodeJS.ProcessEnv, settingsPath: string, settings: TelegramSettings, home: string = homedir()): BootIdentity {
	const name = botNameFromArgv(argv);
	const { spec } = selectBot(settings.bots, name, 'telegram-bot');
	const slotEnv = env['DSI_SLOT'];
	const slot =
		slotEnv !== undefined && slotEnv.trim() !== '' && /^[1-9]$/.test(slotEnv.trim())
			? Number(slotEnv)
			: (peekSlotFromStamp(env['DSI_URL'])?.slot ?? null);
	return {
		name,
		spec,
		chatMapPath: chatMapPathFor(name, home),
		port: env['DSI_TELEGRAM_PORT'],
		status: { slot, pid: process.pid, upstream: env['DSI_URL'] === undefined ? '' : env['DSI_URL'], startedAt: new Date().toISOString(), allowCount: spec.allowUserIds.length, bot: name },
		label: `bot: ${name}`
	};
}

function readFileUtf8(path: string): string {
	// Imported lazily so the pure router never touches the fs.
	return readFileSync(path, 'utf-8');
}

/** The grammY-agnostic update shape `routeUpdate` consumes (a subset of Message). */
export interface BotUpdate {
	from: { id: number };
	chat: { id: number };
	text?: string;
	caption?: string;
	photo?: Array<{ file_id: string }>;
	document?: { file_id: string; mime_type?: string; file_name?: string; file_size?: number };
}

export interface BotDeps {
	/** The per-bot view (ADR-0100 D1): this bot's token, ITS allow-list, and its preset when it has one. */
	settings: BotSettings;
	client: DsiClient;
	map: ChatMap;
	save(map: ChatMap): void;
	chatId: number;
	out: TelegramOut;
	load: TelegramMediaLoader;
	/** Seam for tests; defaults to streamReply. */
	stream?: typeof streamReply;
}

function replyText(deps: BotDeps, text: string): Promise<unknown> {
	return deps.out.sendMessage(text);
}

/** A reply that may exceed Telegram's limit: splitMessage parts, sent in order (D8). */
async function replyLong(deps: BotDeps, text: string): Promise<void> {
	for (const part of splitMessage(text)) await deps.out.sendMessage(part);
}

/** The host's busy code (dsh-rpc SUBAGENT_REJECTION_CODES) → one honest line, no retry. */
function busyLine(err: unknown): string | null {
	if (err instanceof DsiClientError && (err.code === 'session/agent-busy' || err.status === 502)) {
		return 'The agent is busy — try again shortly, or /cancel.';
	}
	return null;
}

/**
 * A new session for this chat's cwd, built from THIS bot's blueprint when it
 * names one (ADR-0100 D3). No preset → the one-argument call, byte-identical
 * to before.
 */
async function newSession(deps: BotDeps, cwd: string): Promise<string> {
	const preset = deps.settings.agentPreset;
	return (await (preset === undefined ? deps.client.createSession(cwd) : deps.client.createSession(cwd, preset))).sessionId;
}

/** Build the /N payload for the first pending QUESTION: its Nth option's label. */
export function optionAnswerPayload(
	pending: ReadonlyArray<{ rpcId: string; kind: string; body: Record<string, unknown> }>,
	n: number
): { rpcId: string; payload: Record<string, unknown>; label: string } | null {
	for (const frame of pending) {
		if (frame.kind !== 'question') continue;
		const questions = Array.isArray(frame.body['questions']) ? (frame.body['questions'] as unknown[]) : [];
		const q = questions[0] as { id?: unknown; options?: unknown } | undefined;
		if (!q) return null;
		const options = Array.isArray(q.options) ? (q.options as Array<{ label?: unknown }>) : [];
		const opt = options[n - 1];
		const label = opt && typeof opt.label === 'string' ? opt.label : undefined;
		if (label === undefined) return null;
		const id = typeof q.id === 'string' ? q.id : '';
		return { rpcId: frame.rpcId, payload: { answers: [{ id, selected: [label] }] }, label };
	}
	return null;
}

/** The skill list, one line per skill: `/name — description` (first line, cut at 120), host order (ADR-0092 D8). */
export const SKILL_LINE_MAX = 120;
export function formatSkillList(skills: readonly DsiSkillRow[]): string {
	if (skills.length === 0) return 'no skills available';
	return skills
		.map((s) => {
			const firstLine = s.description.split('\n')[0] ?? '';
			return `/${s.name} — ${firstLine.slice(0, SKILL_LINE_MAX)}`;
		})
		.join('\n');
}

/** Exact, case-insensitive name match against the catalog — the host's own semantics (ADR-0092 D6). */
export function matchSkill(skills: readonly DsiSkillRow[], name: string): DsiSkillRow | undefined {
	const wanted = name.toLowerCase();
	return skills.find((s) => s.name.toLowerCase() === wanted);
}

/** The prompt tail the plain-prompt path and a skill run share: prompt → busy line → stream (ADR-0090 D6 / ADR-0092 D6). */
async function promptAndStream(
	deps: BotDeps,
	sessionId: string,
	input: Parameters<DsiClient['prompt']>[1]
): Promise<void> {
	try {
		await deps.client.prompt(sessionId, input);
	} catch (err) {
		const busy = busyLine(err);
		if (busy) {
			await replyText(deps, busy);
			return;
		}
		throw err;
	}
	await (deps.stream ?? streamReply)({ client: deps.client, sessionId, out: deps.out });
}

/** `/skills` — the single door (ADR-0092 D4-D8): lazy session, catalog per invocation, list or run. */
async function skillsCommand(deps: BotDeps, arg: string): Promise<void> {
	const { client, map } = deps;
	// D7: no session → create one in the chat's cwd before the catalog read (the prompt path's own rule).
	const rec = get(map, deps.chatId);
	let sessionId = rec.sessionId;
	if (sessionId === null) {
		sessionId = await newSession(deps, rec.cwd);
		setSession(map, deps.chatId, sessionId);
		deps.save(map);
	}

	// D5: one read per invocation through the composer's own route; a failure is one line, no retry.
	let cat: Awaited<ReturnType<DsiClient['catalog']>>;
	try {
		cat = await client.catalog(sessionId);
	} catch (err) {
		if (err instanceof DsiClientError) {
			await replyText(deps, `skills unavailable (DSI ${err.status} ${err.code})`);
			return;
		}
		throw err;
	}

	if (arg.length === 0) {
		await replyLong(deps, formatSkillList(cat.skills));
		return;
	}

	const [name = '', ...rest] = arg.split(/\s+/);
	const skill = matchSkill(cat.skills, name);
	if (!skill) {
		await replyText(deps, 'unknown skill — /skills to list');
		return;
	}
	// D6: forward verbatim in the catalog's spelling; the host injects the body.
	await promptAndStream(deps, sessionId, { text: `/${skill.name}${rest.length > 0 ? ` ${rest.join(' ')}` : ''}` });
}

/** Pure router: one update → zero or more DSI calls → zero or more replies. */
export async function routeUpdate(update: BotUpdate, deps: BotDeps): Promise<void> {
	if (!deps.settings.allowUserIds.includes(update.from.id)) {
		await replyText(deps, NOT_AUTHORIZED);
		return;
	}
	const { client, map } = deps;
	const rec = get(map, deps.chatId);
	const raw = (update.text ?? update.caption ?? '').trim();
	const hasMedia = update.photo !== undefined || update.document !== undefined;

	if (raw.startsWith('/')) {
		const [head = '', ...rest] = raw.split(/\s+/);
		const arg = rest.join(' ').trim();
		const command = head.replace(/@\S+$/, '').toLowerCase(); // strip @botname
		switch (command) {
			case '/id':
				await replyText(deps, `chat id: ${deps.chatId}\nuser id: ${update.from.id}`);
				return;
			case '/new': {
				const sessionId = await newSession(deps, rec.cwd);
				setSession(map, deps.chatId, sessionId);
				deps.save(map);
				await replyText(deps, `new session in ${rec.cwd}`);
				return;
			}
			case '/ws': {
				if (arg.length === 0) {
					await replyText(deps, `usage: /ws <path>  (current: ${rec.cwd})`);
					return;
				}
				setCwd(map, deps.chatId, arg); // D8: cwd only — the live session is untouched
				deps.save(map);
				await replyText(deps, `workspace set to ${arg} — applies to /new`);
				return;
			}
			case '/status': {
				if (rec.sessionId === null) {
					await replyText(deps, 'no session yet — send a message or /new');
					return;
				}
				const poll = await client.events(rec.sessionId, -1);
				await replyText(deps, `running: ${poll.running}`);
				return;
			}
			case '/cancel': {
				if (rec.sessionId === null) {
					await replyText(deps, 'no session yet');
					return;
				}
				const r = await client.cancel(rec.sessionId);
				await replyText(deps, r.accepted ? 'cancel sent' : 'nothing to cancel');
				return;
			}
			case '/skills':
				await skillsCommand(deps, arg);
				return;
			default: {
				const m = /^\/(\d{1,2})$/.exec(command);
				if (!m) {
					await replyText(deps, unknownCommandHint());
					return;
				}
				if (rec.sessionId === null) {
					await replyText(deps, NOTHING_TO_ANSWER);
					return;
				}
				const poll = await client.events(rec.sessionId, -1);
				const answer = optionAnswerPayload(poll.pendingAnswers, Number(m[1]));
				if (!answer) {
					await replyText(deps, NOTHING_TO_ANSWER);
					return;
				}
				await client.respond(rec.sessionId, answer.rpcId, answer.payload);
				await replyText(deps, `answered: ${answer.label}`);
				return;
			}
		}
	}

	if (raw.length === 0 && !hasMedia) {
		await replyText(deps, 'empty message');
		return;
	}

	// Ensure a session (first touch creates one in the chat's cwd).
	let sessionId = rec.sessionId;
	if (sessionId === null) {
		sessionId = await newSession(deps, rec.cwd);
		setSession(map, deps.chatId, sessionId);
		deps.save(map);
	}

	let images: Parameters<DsiClient['prompt']>[1]['images'] = [];
	let text = raw;
	if (hasMedia) {
		const photoSizes = update.photo ?? [];
		const shaped = await shapeAttachments({
			photo: photoSizes.length > 0 ? { fileId: photoSizes[photoSizes.length - 1]!.file_id } : undefined,
			document: update.document
				? {
						fileId: update.document.file_id,
						mimeType: update.document.mime_type,
						fileName: update.document.file_name,
						fileSize: update.document.file_size
					}
				: undefined,
			caption: raw,
			client,
			sessionId,
			load: deps.load
		});
		images = shaped.images;
		text = shaped.text;
	}

	await promptAndStream(deps, sessionId, { text, ...(images.length > 0 ? { images } : {}) });
}

/** The Telegram API surface pushCommandMenu needs — bot.api satisfies it; a fake does too. */
export interface MenuApi {
	setMyCommands(commands: readonly BotCommand[]): Promise<true>;
}

/**
 * Declare the command list to Telegram (ADR-0092 D1): ONE setMyCommands per boot, default
 * scope, before bot.start. A failed push logs one line and resolves false — it never
 * throws, so a Telegram hiccup cannot keep the phone door from opening.
 */
export async function pushCommandMenu(api: MenuApi, log: (line: string) => void = console.error): Promise<boolean> {
	try {
		await api.setMyCommands(menuCommands());
		return true;
	} catch (err) {
		log(`[telegram-bot] menu push failed (${err instanceof Error ? err.message : String(err)})`);
		return false;
	}
}

/** grammY Message → the router's update shape. */
export function toBotUpdate(ctx: Context & { msg?: Record<string, unknown> }): BotUpdate | null {
	const msg = ctx.msg as
		| {
				from?: { id: number };
				chat: { id: number };
				text?: string;
				caption?: string;
				photo?: Array<{ file_id: string }>;
				document?: { file_id: string; mime_type?: string; file_name?: string; file_size?: number };
		  }
		| undefined;
	if (!msg || !msg.from) return null;
	return {
		from: { id: msg.from.id },
		chat: { id: msg.chat.id },
		...(msg.text === undefined ? {} : { text: msg.text }),
		...(msg.caption === undefined ? {} : { caption: msg.caption }),
		...(msg.photo === undefined ? {} : { photo: msg.photo }),
		...(msg.document === undefined ? {} : { document: msg.document })
	};
}

/** Telegram file download (Telegram's API — the DSI door is dsi-client). Cap 20 MB. */
export function telegramMediaLoader(bot: Bot, token: string): TelegramMediaLoader {
	return async (fileId) => {
		const file = await bot.api.getFile(fileId);
		if (!file.file_path) throw new Error('Telegram returned no file_path');
		const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
		if (!res.ok) throw new Error(`Telegram file download failed (${res.status})`);
		const bytes = Buffer.from(await res.arrayBuffer());
		return { bytes, size: file.file_size ?? bytes.length };
	};
}

/** Boot: clear error line + exit 1 on a missing/half telegram section — no crash loop. */
export async function main(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv.slice(2)): Promise<void> {
	const settingsPath = env['DSI_CONFIG_PATH'] ?? DEFAULT_SETTINGS_PATH;
	const notStarting = (detail: string): never => {
		console.error(`[telegram-bot] not starting: ${detail} (see packages/telegram-bot/README.md)`);
		process.exit(1);
	};
	let settings!: TelegramSettings;
	try {
		settings = readTelegramSettings(settingsPath);
	} catch (err) {
		notStarting(err instanceof Error ? err.message : String(err));
	}
	// Which bot is this process? A name that is not declared dies loud before anything
	// else is read (ADR-0100 D2); the bot's own token / allow-list / preset then stand
	// in for the flat ones, so the gate below and the router see THIS bot (ADR-0100 D1/D3).
	let ident!: BootIdentity;
	try {
		ident = bootIdentity(argv, env, settingsPath, settings);
	} catch (err) {
		notStarting(err instanceof Error ? err.message : String(err));
	}
	const { spec } = ident;
	settings = {
		...settings,
		botToken: spec.botToken,
		allowUserIds: spec.allowUserIds,
		...(spec.agentPreset === undefined ? {} : { agentPreset: spec.agentPreset })
	};
	const missing: string[] = [];
	if (settings.botToken.length === 0) missing.push('telegram.botToken');
	if (settings.allowUserIds.length === 0) missing.push('telegram.allowUserIds');
	if (settings.token.length === 0) missing.push('telegram.token');
	if (missing.length > 0) {
		console.error(
			`[telegram-bot] not starting: ${settingsPath} is missing ${missing.join(', ')} — add the telegram: section (see packages/telegram-bot/README.md)`
		);
		process.exit(1);
	}

	const baseUrl = env['DSI_URL'];
	if (baseUrl === undefined || baseUrl.trim() === '') {
		console.error(MISSING_DSI_URL_LINE);
		process.exit(1);
	}
	const client = createDsiClient({ baseUrl, token: settings.token });
	const chatMapPath = ident.chatMapPath;
	const map = loadChatMap(chatMapPath, 'telegram-bot');
	const save = (m: ChatMap): void => saveChatMap(m, chatMapPath);
	// Identity endpoint first (ADR-0091 D2): the floor can find this bot the
	// moment it exists — and, since ADR-0100 D2, tell it from its siblings (`bot`).
	// Port 0/unset → no listener (ADR-0090 behaviour).
	const status = startStatusListener({ port: ident.port, logPrefix: 'telegram-bot', status: ident.status });
	const statusLine = status.port === null ? 'status: off' : `status: http://127.0.0.1:${status.port}/`;

	const bot = new Bot(settings.botToken);
	const load = telegramMediaLoader(bot, settings.botToken);
	await pushCommandMenu(bot.api); // ADR-0092 D1 — before the first poll, never fatal

	bot.on('message', async (ctx) => {
		const update = toBotUpdate(ctx as unknown as Parameters<typeof toBotUpdate>[0]);
		if (!update) return;
		const chatId = update.chat.id;
		const out: TelegramOut = createTelegramOut(ctx.api, chatId);
		const deps: BotDeps = { settings, client, map, save, chatId, out, load };
		try {
			await routeUpdate(update, deps);
		} catch (err) {
			console.error('[telegram-bot] update failed:', err);
			await out.sendMessage(`Something went wrong: ${err instanceof DsiClientError ? `${err.status} ${err.code}` : 'unknown error'}`).catch(() => {});
		}
	});

	bot.catch((err) => console.error('[telegram-bot] bot error:', err));
	console.log(`[telegram-bot] bridging Telegram → ${baseUrl} (${ident.label}; chats: ${chatMapPath}; ${statusLine})`);
	await bot.start({
		onStart: () => console.log('[telegram-bot] long-polling — send /id to any chat to see your id')
	});
}

const isMain = (() => {
	try {
		return process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
	} catch {
		return false;
	}
})();
if (isMain) {
	main().catch((err) => {
		console.error('[telegram-bot] fatal:', err);
		process.exit(1);
	});
}
