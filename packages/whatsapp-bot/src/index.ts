/**
 * index.ts — the WhatsApp face's entry (ADR-0098): socket lifecycle + the 'messages.upsert' router.
 * The ONLY wiring point (PRD §3.3): main() builds the deps and connects auth → qr → presence → the
 * router; the router itself is pure over them and never touches Baileys or DSI directly.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, makeWASocket } from 'baileys';
import type { ConnectionState, WAMessageKey } from 'baileys';
import YAML from 'yaml';

import { get, loadChatMap, saveChatMap, setCwd, setSession, type ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { createDsiClient, DsiClientError, type DsiClient, type DsiSkillRow, type PromptImagePart } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { NO_REPLY, runTurn } from '@deepseek-insight/chat-bridge/turn-loop.ts';
import { peekSlotFromStamp } from '@deepseek-insight/chat-bridge/slot.ts';

import { WHATSAPP_BOT_NAME } from './floor-cli.ts';
import { startStatusListener, type BotStatus } from '@deepseek-insight/chat-bridge/status-listener.ts';

import { authDirForSlot, moveAside, openAuth } from './auth.ts';
import { composePrompt, landFiles, readInboundMedia, shapeInbound, type MediaDownloader } from './attachments.ts';
import { renderWhatsAppChunks } from './markdown-whatsapp.ts';
import type { PresenceHandle } from './presence.ts';
import { createWhatsAppOut, type WhatsAppOut } from './whatsapp-out.ts';
import { classify, unknownCommandHint } from './commands.ts';
import { onQr } from './qr.ts';
import { startComposing } from './presence.ts';

export const LOG_PREFIX = '[whatsapp-bot]';

/** This package's version, from its own package.json — the client identity's third field (see connect()). */
export const PKG_VERSION: string = (() => {
	try {
		const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')) as { version?: string };
		return pkg.version ?? '0.0.0';
	} catch {
		return '0.0.0';
	}
})();

export interface WhatsAppSettings {
	/** JIDs allowed to drive the floor (ADR-0098 D3). */
	allowJids: string[];
	/** Whether allow-listed senders may talk to the bot inside a group they mention it in. */
	allowGroups: boolean;
	/** The bridge token — read from 'telegram.token', shared by both doors (ADR-0098 D3). */
	token: string;
}

export const DEFAULT_SETTINGS_PATH = join(homedir(), '.dsi', 'settings.yaml');
/** This bot's chat map — the path is the face's, the file format chat-bridge's (ADR-0098 D1). */
export const CHAT_MAP_PATH = join(homedir(), '.dsi', 'whatsapp-chats.json'); // unchanged: a one-bot face's map is not renamed (ADR-0098 D4, BC-6)

/** The die-loud DETAIL when this bot is started without `--bot whatsapp`; main() prefixes `[whatsapp-bot] not starting:`. */
export const MISSING_BOT_LINE = '--bot whatsapp is required — the floor starts this bot as: node dist/index.js --bot whatsapp';

/**
 * `--bot <name>` or `--bot=<name>` from the process argv (ADR-0100 D2 as amended). undefined when
 * absent; every other token is ignored — a bot started by hand with extra Node flags still boots.
 */
export function botNameFromArgv(argv: readonly string[]): string | undefined {
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === '--bot') return argv[i + 1] ?? '';
		if (a.startsWith('--bot=')) return a.slice('--bot='.length);
	}
	return undefined;
}
/**
 * No default DSI_URL (ADR-0091 D3): the stamp names the floor — a bot without one is a bot guessing.
 * This line is the boot error when DSI_URL is missing.
 */
export const MISSING_DSI_URL_LINE =
	'[whatsapp-bot] not starting: DSI_URL is unset — your floor stamps every session with DSI_UI (http://127.0.0.1:5x75 dev / 5x74 build); start the bot with the dsi-whatsapp skill (--on), or pass DSI_URL=<DSI_UI> explicitly';
export const MISSING_SLOT_LINE =
	'[whatsapp-bot] not starting: DSI_SLOT is unset and DSI_URL is not a floor stamp — the credential directory is per floor; start the bot with the dsi-whatsapp skill (--on), or pass DSI_SLOT=<k>';
export const NOT_AUTHORIZED = 'Not authorized.';
export const NOTHING_TO_ANSWER = 'nothing to answer';

const PN_SUFFIX = '@s.whatsapp.net';
const LID_SUFFIX = '@lid';

/** A bare phone number ('6281211168915', optional '+', spaces/dashes tolerated) → the phone-number JID; anything else passes through. */
export function normaliseJidEntry(entry: string): string {
	const digits = entry.replace(/^[+\s\-()]+|[\s\-()]/g, '');
	return /^\d+$/.test(digits) ? digits + PN_SUFFIX : entry;
}

/** Operator decision 2026-12-05: allowJids accepts bare phone numbers. Dedupe, order preserved. */
export function normaliseAllowJids(entries: readonly string[]): string[] {
	return [...new Set(entries.map(normaliseJidEntry))];
}

/** The identity number behind a JID: '…@s.whatsapp.net' or '…@lid' or a device-scoped '…:13@…' → the digits before the suffix. */
function identityNumber(jid: string | undefined): string | undefined {
	if (jid === undefined) return undefined;
	const m = /^(\d+)(?::\d+)?@(?:s\.whatsapp\.net|lid)$/.exec(jid);
	return m ? m[1]! : undefined;
}

/** Does `jid` (any addressing form) name an identity the allow-list holds? Exact match first, then by identity number. */
export function isAllowedSender(jid: string | undefined, allowJids: readonly string[]): boolean {
	if (jid === undefined) return false;
	if (allowJids.includes(jid)) return true;
	const n = identityNumber(jid);
	return n !== undefined && allowJids.some((a) => identityNumber(a) === n);
}

/** Missing file/section → empty defaults; the boot step owns the clear error. */
export function readWhatsAppSettings(path = DEFAULT_SETTINGS_PATH): WhatsAppSettings {
	let doc: Record<string, unknown> = {};
	try {
		doc = (YAML.parse(readFileSync(path, 'utf-8')) ?? {}) as Record<string, unknown>;
	} catch {
		doc = {};
	}
	const rec = (doc['whatsapp'] ?? {}) as Record<string, unknown>;
	const telegram = (doc['telegram'] ?? {}) as Record<string, unknown>;
	const jids = Array.isArray(rec['allowJids'])
		? rec['allowJids'].flatMap((v) => (typeof v === 'string' && v.trim().length > 0 ? [v.trim()] : []))
		: [];
	return {
		allowJids: normaliseAllowJids(jids),
		allowGroups: rec['allowGroups'] === true,
		token: typeof telegram['token'] === 'string' ? telegram['token'] : ''
	};
}

/** The Baileys-agnostic update shape 'routeUpdate' consumes (a subset of Baileys' WAMessage). */
export interface WaMessage {
	key: WAMessageKey;
	/** 'conversation' or 'extendedTextMessage.text'. */
	text?: string;
	/** 'contextInfo.mentionedJid', when any. */
	mentions?: string[];
	/** The message content, for the quotedMessage of a reply. */
	message?: Record<string, unknown>;
}

/** The DSI surface the router needs — chat-bridge's client, narrowed to what is used. */
export type RouterClient = Pick<DsiClient, 'createSession' | 'prompt' | 'events' | 'respond' | 'cancel' | 'catalog' | 'turn' | 'file'>;

export interface BotDeps {
	settings: WhatsAppSettings;
	client: RouterClient;
	map: ChatMap;
	save(map: ChatMap): void;
	/** The chat this message belongs to (remoteJid) — the chat-map key and the reply target. */
	chatId: string;
	out: WhatsAppOut;
	/** This account's JID — the mention a group message must carry (D3); undefined until the socket opens. */
	me: string | undefined;
	/** Starts the composing presence for a turn; the router stops it when the turn ends (ADR-0098 D4). */
	startPresence?: () => PresenceHandle;
	/** Seam for tests; defaults to chat-bridge's runTurn. */
	run?: typeof runTurn;
	/** Downloads a media item's bytes (Baileys' downloadMediaMessage, bound by main). Absent → media is noted, not fetched. */
	downloadMediaMessage?: MediaDownloader;
	/** The bot log — one line per finished turn, so the floor's log is the Live-Verify evidence. */
	log?: (line: string) => void;
}

export type RouteResult =
	| { action: 'ignored' }
	| { action: 'reply'; text: string }
	| { action: 'turn'; sessionId: string; /** The chunks as delivered, '' when nothing came back. */ chunks: string[] };

/** A group JID. DMs are '<number>@s.whatsapp.net' (or '@lid'). */
export function isGroupJid(jid: string): boolean {
	return jid.endsWith('@g.us');
}

function replyText(deps: BotDeps, msg: WaMessage, text: string): Promise<unknown> {
	return deps.out.sendPlain(text, { quote: { key: msg.key, ...(msg.message ? { message: msg.message } : {}) } });
}

/** A reply that may exceed WhatsApp's limit: one send per chunk, in order (ADR-0092 D8). */
async function replyLong(deps: BotDeps, msg: WaMessage, text: string): Promise<void> {
	if (text.length <= 4_000) {
		await replyText(deps, msg, text);
		return;
	}
	const { splitWhatsAppText } = await import('./markdown-whatsapp.ts');
	for (const part of splitWhatsAppText(text)) await replyText(deps, msg, part);
}

/** The host's busy code (dsh-rpc SUBAGENT_REJECTION_CODES) → one honest line, no retry. */
function busyLine(err: unknown): string | null {
	if (err instanceof DsiClientError && (err.code === 'session/agent-busy' || err.status === 502)) {
		return 'The agent is busy — try again shortly, or /cancel.';
	}
	return null;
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

const quote = (msg: WaMessage) => ({ key: msg.key, ...(msg.message ? { message: msg.message } : {}) });

/**
 * The prompt tail the plain-prompt path and a skill run share (ADR-0090 D6 / ADR-0092 D6 / ADR-0098 D4):
 * prompt → busy line → composing presence → ONE final message (chunks, the first quoted) → presence off.
 */
async function promptAndTurn(deps: BotDeps, msg: WaMessage, sessionId: string, input: Parameters<DsiClient['prompt']>[1]): Promise<RouteResult> {
	try {
		await deps.client.prompt(sessionId, input);
	} catch (err) {
		const busy = busyLine(err);
		if (busy) {
			await replyText(deps, msg, busy);
			return { action: 'reply', text: busy };
		}
		throw err;
	}
	const presence = deps.startPresence?.() ?? { stop: () => {} };
	try {
		let chunks: string[] = [];
		await (deps.run ?? runTurn)({
			client: deps.client,
			sessionId,
			strategy: {
				onStart: async () => {},
				onText: async () => {}, // no edit loop on WhatsApp (D4): the typing presence is the live signal
				onFinal: async (finalText) => {
					if (finalText.length === 0) {
						// nothing to say → nothing sent
						deps.log?.(`${LOG_PREFIX} turn done: no reply text from ${sessionId}`);
						return;
					}
					chunks = renderWhatsAppChunks(finalText).map((c) => c.text);
					for (const [i, text] of chunks.entries()) {
						await deps.out.send({ text }, i === 0 ? { quote: quote(msg) } : {});
					}
					deps.log?.(`${LOG_PREFIX} turn done: ${chunks.length} chunk(s), ${finalText.length} chars from ${sessionId}`);
			}
			}
		});
		return { action: 'turn', sessionId, chunks };
	} finally {
		presence.stop();
	}
}

/** `/skills` — the single door (ADR-0092 D4-D8): lazy session, catalog per invocation, list or run. */
async function skillsCommand(deps: BotDeps, msg: WaMessage, arg: string): Promise<RouteResult> {
	const { client, map } = deps;
	// D7: no session → create one in the chat's cwd before the catalog read (the prompt path's own rule).
	const rec = get(map, deps.chatId);
	let sessionId = rec.sessionId;
	if (sessionId === null) {
		sessionId = (await client.createSession(rec.cwd)).sessionId;
		setSession(map, deps.chatId, sessionId);
		deps.save(map);
	}

	// D5: one read per invocation through the composer's own route; a failure is one line, no retry.
	let cat: Awaited<ReturnType<DsiClient['catalog']>>;
	try {
		cat = await client.catalog(sessionId);
	} catch (err) {
		if (err instanceof DsiClientError) {
			const text = `skills unavailable (DSI ${err.status} ${err.code})`;
			await replyText(deps, msg, text);
			return { action: 'reply', text };
		}
		throw err;
	}

	if (arg.length === 0) {
		const text = formatSkillList(cat.skills);
		await replyLong(deps, msg, text);
		return { action: 'reply', text };
	}

	const [name = '', ...rest] = arg.split(/\s+/);
	const skill = matchSkill(cat.skills, name);
	if (!skill) {
		await replyText(deps, msg, 'unknown skill — /skills to list');
		return { action: 'reply', text: 'unknown skill — /skills to list' };
	}
	// D6: forward verbatim in the catalog's spelling; the host injects the body.
	return promptAndTurn(deps, msg, sessionId, { text: `/${skill.name}${rest.length > 0 ? ` ${rest.join(' ')}` : ''}` });
}

/** Ensure a session (first touch creates one in the chat's cwd). */
async function ensureSession(deps: BotDeps): Promise<string> {
	const rec = get(deps.map, deps.chatId);
	if (rec.sessionId !== null) return rec.sessionId;
	const { sessionId } = await deps.client.createSession(rec.cwd);
	setSession(deps.map, deps.chatId, sessionId);
	deps.save(deps.map);
	return sessionId;
}

/**
 * One inbound message → one decision (ADR-0098 D3 gate, then the vocabulary of ADR-0090 D4/D8 + ADR-0092 D4).
 * - our own echoes ('fromMe') are ignored;
 * - the sender is 'participant' in a group, 'remoteJid' in a DM;
 * - DM, sender not allow-listed → 'Not authorized.' and no DSI call;
 * - group: admitted only when allowGroups is on AND we are mentioned AND the sender is allow-listed —
 *   otherwise ignored silently.
 */
export async function routeUpdate(msg: WaMessage, deps: BotDeps): Promise<RouteResult> {
	if (msg.key.fromMe) return { action: 'ignored' };
	const text = msg.text?.trim() ?? '';
	const media = readInboundMedia(msg.message);
	if (text.length === 0 && media.length === 0) return { action: 'ignored' };
	const group = isGroupJid(msg.key.remoteJid ?? '');
	const key = msg.key as WAMessageKey & { remoteJidAlt?: string; participantAlt?: string };
	// Under LID addressing (addressingMode 'lid', the phone default since 2025) a DM's remoteJid is '<lid>@lid' and the
	// phone-number JID rides in remoteJidAlt; groups carry participant (@lid) + participantAlt. The allow-list may hold
	// either form, so the sender resolves against both (Live-Verify 2026-12-05).
	// A self-DM under LID addressing can arrive with an EMPTY remoteJid and the JID only in remoteJidAlt (Live-Verify
	// 2026-12-05: remoteJid '', remoteJidAlt '<pn>@s.whatsapp.net'). So the sender is the primary, falling back to the alt.
	const senderAlt = group ? key.participantAlt : key.remoteJidAlt;
	const sender = (group ? key.participant : key.remoteJid) || senderAlt;
	if (!sender) return { action: 'ignored' };
	// /id is the one command that answers BEFORE the allow-list: it is how the operator learns the JID to add (D3).
	const first = classify(text);
	if (first.kind === 'command' && first.name === '/id') {
		const t = 'chat id: ' + msg.key.remoteJid + '\nyour id: ' + sender;
		await replyText(deps, msg, t);
		return { action: 'reply', text: t };
	}
	const allowed = isAllowedSender(sender, deps.settings.allowJids) || isAllowedSender(senderAlt, deps.settings.allowJids);
	if (group) {
		const mentioned = deps.me !== undefined && (msg.mentions ?? []).includes(deps.me);
		if (!deps.settings.allowGroups || !mentioned || !allowed) return { action: 'ignored' };
	} else if (!allowed) {
		await replyText(deps, msg, NOT_AUTHORIZED);
		return { action: 'reply', text: NOT_AUTHORIZED };
	}

	const { client, map } = deps;
	const rec = get(map, deps.chatId);
	const c = classify(text);
	if (c.kind === 'unknown') {
		await replyText(deps, msg, unknownCommandHint());
		return { action: 'reply', text: unknownCommandHint() };
	}
	if (c.kind === 'command' || c.kind === 'pattern') {
		const arg = c.kind === 'command' ? c.arg : c.arg;
		const name = c.kind === 'command' ? c.name : `/${c.option}`;
		const reply = async (t: string): Promise<RouteResult> => {
			await replyText(deps, msg, t);
			return { action: 'reply', text: t };
		};
		switch (name) {
			case '/id':
				return reply('chat id: ' + msg.key.remoteJid + '\nyour id: ' + sender);
			case '/new': {
				const { sessionId } = await client.createSession(rec.cwd);
				setSession(map, deps.chatId, sessionId);
				deps.save(map);
				return reply(`new session in ${rec.cwd}`);
			}
			case '/ws': {
				if (arg.length === 0) return reply(`usage: /ws <path>  (current: ${rec.cwd})`);
				setCwd(map, deps.chatId, arg); // ADR-0090 D8: cwd only — the live session is untouched
				deps.save(map);
				return reply(`workspace set to ${arg} — applies to /new`);
			}
			case '/status': {
				if (rec.sessionId === null) return reply('no session yet — send a message or /new');
				const poll = await client.events(rec.sessionId, -1);
				return reply(`running: ${poll.running}`);
			}
			case '/cancel': {
				if (rec.sessionId === null) return reply('no session yet');
				const r = await client.cancel(rec.sessionId);
				return reply(r.accepted ? 'cancel sent' : 'nothing to cancel');
			}
			case '/skills':
				return skillsCommand(deps, msg, arg);
			default: {
				const m = /^\/([1-9]\d*)$/.exec(name);
				if (!m) return reply(unknownCommandHint());
				if (rec.sessionId === null) return reply(NOTHING_TO_ANSWER);
				const poll = await client.events(rec.sessionId, -1);
				const answer = optionAnswerPayload(poll.pendingAnswers, Number(m[1]));
				if (!answer) return reply(NOTHING_TO_ANSWER);
				await client.respond(rec.sessionId, answer.rpcId, answer.payload);
				return reply(`answered: ${answer.label}`);
			}
		}
	}

	const sessionId = await ensureSession(deps);
	if (media.length === 0) return promptAndTurn(deps, msg, sessionId, { text });

	// Media (ADR-0098 D7): images ride as prompt.images[], everything else lands through the file route.
	let images: PromptImagePart[] = [];
	let promptText = text;
	if (deps.downloadMediaMessage) {
		const shaped = await shapeInbound(msg.message, { downloadMediaMessage: deps.downloadMediaMessage });
		const { landed, notes } = await landFiles(shaped.files, deps.client, sessionId);
		images = shaped.images;
		// the caption is read twice on the wire (message text and the media's own caption) — join what is there
		const caption = [text, shaped.caption].filter((s) => s.length > 0).join('\n');
		promptText = composePrompt({ ...shaped, caption }, landed, notes);
	} else {
		promptText = composePrompt({ images: [], files: [], caption: text, notes: ['media is not supported on this bot'] });
	}
	return promptAndTurn(deps, msg, sessionId, { text: promptText, ...(images.length > 0 ? { images } : {}) });
}

/** The disconnect code out of Baileys' Boom error, if any. */
export function disconnectCode(error: unknown): number | undefined {
	if (!error || typeof error !== 'object') return undefined;
	const e = error as { output?: { statusCode?: number }; payload?: { statusCode?: number } };
	return e.output?.statusCode ?? e.payload?.statusCode;
}

export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_CAP_MS = 30_000;

export interface LifecycleDeps {
	log: (line: string) => void;
	/** The QR sink from qr.ts — returns false for a stale version. */
	onQr: (qr: string, version: number) => boolean;
	/** auth.ts 'moveAside' on loggedOut. */
	moveAside: (dir: string) => string;
	/** Ask for a new socket after 'delayMs' (backoff 1 s → 30 s cap). */
	reconnect: (delayMs: number) => void;
	exit: (code: number) => void;
	authDir: string;
}

/** The 'connection.update' branches of PRD §3.6, as a pure state machine over injected effects. */
export function createLifecycle(deps: LifecycleDeps) {
	let attempts = 0;
	let version = 0;
	let stopped = false;
	return {
		get version() {
			return version;
		},
		onConnectionUpdate(update: Partial<ConnectionState>): void {
			if (update.qr) {
				version++;
				deps.onQr(update.qr, version);
			}
			if (update.connection === 'open') {
				attempts = 0;
				deps.log(LOG_PREFIX + ' connected — listening for messages');
			}
			if (update.connection === 'close') {
				const code = disconnectCode(update.lastDisconnect?.error);
				if (code === DisconnectReason.loggedOut) {
					stopped = true;
					const moved = deps.moveAside(deps.authDir);
					deps.log(LOG_PREFIX + ' logged out — credentials moved to ' + moved + '; scan the QR again to pair');
					deps.exit(1);
					return;
				}
				attempts++;
				const delay = Math.min(RECONNECT_BASE_MS * 2 ** (attempts - 1), RECONNECT_CAP_MS);
				deps.log(LOG_PREFIX + ' connection closed (' + (code ?? 'no reason') + ') — reconnecting in ' + delay + ' ms');
				if (!stopped) deps.reconnect(delay);
			}
		}
	};
}

export type BaileysLogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

const BAILEYS_LEVELS: readonly BaileysLogLevel[] = ['trace', 'debug', 'info', 'warn', 'error'];

/** Baileys' logger contract, derived from its own config so it cannot drift (it is not re-exported by name). */
export type BaileysLogger = NonNullable<Parameters<typeof makeWASocket>[0]['logger']>;

/** An env value → a level; anything unknown is 'warn'. */
export function parseBaileysLogLevel(value: string | undefined): BaileysLogLevel {
	return (['silent', ...BAILEYS_LEVELS] as readonly string[]).includes(value ?? '') ? (value as BaileysLogLevel) : 'warn';
}

/**
 * Baileys' own logger, through OUR log — its default pino writes JSON to stdout, which would flood the
 * floor's log. pino is baileys' dependency, not ours, so this is a minimal pino-shaped object: every
 * method, 'child()' returning itself, and only lines at or above 'level' reach 'log' (default warn).
 */
export function baileysLogger(level: BaileysLogLevel = 'warn', log: (line: string) => void = console.error): BaileysLogger {
	const min = BAILEYS_LEVELS.indexOf(level);
	const logger = { level, child: () => logger } as unknown as BaileysLogger;
	const at = (l: BaileysLogLevel) => (obj: unknown, msg?: string, ...rest: unknown[]): void => {
		if (BAILEYS_LEVELS.indexOf(l) < min) return;
		const head = msg ?? '';
		const detail = typeof obj === 'string' ? obj : obj instanceof Error ? obj.message : '';
		log(LOG_PREFIX + ' baileys ' + l + ': ' + [head, detail, ...rest.map(String)].filter(Boolean).join(' '));
	};
	for (const l of BAILEYS_LEVELS) (logger as unknown as Record<string, unknown>)[l] = at(l);
	return logger;
}

/** Boot: clear error line + exit 1 on missing settings — no crash loop; the status listener answers before the socket exists. */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const log = (line: string): void => console.error(line);
	// W1 (ADR-0100 D5′): this process is THE bot `whatsapp` — it must be started with `--bot whatsapp`.
	// Dies loud only when --bot is absent or names another bot; unknown extra argv tokens are ignored (BC-8).
	const botName = botNameFromArgv(process.argv.slice(2));
	if (botName === undefined) {
		log(LOG_PREFIX + ' not starting: ' + MISSING_BOT_LINE);
		process.exit(1);
	}
	if (botName !== WHATSAPP_BOT_NAME) {
		log(LOG_PREFIX + ' not starting: --bot ' + botName + ' is not this face' + "'" + 's bot — this face declares one bot: --bot ' + WHATSAPP_BOT_NAME);
		process.exit(1);
	}
	const settingsPath = env['DSI_CONFIG_PATH'] ?? DEFAULT_SETTINGS_PATH;
	const settings = readWhatsAppSettings(settingsPath);
	const missing: string[] = [];
	if (settings.token.length === 0) missing.push('telegram.token');
	if (missing.length > 0) {
		log(LOG_PREFIX + ' not starting: ' + settingsPath + ' is missing ' + missing.join(', ') + ' — add the whatsapp: section (see packages/whatsapp-bot/README.md)');
		process.exit(1);
	}
	// Pairing mode (ADR-0098 D3, Live-Verify finding 2026-12-05): the operator cannot know their JID
	// before the first QR scan, so an empty allow-list must not block boot. In pairing mode /id
	// answers anyone (the control matrix row); every other command and prompt is refused until the
	// operator adds their JID and restarts.
	if (settings.allowJids.length === 0) {
		log(LOG_PREFIX + ' pairing mode: whatsapp.allowJids is empty — /id answers, everything else is refused; add your JID and restart');
	}

	const baseUrl = env['DSI_URL'];
	if (baseUrl === undefined || baseUrl.trim() === '') {
		log(MISSING_DSI_URL_LINE);
		process.exit(1);
	}
	const slotEnv = env['DSI_SLOT'];
	const slot =
		slotEnv !== undefined && slotEnv.trim() !== '' && /^[1-9]$/.test(slotEnv.trim())
			? Number(slotEnv)
			: (peekSlotFromStamp(baseUrl)?.slot ?? null);
	if (slot === null) {
		log(MISSING_SLOT_LINE);
		process.exit(1);
	}

	const client = createDsiClient({ baseUrl, token: settings.token });
	const map = loadChatMap(CHAT_MAP_PATH, 'whatsapp-bot');
	const save = (m: ChatMap): void => saveChatMap(m, CHAT_MAP_PATH);

	// Identity endpoint first (ADR-0091 D2): the floor can find this bot the moment it exists —
	// and, since ADR-0100 D2 as amended (W1), tell it by name: the status body carries `bot` on every face.
	const statusBody: BotStatus & { bot: string } = { slot, pid: process.pid, upstream: baseUrl, startedAt: new Date().toISOString(), allowCount: settings.allowJids.length, bot: WHATSAPP_BOT_NAME };
	const status = startStatusListener({
		port: env['DSI_WHATSAPP_PORT'],
		logPrefix: 'whatsapp-bot',
		status: statusBody
	});
	const statusLine = status.port === null ? 'status: off' : 'status: http://127.0.0.1:' + status.port + '/';

	const authDir = authDirForSlot(slot);
	const { state, saveCreds } = await openAuth(authDir);
	const writeQr = onQr({ log, stdout: process.stdout });

	let me: string | undefined;
	const lifecycle = createLifecycle({
		log,
		onQr: writeQr,
		moveAside,
		exit: (code) => process.exit(code),
		authDir,
		// NOT unref'd: the bot's lifetime IS the socket's — an unref'd reconnect let the process exit 0 on its first drop.
		reconnect: (delayMs) => {
			setTimeout(() => void connect(), delayMs);
		}
	});

	const connect = async (): Promise<void> => {
		// printQRInTerminal is deliberately absent (BC-7): the QR reaches a terminal through qr.ts only.
		// Client identity mirrors the production reference (OpenClaw session.ts:242 `['openclaw','cli',VERSION]`):
		// an unknown browser name maps to CompanionWebClientType OTHER_WEB_CLIENT = platform 0 in the QR, which
		// is what the phone completes pairing with. The stock ['Mac OS','Chrome'] identity produced platform 1 and
		// the phone accepted the first scan but never finished the second (Live-Verify 2026-12-05: no pair-success,
		// empty creds dir). Browsers.macOS('Desktop') is worse still: a 428 at registration (W2 finding 1).
		const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
		const sock = makeWASocket({
			auth: { creds: state.creds, keys: state.keys },
			logger: baileysLogger(parseBaileysLogLevel(env['WA_BAILEYS_LOG'])),
			getMessage: async () => undefined,
			browser: ['dsi', 'whatsapp-bot', PKG_VERSION],
			...(version ? { version } : {}), // the live WAWeb version, as the reference fetches it per connect
			syncFullHistory: false, // a bridge does not drag the phone's history
			markOnlineOnConnect: false
		});
		sock.ev.on('creds.update', () => void saveCreds().catch((err: unknown) => log(LOG_PREFIX + ' saveCreds failed: ' + (err instanceof Error ? err.message : String(err)))));
		sock.ev.on('connection.update', (u) => {
			lifecycle.onConnectionUpdate(u);
			if (u.connection === 'open' && sock.user?.id) {
				me = sock.user.id; // the mention a group message must carry (D3)
				log(LOG_PREFIX + ' paired as ' + me);
			}
		});
		sock.ev.on('messages.upsert', (batch) => {
			if (batch.type !== 'notify') return;
			for (const m of batch.messages) {
				const content = m.message as { conversation?: string; extendedTextMessage?: { text?: string; contextInfo?: { mentionedJid?: string[] } } } | undefined;
				const text = content?.conversation ?? content?.extendedTextMessage?.text ?? '';
				const mentions = content?.extendedTextMessage?.contextInfo?.mentionedJid;
				const msg: WaMessage = { key: m.key, text, ...(mentions ? { mentions } : {}), ...(m.message ? { message: m.message as unknown as Record<string, unknown> } : {}) };

				const chatId = m.key.remoteJid ?? '';
				log(`${LOG_PREFIX} message from ${m.key.participant ?? chatId}${(m.key as { remoteJidAlt?: string }).remoteJidAlt ? ' (' + (m.key as { remoteJidAlt?: string }).remoteJidAlt + ')' : ''}${m.key.fromMe ? ' (fromMe)' : ''}: ${text.length > 0 ? JSON.stringify(text.slice(0, 60)) : '(media)'}`);
				const out = createWhatsAppOut(sock, chatId, log);
				const deps: BotDeps = {
					settings,
					client,
					map,
					save,
					chatId,
					me,
					out,
					startPresence: () => startComposing((type, jid) => sock.sendPresenceUpdate(type, jid), chatId, { log }),
					log,
					downloadMediaMessage: (_media, message) => downloadMediaMessage(message as never, 'buffer', {})
				};
				void routeUpdate(msg, deps).catch((err: unknown) => {
					log(LOG_PREFIX + ' update failed: ' + (err instanceof Error ? err.message : String(err)));
					void out.sendPlain(`Something went wrong: ${err instanceof DsiClientError ? `${err.status} ${err.code}` : 'unknown error'}`, { quote: { key: m.key } }).catch(() => {});
				});
			}
		});
	};

	console.log(LOG_PREFIX + ' bridging WhatsApp → ' + baseUrl + ' (slot ' + slot + '; bot: ' + WHATSAPP_BOT_NAME + '; auth: ' + authDir + '; chats: ' + CHAT_MAP_PATH + '; ' + statusLine + ')');
	await connect();
}


const isMain = (() => {
	try {
		const here = realpathSync(new URL(import.meta.url).pathname);
		return process.argv[1] !== undefined && realpathSync(process.argv[1]) === here;
	} catch {
		return false;
	}
})();
if (isMain) {
	main().catch((err) => {
		console.error(LOG_PREFIX + ' fatal:', err);
		process.exit(1);
	});
}
