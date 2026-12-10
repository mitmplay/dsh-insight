import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readWhatsAppSettings } from '../src/index.ts';

function settingsYaml(whatsapp: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'wa-settings-'));
	const path = join(dir, 'settings.yaml');
	writeFileSync(path, `whatsapp:\n${whatsapp}telegram:\n  token: t\n`, 'utf-8');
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
