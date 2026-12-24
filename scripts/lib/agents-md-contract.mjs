#!/usr/bin/env node
// The AGENTS.md contract — the ONE place the pinned phrases live.
//
// ADR-0142 D1: AGENTS.md clauses are pinned by a lockstep test over exact
// single-line phrases. A reword of a clause is a two-file edit: the clause
// in AGENTS.md and the phrase here, in the SAME commit. The lockstep test
// (tests/unit/agents-md-contract.test.ts) and scripts/dispatch-wave.mjs
// import this module — they never inline a phrase (ADR-0143 D3).
// ADR-0143 D5: the checklist definition below is what the dispatch script
// counts a persisted checklist render against (numbered + commitments,
// no open marker). Changing it is a lockstep edit with skills/dsi-spec.

/**
 * Ordered anchors: exact single-line fragments of AGENTS.md (no newlines).
 * Each phrase must match exactly one line of the live file. An anchor that
 * stops matching is corrected to the real line — never loosened to a regex.
 * `report-back` is the pointer phrase: the L48 report-back sentence moved to
 * dsi-spec Step 5 (ADR-0143 D1); the anchor follows it in the same commit.
 * @type {{ id: string, phrase: string }[]}
 */
export const AGENTS_MD_ANCHORS = [
  { id: 'hard-gate', phrase: '**HARD GATE (2026-11-07, earned twice)**' },
  { id: 'dsi-task-loaded', phrase: 'SKILL.md is loaded in the current session' },
  { id: 'split-session', phrase: '**SPLIT-SESSION EXECUTION (2026-11-07, the 5.7M lesson;' },
  { id: 'first-prompt', phrase: 'load the dsi-task skill → execute' },
  { id: 'auto-spawn', phrase: 'Auto-spawn it MECHANICALLY with `schedule_create` target' },
  { id: 'no-round-clock', phrase: 'never hand-pick a round clock time' },
  { id: 'report-back', phrase: 'never written by hand' },
  { id: 'no-polling', phrase: '**NO POLLING ROUNDS ONCE THE SCHEDULE EXISTS (2026-11-11, the' },
  { id: 'pause-after-create', phrase: '`update_goal pause` immediately after creating the schedule' },
  { id: 'never-report-working', phrase: 'Never report "working" from claims or unit tests alone' },
  { id: 'live-verify-gate', phrase: '## Live-Verify Gate (the No-FAFO rule, 2026-11-16)' },
  { id: 'h1', phrase: '**H1 hypothesis**: the ONE observable that proves the fix works (1 line).' },
  { id: 'f1', phrase: '**F1 fingerprint** (⛔ runs FIRST)' },
  { id: 'f1-process', phrase: '**F1 for a process, not a tab**' },
  { id: 'p1', phrase: '**P1 probe plan**: the ≤5 calls that decide pass/fail' },
  { id: 's1', phrase: '**S1 stop rule**: 2 consecutive probes with zero new information → STOP' },
  { id: 'r1', phrase: '**R1 return**: verdict + verbatim evidence' },
];

/**
 * The dsi-spec pipeline checklist definition AFTER item 4.9 is added
 * (decision S-3). A persisted render counts only when it matches exactly.
 */
export const CHECKLIST_DEFINITION = Object.freeze({
  header: '📋 feature-spec:',
  numbered: 23,
  commitments: 10,
});

/**
 * The five-item envelope checklist the planner emits after dispatch-wave.mjs
 * prints (ADR-0143 D4) — each item marked only against the script's output.
 */
export const DISPATCH_ENVELOPE_FIELDS = Object.freeze([
  'spec folder',
  'planner session id',
  'lane path and port',
  'report-back target in the prompt',
  'DTSTART from the clock',
]);

/** A commit message trailer that witnesses a shrinking AGENTS.md edit (ADR-0142 D2). */
export const TRAILER_RE = /^AGENTS-CHANGE: .+$/m;
