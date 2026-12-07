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
 */
 
 /** A bot's name becomes a file name and an argv token, so it is restricted like a subagent name. */
 export const BOT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
 
export interface BotSpec {
	name: string;
	botToken: string;
	allowUserIds: number[];
	/** The blueprint every session of this bot is created from (ADR-0100 D3); absent = the host's default preset. */
	agentPreset?: string;
	cwd?: string;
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
export function parseBots(doc: Record<string, unknown>, section: string, label: string = section): BotSpec[] {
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
 	if (list.length === 0) {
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
		const botToken = text(e['botToken']);
		if (botToken === undefined) {
			throw new BotsConfigError(`${at} is missing botToken — every bot needs its own Telegram token`);
		}
		const sameToken = byToken.get(botToken);
		if (sameToken !== undefined) {
			// R2: a second `on` for the SAME token is the ADR-0091 incident (Telegram 409 kills the first bot).
			throw new BotsConfigError(
				`duplicate botToken (${label}.bots[${sameToken}] and ${label}.bots[${i}]) — one Telegram token = one live bot (ADR-0091 D6)`
			);
		}
		byToken.set(botToken, i);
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
			...(agentPreset === undefined ? {} : { agentPreset }),
			...(cwd === undefined ? {} : { cwd })
		};
	});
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
export function chatMapPathFor(name: string, home: string): string {
	const base = home.replace(/\/+$/, '');
	return `${base}/.dsi/telegram-chats.${name}.json`;
}
