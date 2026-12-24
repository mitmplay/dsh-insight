import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENTS_MD_ANCHORS, CHECKLIST_DEFINITION, DISPATCH_ENVELOPE_FIELDS, TRAILER_RE } from '../../scripts/lib/agents-md-contract.mjs';

// Lockstep test over AGENTS.md (ADR-0142 D1): a clause that moves makes this
// red, and the fix is the two-file edit — never a loosened match.
// happy-dom rewrites import.meta.url to a non-file URL, so resolve from cwd
// (the vitest root) — same convention as api-mcp.test.ts.
const agentsText = readFileSync(resolve(process.cwd(), 'AGENTS.md'), 'utf8');

describe('scripts/lib/agents-md-contract.mjs', () => {
  it('AGENTS_MD_ANCHORS has 17 anchors with unique ids', () => {
    expect(AGENTS_MD_ANCHORS).toHaveLength(17);
    expect(new Set(AGENTS_MD_ANCHORS.map((a) => a.id)).size).toBe(17);
  });

  it('every anchor phrase is a single-line fragment (no newline)', () => {
    for (const { id, phrase } of AGENTS_MD_ANCHORS) {
      expect(phrase, `anchor ${id} contains a newline`).not.toMatch(/[\r\n]/);
    }
  });

  it('CHECKLIST_DEFINITION is 23 numbered + 10 commitments (decision S-3)', () => {
    expect(CHECKLIST_DEFINITION.numbered).toBe(23);
    expect(CHECKLIST_DEFINITION.commitments).toBe(10);
  });

  it('DISPATCH_ENVELOPE_FIELDS has the five items (ADR-0143 D4)', () => {
    expect(DISPATCH_ENVELOPE_FIELDS).toEqual([
      'spec folder',
      'planner session id',
      'lane path and port',
      'report-back target in the prompt',
      'DTSTART from the clock',
    ]);
  });

  it('TRAILER_RE matches a trailer line and nothing else', () => {
    expect(TRAILER_RE.test('x\nAGENTS-CHANGE: drop S1 because')).toBe(true);
    expect(TRAILER_RE.test('AGENTS-CHANGE: why')).toBe(true);
    expect(TRAILER_RE.test('AGENTS-CHANGE: ')).toBe(false);
    expect(TRAILER_RE.test('x AGENTS-CHANGE: inline')).toBe(false);
  });
});

// The skill-copy lockstep (task 3.2-T): the L48 sentence's new home is pinned here.
const skillText = readFileSync(resolve(process.cwd(), 'skills/dsi-spec/SKILL.md'), 'utf8');

describe('skills/dsi-spec/SKILL.md lockstep (ADR-0143 D1, D5)', () => {
  it('carries Step 5 HANDOFF with the script, the report-back channel, and the persisted checklist', () => {
    for (const phrase of [
      '## Step 5 — HANDOFF',
      'scripts/dispatch-wave.mjs',
      'send your report to session',
      'checklist.md',
      'via session_send_message',
    ]) {
      expect(skillText, `skills/dsi-spec/SKILL.md lost '${phrase}' — the handoff moved; edit this test in the SAME commit (ADR-0143 D1)`).toContain(phrase);
    }
  });

  it('no longer says the planner invokes dsi-task in the same session (L308 removed)', () => {
    expect(skillText).not.toContain('in the same session is invoking');
  });

  it('pipeline checklist counts match the pinned definition (23 numbered + 10 commitments)', () => {
    const lines = skillText.split(/\r?\n/);
    expect(lines.filter((l) => /^\s*\[ \]\s+\d+\.\d+/.test(l))).toHaveLength(CHECKLIST_DEFINITION.numbered);
    expect(lines.filter((l) => /^\s*\[ \]\s+I will/.test(l))).toHaveLength(CHECKLIST_DEFINITION.commitments);
  });
});

describe('AGENTS.md lockstep (ADR-0142 D1)', () => {
  for (const { id, phrase } of AGENTS_MD_ANCHORS) {
    it(`AGENTS.md keeps ${id}`, () => {
      expect(agentsText, `anchor '${id}' not found — the clause moved; edit this test in the SAME commit as the rule (ADR-0142 D1)`).toContain(phrase);
    });
  }
});
