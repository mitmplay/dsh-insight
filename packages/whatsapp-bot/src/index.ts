/**
 * index.ts — the WhatsApp face's entry (ADR-0098): socket lifecycle + the 'messages.upsert' router.
 * The ONLY wiring point (PRD §3.3): main() builds the deps and connects auth → qr → presence → the
 * router; the router itself is pure over them and never touches Baileys or DSI directly.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, makeWASocket } from 'baileys';
import type { ConnectionState, WAMessageKey } from 'baileys';
import YAML from 'yaml';

import { cleanCrid, clearCadence, clearSession, get, keyOf, loadChatMap, saveChatMap, setCadence, setCwd, setNotebook, setSession, touchChat, type ChatMap, type ChatTouchMeta } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { beatText, dueCadences, everyLabel, parseEveryArg, settleCadence, type BeatOutcome } from '@deepseek-insight/chat-bridge/cadence.ts';
import { createDsiClient, DsiClientError, type DsiClient, type DsiSkillRow, type PromptImagePart, type WhatsAppPairReport } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { diagramPictures } from '@deepseek-insight/chat-bridge/diagram-pictures.ts';
import type { renderMermaidImage } from '@deepseek-insight/chat-bridge/mermaid-image.ts';
import { classifyPromptError, confirmSessionMissing, imagesToLandings, isSessionNotFound, noImagesLine, recoverStaleSession, withLandedPaths } from '@deepseek-insight/chat-bridge/prompt-fallback.ts';
import { ARM_TIMEOUT_MS, LEDGER_HEAD, NO_REPLY, runTurn } from '@deepseek-insight/chat-bridge/turn-loop.ts';
import { httpGet, parseStatusBody } from '@deepseek-insight/chat-bridge/floor-plan.ts';
import { resolveVoiceSettings, transcribeVoice, voiceReplyText, voiceStatus, VOICE_INSTALL_CMD, type VoiceSettings } from '@deepseek-insight/chat-bridge/voice-note.ts';
import {
	FAILED_LINE,
	NOTEBOOK_HEADER,
	NOTEBOOK_USAGE,
	ROTATED_LINE,
	appendNotebookLog,
	contextLoad,
	loadLine,
	parseCtxArg,
	parseNotebookArg,
	parseNotebookSettings,
	rotateNotebook,
	type NotebookLogEntry,
	type NotebookSettings
} from '@deepseek-insight/chat-bridge/notebook.ts';
import { readWhatsAppBots, type WhatsAppBotSpec } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { readDsiToken } from '@deepseek-insight/chat-bridge/dsi-token.ts';
import { refusalLine } from '@deepseek-insight/chat-bridge/refusal-line.ts';
import { peekSlotFromStamp, WHATSAPP_BOTS_PER_FLOOR, whatsappPortForSlot, whatsappStatusUrl } from '@deepseek-insight/chat-bridge/slot.ts';

import { WHATSAPP_BOT_NAME, settingsPath } from './floor-cli.ts';
import { startStatusListener, type BotStatus, type OnCadence, type OnCtx } from '@deepseek-insight/chat-bridge/status-listener.ts';

import { authDirFor, authDirForSlot, moveAside, openAuth } from './auth.ts';
import { guardDecision, siblingIndices, type SiblingNumber } from './number-guard.ts';
import { composePrompt, landFiles, readInboundMedia, shapeInbound, type MediaDownloader, type ShapedInbound } from './attachments.ts';
import { renderWhatsAppChunks } from './markdown-whatsapp.ts';
import type { PresenceHandle } from './presence.ts';
import { createWhatsAppOut, type WhatsAppOut } from './whatsapp-out.ts';
import { readEnvelope } from './envelope.ts';
import { cridLine, cridTag, withCridLine } from '@deepseek-insight/chat-bridge/crid.ts';
import { classify, parseNewArg, unknownCommandHint } from './commands.ts';
import { DEFAULT_PRIVATE_MODE, DEFAULT_WAKEUP, privateGate, splitWake, type PrivateMessageMode } from './private-gate.ts';
import { onQr, qrMatrix } from './qr.ts';
import { startComposing } from './presence.ts';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.ts';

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

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface WhatsAppSettings {
	/** The bridge token — read from top-level `dsitoken`, shared by both doors (ADR-0098 D3, amended ADR-0116 D1). */
	token: string;
	/** Every declared WhatsApp bot, in order (ADR-0105 D1): `whatsapp.bots[]`, or the flat block lifted into one bot `whatsapp`. */
	bots: WhatsAppBotSpec[];
	/** The wake character (ADR-0113 D2): `whatsapp.wakeupBot` when it is a non-blank string, else `@`. */
	wakeupBot: string;
	/** The file's `wakeupBot` as written, for the boot line (ADR-0113 D8); undefined when absent. */
	wakeupBotRaw?: unknown;
	/** The voice-note block (ADR-0126 D6): present when the file has a top-level `voice: { model?, language? }`; absent = defaults = on. */
	voice?: VoiceSettings;
	/** The notebook block (ADR-0133 D2): present when the file has a top-level `notebook: { contextWindow?, rotateAtPercent?, hardStopPercent? }`; absent = off. */
	notebook?: NotebookSettings;
}

/** ADR-0153 D1: what a private sender NOT on `allowJids` gets — `silent` (the default: nothing sent, no DSI call) or `notAuthorized` (the reply `Not authorized.`). */
export type StrangersMode = 'notAuthorized' | 'silent';

/** What the router needs of the bot it serves: the chosen bot's allow-list, groups flag, blueprint and cwd. */
export interface BotSettings {
	/** JIDs allowed to drive the floor (ADR-0098 D3) — normalised phone numbers, this bot's own list (ADR-0105 A6). */
	allowJids: string[];
	/** Whether allow-listed senders may talk to the bot inside a group they mention it in. */
	allowGroups: boolean;
	/** Optional blueprint its sessions are built from (ADR-0104 D3); undefined when absent or blank. */
	agentPreset?: string;
	/** Optional cwd every create of this bot uses instead of the chat map's (ADR-0105 A6); absent = the chat map's, as before. */
	cwd?: string;
	/** The private-chat mode (ADR-0113 D1): `allow`, `mention` or `disabled`; set by botSettingsOf, defaulted again by the gate. */
	/** The notebook block (ADR-0133 D2), file-level like voice; set by botSettingsOf. */
	notebook?: NotebookSettings;
	privateMessage?: PrivateMessageMode;
	/** What an allow-listed-out private sender gets (ADR-0153 D1): `silent` unless the file says `strangers: notAuthorized`; set by botSettingsOf. */
	strangers: StrangersMode;
	/** The wake character of `mention` mode (ADR-0113 D2); set by botSettingsOf, defaulted again by the gate. */
	wakeupBot?: string;
}

/** The die-loud DETAIL when this bot is started without `--bot <name>`; main() prefixes `[whatsapp-bot] not starting:`. */
export const MISSING_BOT_LINE = '--bot <name> is required — the floor starts a bot as: node dist/index.js --bot <name> (declared in whatsapp.bots[])';
export const MISSING_WHATSAPP_LINE = 'is missing the whatsapp: section — add it (see packages/whatsapp-bot/README.md)';

/**
 * The chat map of bot `name` (ADR-0105 D3, keyed by NAME): the bot `whatsapp` keeps today's
 * `~/.dsi/whatsapp-chats.json` character for character (ADR-0098 D4, BC-6); any other bot gets
 * `~/.dsi/whatsapp-chats.<name>.json`. The path is the face's, the file format chat-bridge's (ADR-0098 D1).
 * ADR-0140 D2: the home comes from the env this is handed — no base-dir default, no module constant.
 */
export function chatMapPathFor(name: string, env: Record<string, string | undefined> = process.env): string {
	const home = dsiHome(env);
	return name === WHATSAPP_BOT_NAME ? join(home, 'whatsapp-chats.json') : join(home, `whatsapp-chats.${name}.json`);
}

/**
 * ADR-0140 D2: the notebook log of one chat under the home the HANDED env names.
 * chat-bridge's `notebookLogPath(home, …)` takes the BASE dir (`~`) and reads the global for the
 * stamp; this is the same layout (`<home>/notebook/<bot>/<chat>.jsonl`) with `dsiHome(env)`.
 */
export function notebookLogFor(env: Record<string, string | undefined>, botName: string, chatId: string): string {
	return join(dsiHome(env), 'notebook', botName, `${chatId}.jsonl`);
}

/** A bare flag (`--logout`) from the process argv: present → true. */
export function flagFromArgv(argv: readonly string[], flag: string): boolean {
	return argv.includes(flag);
}

/**
 * `--bot <name>` or `--bot=<name>` from the process argv (ADR-0100 D2 as amended). undefined when
 * absent; every other token is ignored — a bot started by hand with extra Node flags still boots.
 */
export function botNameFromArgv(argv: readonly string[]): string | undefined {
	return valueFlagFromArgv(argv, '--bot');
}

export function valueFlagFromArgv(argv: readonly string[], flag: string): string | undefined {
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === flag) return argv[i + 1] ?? '';
		if (a.startsWith(flag + '=')) return a.slice(flag.length + 1);
	}
	return undefined;
}

/** The named bot and its index in the list (= its place in the port row, ADR-0105 D2); a name the list does not hold dies loud naming the declared ones. */
export function selectWhatsAppBot(bots: readonly WhatsAppBotSpec[], name: string): { spec: WhatsAppBotSpec; index: number } {
	const index = bots.findIndex((b) => b.name === name);
	if (index < 0) {
		throw new Error(`no bot named "${name}" — declared: ${bots.map((b) => b.name).join(', ')||'(none)'}`);
	}
	return { spec: bots[index]!, index };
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

/**
 * ADR-0112 D1/D3: does any mention name THIS bot, by its phone identity (`me`) or by its LID (`meLid`)?
 * Names are compared by identity number, never as exact strings: the pairing file holds `<n>:<device>@lid`
 * and a mention arrives as `<n>@lid`. Never throws on an undefined list or a malformed string (D5).
 */
export function isMentioned(mentions: readonly string[] | undefined, me: string | undefined, meLid: string | undefined): boolean {
	const numbersOf = (jid: string | undefined): string[] => {
		const n = identityNumber(jid);
		return n === undefined ? [] : [n];
	};
	const mine = [...numbersOf(me), ...numbersOf(meLid)];
	return (mentions ?? []).some((mention) => {
		const n = identityNumber(mention);
		// A mention with no identity number is not a LID and not a phone JID; it counts only as today's exact phone-identity match.
		if (n === undefined) return me !== undefined && mention === me;
		return mine.includes(n);
	});
}

/** Missing file/section → empty defaults; the boot step owns the clear error. */
export function readWhatsAppSettings(path = settingsPath(process.env)): WhatsAppSettings {
	let doc: Record<string, unknown> = {};
	try {
		doc = (YAML.parse(readFileSync(path, 'utf-8')) ?? {}) as Record<string, unknown>;
	} catch {
		doc = {};
	}
	// ADR-0113 D2: the section's one wake character. Usable only as a non-blank string; anything else is the
	// default `@`, and the file's value rides along so the boot line can name it (D8).
	const section = (doc['whatsapp'] ?? {}) as Record<string, unknown>;
	const wakeupBotRaw = section['wakeupBot'];
	const wakeupBot = typeof wakeupBotRaw === 'string' && wakeupBotRaw.trim().length > 0 ? wakeupBotRaw.trim() : DEFAULT_WAKEUP;
	const notebook = parseNotebookSettings(doc);
	return {
		token: readDsiToken(doc),
		// ADR-0126 D6: the key rides only when the file has the block; the wiring defaults an absent block to on.
		...(isRecord(doc['voice']) ? { voice: resolveVoiceSettings(doc) } : {}),
		// ADR-0133 D2: the block rides only when the file has it; the router treats absent as off.
		...(notebook === undefined ? {} : { notebook }),
		// ADR-0105 D1: bots[] is authoritative; the flat block is the one bot `whatsapp`
		bots: readWhatsAppBots(doc),
		wakeupBot,
		...(wakeupBotRaw === undefined ? {} : { wakeupBotRaw })
	};
}

/**
 * The chosen bot as the router sees it: its own allow-list with bare phone numbers normalised (operator decision
 * 2026-12-05), its private-chat mode (ADR-0113 D1: absent or not understood → `allow`), its strangers mode
 * (ADR-0153 D1: absent or not understood → `silent`) and the section's wake character (ADR-0113 D2). Neither raw
 * value reaches the router — only the boot line names them. `wakeupBot` is a second optional argument, so every
 * existing call keeps working.
 */
export function botSettingsOf(spec: WhatsAppBotSpec, wakeupBot: string = DEFAULT_WAKEUP, notebook?: NotebookSettings): BotSettings {
	const { name: _name, privateMessageRaw: _notUnderstood, strangersRaw: _strangersNotUnderstood, ...rest } = spec;
	return { ...rest, allowJids: normaliseAllowJids(spec.allowJids), privateMessage: spec.privateMessage ?? DEFAULT_PRIVATE_MODE, strangers: spec.strangers ?? 'silent', wakeupBot, ...(notebook === undefined ? {} : { notebook }) };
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
	/**
	 * The Baileys message AS RECEIVED (`key` + `message`) — the envelope the media downloader is handed.
	 * Baileys opens only this shape; handed the bare content it reads one level too deep (ADR-0110 D1).
	 */
	full: Record<string, unknown>;
}

/** The DSI surface the router needs — chat-bridge's client, narrowed to what is used. */
export type RouterClient = Pick<DsiClient, 'createSession' | 'prompt' | 'events' | 'respond' | 'cancel' | 'catalog' | 'turn' | 'file'>;

export interface BotDeps {
	settings: BotSettings;
	client: RouterClient;
	map: ChatMap;
	save(map: ChatMap): void;
	/** The chat this message belongs to (remoteJid) — the chat-map key and the reply target. */
	chatId: string;
	out: WhatsAppOut;
	/** This account's JID — the mention a group message must carry (D3); undefined until the socket opens. */
	me: string | undefined;
	/** This account's LID as the pairing file's `creds.me.lid` writes it (device suffix allowed) — the second name a group mention may carry (ADR-0112 D2); undefined until it is known (D5). */
	meLid?: string | undefined;
	/** The bot's own name, the `--bot` it started with (ADR-0105 D3) — the name on the crid line (ADR-0115 D4). Absent → a prompt is sent without the line. */
	botName?: string | undefined;
	/** Starts the composing presence for a turn; the router stops it when the turn ends (ADR-0098 D4). */
	startPresence?: () => PresenceHandle;
	/** Seam for tests; defaults to chat-bridge's runTurn. */
	run?: typeof runTurn;
	/** The diagram picture maker (ADR-0125 D4); defaults to the real Chrome render. Test seam only. */
	renderImage?: typeof renderMermaidImage;
	/** Downloads a media item's bytes (Baileys' downloadMediaMessage, bound by main). Absent → media is noted, not fetched. */
	downloadMediaMessage?: MediaDownloader;
	/** The voice-note settings (ADR-0126 D6); absent → the defaults, which are on. */
	voice?: VoiceSettings;
	/** Seam for tests; defaults to chat-bridge's transcribeVoice (the real engine spawn on the bot host). */
	transcribeVoice?: typeof transcribeVoice;
	/** Seam for tests; defaults to chat-bridge's voiceStatus (the real engine + model probe). */
	voiceStatus?: typeof voiceStatus;
	/** The bot log — one line per finished turn, so the floor's log is the Live-Verify evidence. */
	log?: (line: string) => void;
	/** ADR-0133 D6: appends one decision line to the notebook log; absent → nothing is logged (a router test without a home). */
	notebookLog?: (entry: NotebookLogEntry) => void;
	/** Seam for tests; defaults to chat-bridge's rotateNotebook (the real STATE turn + create). */
	rotateNotebook?: typeof rotateNotebook;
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

/** The ONE busy line (both doors share the copy) — said only when the host said `session/agent-busy`. */
const BUSY = 'The agent is busy — try again shortly, or /cancel.';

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
 * prompt → busy line → (ADR-0110 D5: on the model-no-images refusal, land the photos, say so, ask once more) →
 * composing presence → ONE final message (chunks, the first quoted) → presence off.
 */
/** Test seam (ADR-0133 Amendment 1 2.3-T): the beat's prompt path, by name. */
export const promptAndTurnForTest = promptAndTurn;

async function promptAndTurn(deps: BotDeps, msg: WaMessage, sessionId: string, input: Parameters<DsiClient['prompt']>[1]): Promise<RouteResult> {
	// ADR-0106 D1: a receipt is not a start. The baseline is the ledger's position BEFORE the
	// prompt, so the turn loop reads only what this prompt causes — never an earlier answer.
	// ADR-0115 D3: the ONE place the line is added. Every path that reaches this funnel — a text, media, a skill launch, and the
	// retry below — carries it, once. A router with no name (D4) or a key with no usable id gets the text exactly as before.
	// ADR-0154 D2: the builder lives in the bridge now; `channel: 'WhatsApp'` prints the literal this door always printed.
	const crid = cridLine({ id: msg.key.id, channel: 'WhatsApp', botName: deps.botName, scope: isGroupJid(msg.key.remoteJid ?? '') ? 'group' : 'private' });
	// ADR-0133 D4: in an armed chat the notebook header is the FIRST line — above the crid line — on every prompt and retry.
	// Amendment 2 (D15): the header's second line is the clock, read from THIS chat's record (its cadence, or the no-clock warning).
	const headerRec = get(deps.map, deps.chatId);
	const header = headerRec.notebook === true ? NOTEBOOK_HEADER(headerRec.cwd, headerRec) : '';
	const tagged = withCridLine(withCridLine(input.text, crid), header);
	let since = (await deps.client.events(sessionId, LEDGER_HEAD)).lastSeq;
	try {
		await deps.client.prompt(sessionId, { ...input, text: tagged });
	} catch (err) {
		// ADR-0110 D4: busy means busy — only the host's `session/agent-busy` says so; anything else is re-thrown.
		if (classifyPromptError(err)?.kind === 'busy') {
			await replyText(deps, msg, BUSY);
			return { action: 'reply', text: BUSY };
		}
		const images = input.images ?? [];
		if (classifyPromptError(err)?.kind !== 'model-no-images' || images.length === 0) throw err;
		// ADR-0110 D5–D7: the model cannot look. Say so, keep each photo as a FILE, ask once more with its path.
		// One shot by construction: the retry carries text only, and this block runs only in the catch of a prompt
		// that carried images. Documents were landed before the first prompt and are never landed again (D6).
		const { landed } = await landFiles(imagesToLandings(images), deps.client, sessionId);
		const line = noImagesLine(landed.length, images.length);
		await replyText(deps, msg, line);
		if (landed.length === 0 && input.text.trim().length === 0) return { action: 'reply', text: line }; // an empty retry is not sent
		// withLandedPaths puts its Attached files block ABOVE the text it is given, so the line is added after it: on the retry too
		// the crid line is the FIRST line (ADR-0115 D1), exactly once (BC-9). Built from the original text — `tagged` already has the line.
		const retry = { text: withCridLine(withCridLine(withLandedPaths(input.text, landed) + '\n\n' + line, crid), header) };
		// ADR-0106 D1: the retry is a new start — the baseline is re-read BEFORE it is watched.
		since = (await deps.client.events(sessionId, LEDGER_HEAD)).lastSeq;
		try {
			await deps.client.prompt(sessionId, retry);
		} catch (err2) {
			if (classifyPromptError(err2)?.kind === 'busy') {
				await replyText(deps, msg, BUSY);
				return { action: 'reply', text: BUSY };
			}
			throw err2;
		}
	}
	const presence = deps.startPresence?.() ?? { stop: () => {} };
	try {
		let chunks: string[] = [];
		// ADR-0125 D4: the shared picture hook — renders the FINAL text's diagrams, then the pictures follow the text.
		const pictures = diagramPictures({ out: deps.out, log: (line) => deps.log?.(line), ...(deps.renderImage ? { renderImage: deps.renderImage } : {}), prefix: LOG_PREFIX });
		const outcome = await (deps.run ?? runTurn)({
			client: deps.client,
			sessionId,
			since,
			strategy: {
				onStart: async () => {},
				onFinal: async (finalText) => {
					// The hook runs FIRST, even on empty text: no text → no sources → nothing rendered (picturePointers false).
					const { picturePointers } = await pictures.beforeFinal(finalText);
					if (finalText.length > 0) {
						chunks = renderWhatsAppChunks(finalText, undefined, { picturePointers }).map((c) => c.text);
						for (const [i, text] of chunks.entries()) {
							await deps.out.send({ text }, i === 0 ? { quote: quote(msg) } : {});
						}
					}
					await pictures.send(); // a failed render or send logged one line inside; the turn is already delivered
					if (finalText.length > 0) deps.log?.(`${LOG_PREFIX} turn done: ${chunks.length} chunk(s), ${finalText.length} chars from ${sessionId}`);
				}
			}
		});
		if (outcome?.outcome === 'never-started') {
			// ADR-0106 D2: the turn never began — said plainly, never as "no reply text".
			deps.log?.(`${LOG_PREFIX} the agent did not start within ${ARM_TIMEOUT_MS / 1000} s — nothing was sent from ${sessionId}`);
		} else if (chunks.length === 0) {
			deps.log?.(`${LOG_PREFIX} turn done: no reply text from ${sessionId}`);
		}
		// ADR-0133 D3: rotation is the moment nobody is waiting — after the turn ended and the reply landed.
		await afterReplyNotebook(deps, msg, sessionId);
		return { action: 'turn', sessionId, chunks };
	} finally {
		presence.stop();
	}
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
 * the post-turn hook (`rotate`) and `/ctx rotate` (`forced`). null when the STATE turn did not
 * answer — the old session stays.
 */
async function rotateNow(deps: BotDeps, msg: WaMessage, sessionId: string, load: ReturnType<typeof contextLoad>, action: 'rotate' | 'forced', reason: string): Promise<string | null> {
	const rec = get(deps.map, deps.chatId);
	const time = new Date().toISOString();
	const r = await (deps.rotateNotebook ?? rotateNotebook)({
		client: deps.client,
		sessionId,
		cwd: rec.cwd,
		...(deps.settings.agentPreset === undefined ? {} : { preset: deps.settings.agentPreset }),
		door: 'whatsapp'
	});
	if (r.outcome !== 'rotated' || r.sessionId === undefined) {
		deps.notebookLog?.({ time, sessionId, ...loadFields(load), action: 'failed', reason: 'STATE turn answered nothing' });
		await replyText(deps, msg, FAILED_LINE);
		return null;
	}
	setSession(deps.map, deps.chatId, r.sessionId);
	deps.save(deps.map);
	deps.notebookLog?.({ time, sessionId, ...loadFields(load), action, reason });
	await replyText(deps, msg, ROTATED_LINE(load.percent ?? 0));
	return r.sessionId;
}

/**
 * ADR-0133 D3 — the post-turn hook: measure the session that just answered; at or above
 * `rotateAtPercent` rotate, otherwise log a skip. Never throws into a delivered reply; an
 * unarmed chat (D5) or a missing window (D2) measures nothing at all.
 */
async function afterReplyNotebook(deps: BotDeps, msg: WaMessage, sessionId: string): Promise<void> {
	const rec = get(deps.map, deps.chatId);
	const settings = deps.settings.notebook;
	if (rec.notebook !== true || rec.sessionId !== sessionId || settings?.contextWindow === undefined) return;
	try {
		const load = contextLoad((await deps.client.events(sessionId, -1)).entries, settings.contextWindow);
		if (load.percent === undefined || load.percent < settings.rotateAtPercent) {
			deps.notebookLog?.({ time: new Date().toISOString(), sessionId, ...loadFields(load), action: 'skip', reason: `below ${settings.rotateAtPercent}%` });
			return;
		}
		await rotateNow(deps, msg, sessionId, load, 'rotate', `at or above ${settings.rotateAtPercent}%`);
	} catch (err) {
		deps.log?.(`${LOG_PREFIX} notebook: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/**
 * ADR-0133 Amendment 2 (D14) — the status route's seam (`POST /cadence`). The ONE
 * writer path: the router's own `setCadence` / `clearCadence` / `touchChat` / `save`,
 * exactly the calls the `/notebook every` case runs — the route never writes the map
 * by hand, so it can never produce a shape the router would not. A jid the map does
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
 * ADR-0133 Amendment 1 (D9/D11) — the bot-owned beat on this door. One tick a minute: every due
 * chat (armed, bound, nextAt ≤ now) gets its beat through `promptAndTurn` — the same door a human
 * uses, so the header rides along and the post-turn hook measures the turn — or a `beat-skip` line
 * when the host said busy. The record is settled AFTER the wait through `settleCadence`
 * (ADR-0133 Amendment 4, D19–D22): a rejected `fire` is a `failed` outcome, and a
 * cadence replaced during the turn keeps its new clock.
 * This door has no turn watcher (foreign turns are not streamed here), so the timer IS the only
 * non-human prompt path; it is created per `connect()` where the socket lives and stopped with it.
 */
export function startCadenceTimer(deps: {
	map: ChatMap;
	save(map: ChatMap): void;
	/** Fires the beat for one chat through the door's prompt path; true when the turn ran. */
	fire(chatId: string, sessionId: string, text: string): Promise<boolean>;
	log?: (line: string) => void;
	/** The per-chat log path and writer (the door's notebookLog seam, per chat). */
	logPath(chatId: string): string;
	appendLog?: (path: string, entry: NotebookLogEntry) => void;
	/** Seam for tests; defaults to one minute. */
	intervalMs?: number;
	/** Seam for tests; defaults to the wall clock. */
	now?: () => Date;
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
			const live = get(deps.map, chatId);
			const sessionId = live.cadence ? live.sessionId : null;
			if (sessionId === null || !live.cadence) continue;
			const firedOn = live.cadence;
			const t = now();
			const path = deps.logPath(chatId);
			// Contract order (PRD §5): log `beat` → the turn runs → its own hook logs the measurement.
			append(path, { time: t.toISOString(), sessionId, tokens: 0, action: 'beat', reason: 'sent' });
			// D19: the wait can end three ways — the turn ran, the host refused it, or the turn threw. All three settle.
			let outcome: BeatOutcome = 'sent';
			try {
				if (!(await deps.fire(chatId, sessionId, beatText(live.cadence.task, t)))) outcome = 'busy';
			} catch (err) {
				outcome = 'failed';
				log(`${LOG_PREFIX} cadence beat failed: ${err instanceof Error ? err.message : String(err)}`);
			}
			// busy / failed: the turn never ran — correct the record to a skip so the report nets `sent + skip` to zero.
			if (outcome !== 'sent') append(path, { time: t.toISOString(), sessionId, tokens: 0, action: 'beat-skip', reason: outcome });
			// D21: settle only the cadence this tick fired on, from NOW (after the wait) — never from the pre-wait `t`.
			const after = get(deps.map, chatId);
			settleCadence(after, firedOn, outcome, now());
			deps.save(deps.map);
			}
		} catch (err) {
			log(`${LOG_PREFIX} cadence tick failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			running = false;
		}
	};
	const timer = setInterval(() => void tick(), deps.intervalMs ?? 60_000);
	timer.unref?.();
	return { stop: () => clearInterval(timer), tick };
}

/** `/skills` — the single door (ADR-0092 D4-D8): lazy session, catalog per invocation, list or run. */
async function skillsCommand(deps: BotDeps, msg: WaMessage, arg: string, meta: ChatTouchMeta): Promise<RouteResult> {
	const { client, map } = deps;
	// D7: no session → create one in the chat's cwd before the catalog read (the prompt path's own rule).
	const { sessionId: initialSessionId, created: createdOnEntry } = await ensureSession(deps, meta);
	let activeSessionId = initialSessionId;
	let healed = false;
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
			log: (line) => deps.log?.(`${LOG_PREFIX} ${line}`),
			run: (sid) => client.catalog(sid)
		});
	} catch (err) {
		if (err instanceof DsiClientError) {
			const text = `skills unavailable (DSI ${err.status} ${err.code})`;
			await replyText(deps, msg, text);
			return { action: 'reply', text };
		}
		throw err;
	}

	if (!createdOnEntry && !healed) {
		touchChat(map, deps.chatId, meta);
		deps.save(map);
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
	return promptAndTurn(deps, msg, activeSessionId, { text: `/${skill.name}${rest.length > 0 ? ` ${rest.join(' ')}` : ''}` });
}

/** Per-message audit metadata for chat-map stamping (ADR-0123 D1/D3). */
function touchMetaFor(msg: WaMessage): ChatTouchMeta {
	return { crid: cleanCrid(msg.key.id) };
}

/** Create a fresh WhatsApp session for this chat, stamp dtime/crid, and save the map. */
async function recreateSession(deps: BotDeps, meta: ChatTouchMeta): Promise<string> {
	const rec = get(deps.map, deps.chatId);
	const { sessionId } = await deps.client.createSession(deps.settings.cwd ?? rec.cwd, deps.settings.agentPreset, 'whatsapp');
	setSession(deps.map, deps.chatId, sessionId, meta);
	deps.save(deps.map);
	return sessionId;
}

/** Ensure a session (first touch creates one in the chat's cwd). */
async function ensureSession(deps: BotDeps, meta: ChatTouchMeta): Promise<{ sessionId: string; created: boolean }> {
	const rec = get(deps.map, deps.chatId);
	if (rec.sessionId !== null) return { sessionId: rec.sessionId, created: false };
	const sessionId = await recreateSession(deps, meta);
	return { sessionId, created: true };
}

/**
 * ADR-0153 D4: the one log line every refused private stranger writes — the chat, the sender JID as the wire carried it,
 * and the phone-number JID from the alt field (`unknown` when the wire gave none).
 * @param chatId the chat the message came from.
 * @param sender the sender JID the router resolved.
 * @param senderAlt the alt-form JID, when the wire carried one.
 * @returns the log line, with the bot's prefix.
 */
export function privateRefusalLine(chatId: string, sender: string, senderAlt: string | undefined): string {
	return `${LOG_PREFIX} private message ignored — sender not allowed (chat ${chatId}, sender ${sender}, phone ${senderAlt ?? 'unknown'})`;
}

/**
 * One inbound message → one decision (ADR-0098 D3 gate, then the vocabulary of ADR-0090 D4/D8 + ADR-0092 D4).
 * - our own echoes ('fromMe') are ignored;
 * - the sender is 'participant' in a group, 'remoteJid' in a DM;
 * - DM, `/id` from an allow-listed sender → the ids, on every bot (a `disabled` one included — ADR-0113 D5 keeps AC16);
 * - DM, mode `disabled` → one log line, nothing sent, strangers included (ADR-0113 D5, ADR-0153 D6);
 * - DM, sender not allow-listed → one log line and no DSI call; the reply `Not authorized.` only when the bot says
 *   `strangers: 'notAuthorized'` (ADR-0153 D1) — `/id` included (D3);
 * - group: admitted only when allowGroups is on AND we are mentioned AND the sender is allow-listed —
 *   otherwise ignored silently.
 */
export async function routeUpdate(msg: WaMessage, deps: BotDeps): Promise<RouteResult> {
	if (msg.key.fromMe) return { action: 'ignored' };
	let text = msg.text?.trim() ?? ''; // replaced by the gate's body when a wake word is stripped (ADR-0113 D4)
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
	// ADR-0113 D7: the wake test reads text — the message's own, or a media item's caption when the message has none.
	const hadText = text.length > 0; // a caption-only message contributes its caption once, as before
	const gateInput = hadText ? text : media.map((m) => m.caption ?? '').filter((c) => c.length > 0).join('\n');
	// ADR-0114 D3–D5: the gate is told whether the list names this bot — the half of the chip test the gate cannot make itself.
	// The input is the text or, when there is none, the caption: the chip rule is the same for both.
	const gate = group ? undefined : privateGate(deps.settings, gateInput, isMentioned(msg.mentions, deps.me, deps.meLid)); // the one place the rule is asked (ADR-0113 D9)
	const allowed = isAllowedSender(sender, deps.settings.allowJids) || isAllowedSender(senderAlt, deps.settings.allowJids);
	// /id answers an ALLOW-LISTED sender on every bot, a `disabled` one included (ADR-0153 D3; ADR-0113 D5's AC16): the allow-list
	// has just said yes, so this is the one place a stranger is never answered from — the two refusals below cover everyone else.
	const first = classify(text);
	if (!group && first.kind === 'command' && first.name === '/id' && allowed) {
		const t = 'chat id: ' + msg.key.remoteJid + '\nyour id: ' + sender;
		await replyText(deps, msg, t);
		return { action: 'reply', text: t };
	}
	if (gate?.verdict === 'disabled') {
		// ADR-0113 D5 (amendment 2026-12-11a b): `disabled` silences EVERY private chat, strangers included — so it
		// is asked before the allow-list's refusal. D6: one log line, and the chat stays silent. ADR-0153 D6: whatever `strangers` says.
		deps.log?.(`${LOG_PREFIX} private message ignored — disabled`);
		return { action: 'ignored' };
	}
	if (!group && !allowed) {
		// ADR-0153 D1–D4: a private sender not on the list gets NOTHING — one log line, no DSI call, on every mode. The reply
		// is opt-in (`strangers: notAuthorized`); `/id` is refused like any other text, so a stranger learns nothing (D3).
		deps.log?.(privateRefusalLine(deps.chatId, sender, senderAlt));
		if (deps.settings.strangers !== 'notAuthorized') return { action: 'ignored' };
		await replyText(deps, msg, NOT_AUTHORIZED);
		return { action: 'reply', text: NOT_AUTHORIZED };
	}
	if (group) {
		// ADR-0112 D4: the gate asks its three questions in a fixed order; the FIRST failed one is named in ONE log line, and the chat stays silent.
		const reason = !deps.settings.allowGroups ? 'groups off' : !isMentioned(msg.mentions, deps.me, deps.meLid) ? 'not mentioned' : !allowed ? 'sender not allowed' : null;
		if (reason !== null) {
			deps.log?.(`${LOG_PREFIX} group message ignored — ${reason} (chat ${deps.chatId}, sender ${sender})`);
			return { action: 'ignored' };
		}
	}
	if (gate?.verdict === 'no-wake') {
		// ADR-0113 D3: the allow-list has said yes (a stranger was refused above); now the first word decides. D6: one log line.
		deps.log?.(`${LOG_PREFIX} private message ignored — no wake word (chat ${deps.chatId}, sender ${sender})`);
		return { action: 'ignored' };
	}
	// ADR-0113 D4: the wake word is addressing, not content — the stripped body is the text from here on.
	// ADR-0114 amendment (2026-12-11b): in a GROUP too the chips at the front are the address line. The gate above has just
	// confirmed this bot is named, so the run of leading `@`-words is removed here — `@Bot /new --coder` is the command, not a prompt.
	const groupChips = group ? splitWake(gateInput, '@') : { wakes: false, body: gateInput };
	const body = gate?.verdict === 'admit' ? gate.text : groupChips.wakes ? groupChips.body : gateInput;
	const wakeStripped = body !== gateInput; // a stripped wake word, a stripped chip, or a stripped group address line
	if (wakeStripped) text = body;

	const { client, map } = deps;
	const rec = get(map, deps.chatId);
	const meta = touchMetaFor(msg);
	const c = classify(text);
	if (c.kind === 'unknown') {
		// ADR-0126 D6: `/voice` reports, never toggles — answered here, before any session exists. It stays out of COMMANDS
		// (the pinned vocabulary and README table are byte-identical), so it arrives as an unknown slash word.
		if (c.name === '/voice') {
			// ADR-0156 D5: the probe stays behind the door's `deps.voiceStatus` seam; the text is the bridge's.
			const st = (deps.voiceStatus ?? voiceStatus)(deps.voice ?? resolveVoiceSettings({}));
			const text = voiceReplyText(st);
			await replyText(deps, msg, text);
			return { action: 'reply', text };
		}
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
				// ADR-0104 D5 on this door (ADR-0105 D10): --coder builds THIS session from bot-coder; the map record stores no preset.
				const parsed = parseNewArg(arg);
				if ('usage' in parsed) return reply(parsed.usage);
				const cwd = deps.settings.cwd ?? rec.cwd;
				const { sessionId } = await client.createSession(cwd, parsed.preset ?? deps.settings.agentPreset, 'whatsapp');
				setSession(map, deps.chatId, sessionId, meta);
				deps.save(map);
				return reply(`new session in ${cwd}`);
			}
			case '/ws': {
				if (arg.length === 0) return reply(`usage: /ws <path>  (current: ${rec.cwd})`);
				setCwd(map, deps.chatId, arg, meta); // ADR-0090 D8: cwd only — the live session is untouched
				deps.save(map);
				return reply(`workspace set to ${arg} — applies to /new`);
			}
			case '/status': {
				if (rec.sessionId === null) return reply(NO_SESSION_YET);
				const poll = await client.events(rec.sessionId, -1);
				return reply(`running: ${poll.running}`);
			}
			// ADR-0133 D7: the load, from the ledger; `rotate` runs the handshake now, threshold or not.
			case '/ctx': {
				const parsed = parseCtxArg(arg);
				if ('usage' in parsed) return reply(parsed.usage);
				if (rec.sessionId === null) return reply(NO_SESSION_YET);
				const load = contextLoad((await client.events(rec.sessionId, -1)).entries, deps.settings.notebook?.contextWindow);
				if (parsed.rotate) {
					await rotateNow(deps, msg, rec.sessionId, load, 'forced', '/ctx rotate');
					return { action: 'ignored' };
				}
				return reply(loadLine(load, rec.notebook === true, undefined, rec));
			}
			// ADR-0133 D5: opt-in per chat — the flag lives on the chat record, the session is untouched.
			case '/notebook': {
				const parsed = parseNotebookArg(arg);
				if (!('on' in parsed) && !('every' in parsed) && !('everyOff' in parsed)) return reply(parsed.usage);
				const at = deps.settings.notebook?.rotateAtPercent;
				const onLine = (): string => `notebook on — GOAL.md and STATE.md live in ${rec.cwd}; ${at === undefined ? 'rotation off until notebook.contextWindow is set in settings' : `rotation at ${at}%`}`;
				if ('everyOff' in parsed) {
					// ADR-0133 Amendment 1 (D12): the beat goes, the notebook stays armed.
					clearCadence(map, deps.chatId);
					touchChat(map, deps.chatId, meta);
					deps.save(map);
					return reply('notebook every off');
				}
				if ('every' in parsed) {
					// ADR-0133 Amendment 1 (D9/D12): `every` implies on — the beat needs the header and the hook.
					const every = parseEveryArg(parsed.every);
					if (!('everyMs' in every)) return reply(NOTEBOOK_USAGE);
					const { everyMs, task } = every;
					const wasArmed = rec.notebook === true;
					const next = Date.now() + everyMs;
					setCadence(map, deps.chatId, everyMs, task, next);
					touchChat(map, deps.chatId, meta);
					deps.save(map);
					const nextAt = new Date(next);
					const hhmm = `${String(nextAt.getHours()).padStart(2, '0')}:${String(nextAt.getMinutes()).padStart(2, '0')}`;
					return reply(`${wasArmed ? '' : onLine() + '\n'}every ${everyLabel(everyMs)} — next ${hhmm} · task: ${task}`);
				}
				// ADR-0133 Amendment 1 (D12): `/notebook off` disarms AND drops the beat — a cadence cannot live on an unarmed chat.
				setNotebook(map, deps.chatId, parsed.on, meta);
				if (!parsed.on) clearCadence(map, deps.chatId);
				deps.save(map);
				return reply(parsed.on ? onLine() : 'notebook off');
			}
			case '/cancel': {
				if (rec.sessionId === null) return reply('no session yet');
				try {
					const r = await client.cancel(rec.sessionId);
					touchChat(map, deps.chatId, meta);
					deps.save(map);
					return reply(r.accepted ? 'cancel sent' : 'nothing to cancel');
				} catch (err) {
					if (isSessionNotFound(err) && (await confirmSessionMissing(client, rec.sessionId))) {
						clearSession(map, deps.chatId, meta);
						deps.save(map);
						return reply('nothing to cancel');
					}
					throw err;
				}
			}
			case '/skills':
				return skillsCommand(deps, msg, arg, meta);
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

	const { sessionId: initialSessionId, created: createdOnEntry } = await ensureSession(deps, meta);
	let healed = false;
	const recreate = async (): Promise<string> => {
		healed = true;
		return recreateSession(deps, meta);
	};
	const logRecover = (line: string): void => {
		deps.log?.(`${LOG_PREFIX} ${line}`);
	};
	if (media.length === 0) {
		const res = await recoverStaleSession({
			sessionId: initialSessionId,
			client,
			recreate,
			log: logRecover,
			run: (sid) => promptAndTurn(deps, msg, sid, { text })
		});
		if (!createdOnEntry && !healed) {
			touchChat(map, deps.chatId, meta);
			deps.save(map);
		}
		return res;
	}

	// Media (ADR-0098 D7, ADR-0123 D3): download Baileys media ONCE before recovery so file/prompt retry never re-downloads.
	let shaped: ShapedInbound | null = null;
	let ownCaption = '';
		if (deps.downloadMediaMessage) {
			// ADR-0126 D3/D6: the transcriber is always injected — an absent `voice` block is the defaults, which are on.
			const transcribe = deps.transcribeVoice ?? transcribeVoice;
			const voice = deps.voice ?? resolveVoiceSettings({});
			shaped = await shapeInbound(msg.message, { downloadMediaMessage: deps.downloadMediaMessage, fullMessage: msg.full, transcribe: (bytes, seconds) => transcribe(bytes, seconds === undefined ? { settings: voice } : { settings: voice, seconds }) });
			// ADR-0110 D8: a failed download is logged with the shape it was handed — one line per failure, never a prompt line.
			for (const f of shaped.failures) deps.log?.(`${LOG_PREFIX} media: ${f.name} — ${f.status ?? 'no status'} ${f.message} keys=${f.keys.join(',')}`);
			// ADR-0126 D5: a note that could not be transcribed is one prompt line (in shaped) and ONE log line.
			for (const v of shaped.voice) if (!v.ok) deps.log?.(`${LOG_PREFIX} voice: ${v.reason}${v.detail ? ' — ' + v.detail : ''}`);
		// the caption is read twice on the wire (message text and the media's own caption) — join what is there
		// ADR-0113 D4: a caption the gate stripped is carried stripped — the wake word never reaches the prompt.
		ownCaption = wakeStripped && shaped.caption === gateInput ? body : shaped.caption;
	}
	const caption = [hadText ? text : '', ownCaption].filter((s) => s.length > 0).join('\n');
	const res = await recoverStaleSession({
		sessionId: initialSessionId,
		client,
		recreate,
		log: logRecover,
		run: async (sid) => {
			let images: PromptImagePart[] = [];
			let promptText = text;
			if (shaped) {
				const { landed, notes } = await landFiles(shaped.files, deps.client, sid);
				images = shaped.images;
				promptText = composePrompt({ ...shaped, caption }, landed, notes);
			} else {
					promptText = composePrompt({ images: [], files: [], caption: text, notes: ['media is not supported on this bot'], failures: [], voice: [] });
			}
			return promptAndTurn(deps, msg, sid, { text: promptText, ...(images.length > 0 ? { images } : {}) });
		}
	});
	if (!createdOnEntry && !healed) {
		touchChat(map, deps.chatId, meta);
		deps.save(map);
	}
	return res;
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
	/** ADR-0105 D7: called on every 'open'; `first` is the first open of THIS process (the only one a later start's guard may kill). */
	onOpen?: (ctx: { first: boolean }) => void | Promise<void>;
	/** ADR-0105 D4: the pair window in ms — set only by the floor command's pair start; absent → today's behaviour, no window. */
	pairWindowMs?: number;
	/** Seam for the pair window's clock. */
	now?: () => number;
	/** Exit code of the logged-out branch: 1 when the SERVER logged us out, 0 for a --logout run (ADR-0105 D5). */
	loggedOutExitCode?: number;
	/** ADR-0117 D2: optional best-effort hook invoked before exit(1) when the pair window elapses. */
	onPairExpired?: (reason: string) => void | Promise<void>;
}

/** ADR-0117 D2: max flush wait when publishing terminal pair state before process.exit(1). */
export const PAIR_PUBLISH_FLUSH_MS = 1_500;

/**
 * ADR-0117 D2: best-effort pairing lifecycle reporter. Never throws or crashes Baileys;
 * logs one warning line on failure. When flushMs is provided (before process.exit),
 * races against flushMs so an unreachable DSI never blocks shutdown.
 */
export async function publishPairBestEffort(
	publish: ((report: WhatsAppPairReport) => Promise<unknown>) | undefined,
	report: WhatsAppPairReport,
	log: (line: string) => void,
	flushMs?: number
): Promise<void> {
	if (!publish) return;
	const call = Promise.resolve()
		.then(() => publish(report))
		.then(() => undefined)
		.catch((err: unknown) => {
			log(`${LOG_PREFIX} pair publish (${report.state}) failed: ${err instanceof Error ? err.message : String(err)}`);
		});
	if (flushMs === undefined) return call;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			call,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, flushMs);
				timer.unref?.();
			})
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/** ADR-0105 D4: no scan inside the window → this line, exit 1. The bot stays declared and unpaired. */
export function pairWindowElapsedLine(ms: number): string {
	const minutes = Math.max(1, Math.round(ms / 60_000));
	return LOG_PREFIX + ' no scan within ' + minutes + ' minute' + (minutes === 1 ? '' : 's') + ' — this bot is declared but not paired';
}

/** The 'connection.update' branches of PRD §3.6, as a pure state machine over injected effects. */
export function createLifecycle(deps: LifecycleDeps) {
	let attempts = 0;
	let version = 0;
	let stopped = false;
	let everOpened = false;
	const startedAt = (deps.now ?? (() => Date.now()))();
	return {
		get version() {
			return version;
		},
		/** ADR-0105 D7/D4: has this process ever opened the socket? */
		get opened() {
			return everOpened;
		},
		/** Is the pair window still running? false when none was given. */
		inPairWindow(): boolean {
			return deps.pairWindowMs !== undefined && (deps.now ?? (() => Date.now()))() - startedAt < deps.pairWindowMs;
		},
		/**
		 * ADR-0105 D4: the window's timer fired. True when it ended the process (no open yet:
		 * one line, exit 1); false when the bot had already opened, or when no window was given.
		 */
		pairWindowElapsed(): boolean {
			if (deps.pairWindowMs === undefined || everOpened) return false;
			stopped = true;
			const reason = pairWindowElapsedLine(deps.pairWindowMs);
			deps.log(reason);
			if (deps.onPairExpired) {
				Promise.resolve(deps.onPairExpired(reason))
					.catch(() => {})
					.finally(() => deps.exit(1));
			} else {
				deps.exit(1);
			}
			return true;
		},
		onConnectionUpdate(update: Partial<ConnectionState>): void {
			if (update.qr) {
				version++;
				deps.onQr(update.qr, version);
			}
			if (update.connection === 'open') {
				attempts = 0;
				deps.log(LOG_PREFIX + ' connected — listening for messages');
				const first = !everOpened;
				everOpened = true;
				Promise.resolve(deps.onOpen?.({ first })).catch((err: unknown) => deps.log(LOG_PREFIX + ' open handler failed: ' + (err instanceof Error ? err.message : String(err))));
			}
			if (update.connection === 'close') {
				const code = disconnectCode(update.lastDisconnect?.error);
				if (code === DisconnectReason.loggedOut) {
					stopped = true;
					const moved = deps.moveAside(deps.authDir);
					deps.log(LOG_PREFIX + ' logged out — credentials moved to ' + moved + '; scan the QR again to pair');
					deps.exit(deps.loggedOutExitCode ?? 1);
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

/** ADR-0105 D5: a --logout run that never opens the socket gives up after this long. */
export const LOGOUT_TIMEOUT_MS = 30_000;
export const LOGOUT_NOT_REACHED_LINE = '[whatsapp-bot] logout not reached — no connection within 30 s; the credential folder is untouched';

/**
 * The --logout watchdog (ADR-0105 D5), pure over a clock: `check(now)` ends the run with exit 2
 * unless the socket opened first. The folder is never touched on this path.
 */
export function createLogoutGuard(deps: { startedAt: number; exit: (code: number) => void; log?: (line: string) => void; timeoutMs?: number }) {
	let opened = false;
	return {
		opened: () => {
			opened = true;
		},
		check: (now: number): boolean => {
			if (opened || now - deps.startedAt < (deps.timeoutMs ?? LOGOUT_TIMEOUT_MS)) return false;
			(deps.log ?? console.error)(LOGOUT_NOT_REACHED_LINE);
			deps.exit(2);
			return true;
		}
	};
}

/**
 * ADR-0105 D7: ask the other status ports of this floor's row (1 s each; an error = absent)
 * which number each sibling bot serves. Pure over an injected GET so the guard is testable.
 */
export async function siblingNumbersOnFloor(
	slot: number,
	myPort: number,
	get: (url: string, timeoutMs: number) => Promise<{ status: number; text: string }> = httpGet
): Promise<SiblingNumber[]> {
	const myIndex = Array.from({ length: WHATSAPP_BOTS_PER_FLOOR }, (_, i) => i).find((i) => whatsappPortForSlot(slot, i) === myPort);
	if (myIndex === undefined) return [];
	const out: SiblingNumber[] = [];
	for (const i of siblingIndices(myIndex, WHATSAPP_BOTS_PER_FLOOR)) {
		try {
			const res = await get(whatsappStatusUrl(slot, i), 1000);
			const body = parseStatusBody(res.text);
			if (body !== null && body.bot !== undefined) {
				out.push({ bot: body.bot, number: typeof body.number === 'string' ? body.number : null });
			}
		} catch {
			// absent
		}
	}
	return out;
}

/** ADR-0105 D4: `DSI_WHATSAPP_PAIR_WINDOW_MS` → the window in ms (a positive integer); unset or junk → undefined (today's behaviour). */
export function pairWindowMsFromEnv(value: string | undefined): number | undefined {
	if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
	const n = Number(value.trim());
	return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** Boot: clear error line + exit 1 on missing settings — no crash loop; the status listener answers before the socket exists. */

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const log = (line: string): void => console.error(line);
	const argv = process.argv.slice(2);
	// ADR-0100 D2 as amended / ADR-0105 D3: this process is ONE declared bot — it must be started with
	// `--bot <name>`, and the name must be in the settings list. Extra unknown argv tokens are ignored (BC-8).
	const botName = botNameFromArgv(argv);
	if (botName === undefined) {
		log(LOG_PREFIX + ' not starting: ' + MISSING_BOT_LINE);
		process.exit(1);
	}
	// ADR-0105 D5: `--logout` with `--bot <name>` logs this bot's device out and leaves — no status port, no messages.
	const logoutRun = flagFromArgv(argv, '--logout');
	// ADR-0140 D1: the three-term order, from the env this process was handed — never a module constant.
	const settingsFile = settingsPath(env);
	const settings = readWhatsAppSettings(settingsFile);
	if (settings.token.length === 0) {
		log(LOG_PREFIX + ' not starting: ' + settingsFile + ' is missing dsitoken — set top-level dsitoken or restart DSI to auto-generate it (see packages/whatsapp-bot/README.md)');
		process.exit(1);
	}
	if (settings.bots.length === 0) {
		log(LOG_PREFIX + ' not starting: ' + settingsFile + ' ' + MISSING_WHATSAPP_LINE);
		process.exit(1);
	}
	let spec: WhatsAppBotSpec;
	try {
		spec = selectWhatsAppBot(settings.bots, botName).spec;
	} catch (err) {
		log(LOG_PREFIX + ' not starting: --bot ' + botName + ': ' + (err instanceof Error ? err.message : String(err)) + ' — start it with a declared name, or add it with /dsi-whatsapp --pair --bot ' + botName);
		process.exit(1);
	}
	const botSettings = botSettingsOf(spec, settings.wakeupBot, settings.notebook); // ADR-0113 D2: the section's wake character reaches the router through here; ADR-0133 D2: the notebook block too
	// Pairing mode (ADR-0098 D3, Live-Verify finding 2026-12-05): the operator cannot know their JID
	// before the first QR scan, so an empty allow-list must not block boot. In pairing mode /id
	// answers anyone (the control matrix row); every other command and prompt is refused until the
	// operator adds their JID and restarts.
	if (!logoutRun && botSettings.allowJids.length === 0) {
		log(LOG_PREFIX + ' pairing mode: bot ' + botName + ' has an empty allowJids — /id answers, everything else is refused; add your JID and restart');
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
	// ADR-0113 D8 (amended ADR-0117 D6), ADR-0153 D5: one line per boot — the private-chat mode, the strangers mode, the wake
	// character, and every default that was taken.
	const privateMode = botSettings.privateMessage ?? DEFAULT_PRIVATE_MODE;
	const wakeupUnusable = settings.wakeupBotRaw !== undefined && (typeof settings.wakeupBotRaw !== 'string' || settings.wakeupBotRaw.trim().length === 0);
	log(
		`${LOG_PREFIX} private messages: ${privateMode}` +
			(privateMode === 'mention' ? ` (wake "${botSettings.wakeupBot}")` : '') +
			(spec.privateMessage === null ? ` — privateMessage ${JSON.stringify(spec.privateMessageRaw ?? null)} not understood, using mention` : '') +
			` — strangers: ${botSettings.strangers}` +
			(spec.strangersRaw !== undefined ? ` — strangers ${JSON.stringify(spec.strangersRaw ?? null)} not understood, using silent` : '') +
			(wakeupUnusable ? ` — wakeupBot ${JSON.stringify(settings.wakeupBotRaw)} unusable, using "${DEFAULT_WAKEUP}"` : '')
	);

	const client = createDsiClient({ baseUrl, token: settings.token });
	const chatMapPath = chatMapPathFor(botName, env); // ADR-0105 D3: keyed by the bot's NAME; ADR-0140 D2: under the handed home
	const map = loadChatMap(chatMapPath, 'whatsapp-bot');
	const save = (m: ChatMap): void => saveChatMap(m, chatMapPath);

	// Identity endpoint first (ADR-0091 D2): the floor can find this bot the moment it exists —
	// and, since ADR-0100 D2 as amended (W1), tell it by name: the status body carries `bot` on every face.
	// ADR-0105 D7: `number` is null until the socket opens — it arrives through setStatus.
	const statusBody: BotStatus & { bot: string } = { slot, pid: process.pid, upstream: baseUrl, startedAt: new Date().toISOString(), allowCount: botSettings.allowJids.length, bot: botName, number: null };
	const status = startStatusListener({
		port: logoutRun ? 0 : env['DSI_WHATSAPP_PORT'], // a --logout run answers no port
		logPrefix: 'whatsapp-bot',
		status: statusBody,
		// ADR-0133 Amendment 2 (D14): the ONE write route — the model's hand writes through the router's writer.
		// Amendment 2 (D17): the READ route — the model's `/ctx`, answered by the same computation as the router's.
		onCadence: cadenceSeam(map, save),
		onCtx: ctxSeam({ client, settings }, map)
	});
	const statusLine = status.port === null ? 'status: off' : 'status: http://127.0.0.1:' + status.port + '/';

	const authDir = logoutRun && botName === WHATSAPP_BOT_NAME ? authDirForSlot(slot, env) : authDirFor(slot, botName, env); // ADR-0105 D3; ADR-0140 D2: under the handed home
	const { state, saveCreds } = await openAuth(authDir);
	const writeQr = onQr({ log, stdout: process.stdout });

	let me: string | undefined;
	let meLid: string | undefined; // ADR-0112 D2: the bot's second name; `me` keeps its type, its value and the number guard's job
	// ADR-0105 D4: the pair window is set ONLY by the floor command's pair start.
	const pairWindowMs = logoutRun ? undefined : pairWindowMsFromEnv(env['DSI_WHATSAPP_PAIR_WINDOW_MS']);
	const pairDeadlineIso = pairWindowMs !== undefined ? new Date(Date.now() + pairWindowMs).toISOString() : undefined;
	const logoutGuard = logoutRun ? createLogoutGuard({ startedAt: Date.now(), exit: (code) => process.exit(code), log }) : null;
	const lifecycle = createLifecycle({
		log,
		onQr: logoutRun
			? () => false
			: (qr, version) => {
					const wrote = writeQr(qr, version);
					if (wrote) {
						let modules: string[] | undefined;
						try {
							modules = qrMatrix(qr);
						} catch (err) {
							log(`${LOG_PREFIX} qrMatrix failed: ${err instanceof Error ? err.message : String(err)}`);
						}
						const expiresAt = pairDeadlineIso ?? new Date(Date.now() + 180_000).toISOString();
						void publishPairBestEffort(
							client.publishWhatsAppPair,
							{
								bot: botName,
								slot,
								state: 'qr',
								version,
								qr,
								...(modules ? { modules } : {}),
								expiresAt,
								allowCount: botSettings.allowJids.length,
								privateMessage: privateMode,
								wakeupBot: botSettings.wakeupBot ?? DEFAULT_WAKEUP
							},
							log
						);
					}
					return wrote;
				}, // a logout run has no QR to show
		moveAside,
		exit: (code) => process.exit(code),
		authDir,
		...(logoutRun ? { loggedOutExitCode: 0 } : {}),
		...(pairWindowMs !== undefined
			? {
					pairWindowMs,
					onPairExpired: (reason: string) =>
						publishPairBestEffort(
							client.publishWhatsAppPair,
							{ bot: botName, slot, state: 'expired', reason },
							log,
							PAIR_PUBLISH_FLUSH_MS
						)
				}
			: {}),
		// ADR-0105 D7 — the number guard, at every open; it only ever ends the process on the first open of a
		// start (or inside the pair window) — a reconnect is never killed (guardDecision).
		onOpen: async ({ first }) => {
			logoutGuard?.opened();
			if (logoutRun) {
				await currentSock?.logout(); // the logged-out branch then moves the folder aside and exits 0
				return;
			}
			const siblings = await siblingNumbersOnFloor(slot, status.port ?? 0);
			const decision = guardDecision(me, siblings, { first, inPairWindow: lifecycle.inPairWindow() });
			if (decision.kind === 'refuse') {
				log(LOG_PREFIX + ' ' + decision.line);
				if (decision.moveAside) moveAside(authDir); // its OWN fresh credentials, never a sibling's
				await publishPairBestEffort(
					client.publishWhatsAppPair,
					{ bot: botName, slot, state: 'error', reason: decision.line },
					log,
					PAIR_PUBLISH_FLUSH_MS
				);
				process.exit(1);
				return;
			}
			status.setStatus({ number: decision.number });
			void publishPairBestEffort(
				client.publishWhatsAppPair,
				{
					bot: botName,
					slot,
					state: 'paired',
					...(decision.number ? { number: decision.number } : {}),
					allowCount: botSettings.allowJids.length,
					privateMessage: privateMode,
					wakeupBot: botSettings.wakeupBot ?? DEFAULT_WAKEUP
				},
				log
			);
		},
		// NOT unref'd: the bot's lifetime IS the socket's — an unref'd reconnect let the process exit 0 on its first drop.
		reconnect: (delayMs) => {
			setTimeout(() => void connect(), delayMs);
		}
	});

	let currentSock: ReturnType<typeof makeWASocket> | undefined;
	const connect = async (): Promise<void> => {
		// printQRInTerminal is deliberately absent (BC-7): the QR reaches a terminal through qr.ts only.
		// Client identity mirrors the production reference (OpenClaw session.ts:242 `['openclaw','cli',VERSION]`):
		// an unknown browser name maps to CompanionWebClientType OTHER_WEB_CLIENT = platform 0 in the QR, which
		// is what the phone completes pairing with. The stock ['Mac OS','Chrome'] identity produced platform 1 and
		// the phone accepted the first scan but never finished the second (Live-Verify 2026-12-05: no pair-success,
		// empty creds dir). Browsers.macOS('Desktop') is worse still: a 428 at registration (W2 finding 1).
		const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
		// ADR-0112 D2: seed the second name from the pairing file before every socket, so a reconnect opens with it known.
		meLid = state.creds.me?.lid ?? meLid;
		const sock = makeWASocket({
			auth: { creds: state.creds, keys: state.keys },
			logger: baileysLogger(parseBaileysLogLevel(env['WA_BAILEYS_LOG'])),
			getMessage: async () => undefined,
			browser: ['dsi', 'whatsapp-bot', PKG_VERSION],
			...(version ? { version } : {}), // the live WAWeb version, as the reference fetches it per connect
			syncFullHistory: false, // a bridge does not drag the phone's history
			markOnlineOnConnect: false
		});
		currentSock = sock; // ADR-0105 D5: the --logout run's onOpen logs THIS socket out
		sock.ev.on('creds.update', (update) => {
			// ADR-0112 D2: WhatsApp hands the second name over here; keep it before the file is saved.
			const lid = update?.me?.lid;
			if (typeof lid === 'string' && lid.length > 0) meLid = lid;
			void saveCreds().catch((err: unknown) => log(LOG_PREFIX + ' saveCreds failed: ' + (err instanceof Error ? err.message : String(err))));
		});
		sock.ev.on('connection.update', (u) => {
			lifecycle.onConnectionUpdate(u);
			if (u.connection === 'open' && sock.user?.id) {
				me = sock.user.id; // the mention a group message must carry (D3) — and the number the guard compares (ADR-0105 D7)
				log(LOG_PREFIX + ' paired as ' + me);
				log(LOG_PREFIX + ' group names: me ' + me + ', lid ' + (meLid ?? 'unknown')); // ADR-0112 D6: both names, or why the gate is phone-identity only
			}
		});
		sock.ev.on('messages.upsert', (batch) => {
			if (logoutRun || batch.type !== 'notify') return; // a --logout run handles no message (ADR-0105 D5)
			for (const m of batch.messages) {
				// ADR-0114 D1: one reader opens every box — the words from the text box, the addressed list from whichever box carries it.
				const { text, mentions } = readEnvelope(m.message);
				const msg: WaMessage = { key: m.key, text, ...(mentions.length > 0 ? { mentions } : {}), ...(m.message ? { message: m.message as unknown as Record<string, unknown> } : {}), full: m as unknown as Record<string, unknown> };

				const chatId = m.key.remoteJid ?? '';
				const keyAlts = m.key as { remoteJidAlt?: string; participantAlt?: string };
				const cridSuffix = cridTag(m.key.id); // ADR-0115 D2: the same id the prompt's line carries
				log(`${LOG_PREFIX} message from ${m.key.participant ?? chatId}${keyAlts.remoteJidAlt ? ' (' + keyAlts.remoteJidAlt + ')' : ''}${keyAlts.participantAlt ? ' (' + keyAlts.participantAlt + ')' : ''}${m.key.fromMe ? ' (fromMe)' : ''}: ${text.length > 0 ? JSON.stringify(text.slice(0, 60)) : '(media)'}${cridSuffix.length > 0 ? ' ' + cridSuffix : ''}`); // ADR-0112: the sender's second handle, so the log says which name the allow-list met; ADR-0115: and the message's id
				const out = createWhatsAppOut(sock, chatId, log);
				const deps: BotDeps = {
					settings: botSettings,
					client,
					map,
					save,
					chatId,
					me,
					meLid,
					botName,
					out,
					voice: settings.voice ?? resolveVoiceSettings({}),
					startPresence: () => startComposing((type, jid) => sock.sendPresenceUpdate(type, jid), chatId, { log }),
					log,
					downloadMediaMessage: (_media, full) => downloadMediaMessage(full as never, 'buffer', {}),
					notebookLog: (entry) => appendNotebookLog(notebookLogFor(env, botName, chatId), entry)
				};
				void routeUpdate(msg, deps).catch((err: unknown) => {
					log(LOG_PREFIX + ' update failed: ' + (err instanceof Error ? err.message : String(err)));
					// ADR-0132 D2: the bubble carries the host's own cause (paths and tokens stripped) and the probe hint; the log line above stays verbatim.
					const { cause, hint } = refusalLine(err, 'dsi-whatsapp --probe');
					void out.sendPlain(`Something went wrong: ${cause}${hint ? `\n→ ${hint}` : ''}`, { quote: { key: m.key } }).catch(() => {});
				});
			}
		});
	};

	// ADR-0133 Amendment 1 (D9): the bot-owned beat — every due chat, once a minute, through the same prompt path a human uses.
	// A beat has no inbound message to quote: a synthetic key addressed to the chat is the reply's return address.
	const beatMsg = (chatId: string): WaMessage => {
		const key = { remoteJid: chatId, fromMe: false, id: `beat-${Date.now()}` };
		return { key, text: '', full: { key } }; // no media: nothing ever opens `full`
	};
	const cadence = startCadenceTimer({
		map,
		save,
		log,
	logPath: (chatId) => notebookLogFor(env, botName, chatId),
		fire: async (chatId, sessionId, text) => {
			const sock = currentSock;
			if (!sock) return false;
			const out = createWhatsAppOut(sock, chatId, log);
			const beatDeps: BotDeps = {
				settings: botSettings,
				client,
				map,
				save,
				chatId,
				me,
				meLid,
				botName,
				out,
				voice: settings.voice ?? resolveVoiceSettings({}),
				startPresence: () => startComposing((type, jid) => sock.sendPresenceUpdate(type, jid), chatId, { log }),
				log,
				notebookLog: (entry) => appendNotebookLog(notebookLogFor(env, botName, chatId), entry)
			};
			// D9: the beat's ONLY path — the same promptAndTurn a human message takes (header + hook ride along).
			// A refused busy prompt answers BUSY to the chat and reports it as a plain reply — the turn did not run.
			const result = await promptAndTurn(beatDeps, beatMsg(chatId), sessionId, { text });
			return result.action === 'turn';
		}
});

console.log(LOG_PREFIX + (logoutRun ? ' logging out' : ' bridging WhatsApp → ' + baseUrl) + ' (slot ' + slot + '; bot: ' + botName + '; auth: ' + authDir + '; chats: ' + chatMapPath + '; ' + statusLine + ')');
// ADR-0156 D4/D5: the boot log says whether voice notes are on, and names the flag when they are not — the same
// status `/voice` answers, from the settings resolved for the door above. No `deps` exists at boot scope, so the probe is the bridge's.
const vst = voiceStatus(settings.voice ?? resolveVoiceSettings({}));
console.log(`[whatsapp-bot] voice: ${vst.on ? vst.detail : 'off — ' + vst.detail + '; run: ' + VOICE_INSTALL_CMD}`);
if (pairWindowMs !== undefined) {
		// ADR-0105 D4: no scan inside the window → one line, exit 1; the entry stays and the bot shows unpaired.
		setTimeout(() => lifecycle.pairWindowElapsed(), pairWindowMs);
	}
	if (logoutGuard) setTimeout(() => logoutGuard.check(Date.now()), LOGOUT_TIMEOUT_MS); // ADR-0105 D5: exit 2, folder untouched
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
