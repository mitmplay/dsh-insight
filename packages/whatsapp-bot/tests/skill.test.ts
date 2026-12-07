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

	it('BC-8: the skill never instructs killing by name, never remembers a pid, never fetch()es a 4x9x port', () => {
		const { body } = frontmatter(COPIES['repo']!);
		expect(body).not.toMatch(/pkill|killall|pgrep -f\s*\|/i);
		expect(body).not.toMatch(/fetch\(/);
		expect(body).toMatch(/never kill by name or pattern/i); // the rule is stated, without the command
		expect(body).toMatch(/node http/); // the status port is read with node http, not fetch
	});

	it('the skill names the one command, both spellings, the QR handoff, and that the Telegram bot is never stopped', () => {
		const { body } = frontmatter(COPIES['repo']!);
		// ADR-0100 D2 as amended (2026-12-06): the one bot is named — the recipe carries --bot whatsapp on on/off
		expect(body).toContain('dsi-whatsapp <status|on|off> --bot whatsapp [--slot k]');
		expect(body).not.toMatch(/dsi-whatsapp <status\|on\|off> \[--slot k\]/); // the bare recipe is gone
		expect(body).toContain('`floor on --bot whatsapp`');
		expect(body).toContain('`floor off --bot whatsapp`');
		expect(body).toContain('--bot <name> is required — which bot? declared: whatsapp');
		expect(body).toContain('pnpm --dir packages/whatsapp-bot floor');
		expect(body).toMatch(/Pairing is a handoff/);
		expect(body).toMatch(/never stop the Telegram bot to test WhatsApp/);
		expect(body).toMatch(/## Open question/);
	});
});
