import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { botNameFromArgv, MISSING_BOT_LINE, chatMapPathFor, valueFlagFromArgv } from '../src/index.ts';
import { WHATSAPP_BOT_NAME } from '../src/floor-cli.ts';

/** W1 of ADR-0100 D1/D2 as amended (2026-12-06), widened by ADR-0105 D3 (2026-12-09): the WhatsApp entry is ONE declared bot, `--bot <name>`; dies loud without it (BC-8). */
describe('whatsapp-bot entry — the argv guard (ADR-0100 D5′ / W1, BC-8)', () => {
	const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.ts'), 'utf8');

	it('botNameFromArgv: --bot whatsapp, --bot=whatsapp, after other tokens; absent → undefined; a bare --bot is not a name', () => {
		expect(botNameFromArgv([])).toBeUndefined();
		expect(botNameFromArgv(['--bot', 'whatsapp'])).toBe('whatsapp');
		expect(botNameFromArgv(['--bot=whatsapp'])).toBe('whatsapp');
		expect(botNameFromArgv(['--trace-warnings', '--bot', 'whatsapp'])).toBe('whatsapp'); // unknown tokens are ignored, never fatal (R1)
		expect(valueFlagFromArgv(['--pair-window', '180000'], '--pair-window')).toBe('180000');
		expect(botNameFromArgv(['--bot', 'ops'])).toBe('ops');
		expect(botNameFromArgv(['--bot'])).toBe('');
	});

	it('the die-loud line names --bot <name> and the exact command the floor uses (ADR-0105 D3: several bots, chosen by name)', () => {
		expect(WHATSAPP_BOT_NAME).toBe('whatsapp');
		expect(MISSING_BOT_LINE).toBe('--bot <name> is required — the floor starts a bot as: node dist/index.js --bot <name> (declared in whatsapp.bots[])');
		expect(src).toContain("' not starting: ' + MISSING_BOT_LINE");
	});

	it('source pins: the guard runs first in main(), an unknown --bot dies naming the declared bots, and the status body carries bot + number: null', () => {
		const mainAt = src.indexOf('export async function main(');
		const guardAt = src.indexOf('const botName = botNameFromArgv(argv);');
		const settingsAt = src.indexOf("const settingsPath = env['DSI_CONFIG_PATH']");
		expect(mainAt).toBeGreaterThan(-1);
		expect(guardAt).toBeGreaterThan(mainAt);
		expect(guardAt).toBeLessThan(settingsAt); // before anything is read
		expect(src).toContain("if (botName === undefined) {");
		expect(src).not.toContain('if (botName !== WHATSAPP_BOT_NAME) {'); // the one-name refusal is gone (ADR-0105 D3)
		expect(src).toContain('spec = selectWhatsAppBot(settings.bots, botName).spec;'); // the list decides
		expect(src).not.toMatch(/botNameFromArgv\([^)]*\)\s*!\s*;/); // no non-null assertion — undefined is handled
		// the status body carries bot: 'whatsapp' on the face's own name (source pin)
		expect(src).toMatch(/bot: botName, number: null };/); // THIS bot's name, no number yet (ADR-0105 D7)
		expect(src).toContain("' not starting: ' + MISSING_BOT_LINE");
		expect(src).toContain("'; bot: ' + botName + '; auth: '"); // the boot log line names the bot
	});

	it('the bot whatsapp keeps its chat map character for character; another bot gets whatsapp-chats.<name>.json (ADR-0098 D4, BC-6 → ADR-0105 D3)', () => {
		expect(src).toContain('export const CHAT_MAP_PATH = chatMapPathFor(WHATSAPP_BOT_NAME);');
		expect(chatMapPathFor('whatsapp', '/h')).toBe('/h/.dsi/whatsapp-chats.json');
		expect(chatMapPathFor('sales', '/h')).toBe('/h/.dsi/whatsapp-chats.sales.json');
	});
});
