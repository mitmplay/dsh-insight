/**
 * bots-config — the bots[] reader (ADR-0100 D1 as amended 2026-12-06: no bot
 * is bare-named). Every settings section declares its bots as a `bots[]`
 * list — there is no flat alias. A bot's name is its identity everywhere:
 * its chat map (`telegram-chats.<name>.json`), its argv token (`--bot <name>`),
 * and its log file all carry it. A bot may be *called* `default`; it is then
 * an ordinary named bot like any other.
 *
 * Pure: no fs, no env, no YAML — the face reads the file and hands the parsed
 * document in. The shape is platform-neutral (a later face passes its own
 * section name); only the section name is the face's (ADR-0098 D1). Every
 * error names the offending bot or the exact YAML to add; nothing is guessed.
 *
 * ADR-0105 D1: the identity field and the empty-list policy belong to the FACE
 * (BotsFacePolicy); the WhatsApp list is read by readWhatsAppBots — no token.
 */
 
 /** A bot's name becomes a file name and an argv token, so it is restricted like a subagent name. */
export const BOT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** The blueprint a bot with no `agentPreset` builds every session from — a sealed one, never the host default (ADR-0108 D2). */
export const DEFAULT_BOT_PRESET = 'bot-std';

export interface BotSpec {
	name: string;
	botToken: string;
	allowUserIds: number[];
	/** The blueprint every session of this bot is created from (ADR-0100 D3). Always set: absent in settings = `bot-std` (ADR-0108 D2), never the host default. */
	agentPreset: string;
	cwd?: string;
}

/**
 * The face's policy for its bots list (ADR-0105 D1): what makes a bot's second
 * identity, and whether zero bots is legal. Telegram's is the default, so a
 * three-argument parseBots call behaves exactly as it always did.
 */
export interface BotsFacePolicy {
	/** Telegram: botToken (required, unique). WhatsApp: none — the name is the whole identity. */
	identity: 'botToken' | 'name';
	/** Telegram: zero bots is a config error (today's message). WhatsApp: legal — the last unpair leaves `bots: []`. */
	allowEmpty: boolean;
}

export const TELEGRAM_FACE_POLICY: BotsFacePolicy = { identity: 'botToken', allowEmpty: false };
export const WHATSAPP_FACE_POLICY: BotsFacePolicy = { identity: 'name', allowEmpty: true };

/** A WhatsApp bot: a name and who it answers — no token exists (ADR-0105 D1). */
export interface WhatsAppBotSpec {
	name: string;
	/** Digits-only JIDs; empty = pairing mode (only /id answers). */
	allowJids: string[];
	allowGroups: boolean;
	/** Always set: absent in settings = `bot-std` (ADR-0108 D2), never the host default. */
	agentPreset: string;
	cwd?: string;
	/**
	 * What the bot does with a private (1:1) chat (ADR-0113 D1, amended ADR-0117 D6): `mention` (default — only a
	 * message that starts with the wake word or contact chip wakes the bot), `allow` (every allow-listed 1:1 chat),
	 * or `disabled` (silence). The mode when the value is one of the three; `null` when the key is present with any
	 * other value; ABSENT when the key is absent — the bot reads absent and `null` as `mention`.
	 */
	privateMessage?: 'allow' | 'mention' | 'disabled' | null;
	/** The file's `privateMessage` as written, set only when it is not one of the three — the bot's boot line names it (ADR-0113 D8). */
	privateMessageRaw?: unknown;
	/**
	 * What the bot does with a private sender NOT on `allowJids` (ADR-0153 D1, D2): `'notAuthorized'` — today's reply
	 * `Not authorized.`; ABSENT or `null` → silent: nothing sent, no DSI call, one log line. `'notAuthorized'` when the value is
	 * that word; `null` when the key is present with any other value; ABSENT when the key is absent.
	 */
	strangers?: 'notAuthorized' | null;
	/** The file's `strangers` as written, set only when it is not understood — the bot's boot line names it (ADR-0153 D5). */
	strangersRaw?: unknown;
}

export class BotsConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'BotsConfigError';
	}
}

/**
 * Numeric-string ids are coerced (YAML quotes around an id are common), anything
 * else is dropped — never guessed. Parity with DSI's telegram-config.ts; this is
 * the one copy of the rule (it moved here from the Telegram face's reader).
 */
export function coerceIds(value: unknown): number[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((v) => {
		const n =
			typeof v === 'number'
				? v
				: typeof v === 'string' && v.trim().length > 0
					? Number(v.trim())
					: Number.NaN;
		return Number.isFinite(n) ? [n] : [];
	});
}

function text(v: unknown): string | undefined {
	return typeof v === 'string' && v.length > 0 ? v : undefined;
}

/**
 * `doc[section]` → one BotSpec per declared bot, in order. `bots` absent → the
 * flat alias (never throws: the face's boot step owns the missing-field error,
 * as before). `bots` present → validated, dies loud (BotsConfigError).
 */
export function parseBots(doc: Record<string, unknown>, section: string, label: string = section, policy: BotsFacePolicy = TELEGRAM_FACE_POLICY): BotSpec[] {
	const raw = doc[section];
	const rec = (raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
	if (!('bots' in rec) || rec['bots'] === undefined || rec['bots'] === null) {
		// ADR-0100 D1 as amended (2026-12-06): no flat alias. A flat block is a config
		// error that names the exact shape to add — never a silently synthesized bot.
		throw new BotsConfigError([
			`${label} has no bots list — wrap the block in bots:`,
			`${label}:`,
			`  bots:`,
			`    - name: <name>`,
			`      botToken: …`,
			`      allowUserIds: […]`
		].join('\n'));
	}
	const list = rec['bots'];
 	if (!Array.isArray(list)) {
 		throw new BotsConfigError(`${label}.bots must be a list (got ${typeof list})`);
 	}
 	if (list.length === 0 && !policy.allowEmpty) {
		throw new BotsConfigError([
			`${label}.bots is empty — zero bots is a config error; declare at least one bot:`,
			`${label}:`,
			`  bots:`,
			`    - name: <name>`,
			`      botToken: …`,
			`      allowUserIds: […]`
		].join('\n'));
 	}
	const byName = new Map<string, number>();
	const byToken = new Map<string, number>();
	return list.map((entry, i) => {
		const where = `${label}.bots[${i}]`;
		if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
			throw new BotsConfigError(`${where} must be a mapping (got ${entry === null ? 'null' : typeof entry})`);
		}
		const e = entry as Record<string, unknown>;
		const name = e['name'];
		if (typeof name !== 'string' || !BOT_NAME_RE.test(name)) {
			throw new BotsConfigError(
				`${where}: name must match ${BOT_NAME_RE.source} (got ${JSON.stringify(name ?? null)}) — it becomes a file name and an argv token (ADR-0100 D1)`
			);
		}
		const at = `${where} (${name})`;
		const other = byName.get(name);
		if (other !== undefined) {
			throw new BotsConfigError(
				`duplicate bot name "${name}" (${label}.bots[${other}] and ${label}.bots[${i}]) — every bot needs its own name (ADR-0100 D1)`
			);
		}
		byName.set(name, i);
		// ADR-0105 D1: the identity field is the face's. Telegram's token checks are its default.
		let botToken = '';
		if (policy.identity === 'botToken') {
			const token = text(e['botToken']);
			if (token === undefined) {
				throw new BotsConfigError(`${at} is missing botToken — every bot needs its own Telegram token`);
			}
			const sameToken = byToken.get(token);
			if (sameToken !== undefined) {
				// R2: a second `on` for the SAME token is the ADR-0091 incident (Telegram 409 kills the first bot).
				throw new BotsConfigError(
					`duplicate botToken (${label}.bots[${sameToken}] and ${label}.bots[${i}]) — one Telegram token = one live bot (ADR-0091 D6)`
				);
			}
			byToken.set(token, i);
			botToken = token;
		}
		const allowUserIds = coerceIds(e['allowUserIds']);
		if (allowUserIds.length === 0) {
			throw new BotsConfigError(`${at} is missing allowUserIds — nobody could talk to it`);
		}
		const agentPreset = text(e['agentPreset']);
		const cwd = text(e['cwd']);
		return {
			name,
			botToken,
			allowUserIds,
			agentPreset: agentPreset ?? DEFAULT_BOT_PRESET,
			...(cwd === undefined ? {} : { cwd })
		};
	});
}

/** A list entry that is a mapping with a valid, unique name — the checks every face shares. */
function namedEntries(list: unknown[], label: string): Array<{ where: string; name: string; e: Record<string, unknown> }> {
	const byName = new Map<string, number>();
	return list.map((entry, i) => {
		const where = `${label}.bots[${i}]`;
		if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
			throw new BotsConfigError(`${where} must be a mapping (got ${entry === null ? 'null' : typeof entry})`);
		}
		const e = entry as Record<string, unknown>;
		const name = e['name'];
		if (typeof name !== 'string' || !BOT_NAME_RE.test(name)) {
			throw new BotsConfigError(
				`${where}: name must match ${BOT_NAME_RE.source} (got ${JSON.stringify(name ?? null)}) — it becomes a file name and an argv token (ADR-0100 D1)`
			);
		}
		const other = byName.get(name);
		if (other !== undefined) {
			throw new BotsConfigError(
				`duplicate bot name "${name}" (${label}.bots[${other}] and ${label}.bots[${i}]) — every bot needs its own name (ADR-0100 D1)`
			);
		}
		byName.set(name, i);
		return { where, name, e };
	});
}

const WHATSAPP_FLAT_KEYS = ['allowJids', 'allowGroups', 'agentPreset', 'cwd'] as const;

/** JIDs as trimmed, non-empty strings — anything else is dropped, never guessed. */
function jidsOf(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
		: [];
}

/** Like `text`, but a string is trimmed first (the WhatsApp face always trimmed its preset — ADR-0104 D3). */
function trimmedText(v: unknown): string | undefined {
	return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/** ADR-0113 D1: the three private-chat modes, compared exactly — a typo, a blank or a non-string is never guessed. */
function isPrivateMessageMode(v: unknown): v is 'allow' | 'mention' | 'disabled' {
	return v === 'allow' || v === 'mention' || v === 'disabled';
}

/** ADR-0153 D2: the one strangers value that restores the reply, compared exactly — anything else boots silent. */
function isStrangersMode(v: unknown): v is 'notAuthorized' {
	return v === 'notAuthorized';
}

function whatsappEntry(e: Record<string, unknown>): Omit<WhatsAppBotSpec, 'name'> {
	const allowJids = jidsOf(e['allowJids']); // may be empty: pairing mode
	const allowGroups = e['allowGroups'] === true;
	const agentPreset = trimmedText(e['agentPreset']);
	const cwd = trimmedText(e['cwd']);
	// ADR-0113 D1: one of the three modes is carried as written; any other present value is `null` (with the raw
	// value beside it); an absent key adds NO property, so a spec that never declared it keeps its exact shape.
	const privateMessage = isPrivateMessageMode(e['privateMessage']) ? e['privateMessage'] : null;
	// ADR-0153 D2, D5: the same pattern for `strangers` — absent adds NO property, a typo keeps its raw value beside the null.
	const strangers = isStrangersMode(e['strangers']) ? e['strangers'] : null;
	return {
		allowJids,
		allowGroups,
		agentPreset: agentPreset ?? DEFAULT_BOT_PRESET,
		...('privateMessage' in e ? { privateMessage, ...(privateMessage === null ? { privateMessageRaw: e['privateMessage'] } : {}) } : {}),
		...('strangers' in e ? { strangers, ...(strangers === null ? { strangersRaw: e['strangers'] } : {}) } : {}),
		...(cwd === undefined ? {} : { cwd })
	};
}

/**
 * `doc.whatsapp` → one WhatsAppBotSpec per declared bot, in order (ADR-0105 D1).
 * `bots` present → authoritative (its flat keys are ignored). `bots` absent →
 * the flat block every install has today is lifted into ONE bot named
 * `whatsapp`; a section with none of the bot's keys → []. `bots: []` → [].
 * Dies loud on a bad name, a duplicate name or a `bots` that is not a list.
 */
export function readWhatsAppBots(doc: Record<string, unknown>, section: string = 'whatsapp'): WhatsAppBotSpec[] {
	const raw = doc[section];
	const rec = (raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
	if (!('bots' in rec) || rec['bots'] === undefined || rec['bots'] === null) {
		if (rec['name'] !== undefined) {
			throw new BotsConfigError(`${section}: a flat block may not carry name — declare it under bots:`);
		}
		if (!WHATSAPP_FLAT_KEYS.some((k) => k in rec)) return [];
		const { name: _ignored, ...flat } = rec;
		return [{ name: 'whatsapp', ...whatsappEntry(flat) }];
	}
	const list = rec['bots'];
	if (!Array.isArray(list)) {
		throw new BotsConfigError(`${section}.bots must be a list (got ${typeof list})`);
	}
	return namedEntries(list, section).map(({ name, e }) => ({ name, ...whatsappEntry(e) }));
}

/** The named bot and its index (= its place in `bots[]`, which is its place in the port band, ADR-0100 D2). */
export function selectBot(specs: readonly BotSpec[], name: string, label: string = 'bots'): { spec: BotSpec; index: number } {
	const index = specs.findIndex((s) => s.name === name);
	if (index < 0) {
		throw new BotsConfigError(
			`no bot named "${name}" in ${label} — declared: ${specs.map((s) => s.name).join(', ')}`
		);
	}
	return { spec: specs[index]!, index };
}

/**
 * The chat map of bot `name`: always `<home>/.dsi/telegram-chats.<name>.json` —
 * every bot is named, so every map is suffixed (ADR-0100 D2 as amended
 * 2026-12-06). A bot called `default` gets `telegram-chats.default.json`.
 */
/** `home` is the floor's DSI home (`dsiHome()`, ADR-0136) — this module stays pure and never reads env; the caller owns the home. */
export function chatMapPathFor(name: string, home: string): string {
	const base = home.replace(/\/+$/, '');
	return `${base}/telegram-chats.${name}.json`;
}
