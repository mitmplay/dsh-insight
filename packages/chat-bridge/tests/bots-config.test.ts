import { describe, expect, it } from 'vitest';

import { readFileSync } from 'node:fs';

import YAML from 'yaml';

import { BotsConfigError, BOT_NAME_RE, chatMapPathFor, coerceIds, parseBots, selectBot, type BotSpec } from '../src/bots-config.ts';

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

describe('parseBots — the flat telegram: block is a one-element alias named default (ADR-0100 D1, BC-6)', () => {
	it('(a) a flat block with no bots key yields exactly one spec named default carrying the flat token/ids, byte for byte', () => {
		const specs = parseBots({ telegram: { botToken: SECRET, allowUserIds: [7349902759], token: 'bridge-secret' } }, 'telegram', 'telegram-bot');
		expect(specs).toEqual([{ name: 'default', botToken: SECRET, allowUserIds: [7349902759] }]);
		// the alias never invents a preset or a cwd
		expect('agentPreset' in specs[0]!).toBe(false);
		expect('cwd' in specs[0]!).toBe(false);
	});

	// 2.3 / R1: the operator's real ~/.dsi/settings.yaml telegram block, SHAPE verbatim (a block-style list, a
	// QUOTED id, no bots key) with the values redacted. The alias must read it exactly as the old reader did.
	it('(a′) the real file\'s shape — flat block, block-style allowUserIds, quoted id, no bots key → one default spec, id coerced', () => {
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
		const specs = parseBots(doc, 'telegram', 'telegram-bot');
		expect(specs).toEqual([{ name: 'default', botToken: '<redacted>', allowUserIds: [7349902759] }]);
		expect(specs[0]!.allowUserIds).toEqual(coerceIds((doc['telegram'] as { allowUserIds: unknown }).allowUserIds));
	});

	it('the alias is not validated — a missing/half section parses to empty fields, exactly as the old reader did (the boot step owns that error)', () => {
		expect(parseBots({}, 'telegram')).toEqual([{ name: 'default', botToken: '', allowUserIds: [] }]);
		expect(parseBots({ telegram: null }, 'telegram')).toEqual([{ name: 'default', botToken: '', allowUserIds: [] }]);
		expect(parseBots({ telegram: 'junk' }, 'telegram')).toEqual([{ name: 'default', botToken: '', allowUserIds: [] }]);
		expect(parseBots({ telegram: { bots: null } }, 'telegram')).toEqual([{ name: 'default', botToken: '', allowUserIds: [] }]);
		expect(parseBots({ telegram: { botToken: 42, allowUserIds: '7349902759' } }, 'telegram')).toEqual([{ name: 'default', botToken: '', allowUserIds: [] }]);
	});

	it('(b) bots[] order is preserved and the flat keys (except token) are ignored; optional fields are absent, not empty', () => {
		const specs = parseBots({ ...two(), telegram: { ...two()['telegram'] as object, botToken: 'the-flat-one', allowUserIds: [99] } }, 'telegram', 'telegram');
		expect(specs.map((s) => s.name)).toEqual(['default', 'ops']);
		expect(selectBot(specs, 'ops', 'telegram.bots')).toEqual({ spec: specs[1], index: 1 });
		expect(selectBot(specs, 'default', 'telegram.bots').index).toBe(0);
		expect(specs[1]).toEqual({ name: 'ops', botToken: SECRET + '1', allowUserIds: [1, 2], agentPreset: 'telegram-ops', cwd: '/Users/op/ops' });
		expect(specs[0]).toEqual({ name: 'default', botToken: SECRET + '0', allowUserIds: [7349902759] });
	});

	it('a non-list bots and an empty bots[] die loud (zero bots is a config error)', () => {
		expect(() => parseBots({ telegram: { bots: 'ops' } }, 'telegram', 'telegram')).toThrow(BotsConfigError);
		expect(() => parseBots({ telegram: { bots: 'ops' } }, 'telegram', 'telegram')).toThrow(/telegram\.bots must be a list \(got string\)/);
		expect(() => parseBots({ telegram: { bots: [] } }, 'telegram', 'telegram')).toThrow(/telegram\.bots is empty — zero bots is a config error/);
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
		{ name: 'default', botToken: 'a', allowUserIds: [1] },
		{ name: 'ops', botToken: 'b', allowUserIds: [2] }
	];

	it('selectBot returns the spec and its index; an unknown name dies loud naming it and the declared bots', () => {
		expect(selectBot(specs, 'ops', 'telegram.bots')).toEqual({ spec: specs[1], index: 1 });
		expect(selectBot(specs, 'default', 'telegram.bots').index).toBe(0);
		expect(() => selectBot(specs, 'ghost', 'telegram.bots')).toThrow(BotsConfigError);
		expect(() => selectBot(specs, 'ghost', 'telegram.bots')).toThrow(/no bot named "ghost" in telegram\.bots — declared: default, ops/);
	});

	it('chatMapPathFor: default keeps telegram-chats.json (unchanged); any other bot gets telegram-chats.<name>.json', () => {
		expect(chatMapPathFor('default', '/Users/op')).toBe('/Users/op/.dsi/telegram-chats.json');
		expect(chatMapPathFor('ops', '/Users/op')).toBe('/Users/op/.dsi/telegram-chats.ops.json');
		expect(chatMapPathFor('qa-2', '/Users/op/')).toBe('/Users/op/.dsi/telegram-chats.qa-2.json');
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
