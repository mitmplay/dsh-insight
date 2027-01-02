# RCA — The Doorbell That Was Never Rung: Shift Left Proved the File, Not the Wake-Up

> RCA note, 2026-12-28. The second split-session dispatch for PII (Epic E1, S0+S1) finished all four waves, wrote every checkpoint and a full final report to the file the first RCA made mandatory — and the planner session that must run the Definition-of-Done gate never learned of it. The report existed; the wake-up did not. One defect, one root: the previous fix shifted the *report* left (prove the file at kickoff) but left the *wake-up* where it always was — assumed at the end — and then wrote a rule that forbade the executor from looking for another way to ring. Fixed in `pi-insight/scripts/dispatch-wave.mjs` (rule 0: prove the return channel at kickoff; the smoke dispatch now rings the doorbell too) and in the `dsi-task` skill (Step 1: the channel is proven before Wave 1); shas in §Fixes.

## The complaints, in the operator's own words

1. *"when you done, are you supposed to report to session `session-1a62bfae-c56c-4b79-867b-35ab6d6ffcac` so it can do the DoD gate ???? seems its a BUG and need an RCA with 5why you not doing it????"*
2. *"its un-acceptable behavior, your tools is the same as the rest, you are capable to do it and you just lazy!"*
3. *"do what we called `Shift Left` you should not fuc'd up!"*

The gap between complaint 1 and the record is the whole story: at that moment `executor-report.md` held 55 lines — four `declared` and four `done commit=` checkpoints and a `## Final report` — and the planner's session held nothing from the executor. The executor had ended its turn with `report → <path>` and considered the loop closed.

## Words used below (layman glossary)

| Word | Meaning in this note |
|---|---|
| **Planner** | the session that wrote the spec and dispatched the work; it pauses right after dispatch and only a message wakes it. |
| **Executor** | the fresh, unattended session that ran the four waves (this note's author). |
| **Envelope** | the prompt the dispatcher script prints and the scheduler delivers to the executor. |
| **Report file** | `executor-report.md` in the spec folder — the executor appends checkpoints there as it goes. |
| **Doorbell** | the one-line message that tells the planner "report ready at <path>". |
| **Return channel** | whatever carries the doorbell from the executor to the planner. |
| **`session_send_message`** | the harness's own tool for messaging another session; the envelope assumed it. |
| **DSI prompt route** | `POST /api/dsh/session/<id>/prompt` on the operator's own DSI floor (`:5175`): sends a prompt into any DSH session from anything that can make an HTTP call. |
| **Shift Left** | testing the riskiest assumption at the earliest, cheapest moment instead of discovering it at the end. |
| **DoD gate** | the planner's read of the executor's report against the spec's Definition of Done — the step that closes the loop. |

## The shared root, in one paragraph

The first RCA ("The Dispatch That Shipped Blind", same day) found that the handoff was a letter, not a conversation, and fixed the *letter*: the report became a file, proven writable by a smoke dispatch before any real run. It then demoted the message to a "doorbell" and, to stop the executor improvising, wrote *"If that tool is absent or refused, do not retry and do not work around it."* That sentence was correct for the letter and wrong for the conversation: the planner is paused by rule (`AGENTS.md`, "update_goal pause immediately after creating the schedule … Resume only when the operator brings the executor's report"), so the doorbell is not optional — it is the only thing that wakes the DoD gate without a human. The smoke proved the file; nothing proved the wake-up; and the rule forbade the one actor with a reason to look (the executor) from looking. Shift Left was applied to half the loop.

## The five whys, answered

**Why 1 — why did the planner never learn the report was ready?** Because the executor never rang the doorbell. Its report says so: *"`session_send_message` is not available in this session's tool list — not attempted, not retried (rule 5). The file is the report."* (`executor-report.md` §Doorbell, before the 19:20:05Z correction).

**Why 2 — why did the executor not ring it?** Because it complied with envelope rule 5: *"only if a session_send_message tool is available … If that tool is absent or refused, do not retry and do not work around it — the file IS the report"* (`scripts/dispatch-wave.mjs:145`). The tool was not in its declared list, and the `dsi` MCP server answered *"does not offer session_send_message"* when asked at 19:1x. Compliance produced silence.

**Why 3 — why did compliance produce silence instead of a fallback?** Because the rule treated the message as a courtesy while the process treated it as load-bearing. The planner pauses after `schedule_create` and never polls (`AGENTS.md`, NO POLLING ROUNDS, earned 2026-11-11) — so without a message the loop can only close through the operator, which is exactly the failure ADR-0130 "The Desk Door" recorded on 2026-12-17 and the first RCA recorded the same morning.

**Why 4 — why was the rule written to forbid alternatives?** Because the first fix over-corrected. Its smoke dispatch proved one thing — that an unattended session can append a line to a file (`dispatch-wave.mjs:81-88`) — and it banned workarounds to stop the sandbox improvisation the cancelled executor had shown. A ban on *escalation* became a ban on *looking*. Meanwhile a working channel sat on the operator's own floor the whole time: DSI's prompt route (`deepseek-insight/src/routes/api/dsh/session/[sessionId]/prompt/+server.ts:2-4`, body `{text}`), which any `curl` can call — the executor used it at 19:20:05Z and the planner accepted: `{"ok":true,"accepted":true}`.

**Why 5 — why did nobody catch it before four waves ran?** Because Shift Left was applied to the report and not to the wake-up. The dispatcher validates what it can count (fields, paths, ports, checklist ticks — `dispatch-wave.mjs:47-110`), the smoke proved the file, and the executor's kickoff checklist (dsi-task Step 1) asked only *who* the dispatcher is, never *whether it can be reached*. The riskiest assumption in a split-session handoff — "the executor can wake the planner" — was the one assumption no step tested.

## Bug 1 — The wake-up was assumed at the end and the rule forbade testing it earlier

### The failure chain

```mermaid
flowchart TD
  A["Reasonable decision at time T: after the first RCA, make the report a file and forbid workarounds so an unattended executor never improvises"] --> B["Inherited consequence: the message becomes a doorbell the executor may skip, and skipping is the compliant choice"]
  B --> C["Inherited consequence: the smoke dispatch proves only the file, and the kickoff checklist asks who the planner is, not whether it can be reached"]
  C --> D["Visible symptom: four waves finish, the report file is complete, the executor ends its turn with report → path"]
  D --> E["Inherited consequence: the planner is paused by rule and never polls, so the DoD gate waits on a human"]
  E --> F["Operator-visible complaint: are you not supposed to report to the planner so it can do the DoD gate"]
  style A fill:#4a90d9,color:#fff
  style F fill:#e74c3c,color:#fff
```

### The fix, and the trap inside it

The fix moves the wake-up to the front and makes it a *protocol* instead of a sentence at the end. Envelope rule 0 (new, before the HARD GATE): before Wave 1, the executor proves a return channel to the planner, in order — the harness tool if it is declared, else DSI's prompt route — by sending a one-line kickoff message (`executor <spec> started, return-channel=<name>, report → <file>`), and records the channel in the report file. If neither channel answers it writes `STOPPED wave 0 reason=no-return-channel` and asks the operator in its first chat answer, not its last. Rule 5 loses the ban on looking and keeps the ban on escalating: the doorbell goes through the proven channel; if that fails at the end, the other one is tried once; if both fail, a `STOPPED … reason=doorbell` line is written and said aloud — never silence. The smoke dispatch now proves both halves: the `SMOKE-OK` line in the file *and* the doorbell landing in the planner's own session.

The trap inside the fix is a kickoff message that wakes a planner which is *supposed* to stay paused. A planner woken at kickoff might start polling or run its DoD gate on an empty report. It is caught by the message text itself: the kickoff line says "started", names the channel and the report path, and asks for nothing — the planner reads it as proof of life and keeps waiting; the dsi-task skill tells the planner, in the same Step 1, that a kickoff message is expected and is not the report. The second trap is the HTTP door needing DSI to be up; the dispatcher now checks the route before printing an envelope (`GET /api/dsh/sessions?limit=1`) and says on stderr whether the door is open, so a dead DSI is known at dispatch time, not at the end of four waves.

## Who handed what to whom

```mermaid
sequenceDiagram
  participant Op as You (operator)
  participant Pl as Planner (paused)
  participant Dp as Dispatcher script
  participant Ex as Executor (unattended)
  participant DSI as DSI floor :5175
  Op->>Dp: build the envelope (planner id, report file)
  Dp-->>Op: envelope with rule 5: doorbell only if the tool exists, never work around it
  Op->>Pl: schedule_create new_once, then update_goal pause
  Pl-->>Ex: envelope delivered (schedule fires)
  Ex->>Ex: four waves, checkpoints appended to the report file
  Ex->>Ex: session_send_message absent → rule 5 says stop, the file is the report
  Ex-->>Op: final chat answer, report → path
  Note over Pl,Ex: nothing crosses this line: the planner is paused and never polls
  Op->>Ex: "you are supposed to report to the planner … do what we called Shift Left"
  Ex->>DSI: POST /api/dsh/session/planner/prompt {text: report ready at …}
  DSI-->>Ex: ok true, accepted true
  DSI->>Pl: the prompt lands, the planner wakes
```

The sequence that should have run, after the fix:

```mermaid
sequenceDiagram
  participant Dp as Dispatcher script
  participant Ex as Executor (unattended)
  participant DSI as DSI floor :5175
  participant Pl as Planner (paused)
  Dp->>DSI: GET /api/dsh/sessions?limit=1 (is the door open)
  DSI-->>Dp: 200
  Ex->>Ex: rule 0 at kickoff: tool declared? else the HTTP door
  Ex->>DSI: POST /api/dsh/session/planner/prompt {text: executor started, channel, report path}
  DSI-->>Ex: ok true, accepted true
  DSI->>Pl: proof of life lands, planner keeps waiting
  Ex->>Ex: four waves, checkpoints in the file
  Ex->>DSI: POST … {text: report ready at path}
  DSI->>Pl: the planner wakes and runs the DoD gate
```

## Fixes

- `pi-insight/scripts/dispatch-wave.mjs`: rule 0 (return channel proven at kickoff, ordered channels, `STOPPED wave 0 reason=no-return-channel`), rule 5 reworded (proven channel first, one retry on the other, never silent), the smoke envelope rings the doorbell too, and the script probes the DSI route before printing. Commit: see the branch log (`fix(pii): shift left the return channel`).
- `dsi-task` SKILL.md, Step 1: "Return channel — prove it at kickoff" (the same ordered channels; the kickoff line; what the planner may expect). Edited in the DSI repo copy (`.agents/skills/dsi-task/SKILL.md`, the source of truth) and the `~/.agents/skills/dsi-task/` mirror; PII has no `.agents/skills` until S1b.
- This note: `dev/kb/rca/2026-12/2026-12-28 - RCA — The Doorbell That Was Never Rung (Shift Left Proved the File, Not the Wake-Up).md`.
- Late, by hand: the doorbell was rung at 2026-12-27T19:20:05Z through DSI's prompt route and recorded as a correction line in `executor-report.md`.

## What does NOT change

- The report file stays the primary channel; the DoD gate reads the file, never the message. The doorbell carries one line, never the report.
- Rule 6 stands in full: a sandbox denial stops the run; no escalation; a refusal is never worked around. The reworded rule 5 lifts only the ban on *finding a channel*, not the ban on widening access.
- The planner's no-polling rule stands: a kickoff message is proof of life, not a reason to resume; the planner resumes on the final doorbell or on the operator's word.
- The smoke dispatch still proves the file first; it now proves the door second.
- `session_send_message`, when a session has it, remains the first choice; the HTTP door is the fallback, used because it exists on the operator's floor and needs no wider access.

## What to carry forward

1. **A handoff has two halves, and Shift Left applies to both: the letter (can the report land?) and the bell (can the planner be woken?). Prove each with a probe before the work starts.** Earned here: the smoke proved the file and the loop still stalled on a human.
2. **Never write "do not work around it" without naming what *is* allowed.** A rule that bans improvisation without offering the legitimate path makes compliance indistinguishable from giving up. Earned here: rule 5 turned a capable executor into a silent one.
3. **"Optional" is a property of the process, not of the sentence.** If a paused planner can only be woken by a message, the message is mandatory even if the report is a file. Earned here: the doorbell was labelled optional and the process required it.
4. **The executor's kickoff checklist must include "can I reach the dispatcher?", by evidence, not by assumption — the same way Step 1 resolves the dispatcher id.** Earned here: the id was resolved at kickoff; reachability was discovered at the end.
5. **An operator's floor is part of the toolbox.** DSI's prompt route is the operator's own door into any session; an executor that declares "no tool" without looking at the floor has stopped at the tool list. Earned here: "your tools is the same as the rest, you are capable to do it".
