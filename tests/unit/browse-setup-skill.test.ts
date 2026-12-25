/**
 * browse-setup-skill unit tests — ADR-0150 D8 (Task 2.1-T, cases a–g).
 * Reads the versioned skill at skills/dsi-browse-setup/SKILL.md and the
 * operator's mirror (~/.agents/skills) — read-only, never written here.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..', '..');
const skillPath = join(repo, 'skills', 'dsi-browse-setup', 'SKILL.md');
const skill = existsSync(skillPath) ? readFileSync(skillPath, 'utf-8') : '';

function frontmatter(text: string): Record<string, string> {
	const m = text.match(/^---\n([\s\S]*?)\n---/);
	const out: Record<string, string> = {};
	for (const line of (m?.[1] ?? '').split('\n')) {
		const i = line.indexOf(':');
		if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
	}
	return out;
}

describe('skills/dsi-browse-setup/SKILL.md (ADR-0150 D8)', () => {
	it('(a) exists in the repo skills folder', () => {
		expect(existsSync(skillPath)).toBe(true);
		expect(skill.length).toBeGreaterThan(0);
	});

	it('(b) frontmatter description is ≤ 500 characters', () => {
		const desc = frontmatter(skill).description ?? '';
		expect(desc.length).toBeGreaterThan(0);
		expect(desc.length).toBeLessThanOrEqual(500);
	});

	it('(c) no YAML row block, no hardcoded operator path', () => {
		expect(skill.split('\n').some((l) => /^\s*- id: browser-browse/.test(l))).toBe(false);
		expect(skill).not.toContain('command: /Users/wharsojo');
	});

	it('(d) names the writer — dsh --blueprints, dsh --sync, ADR-0150', () => {
		expect(skill).toContain('dsh --blueprints');
		expect(skill).toContain('dsh --sync');
		expect(skill).toContain('ADR-0150');
	});

	it('(e) keeps the pairing contract', () => {
		expect(skill).toContain('pair --wait-seconds');
		expect(skill).toContain('Pair with a code');
	});

	it('(f) keeps Gate 1 (--playwright-mcp)', () => {
		expect(skill).toMatch(/--playwright-mcp/);
	});

	it('(g) the ~/.agents/skills mirror is byte-identical to the repo copy', (ctx) => {
		const mirror = join(homedir(), '.agents', 'skills', 'dsi-browse-setup', 'SKILL.md');
		if (!existsSync(mirror)) {
			ctx.skip(true);
			return;
		}
		expect(readFileSync(mirror, 'utf-8')).toBe(skill);
	});
});
