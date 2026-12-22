import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

const REPO = join(import.meta.dirname, '..', '..', '..');
const COPIES = {
	repo: join(REPO, '.agents', 'skills', 'dsi-telegram', 'SKILL.md'),
	home: join(homedir(), '.agents', 'skills', 'dsi-telegram', 'SKILL.md')
};

function body(path: string): string {
	const text = readFileSync(path, 'utf8');
	const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
	if (!m) throw new Error(`${path}: no frontmatter`);
	const doc = YAML.parse(m[1]!) as Record<string, unknown>;
	if (doc['name'] !== 'dsi-telegram' || typeof doc['description'] !== 'string') throw new Error(`${path}: bad frontmatter`);
	return m[2]!;
}

// ADR-0100 D2 as amended (2026-12-06): no bot is bare-named — the skill is the DO-path, so it must say --bot.
describe('dsi-telegram skill — repo and ~/.agents copies, the --bot contract (ADR-0100 D2 as amended)', () => {
	it('the copies exist and are byte-identical (ADR-0089: the slash menu sees what the repo says)', () => {
		for (const [where, p] of Object.entries(COPIES)) expect(existsSync(p), `${where} copy missing: ${p}`).toBe(true);
		expect(new Set(Object.values(COPIES).map((p) => readFileSync(p, 'utf8'))).size).toBe(1);
	});

	it('the Face MCP recipe names bot; on and off never run bare; the die-loud lines are quoted (BC-10, ADR-0122)', () => {
		const b = body(COPIES['repo']!);
		// ADR-0138 D1: the door is resolved (<server> = dsi on floor 1, dsi-k otherwise), never the literal dsi
		expect(b).toContain('mcp__<server>__load_tools');
		expect(b).toContain('mcp__<server>__telegram({ verb: "status"');
		expect(b).toContain('mcp__<server>__telegram({ verb: "probe"'); // ADR-0132 D1: the blueprint health door
		expect(b).toContain('mcp__<server>__telegram({ verb: "on", bot: "<name>"');
		expect(b).toContain('mcp__<server>__telegram({ verb: "off", bot: "<name>"');
		expect(b).toContain('`floor on --bot <name>`');
		expect(b).toContain('`floor off --bot <name>`');
		expect(b).toContain('--bot <name> is required — which bot? declared:');
		expect(b).not.toMatch(/bare `on` is still the default bot/);
		expect(b).not.toMatch(/No `bots` key = one bot named `default`/);
	});
});
