---
name: "dsi-lanes"
description: "Run one ADR as parallel worktree lanes that meet at a slot and finish in a stitch: N lane specs + 1 stitch spec, N worktrees, one smoke, N dispatches in one program, the stitch on main. Use when an ADR names two or more lanes, when the operator says parallel, lanes, stitch, or run option B, or when a story is too big for one executor. Reserved keyword: /dsi-lanes."
---

# Parallel Lanes

One ADR → N lane specs + 1 stitch spec → N worktrees → one smoke → N dispatches in one program → N executors in their own sessions → the stitch on main. Captured 2027-01-01 from the planner session that ran PII's ADR-0020 (session `c86b6779`: lanes `s4b-1-explorer` :5202 and `s4b-2-changes` :5203, stitch `S4b-3`), with the operator's corrections of that day folded in as laws.

## THE LANE LAW (each rule once; the steps and the checklist only point back)

1. **Lanes are an ADR decision, never a planner's improvisation.** The ADR carries a section *the lanes and the slot — who owns which file*: a file × lane matrix in which every file has exactly ONE owning lane or the stitch; a slot decision naming what Lane A ships empty with DSI's own testids and what Lane B fills (ADR-0020 D3's `ChangesSlot`); a stitch decision naming what flips ONCE, after both lanes merge (D7). No matrix, no lanes — write the ADR first (`dsi-adr`).
2. **Two lanes never share a file**, except the named wire files (`pii-rpc.ts`, `server.ts`, `plugin.json`, the organ inventory) in DISJOINT regions; the stitch resolves their one shared line (the plugin version). Every lane's DoD asserts it: `git diff --name-only main -- <the other lanes' files>` is empty.
3. **Parallel means non-interfering, and the stitch is the proof.** Every "what if both need X" is answered by the stitch, never put to the operator as a question (2027-01-01: *"if you understand stitches you understand parallel won't interfere"*). A lane ships its half WHOLE behind the slot — never a disabled organ, never a trimmed toolbar (the dressed rejection the parity RCA forbids).
4. **One lane = one concept = one spec folder = one worktree = one branch = one port = one executor session.** Spec folders: `<story>-<n> <Lane name>`; the last is `<story>-<n+1> The Stitch`.
5. **Each lane's census is a slice of ONE live census of DSI's page**, pasted into the ADR with lettered sections (§A at rest, §B expanded, §C the other tab, §D state organs from source). A lane ports only its sections' testids and must NOT port another lane's; organs that render only with data go into the fixture from DSI's source (census ∪ source), never invented.
6. **i18n keys are split by prefix per lane** (ADR-0020: `m.explorer*`/`m.file*` vs `m.changes*`/`m.git*`) so two lanes never edit one catalog region. Census fixtures are append-only: a lane appends its family, never edits another's rows.
7. **Lanes exist BEFORE any dispatch, and each is self-sufficient.** Per lane: `git worktree add .worktrees/<lane> -b <branch>`; `pnpm install`; the fork build (`pnpm --filter @pi-insight/container-base run build:package`); `svelte-kit sync` — a fresh worktree's suites are red without them (recorded 2027-01-01). Port from the 52xx band, distinct per lane. The dev surface is `pnpm exec vite dev --port 52NN --strictPort --host 0.0.0.0` from the lane root — never `pnpm dev -- --port`. `PII_HOME=$(mktemp -d)` on every test run.
8. **The smoke precedes every dispatch, and there is ONE.** `node scripts/dispatch-wave.mjs --smoke --report-file <spec>/executor-report.md …` proves BOTH halves of the return path — the letter (`SMOKE-OK <UTC ts>` written to the file) AND the bell (the `SMOKE-BELL` prompt landing in the planner's OWN session) — before any real schedule exists. One smoke for N lanes, never one per lane (PII RCA 2026-12-28 *The Bell That Woke Two Planners*; *The Doorbell That Was Never Rung*). The wait for the bell is the one legitimate wait.
9. **Envelopes come from the script; the N schedules go in ONE program.** Per lane: `node scripts/dispatch-wave.mjs --spec <folder> --planner session-<id> --lane .worktrees/<lane> --port 52NN --report-file <folder>/executor-report.md`. Mark the five-item envelope checklist ONLY against its output (spec folder, planner id, lane + port, report-back in the prompt, DTSTART from the clock). Paste each prompt VERBATIM into `schedule_create` (target `new_once`, rrule exactly as printed). N independent schedules = one `run_code` program; a stray backtick in the encoding string creates nothing — fix and re-run, never hand-write.
10. **The planner stops when the schedules exist.** Todos updated, the standing lane table posted (lane · spec · worktree · port · branch · schedule id), `update_goal pause`. The only wake-ups are the executors' kickoff lines and the `report ready at …` bells — never a poll (AGENTS.md, the 12-round burn).
11. **The stitch runs on main after BOTH reports are accepted, as its own dispatched spec** (never as the planner's hand edits): merge both lanes, rebuild the fork dist, swap the slot, point the intents at Lane 1's owner, run the census gate WHOLE (every fixture family), the e2e on the stub, Live-Verify on the main dev surface, flip the inventory ONCE (a `ported` row before the stitch is a false record — ADR-0020 D7), ADR Accepted + dated entries, Epic row, push, then close each lane per ADR-0072's gated steps (`git -C <lane> status --short` clean → `grep -r "\.worktrees/<lane>" ~/.pii/settings.yaml` empty → `git worktree remove`, port freed).
12. **No invented gates.** ASDLC is `dsi-adr → dsi-spec → dsi-task`; this skill only multiplies the spec-and-dispatch stage. A gate the flow does not name is a deviation (2027-01-01, the operator: *"you invented a gate that doesn't exist… you not follow the full ASDLC"*).
14. **The venue precedes the dispatch.** An executor session runs under the floor's DEFAULT file sandbox (workspace-write, full enforcement) — narrower than the planner's own session may be — and that sandbox forbids what some lanes' test harnesses need: a pty (`/dev/ptmx`, `posix_openpt: Operation not permitted` — PII S4t-1, 2027-01-01: 18 real-pty tests, the dev server and the build-mode gate all unreachable; 27 mocked tests green), and writes outside the workspace (`$HOME/Library/Application Support/Pi` — PII S4t-0, same day: 112× `Operation not permitted` at the baseline, no product code written). So the planner probes the VENUE, not its own shell: before Step 5, from a SCHEDULED scratch session, one `node -e` pty open and one `$HOME` write; a lane whose suites need either is dispatched only after the operator grants ITS executor the policy (per session — the operator granted S4t-0's full access and it ran to green on the retry), and the lane table records the policy per lane. A stopped executor reports `STOPPED wave N reason=sandbox` with the verbatim refusal and no workaround (rule 6); once the venue is granted the planner sends it back with a ONE-SHOT retry prompt through the DSI prompt route — the work on disk is never redone. Related: `create_goal` is refused on a scheduled turn ("requires a direct human turn on a top-level agent"), so the executor declares todos and the planner's goal is the only armed one.
13. **A lane without its own worktree is not a lane.** Two executors on one tree is PII RCA 2026-12-31 *The Smoke That Was Given the Real Orders*; the worktree is law 7's first act, not an optimization.

## When to Use

- An ADR names ≥ 2 lanes that meet at a slot (ADR-0020 D3; the Terminal Whole's three lanes).
- The operator says *parallel*, *lanes*, *stitch*, or picks an option labelled with lanes (*run option B*).
- Never for a one-spec story: a single lane is `dsi-spec` Step 5, not this skill.

## Step 0 — No params: the usage guide, not execution

```
📋 dsi-lanes — I need the ADR (its lane section) and the story's spec folder date.
   /dsi-lanes <ADR path>            # reads the lane matrix, writes N lane specs + the stitch spec, creates lanes, smokes, dispatches
   /dsi-lanes --stitch <story>      # both reports accepted: dispatch the stitch spec on main
```

Do not dispatch on an ADR whose lane matrix is missing; say so and return to `dsi-adr`.

## Step 1 — Read the ADR's lane section ⛔

From *the lanes and the slot* write the lane table: lane · concept · owned files · what it ships / fills at the slot · census sections · i18n prefixes · branch · port. Check it against `git ls-files` and the ADR's file map: every file exists or is marked new; no file has two owners; the stitch's column names the inventory, the ADR entries and the Epic row. A gap here is fixed in the ADR (a dated amendment), never patched in a spec.

## Step 2 — The specs: N lane specs + 1 stitch spec ⛔

Run `dsi-spec` per lane. Each lane's `karpathy-context.md` MUST carry, in this order:

- the lane line — worktree, branch, port ("Lane 1 of <ADR>");
- **"Lane K runs in parallel** (`.worktrees/<lane>`, :52NN) and owns <files>. Never touch those files." — for every other lane;
- the census slice — which § this lane ports and which it must NOT ("§C is Lane 2's — do not port its testids");
- the i18n prefixes; the `plugin.json` version rule (each lane writes its own; the stitch keeps one line);
- an acceptance criterion: the empty `git diff --name-only main -- <other lanes' files>`;
- lane build facts (law 7); off-limits = the other lanes' files + main-owned regions named by file:line;
- the Live-Verify Gate declared for the lane's final wave (H1 on the lane's port; F1 process = which code the pid runs, cwd = the lane; P1 ≤ 5; S1; R1);
- *what the executor reports back*: append `## Final report` to `executor-report.md`, then the `report ready` bell to the planner.

The stitch spec is the planner's close-out brief ON MAIN, three layers (spec / verifier / environment) in a page: merge order, fork dist rebuild, the slot swap with the DSI file:line to copy ("do not invent"), the census whole, Live-Verify on the main dev port, the inventory flip, ADR Accepted + amendments, Epic row, lane close. Its *weakest point* names the one thing most likely to be simplified (ADR-0020: the owner's refetch timing).

Commit and push the specs BEFORE any schedule exists (an executor session starts from the repo, not from this chat).

## Step 3 — Lanes before dispatch ⛔

Per lane, in order: worktree + branch → `pnpm install` → fork build → `svelte-kit sync` → one baseline run of the lane's own suites (green at main's baseline) → the port from the 52xx band, confirmed free with `lsof -nP -iTCP:52NN -sTCP:LISTEN`. Record the four facts in the standing table.

## Step 4 — The smoke ⛔ (letter AND bell)

`dispatch-wave.mjs --smoke --report-file <lane-1 spec>/executor-report.md --planner <this session>`; schedule its one-line envelope; wait ONCE for the bell (the `wait_agent` that returns early with input pending IS the bell). PASS = `SMOKE-OK <ts>` in the file AND the `SMOKE-BELL` prompt in this session. Either half missing → no real dispatch; fix the channel.

## Step 5 — Dispatch N in ONE program ⛔

Rebuild every envelope (the DTSTART must be fresh — the script computes now + 60 s); emit the five-item checklist per lane; create the N schedules in one `run_code` program with the prompts verbatim; read back `schedule_list` and record the ids.

## Step 6 — The kickoff contract (what each executor owes, and what you wait for)

Per lane, in this order: the kickoff line `executor <spec> started, return-channel=<a|b>, report → <file>` (rule 0 — a `b` is DSI's prompt route :5175); then `<ts> wave N: declared` / `wave N: done commit=<sha>` lines; then `## Final report`; then the bell `report ready at <file>`. A lane that never kicks off within a few minutes is checked ONCE against `schedule_view` — then wait.

## Step 7 — Standing state, then silence

Post the lane table, update the todos (`lanes dispatched → reports → stitch → close`), `update_goal pause`. Resume only on a bell or the operator's word (`update_goal resume`, re-read the goal).

## Step 8 — Accept, stitch, close ⛔

Read each `executor-report.md` against ITS Tasks DoD (not against the other lane's); a failed DoD goes back to that lane's executor with the file:line, never patched by the planner. Both accepted → dispatch the stitch spec through `dsi-spec` Step 5 on main → read its report → the lane-close gates (law 11) → Epic row → goal complete.

```mermaid
flowchart TB
    A["dsi-adr: lane matrix, slot and stitch decisions"] --> S1["spec Lane 1"]
    A --> S2["spec Lane 2"]
    A --> S3["spec The Stitch"]
    S1 --> L["worktrees, install, fork build, ports"]
    S2 --> L
    L --> M["ONE smoke: SMOKE-OK and SMOKE-BELL"]
    M --> D["N schedules in one program via dispatch-wave.mjs"]
    D --> E1["executor 1 on port 52NN"]
    D --> E2["executor 2 on port 52MM"]
    E1 -->|"kickoff, waves, report ready"| P["planner paused"]
    E2 -->|"kickoff, waves, report ready"| P
    P -->|"both DoD PASS"| S3
    S3 --> X["stitch on main: merge, slot, census whole, Live-Verify, inventory flips once, ADR Accepted, lanes closed"]
```

## Checklist — MANDATORY (declared at Step 1, re-rendered at each transition, final at close)

```
📋 dsi-lanes: <ADR> — <N> lanes + stitch
   [ ]  1.1  ⛔ ADR lane matrix present: every file one owner; slot + stitch decisions named
   [ ]  2.1  ⛔ N lane specs + 1 stitch spec; every lane names the others' files as never-touch
   [ ]  2.2  ⛔ census sliced per lane; i18n prefixes split; fixtures append-only
   [ ]  2.3  ⛔ specs committed and pushed before any schedule
   [ ]  3.1  ⛔ N worktrees; install + fork build + sync; lane suites green at baseline; ports 52xx distinct and free
   [ ]  4.1  ⛔ ONE smoke: SMOKE-OK in the file AND SMOKE-BELL in this session
   [ ]  5.1  ⛔ N envelopes from dispatch-wave.mjs; five-item checklist marked per lane against its output
   [ ]  5.2  ⛔ N schedules created in ONE program; prompts verbatim; DTSTART from the clock
   [ ]  6.1  ⛔ N kickoff lines received with a proven return channel
   [ ]  7.1  ⛔ goal paused; standing lane table posted; zero polls
   [ ]  8.1  ⛔ both reports accepted against their OWN DoD before the stitch is dispatched
   [ ]  8.2  ⛔ stitch on main: slot swapped; census whole; Live-Verify R1; inventory flips once; ADR Accepted; Epic row
   [ ]  8.3  ⛔ lane close: status clean · settings grep empty · worktree removed · port freed
   ⛔ Commitments:
   [ ]  I will NOT dispatch on an ADR without a lane matrix
   [ ]  I will NOT let a lane touch another lane's file, or patch a lane's DoD failure myself
   [ ]  I will NOT flip an inventory row before the stitch
   [ ]  I will NOT poll once the schedules exist
   [ ]  I will NOT invent a gate
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

## The lessons the laws are made of

The evidence travels with this skill in [`references/`](references/README.md) — verbatim snapshots of the PII documents (2027-01-01), with an index naming the law each one made. Read the one a step rests on before running that step for the first time.

- [The Doorbell That Was Never Rung](<references/2026-12-28 - RCA — The Doorbell That Was Never Rung (Shift Left Proved the File, Not the Wake-Up).md>) — rule 0 and law 8's bell: a paused planner is woken only by a message.
- [The Dispatch That Shipped Blind](<references/2026-12-28 - RCA — The Dispatch That Shipped Blind.md>) — envelopes from the script, the report file first (laws 9, 11).
- [The Bell That Woke Two Planners](<references/2026-12-28 - RCA — The Bell That Woke Two Planners (One Smoke, Two Dispatches, One Lane).md>) — one smoke for N lanes (law 8).
- [The Requirement That Was Never Handed Down](<references/2026-12-30 - RCA — The Requirement That Was Never Handed Down (PII Was Founded on DSI Parity in Its First ADR, and the Panel Header Was Invented From Imagination Two Days Later).md>) — the census is DSI's live DOM, never an ADR's memory; no dressed rejection behind a slot (laws 3, 5).
- [The Smoke That Was Given the Real Orders](<references/2026-12-31 - RCA — The Smoke That Was Given the Real Orders (Two Executors on One Tree, and a Screenshot Deleted on an Assumption).md>) — a lane without its own worktree is not a lane (law 13).
- [ADR-0020 The Explorer Whole](<references/2027-01-01 - ADR-0020 — The Explorer Whole — PII Ports DSI's Explorer and File Panel as They Stand, on Pi's Files and VCS, in Two Lanes That Meet at a Slot.md>) — the slot and the once-only flip (D3, D7); the §6 ownership matrix every lane ADR carries.
- [The c86b6779 run](<references/2027-01-01 - The c86b6779 run — the two-lane dispatch as it happened.md>) — Steps 3–7 as one planner ran them, seq by seq, with the operator's corrections verbatim.

## Attention note

This skill multiplies the spec-and-dispatch stage of ASDLC and nothing else: the ADR is `dsi-adr`'s, each spec is `dsi-spec`'s, each lane's execution is `dsi-task`'s in its own session. The rule that fires last — the stitch, and the lane-close gates after it — is on this page's last working section on purpose (ADR-0143 §2).
