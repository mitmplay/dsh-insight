# Telegram `/skills` — the single door to the host's skill catalog

Date: 2026-12-03 · Scope: `packages/telegram-bot` only · Size: small change (ships with the command-menu design of the same date)

## Intent

On the desktop, the composer's `/` menu lists every host skill and picking one sends `/name args` as a prompt the host runs. From Telegram, skills are unreachable: the router rejects any slash it does not own with "unknown command". Goal: one Telegram command, `/skills`, that lists the skills and runs one — nothing else changes about how skills work (the host still interprets them).

## Goals / non-goals

- Goals: `/skills` lists skills with short descriptions; `/skills <name> [args]` runs one; desktop-grade honesty (unknown name → say so, list failure → say so).
- Non-goals: bare `/skill-name` passthrough (declined — single door); listing skills in the Telegram menu; host *commands* (`/compact` …) from Telegram; DSI server changes.
- Anti-goal: a second execution path for skills — the bot only forwards text.

## Approaches considered

| | What | Why not / trade-off |
|---|---|---|
| **A — bot reads the catalog (picked)** | `client.catalog(sessionId)` → existing `GET /api/dsh/session/<id>/catalog`; `/skills` case in the router; forward `/name args` as a prompt | Package-only; one extra round-trip per call |
| B — new session-less `/api/dsh/skills` route | DSI server route | `skills/list` is per-session; a `src/lib/server/**` edit (lane + terminal reset); buys nothing |
| C — register every skill as a Telegram command | `setMyCommands` from the catalog at boot | menu drifts between boots; 100-command cap; declined |

## Decisions

- **D1 — single door.** `/skills` → list. `/skills <name> [args]` → run. Any other `/x` keeps today's `unknown command` reply, whose hint now ends with `/skills`. Rejected: bare `/name` passthrough (desktop parity, but the operator chose one door).
- **D2 — the catalog is the wire's.** `client.catalog(sessionId)` returns `{ commands, skills }` from the existing route (unguarded — verified: only `file` and `turn` carry the bridge token). Failure → one line `skills unavailable (DSI <status> <code>)`, no retry, no cache. Rejected: caching (the host owns invalidation; a stale list posing as the catalog is the desktop's own documented failure).
- **D3 — run = forward verbatim.** Name match is case-insensitive exact against the catalog. Hit → `client.prompt(sessionId, { text: '/name ' + args })`, then the existing reply stream. Miss → `unknown skill — /skills to list`. The bot never executes a skill (ADR-0090 D1: an ordinary client).
- **D4 — lazy session.** No session yet → create one in the chat's cwd first (the prompt path's own rule), so `/skills` always answers. Rejected: "no session yet" (a dead end on a phone).
- **D5 — `/skills` is reserved.** It is a bot command; the bot's six other commands are unreachable by the skill path (there is no bare-name path), so no name clash exists.
- **D6 — menu row, not menu rows.** `/skills` is the 7th row of `COMMANDS` (command-menu design); individual skills never enter the Telegram menu.
- **D7 — list format.** One line per skill: `/name — description` (first line of the description, ≤120 chars; `whenToUse` not shown; host order kept). Empty catalog → `no skills available`. Rows with `modelInvocable: false` are listed and runnable — the catalog is already the operator-invocable one.

## What does NOT change

The other six commands, the allow-list gate, attachments, reply streaming, the status listener, the floor CLI, ADR-0090 D1–D8 and ADR-0091. No DSI `src/` file is touched.

## Left to the builder

- Exact reply wording for list / unknown skill / catalog failure.
- Whether the catalog type lives in `dsi-client.ts` (mirrored wire row, like `DsiAssistantEntry`) — yes, it should; no import from DSI's `$lib`.

## File map

- edit `packages/telegram-bot/src/dsi-client.ts` (catalog method + row type)
- edit `packages/telegram-bot/src/commands.ts` (7th row; created by the command-menu design)
- edit `packages/telegram-bot/src/index.ts` (`/skills` case, hint string)
- edit `packages/telegram-bot/tests/commands.test.ts` (list, run, unknown, failure, lazy session)
- edit `packages/telegram-bot/README.md` (Commands table row)
- amend ADR-0090 (dated decision; via `dsi-adr`) — after the live Bot Slot executor has reported

## Sequencing

The Bot Slot executor session is mid-flight on `main` with ADR-0090 marked byte-identical through its gate. Both designs land after its completion report, as one ADR-0090 amendment + one spec.
