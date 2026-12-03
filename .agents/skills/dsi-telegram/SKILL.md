---
name: dsi-telegram
description: The floor's Telegram bot as a declared citizen (ADR-0091 The Bot Slot). Run /dsi-telegram bare — or ask "is my Telegram bot up, which DSI is it on" — for the status table of every floor's bot; /dsi-telegram --on starts THIS floor's bot detached with the upstream derived from the DSI_UI stamp; /dsi-telegram --off stops it by its verified pid. Behind it is ONE command; the agent never types a port, never scans processes, never pkill.
---

# dsi-telegram — status · on · off

Companions: ADR-0091 (`dev/architectural-decission/2026-12/`) for WHY the bot has a slot; ADR-0090 for the bot itself; ADR-0093 for the bot as its own npm package (two spellings, one command); KB `dev/kb/telegram-bridge.md` for day to day. This skill is the DO-path: one command, read its output verbatim.

## The one recipe

```bash
dsi-telegram <status|on|off> [--slot k]
```

Installed (npm): `dsi-telegram …` from anywhere. Inside the DSI repo checkout: `pnpm --dir packages/telegram-bot floor …` from the repo root. Both spellings run the same `floor-cli.ts` (ADR-0093 D3). If neither is on this machine, the operator installs the package: `npm i -g @deepseek-insight/telegram-bot`. Bare = `status`. The table below writes `floor …` — read it as whichever spelling this machine has; never detect the layout in a command line, just run the one that is installed and read its output.

| The operator says | You run |
|---|---|
| "is my bot up?" / "which DSI is the bot on?" / bare `/dsi-telegram` | `floor` |
| "start the bot" / `/dsi-telegram --on` | `floor on` |
| "stop the bot" / `/dsi-telegram --off` | `floor off` |
| "…on floor 3" | add `--slot 3` |

## How it works (so you never improvise)

- Floor *k* owns Telegram port **4k90** (the slot table: host 3k80 · Telegram 4k90 · UI 5k74 build / 5k75 dev). The formula lives in `packages/telegram-bot/src/slot.ts` and nowhere else.
- Every session a floor spawns carries the stamp `DSI_UI=http://127.0.0.1:5x75` (or 5x74). `floor on` reads it, derives the slot, and spawns the bot **detached** (ppid 1) with `DSI_URL=<the stamp>`; the log goes to `~/.dsi/logs/telegram-bot-<k>.log`. The bot outlives your session — do NOT start it as a background job of your own turn (that is the bug this retired).
- The bot answers `GET http://127.0.0.1:4k90/` with `{ok, slot, pid, upstream, startedAt, allowCount}`. `status` asks every slot 1–9; `off` asks the slot, takes the pid it names, verifies `ps -o command= -p <pid>` is the bot, then SIGTERMs it (SIGKILL only after 3 s, and it says so).
- `--slot k` overrides WHICH slot/port is used; `DSI_UI` is always the upstream. Slot 0 does not exist.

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

`running` is `up`, `down`, or `foreign` (the port is held by something that is not the bot — a note line says what; `--off` will refuse). `this floor: unstamped` means this session has no `DSI_UI` — the table is still the answer; pass `--slot k` to act.

### `floor on`

- `running (slot 1, pid <pid>, upstream http://127.0.0.1:5x75, log ~/.dsi/logs/telegram-bot-1.log)` — started; repeat the pid and upstream.
- `already running (slot k, pid N, upstream U)` — nothing was started; just report it.
- `not starting: another floor's bot is already running — slot 2, pid N, upstream U. One Telegram token = one live bot (ADR-0091 D6); --off slot 2 first.` — **refuse.** Report the running floor and STOP. Never start a second bot: it kills the first (Telegram 409). Ask the operator before stopping the other floor's bot.
- `not starting: DSI_UI is unset — …` — this session is unstamped. The bot's upstream must come from the stamp; ask the operator to run from a session the floor launched, or to name the floor explicitly (`--slot k` needs the stamp too). Never invent a port.
- `not starting: http://127.0.0.1:4k90/ is held by something that is not the bot (…)` / `… names pid N but that process is not the bot (…)` — the port is occupied by a foreign process. Report it; do not kill anything.
- `spawned pid N but http://127.0.0.1:4k90/ did not answer within 5 s — read <log>` — exit 1; read the log tail and report it.

### `floor off`

- `stopped (slot k, pid N)` — and `SIGTERM was ignored for 3 s — sent SIGKILL to pid N` when it had to escalate (report both).
- `no bot for this floor (slot k — http://127.0.0.1:4k90/ closed)` — exit 0; nothing was running.
- `refusing: http://127.0.0.1:4k90/ names pid N but that process is not the bot — <command> (ADR-0091 D5)` — **do not work around it.** The port names a process that is not the bot; tell the operator what it is and stop. Never `pkill`, never `kill -9` by hand, never kill a pid you did not read from the status port.
- `which floor? DSI_UI is unset — …` — unstamped session; ask which floor, then `--slot k`.

## Rules

1. Never type a port. The stamp and the slot own the arithmetic; you only read output aloud.
2. Never scan (`pgrep`/`lsof`/`ps | grep`) for the bot, never `pkill -f`. The status port is the only way to find it; the pid it names is the only pid `off` touches.
3. One bot per Telegram token. If any floor's bot is up, `on` for another floor refuses — that refusal is the feature (ADR-0091 D6 give-up), not a bug to route around.
4. The bot is a floor citizen, not your child: it is spawned detached on purpose. Do not "help" by restarting it inside your turn.
5. The settings (`~/.dsi/settings.yaml` `telegram:`) are machine-wide: `allowUserIds`, `botToken`, bridge `token`. A `not starting: … missing telegram.botToken …` line in the log means the section is incomplete — point at `packages/telegram-bot/README.md`.
6. Verify on the surface: after `on`, read `GET http://127.0.0.1:4k90/` yourself (curl) and confirm the `upstream` is this floor's `DSI_UI`; after `off`, confirm the port is closed. Report what you saw, not what you expect.

## Open question

Per-floor bot tokens (`telegram.<k>`) — deferred until the operator runs two bots on purpose (ADR-0091 D6).
