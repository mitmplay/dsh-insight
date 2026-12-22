import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

const REPO = join(import.meta.dirname, '..', '..', '..');
const COPIES = {
	repo: join(REPO, '.agents', 'skills', 'dsi-whatsapp', 'SKILL.md'),
	skills: join(REPO, 'skills', 'dsi-whatsapp', 'SKILL.md'),
	home: join(homedir(), '.agents', 'skills', 'dsi-whatsapp', 'SKILL.md')
};

function frontmatter(path: string): { name: unknown; description: unknown; raw: string; body: string } {
	const text = readFileSync(path, 'utf8');
	const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
	if (!m) throw new Error(`${path}: no frontmatter`);
	const doc = YAML.parse(m[1]!) as Record<string, unknown>;
	return { name: doc['name'], description: doc['description'], raw: m[1]!, body: m[2]! };
}

describe('dsi-whatsapp skill — three copies, one quoted description (W4 4.3-T, BC-8/BC-9)', () => {
	it('the three copies exist and are byte-identical (DoD-5)', () => {
		for (const [where, p] of Object.entries(COPIES)) expect(existsSync(p), `${where} copy missing: ${p}`).toBe(true);
		const texts = Object.values(COPIES).map((p) => readFileSync(p, 'utf8'));
		expect(new Set(texts).size).toBe(1);
	});

	it('frontmatter parses; name is dsi-whatsapp; description is ONE string (BC-9, the f0393b2a lesson)', () => {
		const fm = frontmatter(COPIES['repo']!);
		expect(fm.name).toBe('dsi-whatsapp');
		expect(typeof fm.description).toBe('string');
		expect((fm.description as string).length).toBeGreaterThan(80);
		// one YAML scalar, written as a double-quoted string
		expect(fm.raw).toMatch(/^description: "[^\n]*"$/m);
		expect(Object.keys(YAML.parse(fm.raw) as object)).toEqual(['name', 'description']);
	});

	it('BC-8: the skill never instructs killing by name, never remembers a pid, never fetch()es a 4x9x port, and verifies via Face MCP (ADR-0122)', () => {
		const { body } = frontmatter(COPIES['repo']!);
		expect(body).not.toMatch(/pkill|killall|pgrep -f\s*\|/i);
		expect(body).not.toMatch(/fetch\(/);
		expect(body).toMatch(/never kill by name or pattern/i); // the rule is stated, without the command
		expect(body).toContain('mcp__<server>__whatsapp({ verb: "status" })'); // ADR-0138 D1 (door resolved) — ADR-0122 D4: verified via Face MCP, not local node http or fetch
	});

	it('the skill names the Face MCP recipe, the five verbs, the QR handoff, and that the Telegram bot is never stopped (ADR-0105, ADR-0122)', () => {
		const { body } = frontmatter(COPIES['repo']!);
		const c = (s: string): string => String.fromCharCode(96) + s + String.fromCharCode(96); // inline code
		// ADR-0122 D4: agents use the Face MCP recipe (five verbs, zero bash/curl)
		expect(body).toContain('mcp__<server>__load_tools');
		expect(body).toContain('mcp__<server>__whatsapp({ verb: "status"');
		expect(body).toContain('mcp__<server>__whatsapp({ verb: "probe"'); // ADR-0132 D1: the sixth verb
		expect(body).toContain('mcp__<server>__whatsapp({ verb: "on", slot: <k> })');
		expect(body).toContain('mcp__<server>__whatsapp({ verb: "off", slot: <k> })');
		expect(body).toContain('mcp__<server>__whatsapp({ verb: "pair", bot: "<name>", slot: <k>, allow?: ["<digits>"], preset?: "<name>" })');
		expect(body).toContain('mcp__<server>__whatsapp({ verb: "unpair", bot: "<name>", slot: <k> })');
		expect(body).not.toContain('dsi-whatsapp <status|on|off> --bot whatsapp [--slot k]'); // the one-bot recipe is gone
		for (const cmd of ['floor on', 'floor off --bot <name>', 'floor pair --bot <name>', 'floor unpair --bot <name>']) expect(body).toContain(c(cmd));
		expect(body).toContain('not pairing: this session cannot write <path> — run from a session with full file access'); // ADR-0105 D8
		expect(body).toContain('skipped (slot k, bot <name>) — not paired — /dsi-whatsapp --pair --bot <name>'); // ADR-0105 D6
		expect(body).toContain('**4k50 + i**'); // the row rule, not a typed port
		expect(body).toMatch(/seven per floor; an eighth is "floor full"/);
		expect(body).not.toMatch(/4k91/);
		expect(body).toContain('/new --coder'); // ADR-0105 D10
		expect(body).toMatch(/--pair --bot <name>`? re-pairs it; `?--unpair --bot <name>`? removes it/); // the declared-but-unpaired state
		expect(body).toContain('not pairing: bot <name> is already paired to <number> — /dsi-whatsapp --unpair --bot <name> first');
		expect(body).toContain('not pairing: the floor is full — 7 WhatsApp bots on slot k already (ADR-0105 D2)');
		expect(body).toContain('logged out locally only — remove the device in WhatsApp → Linked devices');
		expect(body).toContain('no scan within 3 minutes — this bot is declared but not paired'); // the give-up
		expect(body).toContain('--bot <name> is required — which bot? declared: …'); // named as the Telegram face's rule now
		expect(body).toContain('pnpm --dir packages/whatsapp-bot floor');
		expect(body).toMatch(/Pairing is a handoff/);
		expect(body).toMatch(/never stop the Telegram bot to test WhatsApp/);
		expect(body).toMatch(/## Open question/);
	});
});
