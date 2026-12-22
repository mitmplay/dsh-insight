/**
 * skills-face-door — ADR-0138 The Face Picker, Task 1.5-T.
 * Both bot skills resolve their Harness door from the session's stamp (never a
 * literal `dsi`), carry a `--slot k` row, and name `doorFromStamp` — the one
 * pure function that spells the rule. Every `mcp__dsi__` mention must be the
 * slot-1 example. Checked over every copy an agent can load: the repo's
 * `.agents/skills/` and `skills/` folders, and (when this HOME is the
 * operator's) the `~/.agents/skills/` mirror the slash menu lists — a stale
 * mirror is a failed F1, not a bug (AGENTS.md: the skill the slash menu never saw).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..', '..');
const SKILLS = ['dsi-whatsapp', 'dsi-telegram'] as const;

type Copy = { label: string; file: string };

/** the repo's copies: `.agents/skills/` (the versioned source) and the `skills/` folder the launcher mirrors */
function repoCopies(skill: string): Copy[] {
	const out: Copy[] = [];
	for (const [label, file] of [
		['repo .agents/skills', join(repo, '.agents', 'skills', skill, 'SKILL.md')],
		['repo skills/', join(repo, 'skills', skill, 'SKILL.md')]
	] as const) {
		if (existsSync(file)) out.push({ label, file });
	}
	return out;
}

/** the home mirror the slash menu lists — absent when HOME is not the operator's */
function homeMirror(skill: string): Copy | null {
	const file = join(homedir(), '.agents', 'skills', skill, 'SKILL.md');
	return existsSync(file) ? { label: 'home mirror ~/.agents/skills', file } : null;
}

function assertFacePickerCopy({ label, file }: Copy, skill: string) {
	const text = readFileSync(file, 'utf-8');
	expect(text, `${label}: ADR-0138`).toContain('ADR-0138');
	expect(text, `${label}: doorFromStamp`).toContain('doorFromStamp');
	expect(text, `${label}: --slot row`).toContain(`/dsi-${skill.slice(4)} --slot k`);
	expect(text, `${label}: mcp__<server>__ prefix`).toContain('mcp__<server>__');
	const offenders = text
		.split('\n')
		.map((line, i) => ({ line, n: i + 1 }))
		.filter(({ line }) => line.includes('mcp__dsi__') && !/slot 1|floor 1/i.test(line));
	expect(offenders.map(({ n }) => `${label}:${n}`)).toEqual([]); // the literal dsi door is only ever the slot-1 example
}

describe('ADR-0138 — both bot skills resolve the door (Task 1.5-T)', () => {
	for (const skill of SKILLS) {
		it(`${skill}: every repo copy names ADR-0138 and doorFromStamp, carries a --slot row, and keeps mcp__dsi__ only as the slot-1 example`, () => {
			const found = repoCopies(skill);
			expect(found.length).toBeGreaterThanOrEqual(1); // .agents/skills is the versioned source
			for (const copy of found) assertFacePickerCopy(copy, skill);
		});

		// skipped at collection when HOME is not the operator's (no mirror to sweep)
		it.skipIf(homeMirror(skill) === null)(`${skill}: the ~/.agents/skills mirror (what the slash menu serves) is swept in the same change`, () => {
			assertFacePickerCopy(homeMirror(skill)!, skill);
		});
	}

	it('the rule is spelled once in code: face-door.ts defines doorName/doorFromStamp with no SvelteKit import', () => {
		const src = readFileSync(join(repo, 'packages', 'chat-bridge', 'src', 'face-door.ts'), 'utf-8');
		expect(src).toMatch(/export function doorFromStamp\(/);
		expect(src).toMatch(/export function doorName\(/);
		expect(src).not.toMatch(/svelte|\$app/); // importable from the bots and the bin
	});
});
