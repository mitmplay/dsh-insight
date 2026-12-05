import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readTelegramSettings } from '../src/index.ts';

describe('readTelegramSettings — parity with DSI telegram-config.ts', () => {
	it('accepts a quoted user id (operator wrote allowUserIds: ["7349902759"]) and coerces it', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'tg-settings-')), 'settings.yaml');
		writeFileSync(path, 'telegram:\n  botToken: "1:abc"\n  allowUserIds: ["7349902759"]\n  token: deadbeef\n');
		// ADR-0100 D1 / BC-6: the flat block IS the one-element `default` alias — token and ids byte-identical.
		expect(readTelegramSettings(path)).toEqual({
			botToken: '1:abc',
			allowUserIds: [7349902759],
			token: 'deadbeef',
			bots: [{ name: 'default', botToken: '1:abc', allowUserIds: [7349902759] }]
		});
	});

	it('mixed list: numbers and numeric strings ride, junk is dropped; missing section → empty', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'tg-settings-')), 'settings.yaml');
		writeFileSync(path, 'telegram:\n  allowUserIds: [5, " 6 ", "x", true, null]\n');
		expect(readTelegramSettings(path).allowUserIds).toEqual([5, 6]);
		writeFileSync(path, 'dsh:\n  sessionsRoot: /x\n');
		expect(readTelegramSettings(path)).toEqual({ botToken: '', allowUserIds: [], token: '', bots: [{ name: 'default', botToken: '', allowUserIds: [] }] });
		expect(readTelegramSettings(join(path, '..', 'nope.yaml')).allowUserIds).toEqual([]);
	});
});
