import { describe, it, expect } from 'vitest';

// Pins the RUNTIME behaviour of readTelegramBots' catch handling in
// bin/lib/telegram-door.mjs (the `e instanceof Error` narrowing is a strict-TS
// concern; these cases prove the narrowing cannot change what the door returns).
// The door imports the REAL parser from the built chat-bridge (dist/), never src/.
import { readTelegramBots } from '../../bin/lib/telegram-door.mjs';

const PREFIX = 'settings.yaml is not valid YAML: ';

describe('readTelegramBots — invalid YAML is returned as one error line, never thrown', () => {
	it('an unbalanced flow sequence: { error } starting with the fixed prefix, single line, no "bots" key', () => {
		const r = readTelegramBots('telegram:\n  bots: [ { name: a, name: b');
		expect(typeof r).toBe('object');
		expect(r).not.toBeNull();
		expect('bots' in r).toBe(false);
		expect(typeof (r as { error: unknown }).error).toBe('string');
		const error = (r as { error: string }).error;
		expect(error.startsWith(PREFIX)).toBe(true);
		expect(error).not.toContain('\n');
		// the parser's own first line follows the prefix — never an empty tail
		expect(error.length).toBeGreaterThan(PREFIX.length);
	});

	it('a second broken document (unclosed block mapping) takes the same path', () => {
		const r = readTelegramBots('telegram: [unclosed');
		expect('bots' in r).toBe(false);
		const error = (r as { error: string }).error;
		expect(error.startsWith(PREFIX)).toBe(true);
		expect(error).not.toContain('\n');
	});
});

describe('readTelegramBots — empty settings (real behaviour, pinned)', () => {
	// An empty document is NOT a YAML error: parse() is skipped, {} goes to parseBots,
	// and parseBots throws BotsConfigError ("telegram has no bots list") — returned as text.
	it('empty string and whitespace-only text never throw and come back as the parser\'s no-bots-list error', () => {
		for (const text of ['', '   \n\t\n']) {
			const r = readTelegramBots(text);
			expect('bots' in r).toBe(false);
			const error = (r as { error: string }).error;
			expect(error).not.toMatch(/^settings\.yaml is not valid YAML/);
			expect(error).toContain('telegram has no bots list');
		}
	});
});

describe('readTelegramBots — a valid document with telegram.bots[].name', () => {
	it('returns the declared bot names in order', () => {
		const text = [
			'telegram:',
			'  bots:',
			'    - name: relaywizard-bot',
			'      botToken: "1:aaa"',
			'      allowUserIds: [42]'
		].join('\n');
		expect(readTelegramBots(text)).toEqual({ bots: ['relaywizard-bot'] });
	});
});
