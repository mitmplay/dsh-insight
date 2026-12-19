---
name: notebook
description: "The context notebook (ADR-0133) for a chat that runs long. Use when a prompt starts with the line 'notebook: this chat keeps GOAL.md and STATE.md in …', when asked to start or update a long-running task's goal, when prompted 'Notebook rotation: write STATE.md …', or when the user asks for a repeating task in plain words ('every hour, do X', 'stop the hourly run') — the cadence is armed with a tool call, never a written time. Keeps the goal in GOAL.md and 'where we are' in STATE.md so a fresh session re-reads them first; the bot rotates the session at its context threshold — this skill is how the two files are written."
---

# notebook — the goal lives in a file, not in the chat

Companion: ADR-0133 (dev/architectural-decission/2026-12/). The bridge measures the desk
(this session's context) and clears it when it is ~40% full; this skill is the notebook
the agent writes so clearing the desk loses nothing.

## In plain words

A long chat is a desk buried under paper: the bot sees the top and the front edge, the
middle is a blur, and the goal was said on day one — in the blur. So the goal and "where
we are" go into two files. When the desk is half full the bot writes the notebook, a fresh
session opens, and it reads the notebook back first. The goal is never in the middle.

## The seven rules (design note §3.5)

1. **Goal is a file.** `GOAL.md` is read at session start and before any decision about the goal. It is never changed without writing the change to the file first.
2. **Budget.** The bridge rotates the session at `notebook.rotateAtPercent` (default 40), never past 50. Rotation = write `STATE.md` → new session → read `GOAL.md` + `STATE.md`.
3. **Exploit the U-shape.** The goal and the current step sit at the top (the files, read first) and the bottom (the header line on every prompt) of what you read; retrieved detail sits in the middle only.
4. **Facts live outside the chat.** Numbers, names, decisions → `STATE.md`. Never trust them from conversation memory.
5. **Verify, don't recall.** Before acting on a fact, re-read it from the file with a tool call.
6. **Small outputs.** Read files with offset/limit, grep instead of cat, tail instead of full logs; from a web page return only the items you need.
7. **Specialists over generalists.** Hand a self-contained sub-task to a peer bot with a fresh context when one is declared.

## What to do when

**The prompt starts with `notebook: this chat keeps GOAL.md and STATE.md in <cwd>.`**
- In a FRESH session (no earlier turns): read `GOAL.md`, then `STATE.md`, in that cwd. If `GOAL.md` does not exist, ask the user for the goal in one question and write it from the template below before doing anything else. If `STATE.md` does not exist, write an empty one (Next step: start).
- Then answer the user's message. Re-read `GOAL.md` before any decision that changes scope, topic or cadence.
- Keep `STATE.md` current: after each completed step, append one line under `Log` and update `Next step`.
- The header's second line is your clock. `cadence: every 1h · next 15:51 · beats 3` — the bot starts a turn with
  `Beat (<date time> local): <task>` on that interval, nothing for you to remember. `cadence: none — you have no clock` —
  nothing will wake you: never promise a time.

**The prompt is `Notebook rotation: write STATE.md in the workspace now — …`**
- Write `STATE.md` (full template below) from what the files and this session's work establish — never from memory of earlier sessions.
- Reply with exactly `ROTATED`. Nothing else: the bridge reads that word and opens the fresh session.

**The user asks to start or change a long-running task.**
- Write or edit `GOAL.md` first, then say so. Ask the user to run `/notebook on` if the header is not on their prompts yet.

**The user asks for a repeating task in plain words — "every hour, do X", "every 5 minutes check Y", "stop the hourly run".**
- A repeating task is ARMED, never announced. You have no clock of your own, so you never write a time; the bot's cadence is the only clock.
  Call `mcp__dsi__load_tools({tools:["telegram"]})` once (the first call in a session needs it), then the cadence verb:
  `mcp__dsi__telegram({verb:"cadence", bot, chat, every, task})` on Telegram, `mcp__dsi__whatsapp({verb:"cadence", …})` on a WhatsApp chat.
  `every` is `<Nm|Nh>` (`5m` is the shortest) or `off`; `task` is the task in the user's words; "stop the hourly run" is `every: "off"`.
- `bot` and `chat` are THIS chat's: the declared bot name and the chat id `/id` answers here. Take them from `STATE.md` `Facts`.
  If they are not there, ask the user once and record them under `Facts` — never invent an id.
- The reply carries the line the tool prints: `every 1h — next 15:51 · task: <task>` → answer
  `cadence armed — every 1h, first run 15:51`; `notebook every off` → the cadence is gone, say so.
  On `error unknown-chat` the id was wrong: do not retry with a guessed one — reply with the exact command the user can run,
  `/notebook every 1h <task>` (the clock is theirs to arm until then).
- When the beat arrives (`Beat (<date time> local): <task>`), do the task and answer briefly. The next beat is already
  scheduled — do not restate a time unless the header's cadence line changed.
- A time read in `STATE.md` is history, never a schedule.
- To check the clock or the context load — never estimate either — call the same tool with the read verb:
  `mcp__dsi__telegram({verb:"ctx", bot, chat})` (WhatsApp: `mcp__dsi__whatsapp`). It prints the `/ctx` line,
  `context: 251k of 1000k (25.1%) — notebook on — every 1h · next 15:51 · beats 3`; relay it verbatim.

## Templates

`GOAL.md`
```markdown
# GOAL

Objective: <one sentence — the outcome, not the activity>
Constraints: <rules that must hold: sources, cadence, budget, tone>
Done when: <checkable criteria>
Out of scope: <what this task does not do>
Started: <YYYY-MM-DD>   Owner: <who>
```

`STATE.md`
```markdown
# STATE — where we are
Updated: <ISO timestamp>   Session: <the id if known>

Next step: <the ONE next action> — a clock time only when the header shows a cadence; otherwise write when you say "Notebook run"

Decisions:
- <date> — <decision> — because <reason>

Facts (verified from files/tools, with sources):
- <fact> — <source link or file:line>

Log (newest last):
- <timestamp> — <what was done, one line>
```

## Never

- Never write the goal only in chat. Never change the goal silently.
- Never state a number, name or decision from memory in a long-running task — re-read it.
- Never write a time nobody owns: no "I'll check at 15:00", no "scheduled", no "due tomorrow" — a time in your answer only
  when the header's cadence line shows one. A repeating task goes through the cadence verb; never write a time instead.
- Never paste a whole page or log into the chat; link it and quote the line.
