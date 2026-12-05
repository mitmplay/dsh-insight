---
name: dsi-telegram
description: The floor's Telegram bot as a declared citizen (ADR-0091 The Bot Slot). Run /dsi-telegram bare — or ask "is my Telegram bot up, which DSI is it on" — for the status table of every floor's bot; /dsi-telegram --on starts THIS floor's bot detached with the upstream derived from the DSI_UI stamp; /dsi-telegram --off stops it by its verified pid; /dsi-telegram --on --bot <name> starts ONE declared bot and /dsi-telegram --off --bot <name> stops only that bot (ADR-0100). Behind it is ONE command; the agent never types a port, never scans processes, never pkill.
---

# dsi-telegram — status · on · off

Companions: ADR-0091 (`dev/architectural-decission/2026-12/`) for WHY the bot has a slot; ADR-0100 for MANY bots on one floor; ADR-0090 for the bot itself; ADR-0093 for the bot as its own npm package (two spellings, one command); KB `dev/kb/telegram-bridge.md` for day to day. This skill is the DO-path: one command, read its output verbatim.

## The one recipe

```bash
dsi-telegram <status|on|off> [--slot k] [--bot name]
```

Installed (npm): `dsi-telegram …` from anywhere. Inside the DSI repo checkout: `pnpm --dir packages/telegram-bot floor …` from the repo root. Both spellings run the same `floor-cli.ts` (ADR-0093 D3). If neither is on this machine, the operator installs the package: `npm i -g @deepseek-insight/telegram-bot`. Bare = `status`. The table below writes `floor …` — read it as whichever spelling this machine has; never detect the layout in a command line, just run the one that is installed and read its output.

| The operator says | You run |
|---|---|
| "is my bot up?" / "which DSI is the bot on?" / bare `/dsi-telegram` | `floor` |
| "start the bot" / `/dsi-telegram --on` | `floor on` |
| "stop the bot" / `/dsi-telegram --off` | `floor off` |
| "…on floor 3" | add `--slot 3` |
| "start the ops bot" / `/dsi-telegram --on --bot ops` | `floor on --bot ops` |
| "stop the ops bot" / `/dsi-telegram --off --bot ops` | `floor off --bot ops` — never the default bot's |
| "which bots are up?" | `floor` — one row per declared bot |

## How it works (so you never improvise)

- Floor *k* owns the Telegram port **band** `4k90` + `4k92…4k97` (the slot table: host 3k80 · Telegram 4k90 · UI 5k74 build / 5k75 dev). The default bot — the one a flat `telegram:` block declares — is `4k90`, exactly as before. The second declared bot (`bots[1]`) is `4k92`, and so on up to seven (`4k91` is WhatsApp's). The formula lives in `packages/chat-bridge/src/slot.ts` and nowhere else (ADR-0100 D2).
- Every session a floor spawns carries the stamp `DSI_UI=http://127.0.0.1:5x75` (or 5x74). `floor on` reads it, derives the slot, and spawns the bot **detached** (ppid 1) with `DSI_URL=<the stamp>`; the log goes to `~/.dsi/logs/telegram-bot-<k>.log`. With `--bot <name>` the spawn carries `--bot <name>` on its command line, answers on ITS port of the band, and logs to `~/.dsi/logs/telegram-bot-<k>-<name>.log`. The bot outlives your session — do NOT start it as a background job of your own turn (that is the bug this retired).
- The bot answers `GET http://127.0.0.1:4k90/` with `{ok, slot, pid, upstream, startedAt, allowCount, bot}`. `status` asks every slot 1–9, every declared bot; `off` asks the slot, takes the pid it names, verifies `ps -o command= -p <pid>` is the bot, then SIGTERMs it (SIGKILL only after 3 s, and it says so).
- `--slot k` overrides WHICH slot is used; `DSI_UI` is always the upstream. Slot 0 does not exist.
- Which bots exist is **declared**, never guessed: `telegram.bots[]` in `~/.dsi/settings.yaml`. No `bots` key = one bot named `default` (the flat block) — the common case, and then `--bot` is never needed.

## What you report — verbatim

### `floor` (always exit 0 — a report, never a gate)

```
slot  running  pid   uptime  upstream
----  -------  ----  ------  ---------------------
1     up       <pid> 3m12s   http://127.0.0.1:5x75
2     down     —     —       —
…
this floor: slot 1 (DSI_UI http://127.0.0.1:5x75)
```

With more than one declared bot the table gains a `bot` column and one row per bot per floor (`1  default  up …` / `1  ops  down …`).

`running` is `up`, `down`, or `foreign` (the port is held by something that is not the bot — a note line says what; `--off` will refuse). `this floor: unstamped` means this session has no `DSI_UI` — the table is still the answer; pass `--slot k` to act.

### `floor on`

- `running (slot 1, pid <pid>, upstream http://127.0.0.1:5x75, log ~/.dsi/logs/telegram-bot-1.log)` — started; repeat the pid and upstream.
- `running (slot 1, bot ops, pid <pid>, upstream http://127.0.0.1:5x75, log ~/.dsi/logs/telegram-bot-1-ops.log)` — a named bot started; repeat the bot, the pid and the upstream.
- `already running (slot k, pid N, upstream U)` — nothing was started; just report it. (With a bot: `already running (slot 1, bot ops, pid N, upstream U)`.)
- `not starting: no bot named "ghost" — declared: default, ops (ADR-0100 D1)` — the name is not in `telegram.bots[]`. Read the declared names aloud; do not start anything else in its place.
- `not starting: another floor's bot is already running — slot 2, pid N, upstream U. One Telegram token = one live bot (ADR-0091 D6); --off slot 2 first.` — **refuse.** With a named bot the line reads `another floor's bot ops … --off slot 2 --bot ops first.` — same refusal, for that bot only (another floor running a *different* declared bot is not a collision). Report the running floor and STOP. Never start a second bot: it kills the first (Telegram 409). Ask the operator before stopping the other floor's bot.
- `not starting: DSI_UI is unset — …` — this session is unstamped. The bot's upstream must come from the stamp; ask the operator to run from a session the floor launched, or to name the floor explicitly (`--slot k` needs the stamp too). Never invent a port.
- `not starting: http://127.0.0.1:4k90/ is held by something that is not the bot (…)` / `… names pid N but that process is not the bot (…)` — the port is occupied by a foreign process. Report it; do not kill anything.
- `spawned pid N but http://127.0.0.1:4k90/ did not answer within 5 s — read <log>` — exit 1; read the log tail and report it.

### `floor off`

- `stopped (slot k, pid N)` — or `stopped (slot k, bot ops, pid N)` for a named bot — and `SIGTERM was ignored for 3 s — sent SIGKILL to pid N` when it had to escalate (report both).
- `no bot for this floor (slot k — http://127.0.0.1:4k90/ closed)` — exit 0; nothing was running. For `--bot ops` the line names that bot's own port (`…:4192/ closed`).
- `refusing: http://127.0.0.1:4k90/ names pid N but that process is not the bot — <command> (ADR-0091 D5)` — **do not work around it.** The port names a process that is not the bot; tell the operator what it is and stop. Never `pkill`, never `kill -9` by hand, never kill a pid you did not read from the status port.
- `which floor? DSI_UI is unset — …` — unstamped session; ask which floor, then `--slot k`.

## Rules

1. Never type a port. The stamp and the slot own the arithmetic; you only read output aloud.
2. Never scan (`pgrep`/`lsof`/`ps | grep`) for the bot, never `pkill -f`. The status port is the only way to find it; the pid it names is the only pid `off` touches.
3. One bot per Telegram token — **per bot**. If any floor already runs THE SAME bot, `on` for it on another floor refuses — that refusal is the feature (ADR-0091 D6), not a bug to route around. A different declared bot running elsewhere is not a collision.
4. The bot is a floor citizen, not your child: it is spawned detached on purpose. Do not "help" by restarting it inside your turn.
5. The settings (`~/.dsi/settings.yaml` `telegram:`) are machine-wide: `allowUserIds`, `botToken`, bridge `token` — or, for several bots, `bots[]` (`name`, `botToken`, `allowUserIds`, optional `agentPreset`). A `not starting: … missing telegram.botToken …` line in the log means the section is incomplete; `not starting: duplicate bot name …` / `no bot named …` means the list is wrong — point at `packages/telegram-bot/README.md` (*Many bots*).
6. Verify on the surface: after `on`, read `GET http://127.0.0.1:4k90/` yourself (curl) and confirm the `upstream` is this floor's `DSI_UI` (and, with `--bot <name>`, that the body's `bot` is that name, on that bot's port); after `off`, confirm the port is closed. Report what you saw, not what you expect.

## Open question

Per-floor bot tokens (`telegram.<k>`) — deferred until the operator runs two bots on purpose (ADR-0091 D6).
