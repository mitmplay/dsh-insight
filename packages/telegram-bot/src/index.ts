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
 *   /start /help → greeting (ADR-0130)  the Start button's answer: hello + the command list, derived, zero DSI calls
 *   any other slash                    the unknown-command hint
 *   anything else                     a prompt (text, photo, document)
 * Replies go out through telegram-out's seam (ADR-0097 D5): every command reply
 * stays plain one-argument text; only streamReply attaches rendered HTML.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bot, type Context } from 'grammy';
import type { BotCommand } from 'grammy/types';
import YAML from 'yaml';

import { chatMapPathFor, parseBots, selectBot, type BotSpec } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { readDsiToken } from '@deepseek-insight/chat-bridge/dsi-token.ts';

import { downloadTelegramMedia, landTelegramMedia, TELEGRAM_FILE_CAP_BYTES, type DownloadedTelegramMedia, type TelegramMediaLoader } from './attachments.ts';
import { cleanCrid, clearCadence, clearSession, get, keyOf, loadChatMap, saveChatMap, setCadence, setCwd, setNotebook, setSession, touchChat, type ChatMap, type ChatTouchMeta } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { cridLine, cridTagFor, telegramCridId, withCridLine } from '@deepseek-insight/chat-bridge/crid.ts';
import { beatText, dueCadences, everyLabel, parseEveryArg, settleCadence, type BeatOutcome } from '@deepseek-insight/chat-bridge/cadence.ts';
import { createDsiClient, DsiClientError, type DsiClient, type DsiSkillRow } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { classifyPromptError, confirmSessionMissing, imagesToLandings, isSessionNotFound, noImagesLine, recoverStaleSession, withLandedPaths } from '@deepseek-insight/chat-bridge/prompt-fallback.ts';
import { peekSlotFromStamp } from '@deepseek-insight/chat-bridge/slot.ts';
import { startStatusListener, type BotStatus, type OnCadence, type OnCtx } from '@deepseek-insight/chat-bridge/status-listener.ts';
import { createTurnWatcher, reverseLookup, type TurnWatcher } from '@deepseek-insight/chat-bridge/turn-watcher.ts';
import { diagramPictures } from '@deepseek-insight/chat-bridge/diagram-pictures.ts';
import { refusalLine } from '@deepseek-insight/chat-bridge/refusal-line.ts';
import { renderMermaidImage } from '@deepseek-insight/chat-bridge/mermaid-image.ts';
import { LEDGER_HEAD } from '@deepseek-insight/chat-bridge/turn-loop.ts';
import { resolveVoiceSettings, transcribeVoice, voiceReplyText, voiceStatus, VOICE_INSTALL_CMD, type VoiceSettings } from '@deepseek-insight/chat-bridge/voice-note.ts';
import {
	FAILED_LINE,
	ROTATED_LINE,
	NOTEBOOK_HEADER,
	NOTEBOOK_USAGE,
	appendNotebookLog,
	contextLoad,
	loadLine,
	parseCtxArg,
	parseNotebookSettings,
	parseNotebookArg,
	rotateNotebook,
	type NotebookLogEntry,
	type NotebookSettings
} from '@deepseek-insight/chat-bridge/notebook.ts';

import { menuCommands, startGreeting, unknownCommandHint } from './commands.ts';
import { routeGroupMessage, type Peer } from './mention.ts';

import { splitMessage, streamReply, type StreamReplyOptions, type TelegramOut } from './reply-stream.ts';
import { createTopicMemory, createTopicNamer, topicClause, topicOf, type TopicRef } from './topic.ts';
import { createTelegramOut, describeError } from './telegram-out.ts';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.ts';

/**
 * The telegram: section of ~/.dsi/settings.yaml. `bots` is every declared bot
 * (ADR-0100 D1 as amended 2026-12-06: `bots[]` is mandatory — there is no flat
 * alias). `token` is the ONE bridge token, shared by every bot and both faces.
 * `botToken` / `allowUserIds` here are THIS process's bot's view, filled in by
 * main() from the `--bot` entry; readTelegramSettings leaves them empty.
 */
export interface TelegramSettings {
	botToken: string;
	allowUserIds: number[];
	token: string;
	bots: BotSpec[];
	/** The blueprint of the bot this process is (ADR-0100 D3); absent = the host's default. */
	agentPreset?: string;
	/** The voice-note block (ADR-0126 D6): present when the file has a top-level `voice: { model?, language? }`; absent = defaults = on. */
	voice?: VoiceSettings;
	/** The notebook block (ADR-0133 D2): present when the file has a top-level `notebook: { contextWindow?, rotateAtPercent?, hardStopPercent? }`; absent = off. */
	notebook?: NotebookSettings;
}

/** The per-bot view a router needs: this bot's token, ITS allow-list and its blueprint. */
export type BotSettings = Pick<TelegramSettings, 'botToken' | 'allowUserIds' | 'token' | 'agentPreset' | 'voice' | 'notebook'>;

/**
 * ADR-0140 D1: the settings file, resolved per call from the env this function is HANDED, in the
 * one three-term order every home resolver in the repo shares: `DSI_CONFIG_PATH` → `DSI_HOME`
 * (the slot sugar's stamp) → `~/.dsi`. No module constant — the face and the boot both call this.
 */
export function settingsPathFor(env: Record<string, string | undefined>): string {
	return env['DSI_CONFIG_PATH'] ?? join(dsiHome(env), 'settings.yaml');
}

/**
 * ADR-0140 D2: the notebook log of one chat under the home the HANDED env names.
 * chat-bridge's `notebookLogPath(home, …)` takes the BASE dir (`~`) and reads the global for the
 * stamp; this is the same layout (`<home>/notebook/<bot>/<chat>.jsonl`) with `dsiHome(env)`.
 */
export function notebookLogFor(env: Record<string, string | undefined>, botName: string, chatId: number): string {
	return join(dsiHome(env), 'notebook', botName, `${chatId}.jsonl`);
}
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
 * error. The bots themselves come from chat-bridge's one reader (ADR-0100 D1 as
 * amended): a flat block with no `bots[]` throws BotsConfigError naming the exact
 * YAML to add, a malformed `bots[]` throws naming the bot — so `floor on` and the
 * boot both die loud. `botToken` / `allowUserIds` stay empty here: they are the
 * --bot entry's, and main() fills them from the spec.
 */
export function readTelegramSettings(path = settingsPathFor(process.env)): TelegramSettings {
	let doc: Record<string, unknown> = {};
	try {
		doc = (YAML.parse(readFileUtf8(path)) ?? {}) as Record<string, unknown>;
	} catch {
		doc = {};
	}
	const bots = parseBots(doc, 'telegram', 'telegram-bot');
	const notebook = parseNotebookSettings(doc);
	return {
		botToken: '',
		allowUserIds: [],
		token: readDsiToken(doc),
		// ADR-0126 D6: the key rides only when the file has the block; the wiring defaults an absent block to on.
		...(isRecord(doc['voice']) ? { voice: resolveVoiceSettings(doc) } : {}),
		// ADR-0133 D2: the block rides only when the file has it; the router treats absent as off.
		...(notebook === undefined ? {} : { notebook }),
		bots
	};
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The die-loud DETAIL when a bot process is started without `--bot` — main()'s notStarting() prefixes `[telegram-bot] not starting:` and names the README. */
export const MISSING_BOT_LINE = '--bot <name> is required — the floor starts a bot as: node dist/index.js --bot <name> (dsi-telegram --on --bot <name>)';

/**
 * `--bot <name>` or `--bot=<name>` from the process argv (ADR-0100 D2 as amended:
 * REQUIRED — no bot is bare-named). undefined when absent; every other token is ignored.
 */
export function botNameFromArgv(argv: readonly string[]): string | undefined {
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === '--bot') return argv[i + 1] ?? '';
		if (a.startsWith('--bot=')) return a.slice('--bot='.length);
	}
	return undefined;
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
export function bootIdentity(argv: readonly string[], env: NodeJS.ProcessEnv, settingsPath: string, settings: TelegramSettings): BootIdentity {
	const name = botNameFromArgv(argv);
	if (name === undefined) {
		throw new Error(`${MISSING_BOT_LINE} — declared: ${settings.bots.map((b) => b.name).join(', ')}`);
	}
	const { spec } = selectBot(settings.bots, name, 'telegram-bot');
	const slotEnv = env['DSI_SLOT'];
	const slot =
		slotEnv !== undefined && slotEnv.trim() !== '' && /^[1-9]$/.test(slotEnv.trim())
			? Number(slotEnv)
			: (peekSlotFromStamp(env['DSI_URL'])?.slot ?? null);
	return {
		name,
		spec,
		chatMapPath: chatMapPathFor(name, dsiHome(env)), // ADR-0136: the chat map lives in the floor's home — the one this env was handed (ADR-0140 D2)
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
	from: { id: number; username?: string; first_name?: string };
	chat: { id: number; title?: string };
	/** Inbound Telegram message_id for chat-map crid audit stamping (ADR-0123 D1/D3). */
	messageId?: number;
	text?: string;
	caption?: string;
	photo?: Array<{ file_id: string }>;
	document?: { file_id: string; mime_type?: string; file_name?: string; file_size?: number };
	/** A voice note (ADR-0126 D4): rides the same loader as photo/document, never lands as a file. */
	voice?: { file_id: string; duration?: number; mime_type?: string };
	/**
	 * The forum topic the message was written in (ADR-0100 D5-T1) — present only when Telegram
	 * says so. `name` is filled in by the router from `deps.topicName` (D5-T3); absent → the
	 * line shows the thread number only.
	 */
	topic?: TopicRef & { name?: string };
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
	/** The voice-note settings (ADR-0126 D6); absent → the defaults, which are on. */
	voice?: VoiceSettings;
	/** Seam for tests; defaults to chat-bridge's transcribeVoice (the real engine spawn). */
	transcribeVoice?: typeof transcribeVoice;
	/** Seam for tests; defaults to chat-bridge's voiceStatus (the real engine + model probe). */
	voiceStatus?: typeof voiceStatus;
	/** The diagram picture maker (ADR-0103 D6); defaults to the real Chrome render. */
	renderImage?: typeof renderMermaidImage;
	/** One line per failure (ADR-0103 D7); defaults to console.error. */
	log?: (line: string) => void;
	/** Group routing (ADR-0100 D5): my Telegram username and every other declared bot's. Absent → groups behave as before. */
	group?: { me: string; peers: string[] };
	/**
	 * ADR-0100 D5-T3 — the name of a forum topic, best-effort. Built in main() from one
	 * `getForumTopicInfo` call and remembered per process; absent → the thread number only.
	 * The router asks it at most once per message and never touches Telegram itself.
	 */
	topicName?: (chatId: number, threadId: number) => Promise<string | undefined>;
	/**
	 * ADR-0100 D5-R4 — the reply's return address. Called once with the message's topic when a
	 * GROUP message gets the topic clause, and never otherwise (a private chat, a command, a
	 * message outside a topic). Absent → nothing remembered (a router test without the memory).
	 */
	rememberTopic?: (topic: TopicRef) => void;
	/**
	 * Turn ownership (ADR-0101 D7): promptAndStream claims its session for the duration of its
	 * own turn so the turn watcher never streams that turn a second time (R3). One per process,
	 * created in main(); absent → no marking (a router test without a watcher).
	 */
	ownership?: TurnOwnership;
	/** ADR-0133 D6: appends one decision line to the notebook log; absent → nothing is logged (a router test without a home). */
	notebookLog?: (entry: NotebookLogEntry) => void;
	/**
	 * ADR-0154 D4 — the bot's declared name, signed into the crid line of every prompt the router sends. Absent → no
	 * line and no change to the text (a router test without a name); the heartbeat never gets one either (D5).
	 */
	botName?: string;
	/** Seam for tests; defaults to chat-bridge's rotateNotebook (the real STATE turn + create). */
	rotateNotebook?: typeof rotateNotebook;
}

/** Who is streaming what: the local prompt path claims a session before it prompts and releases it in `finally`. */
export interface TurnOwnership {
	claim(sessionId: string): void;
	release(sessionId: string): void;
	isOwned(sessionId: string): boolean;
}

/** The process-wide ownership registry of one bot (ADR-0101 D7). */
export function createTurnOwnership(): TurnOwnership {
	const owned = new Set<string>();
	return {
		claim: (id) => {
			owned.add(id);
		},
		release: (id) => {
			owned.delete(id);
		},
		isOwned: (id) => owned.has(id)
	};
}

function replyText(deps: BotDeps, text: string): Promise<unknown> {
	return deps.out.sendMessage(text);
}

/** A reply that may exceed Telegram's limit: splitMessage parts, sent in order (D8). */
async function replyLong(deps: BotDeps, text: string): Promise<void> {
	for (const part of splitMessage(text)) await deps.out.sendMessage(part);
}

/** The ONE busy line (both doors share the copy) — said only when the host said `session/agent-busy`. */
const BUSY = 'The agent is busy — try again shortly, or /cancel.';

/**
 * A new session for this chat's cwd, built from THIS bot's blueprint when it
 * names one (ADR-0100 D3). `presetOverride` is `/new --coder`'s one-session
 * blueprint (ADR-0104 D5). Every create says which door it was born through
 * (ADR-0104 D1) — the door is attributed, never read from the preset.
 */
async function newSession(deps: BotDeps, cwd: string, presetOverride?: string): Promise<string> {
	const preset = presetOverride ?? deps.settings.agentPreset;
	return (await deps.client.createSession(cwd, preset, 'telegram')).sessionId;
}

/** Per-message audit metadata for chat-map stamping (ADR-0123 D1/D3). */
function touchMetaFor(update: BotUpdate): ChatTouchMeta {
	return { crid: cleanCrid(update.messageId !== undefined ? String(update.messageId) : null) };
}

/** Create a fresh Telegram session for this chat, stamp dtime/crid, and save the map. */
async function recreateSession(deps: BotDeps, meta: ChatTouchMeta): Promise<string> {
	const rec = get(deps.map, deps.chatId);
	const sessionId = await newSession(deps, rec.cwd);
	setSession(deps.map, deps.chatId, sessionId, meta);
	deps.save(deps.map);
	return sessionId;
}

/** Ensure a session exists for this chat, reporting whether it was newly created on entry. */
async function ensureSession(deps: BotDeps, meta: ChatTouchMeta): Promise<{ sessionId: string; created: boolean }> {
	const rec = get(deps.map, deps.chatId);
	if (rec.sessionId !== null) return { sessionId: rec.sessionId, created: false };
	const sessionId = await recreateSession(deps, meta);
	return { sessionId, created: true };
}

/** `/new [--coder]` (ADR-0104 D5): the preset for THIS session, or a usage line and no create. */
export const NEW_USAGE = 'usage: /new [--coder]';
export const CODER_PRESET = 'bot-coder';

export function parseNewArg(arg: string): { preset: string | undefined } | { usage: string } {
	if (arg.length === 0) return { preset: undefined };
	if (arg === '--coder') return { preset: CODER_PRESET };
	return { usage: NEW_USAGE };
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

/**
 * The prompt tail the plain-prompt path and a skill run share: prompt → busy line → (ADR-0110 D5: on the
 * model-no-images refusal, land the photos, say so, ask once more) → stream
 * (ADR-0090 D6 / ADR-0092 D6). ADR-0101 D7: the session is OWNED from just before the prompt
 * until the stream ends (released in `finally` — a refused busy prompt or a thrown stream
 * never leaves it claimed), so the turn watcher never double-streams this turn (R3).
 */
async function promptAndStream(
	deps: BotDeps,
	sessionId: string,
	input: Parameters<DsiClient['prompt']>[1],
	lead?: { header?: string; crid?: string }
): Promise<boolean> {
	// ADR-0154 D5 as amended 2026-12-29 (ruling A): the funnel stacks the notebook header and the crid line AFTER the
	// shapers — on the first prompt and on the retry — so `Attached files:` never sits above them (the WhatsApp shape,
	// whatsapp-bot/src/index.ts promptAndStream). `input.text` is the BODY; the line is still BUILT only in routeUpdate.
	const stack = (t: string): string => withCridLine(withCridLine(t, lead?.crid ?? ''), lead?.header ?? '');
	deps.ownership?.claim(sessionId);
	const log = deps.log ?? console.error;
	let delivered = false;
	try {
		// ADR-0106 D1: a receipt is not a start. The baseline is the ledger's position BEFORE the
		// prompt, so the turn loop reads only what this prompt causes — never an earlier answer.
		let since = (await deps.client.events(sessionId, LEDGER_HEAD)).lastSeq;
		try {
			await deps.client.prompt(sessionId, { ...input, text: stack(input.text) });
		} catch (err) {
			// ADR-0110 D4: busy means busy — only the host's `session/agent-busy` says so; anything else is re-thrown.
			if (classifyPromptError(err)?.kind === 'busy') {
				await replyText(deps, BUSY);
				return false;
			}
			const images = input.images ?? [];
			if (classifyPromptError(err)?.kind !== 'model-no-images' || images.length === 0) throw err;
			// ADR-0110 D5–D7: the model cannot look. Say so, keep each photo as a FILE, ask once more with its path.
			// One shot by construction: the retry carries text only, and this runs only in the catch of a prompt
			// that carried images. Documents were landed by the shaper and are never landed again (D6).
			const landed: string[] = [];
			for (const image of imagesToLandings(images)) {
				try {
					landed.push((await deps.client.file(sessionId, image)).path);
				} catch {
					// a failed landing is a lost path, never a failed turn — the line says how many were saved (D7)
				}
			}
			const line = noImagesLine(landed.length, images.length);
			await replyText(deps, line);
			if (landed.length === 0 && input.text.trim().length === 0) return false; // an empty retry is not sent
			// withLandedPaths puts its Attached files block at the top of the BODY, so stacking after it keeps the header and
			// the crid line first — exactly once (BC-9), as on WhatsApp.
			const retry = { text: stack(withLandedPaths(input.text, landed) + '\n\n' + line) };
			// ADR-0106 D1: the retry is a new start — the baseline is re-read BEFORE the stream watches it.
			since = (await deps.client.events(sessionId, LEDGER_HEAD)).lastSeq;
			try {
				await deps.client.prompt(sessionId, retry);
			} catch (err2) {
				if (classifyPromptError(err2)?.kind === 'busy') {
					await replyText(deps, BUSY);
					return false;
				}
				throw err2;
			}
		}
		const pictures = diagramPictures({ out: deps.out, log: (line) => log(line), ...(deps.renderImage ? { renderImage: deps.renderImage } : {}), prefix: '[telegram-bot]' });
		await (deps.stream ?? streamReply)({ client: deps.client, sessionId, since, out: deps.out, beforeFinal: pictures.beforeFinal, log: (line) => log(line) });
		await pictures.send();
		delivered = true;
	} finally {
		deps.ownership?.release(sessionId);
	}
	// ADR-0133 D3: rotation is the moment nobody is waiting — after the reply landed and the claim is released.
	if (delivered) await afterReplyNotebook(deps, sessionId);
	return delivered;
}

/** `no session yet` — `/ctx` before the chat has one. */
export const NO_SESSION_YET = 'no session yet — send a message or /new';

/** One log line's load fields, with absent window/percent left out (not written as undefined). */
const loadFields = (load: ReturnType<typeof contextLoad>): Pick<NotebookLogEntry, 'tokens'> & Partial<Pick<NotebookLogEntry, 'window' | 'percent'>> => ({
	tokens: load.tokens,
	...(load.window === undefined ? {} : { window: load.window }),
	...(load.percent === undefined ? {} : { percent: load.percent })
});

/**
 * ADR-0133 D3 — the handshake, then the map swap, the log line and the ONE chat line. Shared by
 * the post-reply hook (action `rotate`) and `/ctx rotate` (action `forced`). Returns the new
 * session id, or null when the STATE turn did not answer (the old session stays).
 */
async function rotateNow(deps: BotDeps, sessionId: string, load: ReturnType<typeof contextLoad>, action: 'rotate' | 'forced', reason: string): Promise<string | null> {
	const rec = get(deps.map, deps.chatId);
	const time = new Date().toISOString();
	const r = await (deps.rotateNotebook ?? rotateNotebook)({
		client: deps.client,
		sessionId,
		cwd: rec.cwd,
		...(deps.settings.agentPreset === undefined ? {} : { preset: deps.settings.agentPreset }),
		door: 'telegram'
	});
	if (r.outcome !== 'rotated' || r.sessionId === undefined) {
		deps.notebookLog?.({ time, sessionId, ...loadFields(load), action: 'failed', reason: 'STATE turn answered nothing' });
		await replyText(deps, FAILED_LINE);
		return null;
	}
	setSession(deps.map, deps.chatId, r.sessionId);
	deps.save(deps.map);
	deps.notebookLog?.({ time, sessionId, ...loadFields(load), action, reason });
	await replyText(deps, ROTATED_LINE(load.percent ?? 0));
	return r.sessionId;
}

/**
 * ADR-0133 D3 — the post-reply hook: measure the session that just answered; at or above
 * `rotateAtPercent` rotate, otherwise log a skip. Never throws into a delivered reply; an
 * unarmed chat (D5) or a missing window (D2) measures nothing at all.
 */
async function afterReplyNotebook(deps: BotDeps, sessionId: string): Promise<void> {
	const rec = get(deps.map, deps.chatId);
	const settings = deps.settings.notebook;
	if (rec.notebook !== true || rec.sessionId !== sessionId || settings?.contextWindow === undefined) return;
	try {
		const load = contextLoad((await deps.client.events(sessionId, -1)).entries, settings.contextWindow);
		if (load.percent === undefined || load.percent < settings.rotateAtPercent) {
			deps.notebookLog?.({ time: new Date().toISOString(), sessionId, ...loadFields(load), action: 'skip', reason: `below ${settings.rotateAtPercent}%` });
			return;
		}
		await rotateNow(deps, sessionId, load, 'rotate', `at or above ${settings.rotateAtPercent}%`);
	} catch (err) {
		(deps.log ?? console.error)(`[telegram-bot] notebook: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/** The mapped sessions the watcher polls: every chat's live session, once (a chat with no session yet is not a session). */
export function mappedSessions(map: ChatMap, ownership: TurnOwnership): Array<{ sessionId: string; owned: () => boolean }> {
	const out: Array<{ sessionId: string; owned: () => boolean }> = [];
	for (const rec of Object.values(map)) {
		const id = rec.sessionId;
		if (id !== null && !out.some((s) => s.sessionId === id)) out.push({ sessionId: id, owned: () => ownership.isOwned(id) });
	}
	return out;
}

/**
 * The foreign-turn strategy (ADR-0101 D7): a turn the local prompt path did not start on one of
 * my mapped sessions is streamed — with the ordinary strategy — to EVERY chat mapped to that
 * session (two chats → both; V1 accepts). Re-reads the map per turn, so /new between turns is honoured.
 */
/**
 * Where a FOREIGN turn begins (ADR-0106 D1 for the watcher; the operator's decision of 2026-12-09). The
 * watcher never prompted, so it holds no baseline from before the prompt. The turn's own first line is
 * its `turn-lifecycle start` (both RCA ledgers; confirmed on the wire), so the baseline is the line before
 * the LATEST start. No start in the ledger → undefined, and runTurn falls back to its entry-time read.
 */
export async function foreignTurnBaseline(client: Pick<DsiClient, 'events'>, sessionId: string): Promise<number | undefined> {
	try {
		const { entries } = await client.events(sessionId, -1);
		for (let i = entries.length - 1; i >= 0; i--) {
			const e = entries[i];
			if (!e || e['kind'] !== 'turn-lifecycle' || e['phase'] !== 'start') continue;
			const seq = e['seq'];
			if (typeof seq === 'number') return seq - 1;
		}
	} catch {
		// an unreadable ledger leaves runTurn its own fallback
	}
	return undefined;
}

export function foreignTurnStrategy(deps: {
	client: Pick<DsiClient, 'turn' | 'events'>;
	map: ChatMap;
	stream?: typeof streamReply;
	makeOut: (chatId: number) => TelegramOut;
	log?: (line: string) => void;
	/** The diagram picture maker (ADR-0103 D6); defaults to the real Chrome render. */
	renderImage?: typeof renderMermaidImage;
}): (sessionId: string) => Promise<void> {
	const stream = deps.stream ?? streamReply;
	const log = deps.log ?? console.error;
	return async (sessionId) => {
		// ONE baseline per announcement, read before the first chat's stream: the second chat of a
		// session attaches after the turn has ended and must read the same delta as the first.
		const since = await foreignTurnBaseline(deps.client, sessionId);
		for (const chatId of reverseLookup(deps.map, sessionId)) {
			try {
				const out = deps.makeOut(chatId);
				const pictures = diagramPictures({ out, log, ...(deps.renderImage ? { renderImage: deps.renderImage } : {}), prefix: '[telegram-bot]' });
				await stream({ client: deps.client, sessionId, ...(since === undefined ? {} : { since }), out, beforeFinal: pictures.beforeFinal });
				await pictures.send();
			} catch (err) {
				log(`[telegram-bot] streaming a foreign turn on ${sessionId} to chat ${chatId} failed: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	};
}

/**
 * ADR-0133 Amendment 2 (D14) — the status route's seam (`POST /cadence`). The ONE
 * writer path: the router's own `setCadence` / `clearCadence` / `touchChat` / `save`,
 * exactly the calls the `/notebook every` case runs — the route never writes the map
 * by hand, so it can never produce a shape the router would not. An id the map does
 * not know is refused (`unknown-chat`): a model may not invent a chat. `now` is a seam.
 */
export function cadenceSeam(map: ChatMap, save: (m: ChatMap) => void, now: () => number = Date.now): OnCadence {
	return (req) => {
		if (!Object.prototype.hasOwnProperty.call(map, keyOf(req.chatId))) return { ok: false, error: 'unknown-chat' };
		if (req.kind === 'clear') {
			clearCadence(map, req.chatId);
			touchChat(map, req.chatId);
			save(map);
			return { ok: true, cleared: true };
		}
		const nextAt = now() + req.everyMs;
		setCadence(map, req.chatId, req.everyMs, req.task, nextAt);
		touchChat(map, req.chatId);
		save(map);
		return { ok: true, every: everyLabel(req.everyMs), nextAt, task: req.task };
	};
}

/**
 * ADR-0133 Amendment 2 (D17 — operator decision 2026-12-19) — the status route's
 * READ seam (`POST /ctx`): the SAME `contextLoad` + `loadLine` the router's `/ctx`
 * replies with, for a chat the map knows. Nothing is written. An id the map does
 * not know is refused exactly like the write seam. This is how the model checks
 * the clock and the context load itself (Face verb `ctx`).
 */
export function ctxSeam(deps: { client: Pick<DsiClient, 'events'>; settings: { notebook?: BotDeps['settings']['notebook'] } }, map: ChatMap): OnCtx {
	return async (chatId) => {
		if (!Object.prototype.hasOwnProperty.call(map, keyOf(chatId))) return { ok: false, error: 'unknown-chat' };
		const rec = get(map, chatId);
		if (rec.sessionId === null) return { ok: true, ctx: NO_SESSION_YET };
		const load = contextLoad((await deps.client.events(rec.sessionId, -1)).entries, deps.settings.notebook?.contextWindow);
		return { ok: true, ctx: loadLine(load, rec.notebook === true, undefined, rec) };
	};
}

/**
 * ADR-0133 Amendment 1 (D10) — wrap the watcher's strategy: the foreign turn's stream settles,
 * THEN the notebook hook measures the session (the header is NOT added to a foreign turn).
 */
export function withNotebookHook(
	strategy: (sessionId: string) => Promise<void>,
	after: (sessionId: string) => Promise<void>
): (sessionId: string) => Promise<void> {
	return async (sessionId) => {
		await strategy(sessionId);
		await after(sessionId);
	};
}

/**
 * ADR-0133 Amendment 1 (D9/D11) — the bot-owned beat. One tick a minute: every due chat
 * (armed, bound, nextAt ≤ now) gets its beat through `promptAndStream` — the same door a
 * human uses, so the header rides along and the post-reply hook measures the turn — or a
 * `beat-skip` line when the session is busy. The record is settled AFTER the wait
 * through `settleCadence` (ADR-0133 Amendment 4, D19–D22): a rejected `fire` is a
 * `failed` outcome, and a cadence replaced during the turn keeps its new clock.
 * Returns the timer handle; `stop()` clears it.
 */
export function startCadenceTimer(deps: {
	client: Pick<DsiClient, 'events' | 'prompt'>;
	map: ChatMap;
	save(map: ChatMap): void;
	ownership?: TurnOwnership;
	/** Fires the beat for one chat through the door's prompt path; resolves when the turn is delivered (false when it was not). */
	fire(chatId: number, sessionId: string, text: string): Promise<boolean>;
	log?: (line: string) => void;
	notebookLog?: (entry: NotebookLogEntry) => void;
	logPath?: (chatId: number) => string;
	/** The per-chat log writer; defaults to appending to `logPath(chatId)`. */
	appendLog?: (path: string, entry: NotebookLogEntry) => void;
	/** Seam for tests; defaults to one minute. */
	intervalMs?: number;
	/** Seam for tests; defaults to the wall clock. */
	now?: () => Date;
	/** ADR-0140 D2: the env the fallback log path resolves the home from; defaults to the process's own. */
	env?: Record<string, string | undefined>;
}): { stop(): void; tick(): Promise<void> } {
	const log = deps.log ?? console.error;
	const now = deps.now ?? (() => new Date());
	const append = deps.appendLog ?? appendNotebookLog;
	let running = false;
	const tick = async (): Promise<void> => {
		if (running) return; // one tick at a time — a long beat never stacks
		running = true;
		try {
			for (const { chatId } of dueCadences(deps.map, now())) {
			// Re-read the record at fire time: a rotation between the tick and here may have moved the session.
			const id = Number(chatId);
			const live = get(deps.map, id);
			const sessionId = live.cadence ? live.sessionId : null;
			if (sessionId === null || !live.cadence) continue;
			const firedOn = live.cadence;
			const t = now();
			const path = deps.logPath?.(id) ?? notebookLogFor(deps.env ?? process.env, 'telegram-bot', id);
			if (deps.ownership?.isOwned(sessionId)) {
				// D11: busy → skip and log, never queue.
				append(path, { time: t.toISOString(), sessionId, tokens: 0, action: 'beat-skip', reason: 'busy' });
				settleCadence(live, firedOn, 'busy', t);
				deps.save(deps.map);
				continue;
			}
			// Contract order (PRD §5): log `beat` → the turn runs → its own hook logs the measurement.
			append(path, { time: t.toISOString(), sessionId, tokens: 0, action: 'beat', reason: 'sent' });
			// D19: the wait can end three ways — the turn ran, the host refused it, or the turn threw. All three settle.
			let outcome: BeatOutcome = 'sent';
			try {
				if (!(await deps.fire(id, sessionId, beatText(live.cadence.task, t)))) outcome = 'busy';
			} catch (err) {
				outcome = 'failed';
				log(`[telegram-bot] cadence beat failed: ${err instanceof Error ? err.message : String(err)}`);
			}
			// busy / failed: the turn never ran — correct the record to a skip so the report nets `sent + skip` to zero.
			if (outcome !== 'sent') append(path, { time: t.toISOString(), sessionId, tokens: 0, action: 'beat-skip', reason: outcome });
			// D21: settle only the cadence this tick fired on, from NOW (after the wait) — never from the pre-wait `t`.
			const after = get(deps.map, id);
			settleCadence(after, firedOn, outcome, now());
			deps.save(deps.map);
			}
		} catch (err) {
			log(`[telegram-bot] cadence tick failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			running = false;
		}
	};
	const timer = setInterval(() => void tick(), deps.intervalMs ?? 60_000);
	timer.unref?.();
	return { stop: () => clearInterval(timer), tick };
}


/** Start the turn watcher of one bot process (ADR-0101 D7); `intervalMs` is the R4 seam. */
export function startTurnWatcher(deps: {
	client: Pick<DsiClient, 'turn' | 'events'>;
	map: ChatMap;
	ownership: TurnOwnership;
	strategy: (sessionId: string) => Promise<void>;
	intervalMs?: number;
}): TurnWatcher {
	return createTurnWatcher({
		client: deps.client,
		sessions: () => mappedSessions(deps.map, deps.ownership),
		onForeignTurn: deps.strategy,
		...(deps.intervalMs === undefined ? {} : { intervalMs: deps.intervalMs })
	});
}

/** `/skills` — the single door (ADR-0092 D4-D8): lazy session, catalog per invocation, list or run. */
/** `crid` is the router's line for THIS update (ADR-0154 D5): the skill launch prefixes the same line at its own call site. */
async function skillsCommand(deps: BotDeps, arg: string, meta: ChatTouchMeta, crid: string): Promise<void> {
	const { client, map } = deps;
	// D7: no session → create one in the chat's cwd before the catalog read (the prompt path's own rule).
	const { sessionId: initialSessionId, created: createdOnEntry } = await ensureSession(deps, meta);
	let activeSessionId = initialSessionId;
	let healed = false;
	const log = deps.log ?? console.error;
	const recreate = async (): Promise<string> => {
		healed = true;
		activeSessionId = await recreateSession(deps, meta);
		return activeSessionId;
	};

	// D5: one read per invocation through the composer's own route; ADR-0123 D3 heals a confirmed stale session once.
	let cat: Awaited<ReturnType<DsiClient['catalog']>>;
	try {
		cat = await recoverStaleSession({
			sessionId: activeSessionId,
			client,
			recreate,
			log: (line) => log(`[telegram-bot] ${line}`),
			run: (sid) => client.catalog(sid)
		});
	} catch (err) {
		if (err instanceof DsiClientError) {
			await replyText(deps, `skills unavailable (DSI ${err.status} ${err.code})`);
			return;
		}
		throw err;
	}

	if (!createdOnEntry && !healed) {
		touchChat(map, deps.chatId, meta);
		deps.save(map);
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
	await promptAndStream(deps, activeSessionId, { text: `/${skill.name}${rest.length > 0 ? ` ${rest.join(' ')}` : ''}` }, { crid });
}

/* ===================== ADR-0100 D5 — @mention routing in a shared group ===================== */

/** `Wharsojo (@wharsojo)` — who a group message is from. */
export function senderLabel(u: Pick<BotUpdate, 'from'>): string {
	const name = u.from.first_name ?? '';
	const at = u.from.username === undefined ? '' : ` (@${u.from.username})`;
	return name.length > 0 || at.length > 0 ? `${name}${at}` : `Telegram user ${u.from.id}`;
}

/**
 * What a GROUP message becomes in the agent's session: one line of who and where, then the text.
 * ADR-0100 D5-T1/T2 — a message in a forum topic adds its clause right after the group clause;
 * every other message keeps the line byte for byte.
 */
export function groupPromptText(u: Pick<BotUpdate, 'from' | 'chat' | 'topic'>, text: string): string {
	const topic = u.topic === undefined ? '' : topicClause(u.topic, u.topic.name);
	return `From ${senderLabel(u)} in the Telegram group "${u.chat.title ?? `chat ${u.chat.id}`}"${topic} (sender id ${u.from.id}):\n${text}`;
}

/**
 * ADR-0100 D5-T3 — the update with its topic named. Nothing is asked when the message carries
 * no topic or the seam is absent; a seam that throws leaves the topic as it was (number only).
 */
async function withTopicName(update: BotUpdate, deps: BotDeps): Promise<BotUpdate['topic']> {
	if (update.topic === undefined || deps.topicName === undefined) return update.topic;
	try {
		const name = await deps.topicName(deps.chatId, update.topic.threadId);
		return { ...update.topic, ...(name === undefined ? {} : { name }) };
	} catch {
		return update.topic;
	}
}

/** Pure router: one update → zero or more DSI calls → zero or more replies. */
export async function routeUpdate(update: BotUpdate, deps: BotDeps): Promise<void> {
	const isGroup = deps.chatId < 0;
	const raw = (update.text ?? update.caption ?? '').trim();
	const isCommand = raw.startsWith('/');
	// ADR-0100 D5 — the three group rules: no leading @ → EVERY bot answers; @me → only I answer;
	// any other leading @name (another bot, a human, unknown) → nobody here answers.
	let groupText: string | undefined;
	const allowed = deps.settings.allowUserIds.includes(update.from.id);
	if (isGroup && deps.group !== undefined && !isCommand) {
		const route = routeGroupMessage(raw, deps.group.me);
		if (route.kind === 'other') return;
		if (!allowed) {
			if (route.kind === 'plain') return; // a stranger's plain group message gets silence, not spam
			await replyText(deps, NOT_AUTHORIZED);
			return;
		}
		if (route.kind === 'mine' && route.prompt.length === 0 && update.photo === undefined && update.document === undefined && update.voice === undefined) {
			await replyText(deps, `say something after @${deps.group.me}`);
			return;
		}
		groupText = route.kind === 'mine' ? route.prompt : raw;
	} else if (!allowed) {
		await replyText(deps, NOT_AUTHORIZED);
		return;
	}
	if (isGroup && raw.length === 0 && update.photo === undefined && update.document === undefined && update.voice === undefined) return;
	const { client, map } = deps;
	// ADR-0154 D5: the ONE place the line is built — after the allow checks, so a refused update is never tagged. Every path from here
	// that sends a prompt (the text below, a skill launch, and the retry inside promptAndStream) carries it, once. The id is
	// `<chatId>/<messageId>` (D3); a router with no name (D4) or an update without a message id gets the text exactly as before.
	const crid = cridLine({ id: telegramCridId(deps.chatId, update.messageId), channel: 'Telegram', botName: deps.botName, scope: isGroup ? 'group' : 'private' });
	const rec = get(map, deps.chatId);
	const meta = touchMetaFor(update);
	const hasMedia = update.photo !== undefined || update.document !== undefined || update.voice !== undefined;

	if (raw.startsWith('/')) {
		const [head = '', ...rest] = raw.split(/\s+/);
		const arg = rest.join(' ').trim();
		const command = head.replace(/@\S+$/, '').toLowerCase(); // strip @botname
			switch (command) {
				case '/voice': {
					// ADR-0126 D6: reports, never toggles — answered before any session exists.
					// ADR-0156 D5: the probe stays behind the door's `deps.voiceStatus` seam; the text is the bridge's.
					const st = (deps.voiceStatus ?? voiceStatus)(deps.voice ?? deps.settings.voice ?? resolveVoiceSettings({}));
					await replyText(deps, voiceReplyText(st));
					return;
				}
				case '/id':
				await replyText(deps, `chat id: ${deps.chatId}\nuser id: ${update.from.id}`);
				return;
			// ADR-0130 D2/D4: Telegram's Start button and /help answer the greeting — local, derived from
			// COMMANDS, before `rec` is consulted; a deep-link payload (`arg`) is read and ignored.
			case '/start':
			case '/help':
				await replyText(deps, startGreeting());
				return;
			case '/new': {
				const parsed = parseNewArg(arg);
				if ('usage' in parsed) {
					await replyText(deps, parsed.usage);
					return;
				}
				const sessionId = await newSession(deps, rec.cwd, parsed.preset);
				setSession(map, deps.chatId, sessionId, meta);
				deps.save(map);
				await replyText(deps, `new session in ${rec.cwd}`);
				return;
			}
			case '/ws': {
				if (arg.length === 0) {
					await replyText(deps, `usage: /ws <path>  (current: ${rec.cwd})`);
					return;
				}
				setCwd(map, deps.chatId, arg, meta); // D8: cwd only — the live session is untouched
				deps.save(map);
				await replyText(deps, `workspace set to ${arg} — applies to /new`);
				return;
			}
			case '/status': {
				if (rec.sessionId === null) {
					await replyText(deps, NO_SESSION_YET);
					return;
				}
				const poll = await client.events(rec.sessionId, -1);
				await replyText(deps, `running: ${poll.running}`);
				return;
			}
			// ADR-0133 D7: the load, from the ledger; `rotate` runs the handshake now, threshold or not.
			case '/ctx': {
				const parsed = parseCtxArg(arg);
				if ('usage' in parsed) {
					await replyText(deps, parsed.usage);
					return;
				}
				if (rec.sessionId === null) {
					await replyText(deps, NO_SESSION_YET);
					return;
				}
				const load = contextLoad((await client.events(rec.sessionId, -1)).entries, deps.settings.notebook?.contextWindow);
				if (parsed.rotate) {
					await rotateNow(deps, rec.sessionId, load, 'forced', '/ctx rotate');
					return;
				}
				await replyText(deps, loadLine(load, rec.notebook === true, undefined, rec));
				return;
			}
			// ADR-0133 D5: opt-in per chat — the flag lives on the chat record, the session is untouched.
		case '/notebook': {
			const parsed = parseNotebookArg(arg);
			if (!('on' in parsed) && !('every' in parsed) && !('everyOff' in parsed)) {
				await replyText(deps, parsed.usage);
				return;
			}
			const at = deps.settings.notebook?.rotateAtPercent;
			const onLine = (): string => `notebook on — GOAL.md and STATE.md live in ${rec.cwd}; ${at === undefined ? 'rotation off until notebook.contextWindow is set in settings' : `rotation at ${at}%`}`;
			if ('everyOff' in parsed) {
				// ADR-0133 Amendment 1 (D12): the beat goes, the notebook stays armed.
				clearCadence(map, deps.chatId);
				touchChat(map, deps.chatId, meta);
				deps.save(map);
				await replyText(deps, 'notebook every off');
				return;
			}
			if ('every' in parsed) {
				// ADR-0133 Amendment 1 (D9/D12): `every` implies on — the beat needs the header and the hook.
				const every = parseEveryArg(parsed.every);
				if (!('everyMs' in every)) {
					await replyText(deps, NOTEBOOK_USAGE);
					return;
				}
				const wasArmed = rec.notebook === true;
				const { everyMs, task } = every;
				const next = Date.now() + everyMs;
				setCadence(map, deps.chatId, everyMs, task, next);
				touchChat(map, deps.chatId, meta);
				deps.save(map);
				const nextAt = new Date(next);
				const hhmm = `${String(nextAt.getHours()).padStart(2, '0')}:${String(nextAt.getMinutes()).padStart(2, '0')}`;
				await replyText(deps, `${wasArmed ? '' : onLine() + '\n'}every ${everyLabel(everyMs)} — next ${hhmm} · task: ${task}`);
				return;
			}
			// ADR-0133 Amendment 1 (D12): `/notebook off` disarms AND drops the beat — a cadence cannot live on an unarmed chat.
			if ('on' in parsed) {
				setNotebook(map, deps.chatId, parsed.on, meta);
				if (!parsed.on) clearCadence(map, deps.chatId);
				deps.save(map);
				await replyText(deps, parsed.on ? onLine() : 'notebook off');
			}
			return;
		}
			case '/cancel': {
				if (rec.sessionId === null) {
					await replyText(deps, 'no session yet');
					return;
				}
				try {
					const r = await client.cancel(rec.sessionId);
					touchChat(map, deps.chatId, meta);
					deps.save(map);
					await replyText(deps, r.accepted ? 'cancel sent' : 'nothing to cancel');
					return;
				} catch (err) {
					if (isSessionNotFound(err) && (await confirmSessionMissing(client, rec.sessionId))) {
						clearSession(map, deps.chatId, meta);
						deps.save(map);
						await replyText(deps, 'nothing to cancel');
						return;
					}
					throw err;
				}
			}
			case '/skills':
				await skillsCommand(deps, arg, meta, crid);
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
	const { sessionId: initialSessionId, created: createdOnEntry } = await ensureSession(deps, meta);
	// ADR-0100 D5-T3 — only a message that gets the line looks its topic up, once.
	const topic = groupText === undefined ? update.topic : await withTopicName(update, deps);
	if (groupText !== undefined && update.topic !== undefined) deps.rememberTopic?.(update.topic); // ADR-0100 D5-R4 — the same rule that shows the clause remembers the return address
	// ADR-0133 D4 + Amendment 2 (D15): in an armed chat the notebook header is the FIRST line of every prompt — the recency
	// edge of the context — and its second line is the clock (the record's cadence, or the no-clock warning).
	// ADR-0154 D5: the crid line goes UNDER the header and ABOVE the `From …` line: header → crid → From → text.
	// Amendment 2026-12-29 (ruling A): promptAndStream stacks both AFTER the media shapers, from the BODY built here —
	// the header is the bare line (the funnel adds the blank pair), as on WhatsApp.
	const notebookLine = rec.notebook === true ? NOTEBOOK_HEADER(rec.cwd, rec) : '';
	const baseText = groupText === undefined ? raw : groupPromptText({ ...update, ...(topic === undefined ? {} : { topic }) }, groupText);
// One logger for the whole function: an absent deps.log (production) falls back to stderr — the D5 voice line must reach it too.
	const log = deps.log ?? console.error;
	let downloaded: DownloadedTelegramMedia | null = null;
	if (hasMedia) {
		const photoSizes = update.photo ?? [];
		// ADR-0123 D3: download Telegram media ONCE before recovery so file/prompt retry never re-downloads.
		// ADR-0126 D3/D6: the transcriber is always injected — an absent `voice` block is the defaults, which are on.
		const transcribe = deps.transcribeVoice ?? transcribeVoice;
		const voice = deps.voice ?? deps.settings.voice ?? resolveVoiceSettings({});
		downloaded = await downloadTelegramMedia({
			photo: photoSizes.length > 0 ? { fileId: photoSizes[photoSizes.length - 1]!.file_id } : undefined,
			document: update.document
				? {
						fileId: update.document.file_id,
						mimeType: update.document.mime_type,
						fileName: update.document.file_name,
						fileSize: update.document.file_size
					}
				: undefined,
			...(update.voice === undefined ? {} : { voice: { fileId: update.voice.file_id, duration: update.voice.duration } }),
			transcribe: (bytes, seconds) => transcribe(bytes, seconds === undefined ? { settings: voice } : { settings: voice, seconds }),
			load: deps.load
		});
		// ADR-0126 D5: a note that could not be transcribed is one prompt line (in downloaded) and ONE log line.
		for (const v of downloaded.voice) if (!v.ok) log(`[telegram-bot] voice: ${v.reason}${v.detail ? ' — ' + v.detail : ''}`);
	}

	let healed = false;
	await recoverStaleSession({
		sessionId: initialSessionId,
		client,
		recreate: async () => {
			healed = true;
			return recreateSession(deps, meta);
		},
		log: (line) => log(`[telegram-bot] ${line}`),
		run: async (sid) => {
			let images: Parameters<DsiClient['prompt']>[1]['images'] = [];
			let text = baseText;
			if (downloaded) {
				const shaped = await landTelegramMedia(downloaded, baseText, client, sid);
				images = shaped.images;
				text = shaped.text;
			}
			await promptAndStream(deps, sid, { text, ...(images.length > 0 ? { images } : {}) }, { header: notebookLine, crid });
		}
	});
	if (!createdOnEntry && !healed) {
		touchChat(map, deps.chatId, meta);
		deps.save(map);
	}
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
				from?: { id: number; username?: string; first_name?: string };
				chat: { id: number; title?: string };
				message_id?: number;
				text?: string;
				caption?: string;
				photo?: Array<{ file_id: string }>;
				document?: { file_id: string; mime_type?: string; file_name?: string; file_size?: number };
				voice?: { file_id: string; duration?: number; mime_type?: string };
				is_topic_message?: boolean;
				message_thread_id?: number;
		  }
		| undefined;
	if (!msg || !msg.from) return null;
	const topic = topicOf(msg); // ADR-0100 D5-T1 — kept iff Telegram says the message is in a topic
	return {
		from: { id: msg.from.id, ...(msg.from.username === undefined ? {} : { username: msg.from.username }), ...(msg.from.first_name === undefined ? {} : { first_name: msg.from.first_name }) },
		chat: { id: msg.chat.id, ...(msg.chat.title === undefined ? {} : { title: msg.chat.title }) },
		...(typeof msg.message_id === 'number' ? { messageId: msg.message_id } : {}),
		...(msg.text === undefined ? {} : { text: msg.text }),
		...(msg.caption === undefined ? {} : { caption: msg.caption }),
		...(msg.photo === undefined ? {} : { photo: msg.photo }),
			...(msg.document === undefined ? {} : { document: msg.document }),
			...(msg.voice === undefined ? {} : { voice: msg.voice }),
		...(topic === undefined ? {} : { topic })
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

/**
 * Every declared bot's Telegram username, asked from Telegram with that bot's own token
 * (ADR-0100 D5). Best effort and never fatal: a bot Telegram will not name is simply absent.
 */
export async function resolveBotUsernames(bots: readonly BotSpec[], getMe: (botToken: string) => Promise<{ username?: string; id?: number }>): Promise<Record<string, Peer>> {
	const out: Record<string, Peer> = {};
	await Promise.all(
		bots.map(async (b) => {
			try {
				const me = await getMe(b.botToken);
				if (me.username !== undefined && me.username.length > 0) out[b.name] = { name: b.name, username: me.username, ...(me.id === undefined ? {} : { id: me.id }) };
			} catch {
				/* absent */
			}
		})
	);
	return out;
}

/** Boot: clear error line + exit 1 on a missing/half telegram section — no crash loop. */
export async function main(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv.slice(2)): Promise<void> {
	// ADR-0140 D1: the three-term order, from the env this process was handed — never a module constant.
	const settingsPath = settingsPathFor(env);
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
		...(spec.agentPreset === undefined ? {} : { agentPreset: spec.agentPreset }),
		// ADR-0126 D6: an absent `voice` block is the defaults, which are on — resolved once, here.
		voice: settings.voice ?? resolveVoiceSettings({})
	};
	const missing: string[] = [];
	if (settings.botToken.length === 0) missing.push('telegram.botToken');
	if (settings.allowUserIds.length === 0) missing.push('telegram.allowUserIds');
	if (settings.token.length === 0) missing.push('dsitoken');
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
	// ADR-0133 Amendment 2 (D14): the ONE write route — the model's hand (`POST /cadence`) writes through the router's writer.
	const status = startStatusListener({ port: ident.port, logPrefix: 'telegram-bot', status: ident.status, onCadence: cadenceSeam(map, save),
		// Amendment 2 (D17): the READ route — the model's `/ctx`, answered by the same computation as the router's
		onCtx: ctxSeam({ client, settings }, map)
	});
	const statusLine = status.port === null ? 'status: off' : `status: http://127.0.0.1:${status.port}/`;

	const bot = new Bot(settings.botToken);
	const load = telegramMediaLoader(bot, settings.botToken);
	// ADR-0101 D7: every turn on my mapped sessions is streamed to its chat, whoever started it
	// (a dispatch steer, a report-back). promptAndStream owns its own turns; the watcher streams the rest.
	const ownership = createTurnOwnership();
	// ADR-0100 D5-R3: ONE topic memory per process — the last topic each chat wrote in, read by
	// the sender at every send, both in the handler below and in the watcher's senders here.
	const topicMemory = createTopicMemory();
	// ADR-0133 Amendment 1 (D10): the foreign turn streams first, THEN the notebook hook measures the session — the header is never added to it.
	const cadenceLog = (chatId: number, entry: NotebookLogEntry): void => appendNotebookLog(notebookLogFor(env, ident.name, chatId), entry);
	// One sender factory for everything that speaks outside a handler update: the watcher's streams and the beat (ADR-0100 D5-R3: both read the one topic memory).
	const makeOut = (chatId: number): TelegramOut => createTelegramOut(bot.api, chatId, console.error, topicMemory.reader(chatId), () => topicMemory.forget(chatId));
	const beatDeps = (chatId: number): BotDeps => ({
		settings,
		client,
		map,
		save,
		chatId,
		out: makeOut(chatId),
		load,
		ownership,
		...(group === undefined ? {} : { group }),
		topicName,
		notebookLog: (entry) => cadenceLog(chatId, entry)
	});
	const watcher = startTurnWatcher({
		client,
		map,
		ownership,
		strategy: withNotebookHook(
			foreignTurnStrategy({
				client,
				map,
				makeOut
			}),
			// The hook measures for the chat(s) mapped to that session; the first armed one owns the log line (a session maps to one chat in practice).
			async (sessionId) => {
				for (const chatId of reverseLookup(map, sessionId)) {
					const r = get(map, chatId);
					if (r.notebook === true && r.sessionId === sessionId) await afterReplyNotebook(beatDeps(chatId), sessionId);
				}
			}
		)
	});
	// ADR-0100 D5: who is who on Telegram. Every declared bot's username is asked from Telegram itself
	// with that bot's own token (best effort, once) — no file, nothing remembered, nothing to go stale.
	const identities = await resolveBotUsernames(settings.bots, (t) => new Bot(t).api.getMe());
	const me = identities[ident.name]?.username;
	// ADR-0100 D5: who is who on Telegram — asked from Telegram with each bot's own token; no file, nothing remembered.
	const group: BotDeps['group'] =
		me === undefined
			? undefined
			: { me, peers: Object.values(identities).filter((p) => p.name !== ident.name).map((p) => p.username) };
	// ADR-0100 D5-T3: the name of a forum topic, asked from Telegram through grammY's raw api —
	// untyped, because @grammyjs/types 5.2.0 lists no getForumTopicInfo. Once per topic per
	// process, best-effort: any failure leaves the line with the thread number only.
	const topicName = createTopicNamer(async (chatId, threadId) => {
		const info = await (bot.api.raw as unknown as { getForumTopicInfo(args: { chat_id: number; message_thread_id: number }): Promise<{ name?: unknown }> }).getForumTopicInfo({
			chat_id: chatId,
			message_thread_id: threadId
		});
		return info?.name;
	});
	console.log('[telegram-bot] topic names on (getForumTopicInfo, best-effort)');
	console.log('[telegram-bot] topic replies on (last topic per chat)');
	console.log(
		me === undefined
			? '[telegram-bot] group mentions off (Telegram did not name this bot)'
				: `[telegram-bot] group mentions on: me @${me}${group!.peers.length > 0 ? `; other bots ${group!.peers.map((p) => `@${p}`).join(' ')}` : ''} — a plain message is answered by every bot, an @mention by the named bot only`
	);
	await pushCommandMenu(bot.api); // ADR-0092 D1 — before the first poll, never fatal

	bot.on('message', async (ctx) => {
		const update = toBotUpdate(ctx as unknown as Parameters<typeof toBotUpdate>[0]);
		if (!update) return;
		const chatId = update.chat.id;
		// ADR-0154 D6: one line per update, commands included — a command sends no prompt, so only this log carries its id.
		// The tag is cridTagFor's, the one the prompt's line carries (D3: a Telegram id is verbatim, never cleaned) — cridTag would drop the `-` and the `/`.
		const text = (update.text ?? update.caption ?? '').trim();
		const cridSuffix = cridTagFor({ id: telegramCridId(chatId, update.messageId), channel: 'Telegram' });
		console.log(`[telegram-bot] message from ${update.from.id} in ${chatId}: ${text.length > 0 ? JSON.stringify(text.slice(0, 60)) : '(media)'}${cridSuffix.length > 0 ? ' ' + cridSuffix : ''}`);
		const out: TelegramOut = createTelegramOut(ctx.api, chatId, console.error, topicMemory.reader(chatId), () => topicMemory.forget(chatId));
			const deps: BotDeps = { settings, client, map, save, chatId, out, load, ownership, ...(group === undefined ? {} : { group }), topicName, notebookLog: (entry) => appendNotebookLog(notebookLogFor(env, ident.name, chatId), entry), botName: ident.name };
		deps.rememberTopic = (topic) => topicMemory.set(chatId, topic); // ADR-0100 D5-R4 — this chat's return address
		try {
			await routeUpdate(update, deps);
		} catch (err) {
			console.error('[telegram-bot] update failed:', err);
			// ADR-0132 D2: the bubble carries the host's own cause (paths and tokens stripped) and the probe hint; the log line above stays verbatim.
			const { cause, hint } = refusalLine(err, 'dsi-telegram --probe');
			await out.sendMessage(`Something went wrong: ${cause}${hint ? `\n→ ${hint}` : ''}`).catch(() => {});
		}
	});

	bot.catch((err) => console.error('[telegram-bot] bot error:', err));

	watcher.start();
	// ADR-0133 Amendment 1 (D9): the bot-owned beat — every due chat, once a minute, through the same prompt path a human uses.
	const cadence = startCadenceTimer({
		client,
		map,
		save,
		ownership,
		fire: (chatId, sessionId, text) => promptAndStream(beatDeps(chatId), sessionId, { text }),
		log: (line) => console.error(line),
		notebookLog: (entry) => cadenceLog(/* the per-chat path is resolved by logPath below */ 0, entry),
		logPath: (chatId) => notebookLogFor(env, ident.name, chatId)
	});
	const watched = mappedSessions(map, ownership).length;
	console.log(`[telegram-bot] turn watcher on: ${watched} mapped session${watched === 1 ? '' : 's'} — every turn on them is streamed, whoever started it (ADR-0101 D7)`);
	console.log(`[telegram-bot] bridging Telegram → ${baseUrl} (${ident.label}; chats: ${chatMapPath}; ${statusLine})`);
	// ADR-0156 D4/D5: the boot log says whether voice notes are on, and names the flag when they are not — the same
	// status `/voice` answers, from the settings resolved once above. No `deps` exists at boot scope, so the probe is the bridge's.
	const vst = voiceStatus(settings.voice ?? resolveVoiceSettings({}));
	console.log(`[telegram-bot] voice: ${vst.on ? vst.detail : 'off — ' + vst.detail + '; run: ' + VOICE_INSTALL_CMD}`);
	try {
		await bot.start({
			onStart: () => console.log('[telegram-bot] long-polling — send /id to any chat to see your id')
		});
	} finally {
		// bot.start() resolves when grammY stops (SIGINT/SIGTERM): the watcher and the cadence timer stop with the bot.
		cadence.stop();
		await watcher.stop();
	}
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
