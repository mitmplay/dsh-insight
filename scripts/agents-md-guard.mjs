#!/usr/bin/env node
// agents-md-guard — refuses a SHRINKING AGENTS.md commit that carries no witness.
//
// ADR-0142 D2: AGENTS.md may grow or be reworded freely. It shrinks only when
// the commit message carries a trailer `AGENTS-CHANGE: <why>`. No allow-list,
// no --force, no path exemptions: the rule is the trailer or nothing.
// ADR-0142 D5: the hook is wired on MAIN after merge, never from a lane —
// git runs hooks from the common dir, so `$0` resolves to the main checkout's
// scripts even inside a worktree. Lanes run this file directly.
//
// Modes:
//   (default)           pre-commit: `git diff --cached --numstat -- AGENTS.md`
//                       → no row: exit 0 · added ≥ deleted: exit 0
//                       · else trailer in COMMIT_EDITMSG: exit 0 · else exit 1
//   --msg-file <path>   commit-msg form: same staged check, but the message is
//                       read from <path> (git passes $1 to a commit-msg hook).
//
// ⛔ WIRE IT AS `commit-msg`, NOT `pre-commit` (executor finding 2026-12-24,
// Apple Git 2.39.5, karpathy A2 disproved): at pre-commit time git has not yet
// written COMMIT_EDITMSG for `-m`, `-F` or `--amend` — the file still holds the
// PREVIOUS commit's message. A pre-commit wiring therefore validates the wrong
// message: it refuses a witnessed `-m` shrink and passes an unwitnessed one
// whenever the prior commit carried a trailer. commit-msg receives the real
// message as $1 and runs before the tree is written, so the staged numstat is
// still available. Hook line: node scripts/agents-md-guard.mjs --msg-file "$1".
//   --check-history     replay every commit touching AGENTS.md; print
//                       `commits=N refused=K`; exit 1 if K > 0

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';import { parseArgs } from 'node:util';
import { TRAILER_RE } from './lib/agents-md-contract.mjs';

// Every git call runs in the repo the guard is INVOKED in (git sets the hook's
// cwd to the work tree; --check-history is run from the repo being replayed).
const git = (...args) =>
  execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/** Parse `--numstat` output rows for AGENTS.md into { added, deleted }; binary '-' counts 0/0. */
function parseNumstat(text) {
  let added = 0;
  let deleted = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [a, d] = line.split('\t');
    added += Number.isFinite(Number(a)) ? Number(a) : 0;
    deleted += Number.isFinite(Number(d)) ? Number(d) : 0;
  }
  return { added, deleted };
}

const shrinks = ({ added, deleted }) => deleted > 0 && added < deleted;

function refuse(added, deleted) {
  console.error(
    `AGENTS.md shrinks (added ${added}, deleted ${deleted}). Add a trailer line AGENTS-CHANGE: <why> or make the edit additive (ADR-0142 D2)`
  );
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    'check-history': { type: 'boolean', default: false },
    'msg-file': { type: 'string' },
  },
});

if (values['check-history']) {
  const shas = git('log', '--format=%h', '--', 'AGENTS.md').split('\n').filter(Boolean);
  let refused = 0;
  for (const sha of shas) {
    const stat = parseNumstat(git('show', '--numstat', '--format=', sha, '--', 'AGENTS.md'));
    if (!shrinks(stat)) continue;
    const message = git('log', '-1', '--format=%B', sha);
    if (!TRAILER_RE.test(message)) {
      refused += 1;
      console.error(`refused: ${sha} (added ${stat.added}, deleted ${stat.deleted}, no AGENTS-CHANGE trailer)`);
    }
  }
  console.log(`commits=${shas.length} refused=${refused}`);
  process.exit(refused > 0 ? 1 : 0);
}

// pre-commit mode
const staged = git('diff', '--cached', '--numstat', '--', 'AGENTS.md');
if (!staged.trim()) process.exit(0); // AGENTS.md not in this commit
const stat = parseNumstat(staged);
if (!shrinks(stat)) process.exit(0);

// Fail closed: a missing message file is no trailer.
const editMsg = values['msg-file'] ?? resolve(git('rev-parse', '--git-dir').trim(), 'COMMIT_EDITMSG');
const message = existsSync(editMsg) ? readFileSync(editMsg, 'utf8') : '';
if (TRAILER_RE.test(message)) process.exit(0);
refuse(stat.added, stat.deleted);
