import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CODER_PRESET, COMMANDS, classify, NEW_USAGE, parseNewArg, PATTERN_COMMAND, unknownCommandHint } from '../src/commands.ts';

describe('commands — the vocabulary and classify (W2 2.5-T)', () => {
	it('the vocabulary is the Telegram one minus the menu, in README order', () => {
		expect(COMMANDS.map((c) => c.command)).toEqual(['/id', '/new', '/ws', '/status', '/cancel', '/skills', '/ctx', '/notebook', '/1']);
	});

	it('every COMMANDS row classifies as a command with its argument', () => {
		for (const row of COMMANDS) {
			expect(classify(row.command), row.command).toEqual({ kind: 'command', name: row.command, arg: '' });
			expect(classify(row.command + ' some arg'), row.command).toEqual({ kind: 'command', name: row.command, arg: 'some arg' });
		}
	});

	it('/N pattern: /1 … /9 are options, with the rest as the argument', () => {
		expect(classify('/2')).toEqual({ kind: 'pattern', option: 2, arg: '' });
		expect(classify('/3 because')).toEqual({ kind: 'pattern', option: 3, arg: 'because' });
	});

	it('an unknown slash word is unknown — never a prompt (ADR-0092 D4)', () => {
		expect(classify('/dsi-ports')).toEqual({ kind: 'unknown', name: '/dsi-ports' });
		expect(classify('/0')).toEqual({ kind: 'unknown', name: '/0' });
		expect(classify('/start bot')).toEqual({ kind: 'unknown', name: '/start' });
	});

	it('plain text is a prompt, verbatim; a slash inside prose stays a prompt', () => {
		expect(classify('fix the /api route')).toEqual({ kind: 'prompt' });
		expect(classify('hello\nworld')).toEqual({ kind: 'prompt' });
		expect(classify('  spaced  ')).toEqual({ kind: 'prompt' });
	});

	it('the hint is derived from the list and keeps the /N spelling', () => {
		expect(unknownCommandHint()).toBe(`unknown command — /id /new /ws /status /cancel /skills /ctx /notebook ${PATTERN_COMMAND}`);
	});
});

describe('README Commands table — pinned to COMMANDS (W4 4.3-T)', () => {
	it('/notebook row (ADR-0133 Amendment 1): the every form is in the description, verbatim', () => {
		const row = COMMANDS.find((c) => c.command === '/notebook')!;
		expect(row.description).toBe('on/off/every <Nm|Nh> <task>: GOAL.md + STATE.md, rotate at threshold, bot-owned beat (ADR-0133)');
	});

	it('every COMMANDS row appears in the README table, and no other command does (the `anything else` prompt row excepted)', () => {
		const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8');
		const table = readme.split('## Commands')[1]?.split('\n## ')[0] ?? '';
		const rows = table.split('\n').filter((l) => /^\| `/.test(l));
		const names = rows.map((l) => /^\| `(\/[\w-]+)/.exec(l)?.[1]).filter((n): n is string => n !== undefined);
		const expected = COMMANDS.map((c) => c.command.replace('/1', '/N'));
		expect(names.sort()).toEqual(expected.sort());
		// every description matches the one list, word for word
		for (const row of COMMANDS) {
			const line = rows.find((l) => l.startsWith('| `' + row.command.replace('/1', '/N')));
			// GFM: a `\|` in the cell is a literal pipe (<Nm|Nh>), unescaped before the word-for-word compare (ADR-0133 Amendment 1).
			expect(String(line).replace(/\\\|/g, '|'), row.command).toContain(row.description);
		}
		expect(table).toMatch(/\| anything else \| a prompt/);
	});
});

// ─── ADR-0105 D10 — /new [--coder] on this door too ──────────────────────────
describe('/new [--coder] — the WhatsApp face\'s own copy of the three small exports (ADR-0104 D5, ADR-0105 D10)', () => {
	it('parseNewArg: empty → no override; --coder → bot-coder; anything else → the one-line usage', () => {
		expect(parseNewArg('')).toEqual({ preset: undefined });
		expect(parseNewArg('--coder')).toEqual({ preset: 'bot-coder' });
		expect(parseNewArg('foo')).toEqual({ usage: 'usage: /new [--coder]' });
		expect(parseNewArg('--coder extra')).toEqual({ usage: 'usage: /new [--coder]' });
		expect(NEW_USAGE).toBe('usage: /new [--coder]');
		expect(CODER_PRESET).toBe('bot-coder');
	});

	it('the /new row\'s description equals Telegram\'s string, character for character', () => {
		const tg = readFileSync(join(import.meta.dirname, '..', '..', 'telegram-bot', 'src', 'commands.ts'), 'utf8');
		const row = COMMANDS.find((c) => c.command === '/new')!;
		expect(row.description).toBe("fresh session in the chat's current cwd (--coder: build it from bot-coder)");
		expect(tg).toContain(JSON.stringify(row.description).replace(/^"|"$/g, '"')); // the same quoted literal lives in Telegram\'s list
	});
});
