# RCA — The Smoke That Was Given the Real Orders (Two Executors on One Tree, and a Screenshot Deleted on an Assumption)

> RCA note, 2026-12-31. The planner (session `a6d062ac`) ran `dispatch-wave.mjs --smoke` to prove the return channel before a real dispatch, then pasted the **real executor prompt** under the smoke's title — so the smoke session became a second, fully-capable executor and started wave 1 while the scheduled executor was still firing. Two defects, one root: the planner acted on what a block of output *looked like* instead of reading what it said. The scheduled executor caught the collision by a ledger check before any edit and stood down (`8f528e5e`, report line 23:57:59Z); the smoke finished wave 1 correctly (`ad211010`, commit `1434178`). The same root produced a second loss after the push: the planner deleted the executor's in-flight screenshot believing it a misnamed duplicate — `file` had just said `image/webp`. Fix commit for the dispatch: `0dc4da5` (both envelopes name their `prompt:`). The deletion is unrecoverable; the executor was told to re-save (report line 00:05:04Z).

## The complaints, in the operator's own words

1. > report ready at /tmp/pii-access-mark-wave1-report.md — STOPPED wave 1 reason=concurrent-executor: session-ad211010 ('Smoke report path', created 23:53:39Z) received the same dispatch prompt and is executing wave 1 right now
2. > I still not see the icon lock ? are you fuc'd up
3. > commit all & push

Complaint 1 is the stood-down executor's stop line, relayed by the operator; complaints 2 and 3 are the operator's. The second one is answered by the feature's own record (RCA-2, ADR-0015); this note answers the dispatch and the deletion.

## Words used below (layman glossary)

| Word | Meaning in this note |
|---|---|
| **Planner** | This session (`a6d062ac`): writes the ADR and spec, dispatches an executor, reads its report. Never edits product code during a dispatch. |
| **Executor** | A fresh session spawned by `schedule_create new_once` that loads `dsi-task` and runs the spec's waves. Exactly one may write at a time. |
| **Smoke** | A throwaway dispatch meant to prove ONE thing: that an unattended session can write the report file and ring the planner's doorbell. It must never run a wave. |
| **Envelope** | The block `dispatch-wave.mjs` prints: the executor's prompt body, then the `schedule_create arguments:` to paste. |
| **Ledger** | A session's own event log. The stood-down executor read both sessions' ledgers to prove who had written what. |
| **The doorbell** | DSI's prompt route (`POST /api/dsh/session/<planner>/prompt`) — the only thing that wakes a paused planner. |

## The shared root, in one paragraph

Both losses come from one habit: **reading a block of output by its shape instead of its words.** The smoke envelope *looked* like the real envelope (same title line, same `schedule_create arguments:` footer, same DTSTART format), so the planner reached for the prompt it already had in hand — the real one — instead of the body the smoke block had just printed above its footer. Six minutes later, `file` printed `image/webp` and the planner read it as "PNG under the wrong name" because that is what it expected from the morning's earlier rename. In both cases the true sentence was on screen and was overridden by a prior.

## Bug 1 — The smoke envelope had no `prompt:` line, and the planner filled the gap with the wrong body

### The failure chain

```mermaid
flowchart TD
  A["dispatch-wave.mjs --smoke prints its instructions to stdout (lines 107-111) — correct"] --> B["Its schedule_create arguments name title + rrule only — no prompt: line (lines 113-114)"]
  B --> C["The real envelope, by contrast, has rules 0-6 directly above ITS arguments line — the body IS the prompt"]
  C --> D["The planner, holding the real prompt from the earlier --smoke run, pastes it under the smoke title"]
  D --> E["schedule_create 23:53:39Z → session ad211010 loads dsi-task and declares wave 1 — a smoke running real waves"]
  E --> F["schedule_create 23:55:13Z → session 8f528e5e fires as the real executor and finds zz-probe-children.ts already written"]
  F --> G["8f528e5e reads both ledgers, makes no edit, appends STOPPED reason=concurrent-executor, rings the doorbell"]
```

### What the code says, and what the fix changed

`scripts/dispatch-wave.mjs` lines 105–119 (as of `276e17e`): in smoke mode the script writes the smoke body, then a `schedule_create arguments:` footer carrying `target`, `title` and `rrule` — and nothing that says which text is the prompt. The real envelope (lines 160–178) has no `prompt:` line either, but there the body sits directly above the footer and reads as one block, so pasting "the block" is correct. The smoke block reads the same way *and its body says "do ONLY this"* — which should have stopped the planner. It did not, because the planner did not re-read the body; it reused the one in its clipboard.

Fix (`0dc4da5`): both footers now carry an explicit `prompt:` line — smoke: `the "Smoke dispatch" body above, VERBATIM — never the real executor prompt (2026-12-31: …)`, real: `the rules 0–6 body above, VERBATIM`. The line names the body, names the failure, and sits where the planner's eye lands when it copies the arguments.

### The trap inside the fix

The fix tells a planner which text to paste; it cannot make a planner read. A future `--smoke` run can still be mis-pasted by a session that ignores the `prompt:` line. The catcher that actually worked this time was **downstream and independent**: the scheduled executor's rule-0/ledger check (`8f528e5e`, report 23:57:59Z: "my ledger holds my chat line … ad211010's holds 0 and holds the real write tool-call"). That check is the real safety net and must stay in `dsi-task` rule 0 — the envelope line is a tripwire, not the net.

## Bug 2 — A screenshot deleted on an assumption, six minutes after a push

### The failure chain

```mermaid
flowchart TD
  A["Earlier the same morning: a browser screenshot landed as PNG bytes under a .webp name, and the planner renamed it to .png — correct"] --> B["After the push, git status shows a NEW .webp at the task-2.3 path and an executor probe script"]
  B --> C["The planner runs file -b --mime-type on the .webp: it answers image/webp"]
  C --> D["The planner reads image/webp as the earlier case (PNG under a webp name) because that is what it expects"]
  D --> E["rm -f the .webp — the executor ad211010's own task-2.3 screenshot, written minutes earlier"]
  E --> F["A NOTE is appended to the report file telling the executor to re-save — the committed .png of the same rail covers RCA-2's asset"]
```

### Why the first case was not this case

The morning's rename was justified by `file` saying **`image/png`** for a `.webp` name. This time `file` said **`image/webp`** for a `.webp` name — a correct file, not a misnamed one. The planner printed the true answer and then overrode it with the earlier pattern. The correct action was none: an untracked file inside another writer's active task path is that writer's, full stop. AGENTS.md's own lane-close rule says the same thing for worktrees ("untracked files die with `--force`"); this was the same loss in miniature.

```mermaid
sequenceDiagram
    participant Plan as Planner (a6d062ac)
    participant Sc as Smoke-become-executor (ad211010)
    participant Real as Scheduled executor (8f528e5e)
    participant Tree as Working tree
    Plan->>Sc: schedule_create with the REAL prompt (error)
    Sc->>Tree: writes zz-probe-children.ts + temp route
    Plan->>Real: schedule_create with the real prompt (correct)
    Real->>Real: rule 0 + ledger check - a writer is already here
    Real-->>Plan: STOPPED concurrent-executor (doorbell)
    Plan->>Real: closed, Option A
    Sc->>Tree: wave 1 done, commit 1434178
    Plan->>Tree: commits + push 6417c31
    Sc->>Tree: saves task-2.3 screenshot (.webp)
    Plan->>Tree: rm the .webp (error - assumed duplicate)
    Plan->>Sc: NOTE in report file - re-save
```

## What does NOT change

- `dsi-task` rule 0 (prove the return channel at kickoff) and the ledger collision check — they are what caught this.
- The smoke's purpose and shape: one line to the file, one doorbell, stop. Unchanged; only the envelope's `prompt:` line was added.
- The executor's wave 1 (`1434178`) — correct, complete, and the sole product-code write of the run.
- The committed `.png` of the rail with the two Private locks (RCA-2's asset).
- `dispatch-wave.mjs`'s five-item envelope checklist and DTSTART-from-the-clock rule.

## What to carry forward

1. **An envelope is read by its `prompt:` line, never by its shape.** Two blocks with the same footer carry different bodies; the body named by `prompt:` is the one that ships. Earned here: the smoke's body said "do ONLY this" and was replaced by the one in the clipboard.
2. **A smoke that declares a wave is a dispatch error, and the catcher is the next executor's ledger check — keep it in rule 0.** Earned here: `8f528e5e` found the collision at zero cost because it looked before it wrote.
3. **`file` is read for what it says, not for what the earlier case said.** `image/png` under `.webp` is a rename; `image/webp` under `.webp` is a correct file. Earned here: both answers were printed this morning and only the first was acted on.
4. **An untracked file under another writer's active task path is theirs. Touch nothing; leave a note in the channel they read.** Earned here: the executor's task-2.3 screenshot was deleted four minutes after `git status` showed it appear.
5. **When the operator says "commit all", another session's work goes in its own commit, attributed.** It did (`6417c31`); the rule is written so it stays that way.

## Sources inspected this session

- `scripts/dispatch-wave.mjs` at `276e17e` lines 105–119 (smoke block, no `prompt:`), 160–178 (real envelope); at `0dc4da5` lines 114, 178 (`prompt:` added) — `git show HEAD:scripts/dispatch-wave.mjs | grep prompt:`
- `/tmp/pii-access-mark-wave1-report.md`: 23:53:55Z return-channel=b (smoke session's own line); 23:54:39Z wave 1 declared; 23:55:30Z return-channel=b (real); 23:57:59Z STOPPED concurrent-executor + Stop evidence section; 00:01:29Z wave 1 done commit=1434178; 00:02:00Z wave 2 declared; 00:05:04Z planner NOTE
- `schedule_view schedule-19872d0c` (smoke): delivered 23:53:39.061Z → session-ad211010; `schedule-5e231c4b` (real): delivered 23:55:13.063Z → session-8f528e5e
- Close message to 8f528e5e: `{"ok":true,"accepted":true}`
- `git diff -- bridge/pii-bridge/server.ts` at 23:58Z: 2 `// TEMPORARY` lines (import + route); after wave 1: 0 hits, probe file gone
- `git log`: 1434178 (executor W1), 0baed5c, 0dc4da5, 6417c31 (planner); push `c698bd4..6417c31 main -> main`
- `file -b --mime-type dev/kb/rca/assets/2026-12-31-pii-rail-with-access-mark.webp` → `image/webp` (printed, then overridden); the `.png` → `image/png` (committed, intact)
- `browse` tab 967325048 on 5185: F1 rail ready; rows 01a2c7c6 and 01a2c658 `data-coding-access="private"`, `aria-label="Private"`, 1 svg each; total marks 2 — the committed `.png` is this capture
