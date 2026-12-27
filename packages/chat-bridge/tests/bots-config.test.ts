import { describe, expect, it } from 'vitest';

import { readFileSync } from 'node:fs';

import YAML from 'yaml';

import {
 BotsConfigError,
 BOT_NAME_RE,
DEFAULT_BOT_PRESET,
 chatMapPathFor,
	coerceIds,
	parseBots,
	readWhatsAppBots,
	selectBot,
	TELEGRAM_FACE_POLICY,
	WHATSAPP_FACE_POLICY,
	type BotSpec
} from '../src/bots-config.ts';

const SECRET = '12' + '3'.repeat(4) + ':AAH' + 'q'.repeat(30);

function entry(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
	return { name: 'ops', botToken: SECRET, allowUserIds: [1, 2], ...over };
}

/** Two bots, in order: the array index IS the bot index (its place in the port band). */
function two(): Record<string, unknown> {
	return {
		telegram: {
			token: 'bridge-secret',
			bots: [
				{ name: 'default', botToken: SECRET + '0', allowUserIds: ['7349902759'] },
				entry({ name: 'ops', botToken: SECRET + '1', agentPreset: 'telegram-ops', cwd: '/Users/op/ops' })
			]
		}
	};
}

	describe('parseBots — a flat block dies loud: bots[] is mandatory, no bot is bare-named (ADR-0100 D1 as amended 2026-12-06)', () => {
	// The die-loud message names the section and prints the exact YAML to add (BC-4).
	const SHAPE = /^telegram-bot has no bots list — wrap the block in bots:\ntelegram-bot:\n  bots:\n    - name: <name>\n      botToken: …\n      allowUserIds: \[…\]$/;

	it('a clean flat block (botToken + allowUserIds, no bots key) throws BotsConfigError naming the section and printing the bots: shape', () => {
		const doc = { telegram: { botToken: SECRET, allowUserIds: [7349902759], token: 'bridge-secret' } };
		expect(() => parseBots(doc, 'telegram', 'telegram-bot')).toThrow(BotsConfigError);
		expect(() => parseBots(doc, 'telegram', 'telegram-bot')).toThrow(SHAPE);
		try {
			parseBots(doc, 'telegram', 'telegram-bot');
		} catch (err) {
			expect((err as Error).message).not.toContain(SECRET);
		}
	});

	// The operator's pre-amendment ~/.dsi/settings.yaml telegram block, SHAPE verbatim with the values
	// redacted: a block-style list, a QUOTED id, no bots key. It must die loud — never silently become a bot.
	it("the real file's shape (flat block, block-style allowUserIds, quoted id, no bots key) throws naming the fix, never a token", () => {
		const REAL_SHAPE = [
			'jobs:',
			'  autoClose: 20m',
			'telegram:',
			'  botToken: "<redacted>"',
			'  allowUserIds:',
			'    - "7349902759"',
			'  token: "<redacted>"',
			'whatsapp:',
			'  allowJids:',
			'    - "<redacted>"'
		].join('\n');
		const doc = YAML.parse(REAL_SHAPE) as Record<string, unknown>;
		expect(() => parseBots(doc, 'telegram', 'telegram-bot')).toThrow(BotsConfigError);
		expect(() => parseBots(doc, 'telegram', 'telegram-bot')).toThrow(SHAPE);
	});

	it('a half section (token only, ids only, junk, null, an absent section) all throw the same shape — the alias is gone', () => {
		for (const doc of [{}, { telegram: null }, { telegram: 'junk' }, { telegram: { bots: null } }, { telegram: { botToken: 42, allowUserIds: '7349902759' } }, { telegram: { token: 'bridge-secret' } }]) {
			expect(() => parseBots(doc, 'telegram', 'telegram'), JSON.stringify(doc)).toThrow(BotsConfigError);
			expect(() => parseBots(doc, 'telegram', 'telegram'), JSON.stringify(doc)).toThrow(/telegram has no bots list/);
		}
	});

it('(b) bots[] order is preserved and the flat keys (except token) are ignored; an optional field is absent, not empty', () => {
		const specs = parseBots({ ...two(), telegram: { ...two()['telegram'] as object, botToken: 'the-flat-one', allowUserIds: [99] } }, 'telegram', 'telegram');
		expect(specs.map((s) => s.name)).toEqual(['default', 'ops']);
		expect(selectBot(specs, 'ops', 'telegram.bots')).toEqual({ spec: specs[1], index: 1 });
		expect(selectBot(specs, 'default', 'telegram.bots').index).toBe(0);
		expect(specs[1]).toEqual({ name: 'ops', botToken: SECRET + '1', allowUserIds: [1, 2], agentPreset: 'telegram-ops', cwd: '/Users/op/ops' });
		expect(specs[0]).toEqual({ name: 'default', botToken: SECRET + '0', allowUserIds: [7349902759], agentPreset: 'bot-std' });
	});

	it('a non-list bots and an empty bots[] die loud (zero bots is a config error)', () => {
		expect(() => parseBots({ telegram: { bots: 'ops' } }, 'telegram', 'telegram')).toThrow(BotsConfigError);
		expect(() => parseBots({ telegram: { bots: 'ops' } }, 'telegram', 'telegram')).toThrow(/telegram\.bots must be a list \(got string\)/);
		expect(() => parseBots({ telegram: { bots: [] } }, 'telegram', 'telegram')).toThrow(/^telegram\.bots is empty — zero bots is a config error; declare at least one bot:\ntelegram:\n  bots:\n    - name: <name>\n      botToken: …\n      allowUserIds: \[…\]$/);
		expect(() => parseBots({ telegram: { bots: ['ops'] } }, 'telegram', 'telegram')).toThrow(/telegram\.bots\[0\] must be a mapping \(got string\)/);
	});

	it('(c) a duplicate name throws and the message names both entries; the first duplicate met is the one named', () => {
		// three DIFFERENT tokens: the name check must fire on its own, not on the back of the token check
		const doc = { telegram: { bots: [entry(), entry({ name: 'qa', botToken: SECRET + '9' }), entry({ name: 'ops', botToken: SECRET + '8' })] } };
		expect(() => parseBots(doc, 'telegram', 'telegram')).toThrow(BotsConfigError);
		expect(() => parseBots(doc, 'telegram', 'telegram')).toThrow(/duplicate bot name "ops" \(telegram\.bots\[0\] and telegram\.bots\[2\]\)/);
	});

	it('(d) a missing or empty botToken / allowUserIds names the bot — and never prints a token', () => {
		const cases: Array<[Record<string, unknown>, RegExp]> = [
			[{ telegram: { bots: [entry({ botToken: undefined })] } }, /telegram\.bots\[0\] \(ops\) is missing botToken/],
			[{ telegram: { bots: [entry({ botToken: '' })] } }, /\(ops\) is missing botToken/],
			[{ telegram: { bots: [entry({ botToken: 12345 })] } }, /\(ops\) is missing botToken/],
			[{ telegram: { bots: [entry({ allowUserIds: undefined })] } }, /telegram\.bots\[0\] \(ops\) is missing allowUserIds/],
			[{ telegram: { bots: [entry({ allowUserIds: [] })] } }, /\(ops\) is missing allowUserIds/],
			[{ telegram: { bots: [entry({ allowUserIds: ['abc', null] })] } }, /\(ops\) is missing allowUserIds/]
		];
		for (const [doc, re] of cases) {
			let msg = '';
			try {
				parseBots(doc, 'telegram', 'telegram');
			} catch (err) {
				expect(err).toBeInstanceOf(BotsConfigError);
				msg = (err as Error).message;
			}
			expect(msg, msg).toMatch(re);
			expect(msg).not.toContain(SECRET);
		}
	});

	// R2: a second bot on the SAME token is the ADR-0091 incident (Telegram 409 kills the first bot).
	it('two entries with the same botToken are a config error naming both entries — never the token', () => {
		const doc = { telegram: { bots: [entry({ name: 'one' }), entry({ name: 'two' })] } };
		expect(() => parseBots(doc, 'telegram', 'telegram')).toThrow(/duplicate botToken \(telegram\.bots\[0\] and telegram\.bots\[1\]\) — one Telegram token = one live bot \(ADR-0091 D6\)/);
		try {
			parseBots(doc, 'telegram', 'telegram');
		} catch (err) {
			expect((err as Error).message).not.toContain(SECRET);
		}
	});

	it('(e) a name must match /^[a-z][a-z0-9-]{0,31}$/ — Ops, 1a, a_b, 33 chars, empty, non-string are rejected', () => {
		expect(BOT_NAME_RE.source).toBe('^[a-z][a-z0-9-]{0,31}$');
		// (the regex itself admits a trailing hyphen — "ops-" is a legal name, so it is NOT in this list)
		for (const bad of ['Ops', '1a', 'a_b', 'a'.repeat(33), 'ops bot', 'ops/x', '', '-ops', 7, null, undefined]) {
			expect(() => parseBots({ telegram: { bots: [entry({ name: bad })] } }, 'telegram', 'telegram'), String(bad)).toThrow(
				/telegram\.bots\[0\]: name must match \^\[a-z\]\[a-z0-9-\]\{0,31\}\$/
			);
		}
		for (const ok of ['a', 'ops', 'qa-2', 'ops-', 'a'.repeat(32)]) {
			expect(parseBots({ telegram: { bots: [entry({ name: ok })] } }, 'telegram', 'telegram')[0]!.name).toBe(ok);
		}
	});

	it('the label is the face\'s to name — telegram-bot, not the section', () => {
		expect(() => parseBots({ telegram: { bots: [entry({ botToken: '' })] } }, 'telegram', 'telegram-bot')).toThrow(/telegram-bot\.bots\[0\] \(ops\) is missing botToken/);
	});
});

describe('coerceIds — numeric-string ids are coerced exactly as the old reader did; everything else is dropped', () => {
	it('(f) numbers and numeric strings (quoted, padded) pass through; junk, blanks and non-finite values are dropped; a non-array is empty', () => {
		expect(coerceIds(['7349902759'])).toEqual([7349902759]);
		expect(coerceIds([7349902759, ' 42 ', '0'])).toEqual([7349902759, 42, 0]);
		expect(coerceIds(['abc', '', '   ', null, true, {}, [], Number.NaN, Number.POSITIVE_INFINITY])).toEqual([]);
		expect(coerceIds('7349902759')).toEqual([]);
		expect(coerceIds(undefined)).toEqual([]);
		// the old reader, verbatim (packages/telegram-bot/src/index.ts L64–73 before ADR-0100), on the same inputs
		const oldReader = (value: unknown): number[] =>
			Array.isArray(value)
				? value.flatMap((v) => {
						const n =
							typeof v === 'number'
								? v
								: typeof v === 'string' && v.trim().length > 0
									? Number(v.trim())
									: Number.NaN;
						return Number.isFinite(n) ? [n] : [];
					})
				: [];
		const inputs: unknown[] = [
			['7349902759'],
			[1, 2, 3],
			['1', 'x', '', ' ', 4, 2.5, -7, '1e3', '0x10', 'Infinity', 'NaN'],
			[],
			'7349902759',
			null,
			undefined,
			{ a: 1 }
		];
		for (const input of inputs) expect(coerceIds(input), JSON.stringify(input)).toEqual(oldReader(input));
	});
});

describe('selectBot / chatMapPathFor — the named bot, and where its chats live', () => {
 	const specs: BotSpec[] = [
		{ name: 'default', botToken: 'a', allowUserIds: [1], agentPreset: 'bot-std' },
		{ name: 'ops', botToken: 'b', allowUserIds: [2], agentPreset: 'bot-std' }
	];

	it('selectBot returns the spec and its index; an unknown name dies loud naming it and the declared bots', () => {
		expect(selectBot(specs, 'ops', 'telegram.bots')).toEqual({ spec: specs[1], index: 1 });
		expect(selectBot(specs, 'default', 'telegram.bots').index).toBe(0);
		expect(() => selectBot(specs, 'ghost', 'telegram.bots')).toThrow(BotsConfigError);
		expect(() => selectBot(specs, 'ghost', 'telegram.bots')).toThrow(/no bot named "ghost" in telegram\.bots — declared: default, ops/);
	});

	it('chatMapPathFor: every bot is suffixed — default is an ordinary name (BC-7′), ops and qa-2 too; trailing-slash home', () => {
		// ADR-0136: the caller owns the home — `home` IS the floor's ~/.dsi (or ~/.dsi-k); the module stays pure
		expect(chatMapPathFor('default', '/Users/op/.dsi')).toBe('/Users/op/.dsi/telegram-chats.default.json');
		expect(chatMapPathFor('ops', '/Users/op/.dsi-2')).toBe('/Users/op/.dsi-2/telegram-chats.ops.json');
		expect(chatMapPathFor('qa-2', '/Users/op/.dsi/')).toBe('/Users/op/.dsi/telegram-chats.qa-2.json');
	});
});

describe('BC-4 — bots-config is pure (ADR-0100 D1)', () => {
	it('no node: import, no fetch, no readFile, no process.env in the module', () => {
		const src = readFileSync(new URL('../src/bots-config.ts', import.meta.url), 'utf8');
		expect(src).not.toMatch(/from ['"]node:/);
		expect(src).not.toMatch(/\bfetch\b/);
		expect(src).not.toMatch(/readFile/);
		expect(src).not.toMatch(/process\.env/);
		// the engine stays decoupled: floor-plan never imports the reader (the face injects botsFor)
		const plan = readFileSync(new URL('../src/floor-plan.ts', import.meta.url), 'utf8');
		expect(plan).not.toMatch(/^import\b.*bots-config/m);
		expect(plan).not.toMatch(/\bparseBots\b|\bcoerceIds\b|\bchatMapPathFor\b/);
	});
});

// ─── ADR-0105 D1 — the WhatsApp list through the same reader rules ────────────
describe('readWhatsAppBots — bots[] is authoritative; the flat block is ONE bot named whatsapp; no token exists (ADR-0105 D1)', () => {
	const flat = { agentPreset: 'bot-ops', allowJids: ['6281211168915', '6281212123456'], allowGroups: false };

	it('two entries → two specs in order, each with its own allow-list, groups flag, preset and cwd', () => {
		const doc = { whatsapp: { bots: [
			{ name: 'whatsapp', ...flat },
			{ name: 'sales', allowJids: ['6281'], allowGroups: true, agentPreset: 'bot-coder', cwd: '/tmp/x' }
		] } };
		expect(readWhatsAppBots(doc)).toEqual([
			{ name: 'whatsapp', allowJids: ['6281211168915', '6281212123456'], allowGroups: false, agentPreset: 'bot-ops' },
			{ name: 'sales', allowJids: ['6281'], allowGroups: true, agentPreset: 'bot-coder', cwd: '/tmp/x' }
		]);
	});

	it('a bad name throws naming BOT_NAME_RE; a duplicate name throws; a bots that is not a list throws', () => {
		expect(() => readWhatsAppBots({ whatsapp: { bots: [{ name: 'Bad_Name' }] } })).toThrow(/whatsapp\.bots\[0\]: name must match \^\[a-z\]\[a-z0-9-\]\{0,31\}\$/);
		expect(() => readWhatsAppBots({ whatsapp: { bots: [{ name: 'a' }, { name: 'a' }] } })).toThrow(/duplicate bot name "a" \(whatsapp\.bots\[0\] and whatsapp\.bots\[1\]\)/);
		expect(() => readWhatsAppBots({ whatsapp: { bots: 'nope' } })).toThrow(/whatsapp\.bots must be a list \(got string\)/);
	});

	it('an entry with no allowJids → [] (pairing mode, no throw); a non-string or blank jid is dropped, a quoted number is trimmed', () => {
		expect(readWhatsAppBots({ whatsapp: { bots: [{ name: 'new' }] } })).toEqual([{ name: 'new', allowJids: [], allowGroups: false, agentPreset: 'bot-std' }]);
		expect(readWhatsAppBots({ whatsapp: { bots: [{ name: 'a', allowJids: [' 6281 ', '', 42, null, '6282'] }] } })[0]!.allowJids).toEqual(['6281', '6282']);
		expect(readWhatsAppBots({ whatsapp: { bots: [{ name: 'a', allowGroups: 'yes' }] } })[0]!.allowGroups).toBe(false);
	});

	it('bots: [] → [] (legal: the last unpair leaves it empty); an absent whatsapp section → []', () => {
		expect(readWhatsAppBots({ whatsapp: { bots: [] } })).toEqual([]);
		expect(readWhatsAppBots({})).toEqual([]);
		expect(readWhatsAppBots({ telegram: two() })).toEqual([]);
	});

	it('the flat block every install has today → one entry whatsapp carrying all three keys', () => {
		expect(readWhatsAppBots({ whatsapp: flat })).toEqual([{ name: 'whatsapp', allowJids: ['6281211168915', '6281212123456'], allowGroups: false, agentPreset: 'bot-ops' }]);
		expect(readWhatsAppBots({ whatsapp: { allowGroups: true } })).toEqual([{ name: 'whatsapp', allowJids: [], allowGroups: true, agentPreset: 'bot-std' }]);
		expect(readWhatsAppBots({ whatsapp: {} })).toEqual([]); // none of the bot's keys
		expect(readWhatsAppBots({ whatsapp: { token: 'abc' } })).toEqual([]); // the bridge token is not a bot key
		expect(() => readWhatsAppBots({ whatsapp: { name: 'x', allowJids: [] } })).toThrow(/flat block may not carry name/);
	});

	it('flat block plus bots → bots wins and the flat allowJids is not merged', () => {
		const doc = { whatsapp: { ...flat, bots: [{ name: 'whatsapp', allowJids: [] }] } };
		expect(readWhatsAppBots(doc)).toEqual([{ name: 'whatsapp', allowJids: [], allowGroups: false, agentPreset: 'bot-std' }]);
	});
});

 // ─── ADR-0108 D2 — a bot with no blueprint builds bot-std, never the open shelf ──
describe('DEFAULT_BOT_PRESET — both readers default an absent agentPreset to bot-std (ADR-0108 D2)', () => {
	it('the constant is bot-std', () => {
		expect(DEFAULT_BOT_PRESET).toBe('bot-std');
	});

	it('Telegram reader: no agentPreset → bot-std; a blank string → bot-std; a named one is kept as written', () => {
		const read = (over: Record<string, unknown>) => parseBots({ telegram: { bots: [entry(over)] } }, 'telegram', 'telegram')[0]!;
		expect(read({}).agentPreset).toBe('bot-std');
		expect(read({ agentPreset: '' }).agentPreset).toBe('bot-std');
		expect(read({ agentPreset: 'bot-ops' }).agentPreset).toBe('bot-ops');
	});

	it('WhatsApp reader: no agentPreset → bot-std; the flat block with no preset → one entry whatsapp on bot-std; empty and absent stay []', () => {
		expect(readWhatsAppBots({ whatsapp: { bots: [{ name: 'new' }] } })).toEqual([{ name: 'new', allowJids: [], allowGroups: false, agentPreset: 'bot-std' }]);
		expect(readWhatsAppBots({ whatsapp: { allowJids: [] } })).toEqual([{ name: 'whatsapp', allowJids: [], allowGroups: false, agentPreset: 'bot-std' }]);
		expect(readWhatsAppBots({ whatsapp: { bots: [] } })).toEqual([]);
		expect(readWhatsAppBots({})).toEqual([]);
	});

	it('both readers return the same default for the same input', () => {
		const tg = parseBots({ telegram: { bots: [entry()] } }, 'telegram', 'telegram')[0]!;
		const wa = readWhatsAppBots({ whatsapp: { bots: [{ name: 'ops' }] } })[0]!;
		expect(tg.agentPreset).toBe(DEFAULT_BOT_PRESET);
		expect(wa.agentPreset).toBe(DEFAULT_BOT_PRESET);
	});
});

describe('parseBots with a face policy — three arguments behave as today; the policy only switches the identity and the empty list (ADR-0105 D1)', () => {
	it('the default policy is Telegram’s: identity botToken, empty list refused with today’s message', () => {
		expect(TELEGRAM_FACE_POLICY).toEqual({ identity: 'botToken', allowEmpty: false });
		expect(() => parseBots({ telegram: { bots: [] } }, 'telegram')).toThrow(/telegram\.bots is empty — zero bots is a config error/);
		expect(() => parseBots({ telegram: { bots: [] } }, 'telegram', 'telegram', TELEGRAM_FACE_POLICY)).toThrow(/telegram\.bots is empty/);
		expect(parseBots({ telegram: { bots: [] } }, 'telegram', 'telegram', WHATSAPP_FACE_POLICY)).toEqual([]);
	});

	it('identity name: no token is required or compared; every other Telegram rule (mapping, name, duplicate, allowUserIds) still holds', () => {
		const doc = { telegram: { bots: [entry({ botToken: undefined, name: 'a' }), entry({ botToken: undefined, name: 'b' })] } };
		expect(parseBots(doc, 'telegram', 'telegram', WHATSAPP_FACE_POLICY).map((b) => b.name)).toEqual(['a', 'b']);
		expect(() => parseBots(doc, 'telegram')).toThrow(/is missing botToken/);
		expect(() => parseBots({ telegram: { bots: [entry({ allowUserIds: [] })] } }, 'telegram', 'telegram', WHATSAPP_FACE_POLICY)).toThrow(/is missing allowUserIds/);
	});
});

// ─── ADR-0113 D1 — the optional private-chat mode on a WhatsApp bot (The Shared Inbox, 1.1-T) ──
// ADR-0153 D2, D5: `strangers` rides the same parse as `privateMessage` — the one understood value, null + raw when
// not understood, NO property when absent (The Silent Stranger, 1.1-T).
describe('readWhatsAppBots — strangers (ADR-0153 D2): notAuthorized, null + raw when not understood, absent when absent', () => {
	/** One declared bot whose entry carries the given `strangers` value (undefined = the key is absent). */
	function one(strangers: unknown, extra: Record<string, unknown> = {}) {
		const entry = strangers === undefined ? { name: 'wa', allowJids: [], ...extra } : { name: 'wa', allowJids: [], ...extra, strangers };
		return readWhatsAppBots({ whatsapp: { bots: [entry] } })[0]!;
	}

	it('strangers: notAuthorized → the spec carries \'notAuthorized\' and NO raw', () => {
		expect(one('notAuthorized')).toMatchObject({ strangers: 'notAuthorized' });
		expect('strangersRaw' in one('notAuthorized')).toBe(false);
	});

	it('an entry with no strangers key → the spec has NO strangers property', () => {
		const spec = one(undefined);
		expect('strangers' in spec).toBe(false);
		expect('strangersRaw' in spec).toBe(false);
	});

	it('a present value that is not understood → null + strangersRaw as written', () => {
		for (const bad of ['loud', 'notauthorized', ' notAuthorized ', '', true, 7]) {
			expect(one(bad).strangers, String(bad)).toBeNull();
			expect(one(bad).strangersRaw, String(bad)).toBe(bad);
		}
	});

	it('the other keys of the entry ride along unchanged; a flat block lifts into the one bot whatsapp', () => {
		const jid = '1@s.whatsapp.net';
		expect(readWhatsAppBots({ whatsapp: { bots: [{ name: 'wa', allowJids: [jid], allowGroups: true, agentPreset: 'bot-ops', cwd: '/tmp/x', strangers: 'notAuthorized' }] } })).toEqual([
			{ name: 'wa', allowJids: [jid], allowGroups: true, agentPreset: 'bot-ops', cwd: '/tmp/x', strangers: 'notAuthorized' }
		]);
		expect(readWhatsAppBots({ whatsapp: { allowJids: [jid], strangers: 'loud' } })).toEqual([
			{ name: 'whatsapp', allowJids: [jid], allowGroups: false, agentPreset: 'bot-std', strangers: null, strangersRaw: 'loud' }
		]);
	});
});

describe('readWhatsAppBots — privateMessage (ADR-0113 D1): the mode, null when not understood, absent when absent', () => {
	/** One declared bot whose entry carries the given `privateMessage` value (undefined = the key is absent). */
	function one(privateMessage: unknown, extra: Record<string, unknown> = {}) {
		const entry = privateMessage === undefined ? { name: 'wa', allowJids: [], ...extra } : { name: 'wa', allowJids: [], ...extra, privateMessage };
		return readWhatsAppBots({ whatsapp: { bots: [entry] } })[0]!;
	}

	it('AC1 — allow, mention and disabled are each carried as the mode', () => {
		expect(one('allow').privateMessage).toBe('allow');
		expect(one('mention').privateMessage).toBe('mention');
		expect(one('disabled').privateMessage).toBe('disabled');
	});

	it('AC2 — an entry with no privateMessage key → the spec has NO privateMessage property (the toEqual rows above stay whole)', () => {
		const spec = one(undefined);
		expect('privateMessage' in spec).toBe(false);
		expect('privateMessageRaw' in spec).toBe(false);
	});

	it('AC3 — a typo, a number, a boolean, null, an empty or blank string → null, with the raw value beside it', () => {
		for (const bad of ['alow', 3, true, null, '', '   ']) {
			expect(one(bad).privateMessage, String(bad)).toBeNull();
			expect(one(bad).privateMessageRaw, String(bad)).toBe(bad);
		}
	});

	it('a value is never repaired: another case or surrounding spaces is not one of the three', () => {
		expect(one('Mention').privateMessage).toBeNull();
		expect(one(' mention ').privateMessage).toBeNull();
	});

	it('the other keys ride along unchanged; a flat block carrying privateMessage: disabled lifts into the one bot whatsapp with the mode', () => {
		const jid = '1@s.whatsapp.net';
		expect(readWhatsAppBots({ whatsapp: { bots: [{ name: 'wa', allowJids: [jid], allowGroups: true, agentPreset: 'bot-ops', cwd: '/tmp/x', privateMessage: 'mention' }] } })).toEqual([
			{ name: 'wa', allowJids: [jid], allowGroups: true, agentPreset: 'bot-ops', cwd: '/tmp/x', privateMessage: 'mention' }
		]);
		expect(readWhatsAppBots({ whatsapp: { allowJids: [jid], privateMessage: 'disabled' } })).toEqual([
			{ name: 'whatsapp', allowJids: [jid], allowGroups: false, agentPreset: 'bot-std', privateMessage: 'disabled' }
		]);
	});
});
