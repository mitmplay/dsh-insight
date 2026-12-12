---
name: dsi-telegram
description: The floor's Telegram bot as a declared citizen (ADR-0091 The Bot Slot). Run /dsi-telegram bare — or ask "is my Telegram bot up, which DSI is it on" — for the status table of every floor's bot; /dsi-telegram --on --bot <name> starts ONE declared bot detached with the upstream derived from the DSI_UI stamp (--bot is REQUIRED — no bot is bare-named, ADR-0100 as amended); /dsi-telegram --off --bot <name> stops only that bot by its verified pid. Behind it is ONE command; the agent never types a port, never scans processes, never pkill.
---

# dsi-telegram — status · on · off

Companions: ADR-0091 (`dev/architectural-decission/2026-12/`) for WHY the bot has a slot; ADR-0100 (and its 2026-12-06 D1/D2 amendment) for MANY bots on one floor and why every bot is named; ADR-0090 for the bot itself; ADR-0093 for the bot as its own npm package (two spellings, one command); KB `dev/kb/telegram/telegram-bridge.md` for day to day. This skill is the DO-path: one command, read its output verbatim.

## The one recipe

```bash
dsi-telegram <status|on|off> --bot <name> [--slot k]     # --bot is optional for status only
```

Installed (npm): `dsi-telegram …` from anywhere. Inside the DSI repo checkout: `pnpm --dir packages/telegram-bot floor …` from the repo root. Both spellings run the same `floor-cli.ts` (ADR-0093 D3). If neither is on this machine, the operator installs the package: `npm i -g @deepseek-insight/telegram-bot`. Bare = `status`. The table below writes `floor …` — read it as whichever spelling this machine has; never detect the layout in a command line, just run the one that is installed and read its output.

| The operator says | You run |
|---|---|
| "is my bot up?" / "which DSI is the bot on?" / bare `/dsi-telegram` | `floor` |
| "start the bot" / `/dsi-telegram --on` | `floor on --bot <name>` — **ask which bot if not named**; never run a bare `on` (it exits 1 and spawns nothing) |
| "stop the bot" / `/dsi-telegram --off` | `floor off --bot <name>` — same rule |
| "…on floor 3" | add `--slot 3` |
| "start the ops bot" / `/dsi-telegram --on --bot ops` | `floor on --bot ops` |
| "stop the ops bot" / `/dsi-telegram --off --bot ops` | `floor off --bot ops` — never another bot's |
| "which bots are up?" / "which bots are there?" | `floor` — one row per declared bot; the declared names are also what a bare `on` prints |
| "have one bot hand a task to another" / "watch a hand-off in the group" / "why did nothing appear when I asked X to ask Y?" | nothing to run from here — it is a Telegram message: `@whezagl_bot ask relaywizard <the task>` → four messages in order (ADR-0101). The `dispatch` tool is mounted only in the `telegram-ops` preset; if a NEW ops session lacks it, the preset row was edited after boot — re-mount with `plugin_manager set_bundle` off/on `@local/dsh-telegram-presets`. Mechanics: `dev/kb/2026-12-06 - KB — Bot-to-Bot Dispatch — …md` |

## How it works (so you never improvise)

- Floor *k* owns the Telegram port **band** `4k90` + `4k92…4k97` (the slot table: host 3k80 · Telegram 4k90 · UI 5k74 build / 5x75 dev). The first declared bot (`bots[0]`) is `4k90`, the second (`bots[1]`) is `4k92`, and so on up to seven (`4k91` is WhatsApp's). The formula lives in `packages/chat-bridge/src/slot.ts` and nowhere else (ADR-0100 D2).
- Every session a floor spawns carries the stamp `DSI_UI=http://127.0.0.1:5x75` (or 5x74). `floor on --bot <name>` reads it, derives the slot, and spawns THAT bot **detached** (ppid 1) with `DSI_URL=<the stamp>` and `--bot <name>` on its command line; it answers on ITS port of the band and logs to `~/.dsi/logs/telegram-bot-<k>-<name>.log`. The bot outlives your session — do NOT start it as a background job of your own turn (that is the bug this retired).
- The bot answers `GET http://127.0.0.1:4k90/` with `{ok, slot, pid, upstream, startedAt, allowCount, bot}`. `status` asks every slot 1–9, every declared bot; `off` asks the bot's slot, takes the pid it names, verifies `ps -o command= -p <pid>` is the bot **and carries `--bot <name>`**, then SIGTERMs it (SIGKILL only after 3 s, and it says so).
- `--slot k` overrides WHICH slot is used; `DSI_UI` is always the upstream. Slot 0 does not exist.
- Every bot streams EVERY turn on its mapped sessions, whoever started it (ADR-0101 D7) — the boot line `turn watcher on: N mapped session(s)` says so; a turn the harness starts on a bot's session (a `dispatch` steer, a report-back) is posted to its chat by that bot's own bridge. If the line is missing after a restart, the bot is on an old `dist` — rebuild (`pnpm --dir packages/telegram-bot run build`) and `--off`/`--on`.
- Which bots exist is **declared**, never guessed: `telegram.bots[]` in `~/.dsi/settings.yaml` — mandatory (ADR-0100 D1 as amended 2026-12-06: there is no flat block; a flat `telegram:` section dies loud naming the YAML to add). A bot's name is its Telegram username, lowercased and hyphenated (`Relaywizard_bot` → `relaywizard-bot`). **No bot is bare-named**: `on`/`off` without `--bot` exit 1 naming the declared bots and spawn nothing; every chat map is `~/.dsi/telegram-chats.<name>.json`. A bot may be *called* `default` — it is then an ordinary named bot.
- `dsi dsh … --tg` is the **boot-time** spelling of `floor on --bot <name>` (ADR-0102): a bare `--tg` starts every declared bot in order, `--tg=<name>` starts one, settings the parser rejects → one warning quoting the parser, nothing started. It is typed once at boot; this skill stays the day-to-day door. The door imports the same parser the bot uses, so it never knows a settings key the bot does not.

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

With more than one declared bot the table gains a `bot` column and one row per bot per floor (`1  relaywizard-bot  up …` / `1  ops  down …`).

`running` is `up`, `down`, or `foreign` (the port is held by something that is not the bot — a note line says what; `--off` will refuse). `this floor: unstamped` means this session has no `DSI_UI` — the table is still the answer; pass `--slot k` to act.

### `floor on --bot <name>`

- `running (slot 1, bot <name>, pid <pid>, upstream http://127.0.0.1:5x75, log ~/.dsi/logs/telegram-bot-1-<name>.log)` — started; repeat the bot, the pid and the upstream.
- `already running (slot k, bot <name>, pid N, upstream U)` — nothing was started; just report it.
- `--bot <name> is required — which bot? declared: a, b` — **no `--bot` was given; exit 1, NOTHING was spawned.** Read the declared names aloud and ask which one; never pick one yourself.
- `not starting: no bot named "ghost" — declared: relaywizard-bot, ops (ADR-0100 D1)` — the name is not in `telegram.bots[]`. Read the declared names aloud; do not start anything else in its place.
- `not starting: telegram-bot has no bots list — wrap the block in bots: …` — the settings file is a flat `telegram:` block (pre-amendment shape). Report the YAML the line prints and point at `packages/telegram-bot/README.md`; do not edit the operator's settings yourself.
- `not starting: another floor's bot <name> is already running — slot 2, pid N, upstream U. One Telegram token = one live bot (ADR-0091 D6); --off slot 2 --bot <name> first.` — **refuse.** Report the running floor and STOP. Never start a second bot: it kills the first (Telegram 409). Ask the operator before stopping the other floor's bot. (Another floor running a *different* declared bot is not a collision.)
- `not starting: DSI_UI is unset — …` — this session is unstamped. The bot's upstream must come from the stamp; ask the operator to run from a session the floor launched, or to name the floor explicitly (`--slot k` needs the stamp too). Never invent a port.
- `not starting: http://127.0.0.1:4k90/ is held by something that is not the bot (…)` / `… names pid N but that process is not the bot (…)` — the port is occupied by a foreign process. Report it; do not kill anything.
- `spawned pid N but http://127.0.0.1:4k90/ did not answer within 5 s — read <log>` — exit 1; read the log tail and report it. One cause to recognise: `[telegram-bot] not starting: --bot <name> is required …` in the log tail means a bot was started without `--bot` — the floor never does that; report it.

### `floor off --bot <name>`

- `stopped (slot k, bot <name>, pid N)` — and `SIGTERM was ignored for 3 s — sent SIGKILL to pid N` when it had to escalate (report both).
- `--bot <name> is required — which bot? declared: a, b` — no `--bot`; exit 1, nothing was signalled. Ask which bot.
- `no bot for this floor (slot k, bot <name> — http://127.0.0.1:4190/ closed)` — exit 0; nothing was running.
- `refusing: http://127.0.0.1:4k90/ names pid N but that process is not the bot <name> — <command> (ADR-0091 D5)` — **do not work around it.** The port names a process that is not this bot (another bot, or one started without `--bot`); tell the operator what it is and stop. Never `pkill`, never `kill -9` by hand, never kill a pid you did not read from the status port.
- `which floor? DSI_UI is unset — …` — unstamped session; ask which floor, then `--slot k`.

## Rules

1. Never type a port. The stamp and the slot own the arithmetic; you only read output aloud.
2. Never scan (`pgrep`/`lsof`/`ps | grep`) for the bot, never `pkill -f`. The status port is the only way to find it; the pid it names is the only pid `off` touches.
3. `--bot <name>` on every `on` and `off`. If the operator did not name a bot, run `floor` and ask — never a bare `on`/`off`, never choose for them.
4. One bot per Telegram token — **per bot**. If any floor already runs THE SAME bot, `on` for it on another floor refuses — that refusal is the feature (ADR-0091 D6), not a bug to route around. A different declared bot running elsewhere is not a collision.
5. The bot is a floor citizen, not your child: it is spawned detached on purpose. Do not "help" by restarting it inside your turn.
6. The settings (`~/.dsi/settings.yaml`) are machine-wide: top-level `dsitoken` directly above `telegram:` (the shared bridge secret, auto-generated on DSI boot and before `on` spawns; older configs upgrade automatically on restart — ADR-0116) and `telegram.bots[]` (`name`, `botToken`, `allowUserIds`, optional `agentPreset`). `agentPreset` absent → `bot-std`, sealed; the host default is never used by a bot (ADR-0108 D2; telegram-bot 0.6.0). `not starting: … missing telegram.botToken …` in the log means an entry is incomplete; `not starting: duplicate bot name …` / `no bot named …` means the list is wrong; `has no bots list — wrap the block in bots:` means a pre-amendment flat block — point at `packages/telegram-bot/README.md` (*Many bots*).
7. Verify on the surface: after `on`, read the bot's `GET http://127.0.0.1:4k9i/` yourself (node http — 4190 is on fetch's blocklist) and confirm the `upstream` is this floor's `DSI_UI` and the body's `bot` is the name you started; after `off`, confirm the port is closed. Report what you saw, not what you expect.

## Open question

Per-floor bot tokens (`telegram.<k>`) — deferred until the operator runs two bots on purpose (ADR-0091 D6).
