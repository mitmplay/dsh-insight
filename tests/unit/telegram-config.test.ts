// vitest: node project (serverOnlyTestFiles) — server-only module.
/**
 * readTelegramConfig tests (Task 1.1-T, ADR-0090 D3; amended ADR-0116 D1):
 * top-level `dsitoken` is the sole bridge bearer (legacy `telegram.token` alone
 * fails closed with token === ''); the `telegram:` section parses botToken and
 * allowUserIds; missing section or file -> all-empty defaults, never throws.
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
	it('parses top-level dsitoken alongside the telegram section', () => {
		writeFileSync(path, 'dsitoken: sekret\ntelegram:\n  botToken: "123:ABC"\n  allowUserIds: [10, 20]\n');
		expect(readTelegramConfig(path)).toEqual({ botToken: '123:ABC', allowUserIds: [10, 20], token: 'sekret' });
	});

	it('clean cut (ADR-0116 D1): legacy telegram.token alone fails closed (token === "")', () => {
		writeFileSync(path, 'telegram:\n  botToken: "123:ABC"\n  token: legacy-secret\n');
		expect(readTelegramConfig(path)).toEqual({ botToken: '123:ABC', allowUserIds: [], token: '' });
	});

	it('missing section -> all-empty defaults, never throws', () => {
		writeFileSync(path, 'a2a:\n  fastPollMs: 1\n');
		expect(readTelegramConfig(path)).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('missing file -> defaults', () => {
		expect(readTelegramConfig(join(path, '..', 'nope.yaml'))).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('invalid YAML -> defaults (never throws)', () => {
		writeFileSync(path, 'telegram: [unclosed');
		expect(readTelegramConfig(path)).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('allowUserIds coerced to numbers, de-duplicated; junk dropped', () => {
		writeFileSync(path, 'telegram:\n  allowUserIds: ["42", 7, "42", 7, "x", true, null, " 9 "]\n');
		expect(readTelegramConfig(path).allowUserIds).toEqual([42, 7, 9]);
	});

	it('non-array allowUserIds and non-string tokens -> empty', () => {
		writeFileSync(path, 'dsitoken: true\ntelegram:\n  allowUserIds: 42\n  botToken: 123\n');
		expect(readTelegramConfig(path)).toEqual(DEFAULT_TELEGRAM_CONFIG);
	});

	it('honours DSI_CONFIG_PATH when no path is given (the routes call shape)', () => {
		writeFileSync(path, 'dsitoken: from-env\n');
		process.env.DSI_CONFIG_PATH = path;
		expect(readTelegramConfig().token).toBe('from-env');
	});
});
