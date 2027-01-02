# RCA — The Bell That Woke Two Planners: One Smoke, Two Dispatches, One Lane

> RCA note, 2026-12-28. PII's S2 (Bridge Read) was dispatched twice within ten seconds by two planner sessions reacting to the same smoke bell; two executors began Wave 1 in the same lane and overwrote each other's files for six minutes until one detected the other and stood down. One defect, one root: the moment of dispatch is **unrecorded** — the dispatcher prints an envelope and writes nothing, so who owns a spec is inferred from a racy read. Caught by the executor's concurrent-executor tie-break, not by the planner; the lane's Wave-1 work is the survivor's to reconcile.

## The complaints, in the operator's own words

1. The stood-down executor's report line, verbatim: `2026-12-27T21:10:56Z STOPPED wave 1 reason=concurrent-executor: schedule delivered twice (session-a69f5a7a … also executing this spec in this lane); session-1474af00 stands down, a69f5a7a owns the wave` — relayed with *"Planner owns: dedupe the schedule; read a69f5a7a's report for the DoD."*
2. The collision evidence it left: *"this writer's `entries-route.ts` (written 05:08:47 local) was overwritten at 05:09:39 with a different design"*.

## Words used below (layman glossary)

| Word | Meaning in this note |
|---|---|
| **Planner** | a session that writes specs and dispatches executors. Today there were two, because the operator ran sessions in parallel. |
| **Executor** | a fresh unattended session that runs one spec's waves in a lane. |
| **Smoke bell** | the one-line message a smoke dispatch sends to prove the planner can be woken. It proves the channel; it authorises nothing. |
| **Dispatch** | the planner's act of creating the schedule that spawns an executor. |
| **Lane** | a separate checkout where an executor works; one lane, one writer. |
| **Tie-break** | the rule an executor follows when it finds another executor in its lane: the earliest-delivered stands down. |

## The shared root, in one paragraph

The handoff records everything except its own beginning. Executors write checkpoints, stops and final reports into `executor-report.md`; the dispatcher validates the spec, the planner id, the lane and the port, prints an envelope, and — by its own header — *"never calls schedule_create"* and writes nothing. So nothing on disk says *"this spec was dispatched at T by planner P."* Ownership of a spec is therefore inferred, and the inference available to a planner is `schedule_list(active)`, a read that is stale the instant another planner writes. Two planners, one bell, no record: a duplicate was only a matter of timing.

## The five whys, answered

**Why 1 — why were two executors in one lane?** Two schedules named *"Execute 2026-12-28 - S2 Bridge Read (dsi-task)"* were delivered ten seconds apart: `schedule-bf71d919…` at 2026-12-27T21:04:03Z (→ session `1474af00…`) and `schedule-74cf0948…` at 21:04:13Z (→ session `a69f5a7a…`) — `schedule_list`, both now `ended`.

**Why 2 — why two schedules?** Two planner sessions each built an envelope with the same `--planner session-1a62bfae…` and called `schedule_create` after the same smoke bell (`schedule-37190f84…`, fired 21:02:18Z; `SMOKE-OK … 21:02:25Z`). The second planner is the one writing this note; it ran `schedule_list(active)` at about 21:03:5x and saw none — inside the ten-second gap before the first schedule's creation at 21:04:03Z was visible to it.

**Why 3 — why did both believe they owned the dispatch?** Because the S2 smoke was **not run by this planner**: another session ran `--smoke` with this planner's id, the bell named this session, and this planner treated *bell received* as *dispatch mine to make*. Nothing in the spec folder (`Tasks.md` header carries story, PRD, twin — no planner) or the report file (`SMOKE-OK … planner=<id>`) says who dispatches.

**Why 4 — why was there no record to check?** Because the dispatcher is stateless by design (`scripts/dispatch-wave.mjs:22`: *"This script never calls schedule_create: the planner does"*) and the report file is written only by executors; the planner's own acts — smoke, dispatch — leave no line. The only planner-side observable is `schedule_list`, an observation, not a lock.

**Why 5 — why did the design allow two planners for one spec?** Because parallel planner sessions were not a modelled case: the ASDLC flow assumes one planner per spec and expresses ownership through the planner id in the envelope, which identifies the *report target*, not the *dispatch owner*. The smoke bell then broadcast one target to everyone listening.

## Bug 1 — One smoke bell authorised two dispatches

### The failure chain

```mermaid
flowchart TD
  A["Reasonable decision at time T: the smoke bell names the planner session so the woken planner knows the return path works"] --> B["Inherited consequence: any session holding that id reads the bell as its cue to dispatch"]
  B --> C["Inherited consequence: dispatch leaves no record, so the only check is a schedule list read that another planner can invalidate seconds later"]
  C --> D["Visible symptom: two Execute schedules ten seconds apart, two executors, one lane, files overwritten for six minutes"]
  D --> E["Operator-visible complaint: STOPPED reason equals concurrent-executor, planner owns the dedupe"]
  style A fill:#4a90d9,color:#fff
  style E fill:#e74c3c,color:#fff
```

### The fix, and the trap inside it

The fix makes dispatch a **write**: the dispatcher appends one line to `executor-report.md` at the moment it prints a real envelope — `DISPATCH <time> by planner=<id> lane=<path> port=<n>` — and refuses to print when a `DISPATCH` line already exists with no later `## Final report` or `STOPPED … reason=` line that ended the run. The window between *check* and *append* shrinks from the planner's minutes of reasoning to the dispatcher's milliseconds. The trap inside the fix is the stopped run: a `STOPPED` line that is not a termination (the S0+S1 run stopped at Wave 2 and resumed in Wave 3) must not unlock a second dispatch; the catcher is to key the unlock on `## Final report` only, and to require the planner to clear a stale `DISPATCH` by hand with a dated `DISPATCH-RELEASE` line — loud, never automatic.

## Bug 2 — Two writers shared one lane for six minutes

### The failure chain

```mermaid
flowchart TD
  A["Reasonable decision at time T: the lane is the unit of isolation, one spec one lane one writer"] --> B["Inherited consequence: nothing in the lane itself knows how many writers a duplicate dispatch created"]
  B --> C["Inherited consequence: both executors write the same files, the later write wins silently"]
  C --> D["Visible symptom: entries-route.ts rewritten with a different design, server.ts left calling an export that no longer exists"]
  D --> E["Operator-visible complaint: the survivor inherits a lane it must reconcile before its tests can pass"]
  style A fill:#4a90d9,color:#fff
  style E fill:#e74c3c,color:#fff
```

### The fix, and the trap inside it

The executor-side tie-break already exists and worked (the earliest-delivered session stood down and wrote the reason) — this RCA does not change it. The planner-side fix is Bug 1's, because a duplicate that is never dispatched needs no tie-break. The trap inside the fix is over-trust in the tie-break: it stops the *second* writer but leaves its writes in place; the survivor's Wave gate (`facet-routes.test.mjs`, `entries-route.test.mjs`) is the catcher that forces reconciliation, which is why the stood-down writer listed the exact inconsistency in its report rather than reverting files it no longer owned.

## The hand-off, actor by actor

```mermaid
sequenceDiagram
  autonumber
  participant Sm as Smoke session
  participant P1 as Planner A
  participant P2 as Planner B
  participant Sc as Scheduler
  participant E1 as Executor 1474af00
  participant E2 as Executor a69f5a7a
  participant Ln as Lane
  Sm->>P2: SMOKE-BELL with planner id
  P1->>Sc: schedule_create at 21:04:03
  P2->>Sc: schedule_list sees none, schedule_create at 21:04:13
  Sc->>E1: delivered
  Sc->>E2: delivered
  E1->>Ln: writes entries-route.ts
  E2->>Ln: overwrites entries-route.ts
  E1->>E1: detects E2, stands down
  E1->>P2: STOPPED concurrent-executor
  E2->>Ln: continues as the surviving executor
```

Caption: steps 2 and 3 are the defect — two dispatches with no record between them; everything after is the tie-break doing what it can with a collision it cannot undo.

## What does NOT change

- The surviving executor `a69f5a7a…` owns S2's lane, commits, report and doorbell; this planner reads **its** report for the DoD.
- The executor tie-break rule (earliest-delivered stands down) and its reporting.
- The dispatcher's refusal to call `schedule_create`; the planner still creates the schedule — now after the dispatcher has written the `DISPATCH` line.
- Both schedules are `ended` (COUNT=1); there is nothing to pause or delete.
- The lane's uncommitted Wave-1 work is the survivor's; the planner touches none of it.

## What to carry forward

1. **Dispatch is a write, not a print.** The dispatcher records the dispatch in the report file at print time and refuses a second one while the first is unresolved. Earned by: two envelopes ten seconds apart and no line on disk to tell them apart.
2. **A smoke bell proves the channel; it does not authorise a dispatch.** The planner who did not run the smoke for a spec reads the bell as information, not instruction. Earned by: this planner dispatching on a bell another session's smoke had rung.
3. **Name the owner in the spec.** `Tasks.md`'s header carries story, PRD and twin but no planner; a second planner reading a spec with another planner's id stands down exactly as the executor did. Earned by: the S2 header.
4. **An observation is not a lock.** `schedule_list(active)` dedupes only against the past; a ten-second gap defeats it. Earned by: the read at 21:03:5x and the creation at 21:04:03Z.
5. **A tie-break limits damage; it does not undo it.** The stood-down executor's writes stay in the lane; the survivor's wave gate is the reconciliation. Earned by: `server.ts` calling an export the survivor's file no longer provides.

## Fixes (this session, 2026-12-28)

- Recorded: both schedules `ended`; the survivor named in this planner's standing state; the DoD gate reads `a69f5a7a…`'s report.
- Proposed (tooling, needs the operator's go — HARD GATE): `scripts/dispatch-wave.mjs` appends `DISPATCH <time> by planner=<id> lane=<path> port=<n>` at real-envelope print time and refuses while an unresolved `DISPATCH` exists; `DISPATCH-RELEASE <time> reason=<…>` clears by hand. `Tasks.md` header template gains a **Planner** line.
