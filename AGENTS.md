# AGENTS.md

DeepSeek Insight (DSI) is the insight layer and conversation surface for
DeepSeek Harness: a SvelteKit app that reads the harness's records (docs,
notes, session logs) and speaks its native RPC. This file seeds DSI's agent
instructions; add sections as conventions harden, keep each rule
self-contained, and link depth out to skills rather than growing this file
into a manual.


## Task flow (ASDLC) — non-trivial tasks

Every non-trivial task goes through the battle-tested flow, in order:
`dsi-adr` (decision) → `dsi-spec` (spec + tasks) → `dsi-task` (execution).
Anchor the whole task in DSH's own memory tools so the model cannot drift
or forget where it is:

- ⛔ **HARD GATE (2026-11-07, earned twice)**: no product-code write before
  the `dsi-task` SKILL.md is loaded in the current session. Writing the
  spec's Tasks.md does NOT discharge this — the skill that consumes it
  (Wave Executor 3.10 + Churn Discipline 3.11) is the only sanctioned
  execution path. Skipping it re-burns exactly the spend the amendments
  were written to save (2026-11-07: 10.6M lesson, then re-paid at 16.6M).
- **At kickoff**, create a `goal` whose objective restates the task's
  outcome, and declare the `todo` checklist `adr → spec → dsi-task (load
  skill, declare waves) → verify → done`. The execution item must NAME the
  skill — a bare "task — implement" item masquerades as the skill step and
  is forbidden (it impersonated the gate once and cost ~3-4M tok).
- ❌ **SPLIT-SESSION EXECUTION (2026-11-07, the 5.7M lesson; amended same
  day — NORMAL AGENT, not a subagent)**: after the spec stage, the planner
  does NOT run `dsi-task` in-session — hand execution to a NEW NORMAL
  SESSION whose first prompt is: "load the dsi-task skill → execute
  {spec-folder path from dev/specs/} → report completion + verification
  evidence". Auto-spawn it MECHANICALLY with `schedule_create` target
  `new_once` with `RRULE:FREQ=DAILY;COUNT=1`. ⛔ A `DTSTART` in the past is
  REJECTED (`not_future`, 2026-12-15) — ALWAYS compute the fire time from the
  clock: `TZ=Asia/Singapore date -v+1M '+%Y%m%dT%H%M%S'` plus
  `DTSTART;TZID=Asia/Singapore:<that>` (now + 1 minute), and
  never hand-pick a round clock time: hand-picked DTSTARTs waited 5½ and
  then 21 minutes instead of the asked 1 (2026-11-16, twice in one
  morning). It MUST be a normal
  top-level agent, never a `subagent`: dsi-task's own body (Step 3.10 Wave
  Executor + Step 4 Sub-Agent Safety) spawns and polls its own wave-children
  and holds the deviation-protocol and commit-authority roles — all of that
  breaks below depth 1 in this harness. The new session starts at near-zero
  context and prices its steps at ~50-60k instead of the planner's ~100k
  (measured: the 5.7M session; ~25-30% cut, growing on multi-wave runs).
  ⛔ The dispatch envelope is built by `scripts/dispatch-wave.mjs` per `dsi-spec` Step 5 — never written by hand (ADR-0143 D1). The planner reads the new
  session's completion report against the Tasks DoD before marking the
  goal complete. Escape hatch: the operator may say "execute here" for a
  tiny wave — then the in-session rules above apply unchanged. The ceremony
  half does not get cheaper by this — never split mid-discovery.
- 🌿 **WORKTREE LANE (ADR-0072)**: a task touching a live surface (long-running
  server, `src/lib/server/**` edits, or parallel tasks) runs in its own lane —
  the planner creates `git worktree add .worktrees/{spec-name} -b {branch}` +
  pnpm install BEFORE the dispatch, and the executor session runs its own
  `pnpm exec vite dev --port 5200+N --strictPort --host 0.0.0.0` inside it
  (NOT `pnpm dev -- --port N`: the `dev` script pins `--port 5175`, so the
  flag is ignored and `--strictPort` kills the lane — 2026-12-15; `--host`
  is what lets `debian@orb` reach it as `host.internal:520N`; a fresh
  worktree also needs `pnpm --filter @deepseek-insight/chat-bridge run build`
  before the `/api/mcp` suites import) (HMR-live, SSR blast radius contained).
  The dispatch prompt names the spec folder AND the worktree path + port;
  the Live-Verify Gate probes `http://127.0.0.1:520{N}`. On DoD pass + merge
  the lane closes: server killed, `git worktree remove` — port freed. Full
  rules: ADR-0072 (dev/architectural-decission/2026-11/); the port is from
  the 52xx band of the Port Ledger KB. Worktree setup happens before `schedule_create` — the no-polling
  rule below is unchanged. **Inherited homes (2026-12-23, ADR-0141 executor finding):** a DSH
  session's shell is floor 1's child and carries `DSI_HOME=~/.dsi` AND `DSH_HOME=~/.dsh`; a
  lane's `pnpm test` would read the live floor's real homes. Prefix every test/build command in a
  lane with `env -u DSI_HOME -u DSH_HOME`.
- ⛔ **NO POLLING ROUNDS ONCE THE SCHEDULE EXISTS (2026-11-11, the
  12-round burn)**: after the `schedule_create` handoff is created, the
  planner's job is DONE for this stage — do NOT sit in goal-round
  continuation polling the clock or `git status` waiting for the executor
  session to fire (12 rounds of "still 17:31" burned pure tokens). The
  schedule is the waiting mechanism; its delivery wakes the executor, and
  the executor's completion report reaches the operator, not the planner.
  Instead: `update_goal pause` immediately after creating the schedule,
  post a standing-state summary (what is committed, which session, what
  the resume instruction is), and idle. Resume only when the operator
  brings the executor's report (or asks to check on it) — then
  `update_goal resume` and run the DoD verification gate.
- **At every step**, keep the todos 1:1 with the ASDLC stage boundaries:
  mark the current stage `in_progress`, the finished one `completed`.
- **On resume after a pause or fork**, re-arm with `update_goal resume`
  and re-read the goal + todos before continuing — never pick up mid-flow
  from memory.
- **Completion**: mark the goal `complete` only after the verification
  gate below passes; a stalled task is `blocked` only under DSH's rule
  (same condition, 3+ consecutive goal rounds).

Never report "working" from claims or unit tests alone — verify on the
surface the operator will touch before marking any step or the goal done
(lesson 2026-10-11: three "PASS" rounds against the wrong target while the
real click stayed broken until the operator tested it).

## Live-Verify Gate (the No-FAFO rule, 2026-11-16)

Before the FIRST browser/live-surface tool call of any verification, declare
this pre-flight checklist in the chat — it has the same force as the HARD
GATE, and the declared plan is the completion evidence:

- **H1 hypothesis**: the ONE observable that proves the fix works (1 line).
- **F1 fingerprint** (⛔ runs FIRST): does a PRE-EXISTING feature of the same
  class work in this tab (theme applier → its top-level var; locale → its
  cookie)? If the fingerprint is dead, the TAB is broken — stop, file it,
  verify in a clean context instead. Never debug a feature on a dead tab.
- **F1 for a process, not a tab** (2026-12-21, RCA "The Gate That Never
  Opened"): when the surface is a bot or any spawned process, the
  fingerprint is **which code the pid runs** — `ps -o command= -p <pid>` →
  the `dist` it loads → grep that file for the symbol under test. A rebuild
  deploys only what the process runs from: this floor's bots run the
  *published* `@deepseek-insight/*-bot` packages, so "rebuild + restart"
  shipped nothing and the gate asked the operator for a restart that could
  not help. A gate whose F1 skips this passes on pre-fix code.
- **P1 probe plan**: the ≤5 calls that decide pass/fail, named in advance;
  a probe outside the declared plan is a deviation the operator sees.
- **S1 stop rule**: 2 consecutive probes with zero new information → STOP,
  write the finding, return. Probe #3 requires the operator's words.
- **R1 return**: verdict + verbatim evidence; no "huge find" framing of a
  null result.

Earned by the 2026-11-16 Panel Width Flash session: ~5–7M tok burned in
~8 zero-information live probes whose answer (no inline script runs in that
tab — even the theme applier) was one call away at probe 2. Full autopsy:
`dev/token-spent/2026-11-16 - Token Spend Report — 13M tok …md`.

## File links in chat (workspace-root-relative)

File links written in chat responses MUST be relative to the session
workspace root, not to the assistant's cwd. The assistant's cwd is often a
repo SUBFOLDER of the workspace (e.g. cwd `deepseek-insight/` inside
workspace `agentic-ai/`) — a bare `dev/…` link then resolves to
`agentic-ai/dev/…`, which does not exist, and the click fails.

- Prefix the link with the path from the workspace root to your cwd
  (e.g. write `deepseek-insight/dev/…`, never bare `dev/…`).
- Paths with spaces use the CommonMark angle form:
  `[label](<deepseek-insight/dev/file with spaces.md>)`.
- Never `../`-climb outside the workspace root — the host refuses it.

## ADR pattern (dev/architectural-decission/)

Match depth to the decision space, never to the most recent ADR — a thin
recent ADR is not authority; the exemplars are (The Lineage Pin 2026-08-27,
The Panel Floor 2026-08-24, The Prompt Macro 2026-08-29). Hard requirements
for every ADR:

- Numbered decisions (`D1…Dn`), each naming its rejected alternative and why
  the rejection lost — a decision with no named alternative is unfinished.
- Every stated fact traceable to a source the author inspected (file + line,
  wire capture, test, dated ADR). A verification or deployment precondition —
  what a restart loads, which copy a process runs — is a fact like any other:
  cite the inspection, or write UNVERIFIED and make it the gate's F1. A
  mechanism the author did not observe (a refusal line never seen, a kill
  never watched) is written as *hypothesis*, never in the voice of an
  observation (2026-12-21).
- A diagram wherever state changes hands or authority moves (sequence,
  flowchart, state homes, control matrix — as the subject needs).
- TL;DR and layman glossary, so a newcomer follows without the codebase.
- Consequences split gains / accepted give-ups / what does NOT change.
- File map naming the implementation footprint and the tests that pin it.
- A KB note (dev/kb/) documents how a surface works; an ADR records what was
  decided and what it cost. A KB ends by naming its open question; the ADR
  that answers it cites the KB as companion.

**Invoke the `dsi-adr` skill before drafting, reviewing, or marking done any
ADR** — it carries the full skeleton, the depth test, and the self-audit.

## Driving the live terminal (Terminal Desk)

To type into the operator's terminal tab (T1, T2, …) — install, build, run
anything on the floor's shell — invoke the `dsi-drive-terminal` skill first;
it carries the wire procedure, the typing pace, and the escape traps
(interactive prompts that silently eat keystrokes). Four rules here because
they bite hardest:

- The write token is a baton with one holder — a `403 FOREIGN_SESSION` write
  means heal (reattach → retry the same keystroke), never retry blind; the
  operator's tab heals identically (ADR The Surviving Shell, amendments
  2026-11-04).
- The desk is the UX: run commands unpiped so the operator watches progress
  live; the mechanics and contract live in
  `dev/features/terminal-driving.md`.
- The desk badge names its session: `T{position}:{id}` (`T1:7` = tab
  index 1, session `t-7`; splits `+`; unassigned plain `Tn`). Resolve
  the wire id from the badge suffix or `GET /api/terminal` — never assume
  tab position N is session `t-N` (the 2026-11-04 incident: "T1" drove
  `t-7` while `t-1` was dead; 69 keystrokes vanished; RCA
  `dev/kb/rca/2026-11/2026-11-04 - RCA — The Surface That Only Ever Said Yes (A
  Label, a Receipt, and a Swap That Killed Shells).md`).
- A `written:true` receipt is necessary, never sufficient — a dead
  session still answers it. Gate completion on ECHO + the exit marker in
  the ring, and check the `exited` flag before blaming a silent eater.
  In dev, client-only file edits keep sessions alive across HMR (the
  lease); a `src/lib/server/**` edit closes every session (SSR reload).

## run_code tool-call hygiene

One malformed `run_code` program fails whole and costs every sub-call
batched with it. Before submitting a program, check every sub-call against
these rules (observed failure patterns, session a5d4bf28 2026-09-06):

- Every `tools.bash()` / `tools.read()` / `tools.edit()` sub-call inside a
  `run_code` program carries its own `description`; one missing field rejects
  the whole program.
- Do not embed shell or Python scripts as heredocs or `node -e '...'` inside
  template literals — nested quoting produces parse errors (`Expected ',',
  got 'ident'`). Write the script to a file with `tools.write`, then run it
  with a one-line bash command.
- After any bulk sed/python sweep, cached `old_string` targets are stale;
  re-read (or `grep -n`) the exact lines immediately before each
  `tools.edit()`.
- Bash results are objects shaped `{ stdout: { text }, ... }`, not strings;
  read `r.stdout.text`, never call `r.stdout.slice()`.

## Svelte MCP (svelte-ai)

The project registers the Svelte MCP server (`.mcp.json`, local stdio
`npx -y @sveltejs/mcp`). When writing or editing any `.svelte` /
`.svelte.ts` / `.svelte.js` file:

1. `list-sections` first, then `get-documentation` for only the sections
   the task needs (it is token-expensive).
2. Every written component/module MUST pass `svelte-autofixer` in a
   fix-loop until it returns no issues or suggestions. Via CLI:
   `npx -y @sveltejs/mcp svelte-autofixer <file>` (pass file paths, never
   inline source pasted into the shell — dollar runes in template literals
   get shell-expanded).
3. `playground-link` only on user request and only when no project files
   were written.
4. Load the `svelte-ai` skill for setup details and the
   `svelte-core-bestpractices` rules before writing Svelte 5 code.

The skill's repo-local copy (`.agents/skills/dsi-adr/`) is the versioned
source of truth; a mirror at `~/.agents/skills/dsi-adr/` makes it visible to
every harness host's `skills/list` (the slash menu) regardless of host cwd.
After editing the repo copy, re-copy it to the mirror
(RCA 2026-09-03 — The Skill the Slash Menu Never Saw).
**Worktrees are part of the rule (ADR-0089, RCA 2026-12-01 Bug 3):** every
active worktree carries its own `.agents/skills/` photocopy, and a session
running in a worktree resolves skills to THAT copy — a fix applied to only
some of the photocopies is a fix that did not happen. Same-day sweep for any
skill edit: repo → every active worktree → `~/.agents/skills/` mirror
(or worktree → repo → mirror when the edit landed in a lane; the lane merge
carries it to the repo).

## Questions to the operator are options with a recommendation

When a task turns on a choice only the operator can settle, never end the turn
on a bare open question. Present two or three concrete options, each with its
pros and cons, and name your recommended one with the reason (2026-12-27, the
WhatsApp "Not authorized" brainstorm: an open `/id` question handed the operator
a blank page). The agent has read the code and knows the consequences; the
operator corrects a proposal instead of writing one. Build each option on what
was actually found in the code, and cite the lines. An open question is right
only when the missing fact is the operator's own intent or taste, which no
amount of reading can infer.
