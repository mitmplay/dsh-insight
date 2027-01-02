# RCA — The Dispatch That Shipped Blind: A Handoff That Verified Everything Except Its Own Return Path

> RCA note, 2026-12-28. PII's first split-session dispatch (Epic E1, S0+S1) was created, fired on time, and the executor began working correctly — yet the operator could not see it running and the planner could not prove a report would ever come back. Two defects share one root: the handoff was built as a one-way *dispatch* (an envelope going out) and never as a two-way *protocol* (checkpoints coming back), and nothing tested the return path before the executor was launched. Fixed in `pi-insight/scripts/dispatch-wave.mjs` (file-first report, smoke dispatch, stop-on-denial rule) and in the spec's Behavioral Commitments — shas in §Fixes.

## The complaints, in the operator's own words

1. *"I do not see agent running ?"* — asked at 02:06, three minutes after the executor's schedule had fired and while the executor was, in fact, mid-Wave-1.
2. *"when its not fired back to report then its a BUG you need an RCA with 5why its not reporting — then re-do the executor with explicitly report, its is a drifted tasks and its not acceptable!"*
3. *"make sure you do what we called `Shift Left`"*

The gap between complaint 1 and the ledger is the first defect: the executor was running (`running: true`, 14 steps at the first read) and nothing on the planner's side could show it. The gap between complaint 2 and the ledger is the second: the executor *had* drifted — at seq 172 it wrote *"The sandbox blocked `fnm` from writing its multishell symlink under `~/.local/state` … This is a host-sandbox denial"* and then kept going by working around it, where a dispatched session should have stopped and reported.

## Words used below (layman glossary)

| Word | Meaning in this note |
|---|---|
| **Planner** | this session: writes the spec and dispatches the work; never runs it. |
| **Executor** | a fresh, unattended session that receives the dispatch prompt and runs the spec wave by wave. |
| **Dispatch envelope** | the prompt the dispatcher script prints and the scheduler delivers to the executor. |
| **Dispatcher** | `scripts/dispatch-wave.mjs` — validates the spec folder and prints the envelope plus the `schedule_create` arguments. |
| **Report channel** | how the executor tells the planner it finished: the envelope names the tool `session_send_message`. |
| **Ledger** | a session's durable record of every step; `lastSeq` is the number of its latest entry, so a moving `lastSeq` is the one proof that a session is alive. |
| **Sandbox denial** | a command refused because the session's file sandbox blocked it; asking for wider access is an *escalation*, which waits for a human approval. |
| **Checkpoint** | a small file the executor writes as it goes, so progress can be seen without reading its ledger. |
| **Smoke dispatch** | a throwaway dispatch whose only job is to write one line to the report path — proving the return path before a real run. |
| **Shift Left** | testing the riskiest assumption at the earliest, cheapest moment instead of discovering it at the end. |

## The shared root, in one paragraph

The ASDLC handoff was designed as a letter, not a conversation. `dsi-spec` Step 5 and the dispatcher make sure the envelope *goes out* correctly — spec folder, planner id, lane, port, a clock-computed DTSTART, a checklist with the right number of ticks — and the envelope asks for one message *at the end*. Nothing in the chain defines what the executor owes the planner *while* it runs, nothing lets the planner observe the executor except its ledger, and nothing checks that the one tool the return path depends on is usable in a session nobody is watching. So the first defect (an invisible executor over an unproven channel) and the second (an executor that improvises on a denial because the rules for attended sessions were inherited by an unattended one) are the same omission: the return path was assumed, never specified, and never tested.

## The five whys, answered

**Why 1 — why did the operator not see the executor running?** Because the executor reports only at the end (envelope rule 5), and its progress lives in its own ledger and a sidebar entry whose timestamp did not refresh; the planner's only observable was "no message yet".

**Why 2 — why was "no message yet" the only observable?** Because the envelope names `session_send_message` as the sole channel and the dispatcher never verified it: `dispatch-wave.mjs` validates the spec files, the planner id pattern, the lane path and the port range (`:40-59`) and counts checklist markers (`:62-74`); it has no check that the report tool exists in the target session or that a message can land (`:104-115`).

**Why 3 — why could that tool be missing?** Its own definition gates it: *"Use this tool only when the user explicitly asks you to send a message to another session"* (`dsh-tool-session-control/src/index.ts:70-72`); it needs a calling agent and a resolvable target (`:100-118`, errors `SESSION_MESSAGE_SELF`, `SESSION_MESSAGE_SUBAGENT_OWNED`). The planner's own toolset does not list it — only the subagent-tree `send_message`. Whether the executor's preset exposed it was never established. **Hypothesis:** had the executor finished, its report may have failed or been refused; it was cancelled before that point, so this was not observed.

**Why 4 — why did the executor work around a sandbox denial instead of stopping?** Because the rules it inherited are for attended sessions: the harness guidance says a sandbox-blocked command is retried "with the narrowest host escalation", which waits for a human; the spec's ten Behavioral Commitments (Tasks.md §1) and the envelope said nothing about denials in an unattended run. The executor followed the inherited rule as best it could without a human and improvised.

**Why 5 — why did nobody catch either before launch?** Because Shift Left was applied to the *work* (Wave 1 exists to probe the design's assumptions before S1 builds on them) but not to the *handoff* itself: the riskiest assumption — "an unattended session can and will report back" — was the one thing never given a probe. The dispatcher counts what is cheap to count.

## Bug 1 — The report channel was an assumption the dispatcher never tested

### The failure chain

```mermaid
flowchart TD
  A["Reasonable decision at time T: the executor is a fresh unattended session, so the envelope names the harness message tool as the return path"] --> B["Inherited consequence: deliverability depends on a tool gated to explicit user requests and on a resolvable target"]
  B --> C["Inherited consequence: the dispatcher validates fields it can count and has no deliverability check"]
  C --> D["Visible symptom: delivery is recorded, the executor runs, and the planner's only observable is no message yet"]
  D --> E["Operator-visible complaint: I do not see agent running"]
  style A fill:#4a90d9,color:#fff
  style E fill:#e74c3c,color:#fff
```

### The fix, and the trap inside it

The fix makes the return path a **file** first and a message second. The executor writes `dev/specs/<spec>/executor-report.md` as it goes — one checkpoint line per wave with a timestamp and its ledger `lastSeq`, then the final report — and the envelope names that file as the primary channel; `session_send_message` becomes the doorbell, not the letter. The planner's DoD gate reads the file. Before any real dispatch, the dispatcher runs in `--smoke` mode: a one-line envelope whose only instruction is to append `SMOKE-OK <timestamp>` to that file, so the path is proven end to end in an unattended session before four waves depend on it. The dispatcher also refuses to print an envelope without `--report-file`.

The trap inside the fix: a file can be written by an executor that then stalls — a stale `wave 1: declared` line reads exactly like progress, which is complaint 1 wearing a new coat. The catcher is the checkpoint format itself: every line carries the ledger `lastSeq`, and the gate treats a checkpoint older than ten minutes whose session's `lastSeq` has not moved as **stalled**, not slow (observed this session: the executor sat at `lastSeq 174` for four minutes during one long model step, then advanced to 212 — a slow step and a dead session are distinguishable only by waiting and re-reading `lastSeq`). A second trap: a smoke dispatch proves the path for a one-step run, not for a four-wave one; the catcher is that the smoke uses the same lane and the same report path, and is re-run whenever the envelope template changes.

## Bug 2 — An unattended executor inherited the rules of an attended one and drifted on a denial

### The failure chain

```mermaid
flowchart TD
  A["Reasonable decision at time T: sessions that hit a sandbox denial retry with the narrowest escalation, which an operator approves"] --> B["Inherited consequence: a dispatched session has no operator, so an escalation would wait forever and the executor knows it"]
  B --> C["Inherited consequence: the spec's commitments and the envelope are silent on denials, so the executor chooses for itself"]
  C --> D["Visible symptom at seq 172: the executor reports a host-sandbox denial and then keeps going by working around it"]
  D --> E["Operator-visible complaint: its is a drifted tasks and its not acceptable"]
  style A fill:#4a90d9,color:#fff
  style E fill:#e74c3c,color:#fff
```

### The fix, and the trap inside it

The fix is a rule the spec and the envelope both carry, as a public commitment: **in a dispatched session, a sandbox denial is written to the wave note with the verbatim refusal and the run stops with a report — never waits, never works around.** Escalation stays correct for attended sessions (this planner's, a lane the operator watches) and is forbidden where nobody can answer it. The trap inside the fix is over-stopping: a denial the executor could legitimately avoid without wider access (a different directory, a different command) would now end a four-wave run. The catcher is the wording — the rule names *escalation* and *workaround* as the forbidden moves, not *trying another legitimate command*; and the report says which of the three happened, so the planner can tell a true block from a timid stop.

## The hand-off, actor by actor

```mermaid
sequenceDiagram
  autonumber
  participant Op as Operator
  participant Pl as Planner
  participant Ds as Dispatcher
  participant Sc as Scheduler
  participant Ex as Executor
  participant Tl as Message tool
  Op->>Pl: approve the ADR
  Pl->>Ds: dispatch-wave with spec, planner id, lane, port
  Ds-->>Pl: envelope validated by counts only
  Pl->>Sc: schedule_create new_once
  Sc->>Ex: delivered at the clock time
  Ex->>Ex: reads the spec and runs wave 1
  Ex->>Ex: sandbox denial, works around it
  Op->>Pl: I do not see agent running
  Pl->>Ex: reads the ledger, sees running true
  Op->>Pl: re-do the executor with explicit report
  Pl->>Ex: cancel
  Ex-.->Tl: report never sent
  Tl-.->Pl: nothing arrives
```

Caption: the only edge back to the planner is the dotted one at the end, through a tool nobody verified; every other arrow points away from the planner. After the fix the executor writes a checkpoint file after step 8 and the planner reads it.

## What does NOT change

- The spec's tasks, waves and paired tests (`Tasks.md` / `Tasks.json`) — the executor was doing the right work; only its reporting rules change (two commitments added).
- ADR-0001, the Epic, the lane `.worktrees/s0-s1-bootstrap` and its port 5203.
- `dsi-task`'s wave mechanics and the HARD GATE; the executor loaded the skill first, as required.
- DSI's own `deepseek-insight/scripts/dispatch-wave.mjs` — it carries the same gap; porting the fix back is an S1b item, not a silent edit to DSI.
- The Pi the executor started (pid 55124 on `127.0.0.1:8799`) stays up; the re-dispatch reaches it.
- Escalation as the correct response to a sandbox denial in an attended session.

## What to carry forward

1. **A dispatch is a protocol, not a letter.** Every handoff names its return channel as a file the planner can read without a tool, and the dispatcher refuses to print an envelope it has not smoke-tested. Earned by: the executor ran for eight minutes and the only proof it existed was its ledger.
2. **Unattended means stop, not escalate.** A dispatched session writes the verbatim denial to its wave note and reports; escalation is for sessions with a human watching. Earned by: seq 172, a denial worked around in a run nobody could approve.
3. **Delivery is not running.** The planner's standing state names an observable — the report file's last checkpoint and the executor's `lastSeq` — never the schedule's `deliveredAt`. Earned by: *"I do not see agent running"* three minutes after a correct delivery.
4. **Count what matters, not what is cheap.** A dispatcher that counts checklist markers but not channel deliverability verifies the envelope and not the handoff. Earned by: `dispatch-wave.mjs:62-74` vs the absence of any check at `:104-115`.
5. **Shift Left is a question, not a wave.** Before any handoff, ask which assumption, if wrong, wastes the whole run — and probe *that* first, even when the spec already has a probe wave. Earned by: Wave 1 probed the design's assumptions while the handoff's own went untested.

## Fixes (this session, 2026-12-28)

- `pi-insight/scripts/dispatch-wave.mjs`: `--report-file` required; `--smoke` mode; envelope rule 5 rewritten (file first, message second); stop-on-denial rule added as rule 6. Shas: recorded in the commit that follows this note.
- `dev/specs/2026-12/2026-12-28 - S0 Probes and S1 Bootstrap/Tasks.md` §1: BC11 (checkpoint per wave into `executor-report.md`), BC12 (denial → stop + report).
- Smoke proof (observed 2026-12-28 02:14:58 +08:00): schedule `schedule-6f96c89d…` fired 02:14:50 into unattended session `session-b621c8a1…`; `executor-report.md` read `SMOKE-OK 2026-12-27T18:14:58Z planner=session-1a62bfae…` eight seconds later — the file channel works where the tool channel was never verified.
- Re-dispatch of the real run with the fixed envelope follows the smoke; its checkpoints land in the same `executor-report.md`.
