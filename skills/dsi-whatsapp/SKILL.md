---
name: dsi-whatsapp
description: "The floor's WhatsApp bot as a declared citizen (ADR-0098 D8 — the second side door, on Baileys). Run /dsi-whatsapp bare — or ask \"is my WhatsApp bot up, which DSI is it on\" — for the status table of every floor's bot; /dsi-whatsapp --on --bot whatsapp starts THIS floor's one bot detached with the upstream derived from the DSI_UI stamp (first boot prints a QR the operator must scan); /dsi-whatsapp --off --bot whatsapp stops it by its verified pid. Behind it is ONE command; the agent never types a port, never scans processes, never kills by name."
---

# dsi-whatsapp — status · on · off

Companions: ADR-0098 (`dev/architectural-decission/2026-12/`) for WHY there is a second door and why it is WhatsApp on the operator's own number; ADR-0100 and its 2026-12-06 D1/D2 amendment (W1: this face declares exactly one bot, `whatsapp`); ADR-0091 for the slot; ADR-0090 for the choke point; KB `dev/kb/whatsapp/whatsapp-bridge.md` for day to day. This skill is the DO-path: one command, read its output verbatim. Its sibling is `dsi-telegram`; the two bots are separate citizens of the same floor (Telegram 4k90, WhatsApp 4k91) and never stop each other.

## The one recipe

```bash
dsi-whatsapp <status|on|off> --bot whatsapp [--slot k]     # --bot is optional for status only; the one name is whatsapp
```

Installed (npm): `dsi-whatsapp …` from anywhere. Inside the DSI repo checkout: `pnpm --dir packages/whatsapp-bot floor …` from the repo root. Both spellings run the same `floor-cli.ts` (ADR-0093 D3). Bare = `status`. The table below writes `floor …` — read it as whichever spelling this machine has; never detect the layout in a command line, just run the one that is installed and read its output.

| The operator says | You run |
|---|---|
| "is my WhatsApp bot up?" / bare `/dsi-whatsapp` | `floor` |
| "start the WhatsApp bot" / `/dsi-whatsapp --on` | `floor on --bot whatsapp` |
| "stop the WhatsApp bot" / `/dsi-whatsapp --off` | `floor off --bot whatsapp` |
| "…on floor 3" | add `--slot 3` |

## How it works (so you never improvise)

- Floor *k* owns WhatsApp port **4k91** (the slot table: host 3k80 · Telegram 4k90 · WhatsApp 4k91 · UI 5k74 build / 5x75 dev). The formula lives in `packages/chat-bridge/src/slot.ts` and nowhere else.
- **One bot, named `whatsapp`.** The face declares exactly that one bot (ADR-0100 D5′ / W1); `--bot whatsapp` is **required** on `on` and `off` — without it exit 1 naming the declared bot (`whatsapp`) and nothing is spawned. The bot process itself refuses to start without `--bot whatsapp`. Its chat map keeps the name `~/.dsi/whatsapp-chats.json` (a one-bot face's map is not renamed, ADR-0098 D4).
- Every session a floor spawns carries the stamp `DSI_UI=http://127.0.0.1:5x75` (or 5x74). `floor on --bot whatsapp` reads it, derives the slot, and spawns the bot **detached** (ppid 1) with `DSI_URL=<the stamp>` and `--bot whatsapp` on its command line; the log goes to `~/.dsi/logs/whatsapp-bot-<k>-whatsapp.log`. The bot outlives your session — do NOT start it as a background job of your own turn.
- **Pairing is a handoff.** The first `on` for a floor has no credentials: the bot prints a QR to the spawning terminal and logs `[whatsapp-bot] QR version N — … raw: <qr>`; it answers its status port only **after** the operator scans it (WhatsApp → Settings → Linked devices → Link with phone). Only the operator can scan. `on` may report that the port did not answer within 5 s — that is the waiting state, not a failure; read the log tail, show the QR, and **ask the operator to scan**, then re-run `floor`. Never claim a pairing you did not see answer.
- The credentials live in `~/.dsi/whatsapp-auth-<k>/` (mode 0700), one directory per floor. A logout moves them aside to `…logged-out-<ts>` and the bot exits 1 — the next `on` prints a fresh QR.
- The bot answers `GET http://127.0.0.1:4k91/` with `{ok, slot, pid, upstream, startedAt, allowCount, bot: "whatsapp"}`. `status` asks every slot 1–9; `off` asks the slot, takes the pid it names, verifies `ps -o command= -p <pid>` is the bot **and carries `--bot whatsapp`**, then SIGTERMs it (SIGKILL only after 3 s, and it says so).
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

`running` is `up`, `down`, or `foreign` (the port is held by something that is not the bot — a note line says what; `--off` will refuse).

### `floor on --bot whatsapp`

- `running (slot 1, bot whatsapp, pid <pid>, upstream …, log ~/.dsi/logs/whatsapp-bot-1-whatsapp.log)` — started. **If this is the floor's first pairing, say so and show the QR from the log; the operator must scan it before `up` can appear.**
- `already running (slot k, bot whatsapp, pid N, upstream U)` — nothing was started; just report it.
- `--bot <name> is required — which bot? declared: whatsapp` — no `--bot`; exit 1, NOTHING was spawned. Re-run with `--bot whatsapp`.
- `not starting: another floor's bot whatsapp is already running — slot 2, pid N, upstream U …` — **refuse.** One WhatsApp number = one live session; report the running floor and STOP. Ask the operator before stopping the other floor's bot.
- `not starting: DSI_UI is unset — …` — this session is unstamped. Ask the operator to run from a session the floor launched, or to name the floor explicitly. Never invent a port.
- `spawned pid N but http://127.0.0.1:4k91/ did not answer within 5 s — read <log>` — on a **paired** floor read the log tail and report it; on an **unpaired** floor this is the waiting-for-scan state (above).

### `floor off --bot whatsapp`

- `stopped (slot k, bot whatsapp, pid N)` — and `SIGTERM was ignored for 3 s — sent SIGKILL to pid N` when it had to escalate (report both).
- `--bot <name> is required — which bot? declared: whatsapp` — no `--bot`; exit 1, nothing was signalled. Re-run with `--bot whatsapp`.
- `no bot for this floor (slot k, bot whatsapp — http://127.0.0.1:4k91/ closed)` — exit 0; nothing was running.
- `refusing: … names pid N but that process is not the bot whatsapp — <command> (ADR-0091 D5)` — **do not work around it.** Tell the operator what it is and stop.
- `which floor? DSI_UI is unset — …` — unstamped session; ask which floor, then `--slot k`.

## Rules

1. Never type a port. The stamp and the slot own the arithmetic; you only read output aloud.
2. Never scan (`pgrep`/`lsof`/`ps | grep`) for the bot, never kill by name or pattern. The status port is the only way to find it; the pid it names is the only pid `off` touches.
3. `--bot whatsapp` on every `on` and `off` — the one name this face declares; never a bare `on`/`off`.
4. One WhatsApp number = one live session. If any floor's bot is up, `on` for another floor refuses.
5. The bot is a floor citizen, not your child: it is spawned detached on purpose. Do not "help" by restarting it inside your turn.
6. The Telegram bot (4k90) and this one (4k91) are separate citizens. Stopping one never touches the other; never stop the Telegram bot to test WhatsApp.
7. The settings (`~/.dsi/settings.yaml`) are machine-wide: `whatsapp.allowJids` (your `<number>@s.whatsapp.net`), `whatsapp.allowGroups`, and the bridge `telegram.token` both doors share. `not starting: … is missing whatsapp.allowJids …` means the section is incomplete — point at `packages/whatsapp-bot/README.md`. Your JID: send `/id` to the bot once it is up.
8. The agent's Markdown reaches the phone as WhatsApp's own markers with the marker characters in prose backslash-escaped; when WhatsApp rejects a send the bot resends the same chunk as plain text and logs one line. Over-long replies arrive as several messages, cut on a paragraph.
9. Verify on the surface: after `on`, read `GET http://127.0.0.1:4k91/` yourself (node http — the port is on fetch's blocklist) and confirm the `upstream` is this floor's `DSI_UI` and `bot` is `whatsapp`; after `off`, confirm the port is closed. Report what you saw, not what you expect.

## Open question

Teaching `dsi-restart` about the second bot per floor (its before/after snapshot knows one bot today) — until then a restart reports the Telegram bot only.
