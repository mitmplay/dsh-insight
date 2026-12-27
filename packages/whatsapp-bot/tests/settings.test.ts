import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { botSettingsOf, readWhatsAppSettings } from '../src/index.ts';

function settingsYaml(whatsapp: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'wa-settings-'));
	const path = join(dir, 'settings.yaml');
	writeFileSync(path, `dsitoken: t\nwhatsapp:\n${whatsapp}`, 'utf-8');
	return path;
}

// ADR-0104 D3: the WhatsApp door reads the same optional `agentPreset` key Telegram's bots read.
// ADR-0108 D2: absent, blank or junk → the sealed `bot-std`, never the host default.
describe('readWhatsAppSettings — agentPreset (ADR-0104 D3)', () => {
	it('an absent key → bot-std (the bot always carries a preset)', () => {
		const s = readWhatsAppSettings(settingsYaml('  allowJids: ["1@s.whatsapp.net"]\n'));
		expect(s.bots[0]?.agentPreset).toBe('bot-std');
		expect('agentPreset' in s).toBe(false);
	});

	it('an empty or blank string → bot-std', () => {
		expect(readWhatsAppSettings(settingsYaml('  agentPreset: ""\n')).bots[0]?.agentPreset).toBe('bot-std');
		expect(readWhatsAppSettings(settingsYaml('  agentPreset: "   "\n')).bots[0]?.agentPreset).toBe('bot-std');
	});

	it('a non-string value (a number, a list) → bot-std, never guessed', () => {
		expect(readWhatsAppSettings(settingsYaml('  agentPreset: 42\n')).bots[0]?.agentPreset).toBe('bot-std');
		expect(readWhatsAppSettings(settingsYaml('  agentPreset: [bot-ops]\n')).bots[0]?.agentPreset).toBe('bot-std');
	});

	it('a named preset is read, trimmed', () => {
		const s = readWhatsAppSettings(settingsYaml('  allowJids: ["1@s.whatsapp.net"]\n  agentPreset: " bot-ops "\n'));
		expect(s.bots[0]?.agentPreset).toBe('bot-ops');
		expect(s.bots[0]?.allowJids).toEqual(['1@s.whatsapp.net']);
		expect(s.token).toBe('t');
	});
});

// ADR-0113 D1, D2: the private-chat mode on the bot and the wake character on the section (The Shared Inbox, 1.3-T).
describe('readWhatsAppSettings / botSettingsOf — wakeupBot and the private-chat mode (ADR-0113 D1, D2)', () => {
	const specOf = (whatsapp: string) => readWhatsAppSettings(settingsYaml(whatsapp)).bots[0]!;
	/** Taken here, not on the import line: the lines above this block stay as they were written. */
	const settingsOf = async () => (await import('../src/index.ts')).botSettingsOf;

	it('AC9 — a spec with no privateMessage key and no wake argument → mention and @ (ADR-0117 D6); a declared mode and a wake argument are carried', async () => {
		const botSettingsOf = await settingsOf();
		const bare = botSettingsOf(specOf('  allowJids: ["1@s.whatsapp.net"]\n'));
		expect(bare.privateMessage).toBe('mention');
		expect(bare.wakeupBot).toBe('@');
		for (const mode of ['allow', 'mention', 'disabled'] as const) {
			expect(botSettingsOf(specOf(`  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: ${mode}\n`), '!')).toMatchObject({ privateMessage: mode, wakeupBot: '!' });
		}
	});

	it('a key that is present but not understood (null on the spec) → mention (ADR-0117 D6); the router never sees the raw value', async () => {
		const botSettingsOf = await settingsOf();
		const s = botSettingsOf(specOf('  allowJids: []\n  privateMessage: "alow"\n'));
		expect(s.privateMessage).toBe('mention');
		expect('privateMessageRaw' in s).toBe(false);
		expect(s.allowJids).toEqual([]);
	});

	it('AC10 — wakeupBot: "!" → !; no key → @; an empty, blank or non-string value → @; wakeupBotRaw is the file\'s value as written, undefined when absent', () => {
		const wake = (line: string) => readWhatsAppSettings(settingsYaml('  allowJids: ["1@s.whatsapp.net"]\n' + line));
		expect(wake('  wakeupBot: "!"\n')).toMatchObject({ wakeupBot: '!', wakeupBotRaw: '!' });
		expect(wake('')).toMatchObject({ wakeupBot: '@' });
		expect('wakeupBotRaw' in wake('')).toBe(false);
		for (const [line, raw] of [['  wakeupBot: ""\n', ''], ['  wakeupBot: "   "\n', '   '], ['  wakeupBot: 42\n', 42], ['  wakeupBot: ["!"]\n', ['!']]] as const) {
			const s = wake(line);
			expect(s.wakeupBot, line).toBe('@');
			expect(s.wakeupBotRaw, line).toEqual(raw);
		}
	});

	it('a wake character written with spaces around it is trimmed; the section\'s other keys and the bots are untouched', () => {
		const s = readWhatsAppSettings(settingsYaml('  wakeupBot: " ! "\n  allowJids: ["1@s.whatsapp.net"]\n  agentPreset: " bot-ops "\n'));
		expect(s.wakeupBot).toBe('!');
		expect(s.wakeupBotRaw).toBe(' ! ');
		expect(s.bots[0]).toMatchObject({ name: 'whatsapp', agentPreset: 'bot-ops' });
		expect(s.token).toBe('t');
	});

	it('ADR-0116 D1 clean cut: ignores legacy telegram.token when top-level dsitoken is absent', () => {
		const dir = mkdtempSync(join(tmpdir(), 'wa-settings-legacy-'));
		const path = join(dir, 'settings.yaml');
		writeFileSync(path, 'telegram:\n  token: old-secret\nwhatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n', 'utf-8');
		expect(readWhatsAppSettings(path).token).toBe('');
	});
});
// ADR-0153 D1: a private sender not on the allow-list is silent unless the bot says `strangers: notAuthorized` (The Silent Stranger, 1.2-T).
describe('botSettingsOf — strangers (ADR-0153 D1)', () => {
	it('a spec with no strangers key → silent (the default the new router tests measure)', () => {
		const s = botSettingsOf({ name: 'wa', allowJids: [], allowGroups: false, agentPreset: 'bot-std' });
		expect(s.strangers).toBe('silent');
		expect('strangersRaw' in s).toBe(false);
	});

	it('strangers: notAuthorized → carried to the router', () => {
		const s = botSettingsOf({ name: 'wa', allowJids: [], allowGroups: false, agentPreset: 'bot-std', strangers: 'notAuthorized' });
		expect(s.strangers).toBe('notAuthorized');
	});

	it('a spec with strangers: null + a raw value → silent, and the raw never reaches the router', () => {
		const s = botSettingsOf({ name: 'wa', allowJids: [], allowGroups: false, agentPreset: 'bot-std', strangers: null, strangersRaw: 'loud' });
		expect(s.strangers).toBe('silent');
		expect('strangersRaw' in s).toBe(false);
		expect(JSON.stringify(s)).not.toContain('loud');
	});

	it('readWhatsAppSettings over a real YAML carries the key through, verbatim', () => {
		const dir = mkdtempSync(join(tmpdir(), 'wa-settings-strangers-'));
		const path = join(dir, 'settings.yaml');
		writeFileSync(path, 'dsitoken: t\nwhatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  strangers: notAuthorized\n', 'utf-8');
		const s = readWhatsAppSettings(path);
		expect(s.bots[0]?.strangers).toBe('notAuthorized');
		expect(botSettingsOf(s.bots[0]!, s.wakeupBot, s.notebook).strangers).toBe('notAuthorized');
	});
});

// ADR-0133 D2: the top-level `notebook` block rides only when the file has it; absent = off (D5).
describe('readWhatsAppSettings / botSettingsOf — notebook block (ADR-0133 D2)', () => {
	it('absent → no notebook key on the settings or the bot view', () => {
		const s = readWhatsAppSettings(settingsYaml('  allowJids: ["1@s.whatsapp.net"]\n'));
		expect('notebook' in s).toBe(false);
		const b = botSettingsOf(s.bots[0]!, s.wakeupBot, s.notebook);
		expect('notebook' in b).toBe(false);
	});

	it('present → the block reaches the router through botSettingsOf, verbatim', () => {
		const dir = mkdtempSync(join(tmpdir(), 'wa-settings-'));
		const path = join(dir, 'settings.yaml');
		writeFileSync(path, 'dsitoken: t\nnotebook:\n  contextWindow: 200000\n  rotateAtPercent: 30\nwhatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n', 'utf-8');
		const s = readWhatsAppSettings(path);
		expect(s.notebook).toEqual({ contextWindow: 200_000, rotateAtPercent: 30, hardStopPercent: 50 });
		const b = botSettingsOf(s.bots[0]!, s.wakeupBot, s.notebook);
		expect(b.notebook).toEqual({ contextWindow: 200_000, rotateAtPercent: 30, hardStopPercent: 50 });
	});
});
