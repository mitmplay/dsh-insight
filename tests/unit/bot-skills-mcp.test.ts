import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (rel: string): string => readFileSync(resolve(root, rel), 'utf8');

describe('bot skills MCP contract & README Setup 4/5 stamps (ADR-0122 D4/D5)', () => {
	it('keeps .agents/skills/dsi-whatsapp/SKILL.md and skills/dsi-whatsapp/SKILL.md byte-identical', () => {
		const agentsCopy = read('.agents/skills/dsi-whatsapp/SKILL.md');
		const skillsCopy = read('skills/dsi-whatsapp/SKILL.md');
		expect(skillsCopy).toBe(agentsCopy);
	});

	it('dsi-whatsapp skill routes through mcp__dsi__whatsapp with MCP status verification and no local ~/.dsi fallback', () => {
		const text = read('.agents/skills/dsi-whatsapp/SKILL.md');
		expect(text).toContain('mcp__dsi__load_tools');
		expect(text).toContain('mcp__dsi__whatsapp');
		expect(text).toContain('dsi dsh --blueprints');
		expect(text).toContain('DSI_UI=http://host.internal:');
		expect(text).toMatch(/NEVER fall back locally/i);
		expect(text).toContain('re-call `mcp__dsi__whatsapp({ verb: "status" })`');
		// Rule 9 must no longer instruct agents to read local 127.0.0.1:<port> via node http
		expect(text).not.toContain('read `GET http://127.0.0.1:<port>/` yourself');
	});

	it('dsi-telegram skill routes through mcp__dsi__telegram with MCP status verification and no local ~/.dsi fallback', () => {
		const text = read('.agents/skills/dsi-telegram/SKILL.md');
		expect(text).toContain('mcp__dsi__load_tools');
		expect(text).toContain('mcp__dsi__telegram');
		expect(text).toContain('dsi dsh --blueprints');
		expect(text).toContain('DSI_UI=http://host.internal:');
		expect(text).toMatch(/NEVER fall back locally/i);
		expect(text).toContain('re-call `mcp__dsi__telegram({ verb: "status" })`');
		// Rule 7 must no longer instruct agents to probe local 127.0.0.1:4k9i/ directly
		expect(text).not.toContain('read the bot\'s `GET http://127.0.0.1:4k9i/` yourself');
	});

	it('README.md documents DSI_UI in Setup 4 Step 2, Setup 5 Step 1, Setup 3 slot note, and bare dsh web footnote', () => {
		const readme = read('README.md');
		const setup4 = readme.slice(readme.indexOf('### Setup 4:'), readme.indexOf('### Setup 5:'));
		const setup5 = readme.slice(readme.indexOf('### Setup 5:'), readme.indexOf('### Setup 6:'));
		expect(setup4).toContain('DSI_UI=http://host.internal:5274');
		expect(setup5).toContain('DSI_UI=http://127.0.0.1:5174');
		expect(readme).toContain('slot: 2');
		expect(readme).toContain('Face MCP');
	});
});
