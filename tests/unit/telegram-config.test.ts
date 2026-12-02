// vitest: node project (serverOnlyTestFiles) — server-only module.
/**
 * readTelegramConfig tests (Task 1.1-T, spec "2026-12-02 - Telegram Bridge",
 * ADR-0090 D3): the telegram: section parses; a missing section or file →
 * all-empty defaults and never throws; allowUserIds are coerced to numbers.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_TELEGRAM_CONFIG, readTelegramConfig } from '$lib/server/telegram-config';

let path: string;

beforeEach(() => {
	path = join(mkdtempSync(join(tmpdir(), 'dsi-telegram-config-')), 'settings.yaml');
});

afterEach(() => {
	delete process.env.DSI_CONFIG_PATH;
});

describe('readTelegramConfig', () => {
	it('parses a present telegram section', () => {
		writeFileSync(path, 'telegram:\n  botToken: "123:ABC"\n  allowUserIds: [10, 20]\n  token: sekret\n');
		expect(readTelegramConfig(path)).toEqual({ botToken: '123:ABC', allowUserIds: [10, 20], token: 'sekret' });
	});

	it('missing section → all-empty defaults, never throws', () => {
		writeFileSync(path, 'a2a:\n  fastPollMs: 1\n');
		expect(readTelegramConfig(path)).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('missing file → defaults', () => {
		expect(readTelegramConfig(join(path, '..', 'nope.yaml'))).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('invalid YAML → defaults (never throws)', () => {
		writeFileSync(path, 'telegram: [unclosed');
		expect(readTelegramConfig(path)).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('allowUserIds coerced to numbers, de-duplicated; junk dropped', () => {
		writeFileSync(path, 'telegram:\n  allowUserIds: ["42", 7, "42", 7, "x", true, null, " 9 "]\n');
		expect(readTelegramConfig(path).allowUserIds).toEqual([42, 7, 9]);
	});

	it('non-array allowUserIds and non-string tokens → empty', () => {
		writeFileSync(path, 'telegram:\n  allowUserIds: 42\n  botToken: 123\n  token: true\n');
		expect(readTelegramConfig(path)).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('honours DSI_CONFIG_PATH when no path is given (the routes call shape)', () => {
		writeFileSync(path, 'telegram:\n  token: from-env\n');
		process.env.DSI_CONFIG_PATH = path;
		expect(readTelegramConfig().token).toBe('from-env');
	});
});
