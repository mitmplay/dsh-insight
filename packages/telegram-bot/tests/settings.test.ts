import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { BotsConfigError } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { readTelegramSettings } from '../src/index.ts';

const BOTS_YAML = ['dsitoken: deadbeef', 'telegram:', '  bots:', '    - name: main', '      botToken: "1:abc"', '      allowUserIds: ["7349902759"]'].join('\n');
const FLAT_SHAPE = /^telegram-bot has no bots list — wrap the block in bots:\ntelegram-bot:\n  bots:\n    - name: <name>\n      botToken: …\n      allowUserIds: \[…\]$/;

describe('readTelegramSettings — parity with DSI telegram-config.ts (ADR-0100 D1 as amended: bots[] is mandatory)', () => {
	it('accepts a quoted user id (operator wrote allowUserIds: ["7349902759"]) and coerces it — per declared bot; token is the bridge token', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'tg-settings-')), 'settings.yaml');
		writeFileSync(path, BOTS_YAML);
		expect(readTelegramSettings(path)).toEqual({
			botToken: '',
			allowUserIds: [],
			token: 'deadbeef',
			bots: [{ name: 'main', botToken: '1:abc', allowUserIds: [7349902759], agentPreset: 'bot-std' }]
		});
	});

	it('mixed list: numbers and numeric strings ride, junk is dropped; a missing telegram section and a missing file both die loud the same way', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'tg-settings-')), 'settings.yaml');
		writeFileSync(path, BOTS_YAML.replace('allowUserIds: ["7349902759"]', 'allowUserIds: [5, " 6 ", "x", true, null]'));
		expect(readTelegramSettings(path).bots[0]!.allowUserIds).toEqual([5, 6]);
		// no telegram section at all — and no file at all — are the same flat block: die loud naming the fix
		writeFileSync(path, 'dsh:\n  sessionsRoot: /x\n');
		expect(() => readTelegramSettings(path)).toThrow(/^telegram-bot has no bots list — wrap the block in bots:/);
		expect(() => readTelegramSettings(join(path, '..', 'nope.yaml'))).toThrow(/^telegram-bot has no bots list — wrap the block in bots:/);
	});

	it('a FLAT telegram: block (no bots key) throws BotsConfigError naming the exact YAML to add — never a silently synthesized bot', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'tg-settings-')), 'settings.yaml');
		writeFileSync(path, 'telegram:\n  botToken: "1:abc"\n  allowUserIds: [42]\n  token: deadbeef\n');
		expect(() => readTelegramSettings(path)).toThrow(BotsConfigError);
		expect(() => readTelegramSettings(path)).toThrow(FLAT_SHAPE);
	});

	it('ADR-0116 D1 clean cut: ignores legacy telegram.token when top-level dsitoken is absent', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'tg-settings-legacy-')), 'settings.yaml');
		writeFileSync(path, 'telegram:\n  token: legacy-secret\n  bots:\n    - name: main\n      botToken: "1:abc"\n      allowUserIds: [42]\n');
		expect(readTelegramSettings(path).token).toBe('');
	});
});

// ADR-0133 D2: the top-level `notebook` block rides only when the file has it; absent = off (D5).
describe('readTelegramSettings — notebook block (ADR-0133 D2)', () => {
	const read = (extra: string) => {
		const path = join(mkdtempSync(join(tmpdir(), 'tg-settings-')), 'settings.yaml');
		writeFileSync(path, `${BOTS_YAML}\n${extra}`);
		return readTelegramSettings(path);
	};

	it('absent → no notebook key at all', () => {
		const s = read('');
		expect('notebook' in s).toBe(false);
	});

	it('present → contextWindow + defaults; junk values ignored, percents clamped', () => {
		expect(read('notebook:\n  contextWindow: 1000000\n').notebook).toEqual({ contextWindow: 1_000_000, rotateAtPercent: 40, hardStopPercent: 50 });
		expect(read('notebook:\n  rotateAtPercent: 35\n  hardStopPercent: 45\n').notebook).toEqual({ rotateAtPercent: 35, hardStopPercent: 50 - 5 });
		expect(read('notebook: yes\n').notebook).toBeUndefined();
		expect(read('notebook:\n  contextWindow: "1M"\n').notebook).toEqual({ rotateAtPercent: 40, hardStopPercent: 50 });
	});
});
