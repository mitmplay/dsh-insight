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
		// ADR-0138 D1: the door is resolved — <server> is dsi on floor 1, dsi-k otherwise; never the literal dsi
		expect(text).toContain('mcp__<server>__load_tools');
		expect(text).toContain('mcp__<server>__whatsapp');
		expect(text).toContain('dsi dsh --blueprints');
		expect(text).toContain('DSI_UI=http://host.internal:');
		expect(text).toMatch(/NEVER fall back locally/i);
		expect(text).toContain('re-call `mcp__<server>__whatsapp({ verb: "status" })`');
		// Rule 9 must no longer instruct agents to read local 127.0.0.1:<port> via node http
		expect(text).not.toContain('read `GET http://127.0.0.1:<port>/` yourself');
	});

	it('dsi-telegram skill routes through mcp__dsi__telegram with MCP status verification and no local ~/.dsi fallback', () => {
		const text = read('.agents/skills/dsi-telegram/SKILL.md');
		expect(text).toContain('mcp__<server>__load_tools');
		expect(text).toContain('mcp__<server>__telegram');
		expect(text).toContain('dsi dsh --blueprints');
		expect(text).toContain('DSI_UI=http://host.internal:');
		expect(text).toMatch(/NEVER fall back locally/i);
		expect(text).toContain('re-call `mcp__<server>__telegram({ verb: "status" })`');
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

	it('browse-url routes through the Face door when mcp__dsi__* is held and no browser driver is, keeping the direct mcp__browse__ branch (ADR-0124)', () => {
		const text = read('.agents/skills/browse-url/SKILL.md');
		expect(text).toContain('mcp__dsi__load_tools([browse])');
		expect(text).toContain('mcp__dsi__browse({ tool: "status" })');
		expect(text).toContain('browse, via the Face door');
		// The direct driver is NOT removed: Setup 1/2 floors still hold mcp__browse__*.
		expect(text).toContain('mcp__browse__');
		// The glass branch stays too (compat matrix: glass-url glass branch kept).
		expect(text).toContain('mcp__glass-browser__browser_*');
		// Honesty: the two meanings of not-wired are distinguished.
		expect(text).toMatch(/not installed on the Face/i);
	});

	it('dsi-browse-setup probes topology (mcp__dsi__browse) BEFORE its first install step and never builds a second relay on a Brain (ADR-0124)', () => {
		const text = read('.agents/skills/dsi-browse-setup/SKILL.md');
		const probeAt = text.indexOf('mcp__dsi__browse');
		const installAt = text.indexOf('npm install -g @opencode/browse');
		expect(probeAt).toBeGreaterThan(-1);
		expect(installAt).toBeGreaterThan(-1);
		expect(probeAt).toBeLessThan(installAt);
		expect(text).toContain('nothing to install on this machine');
	});

	it('README names the Face-door browse call inside the split-setup Good-to-know block (ADR-0124)', () => {
		const readme = read('README.md');
		const block = readme.slice(readme.indexOf('**Good to know on any split setup'), readme.indexOf('### Setup 6:'));
		expect(block).toContain('mcp__dsi__browse');
		expect(block).toContain('mcp__dsi__load_tools([browse])');
		expect(block).toContain('@opencode/browse');
	});
});
