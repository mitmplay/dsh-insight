---
name: dsi-whatsapp
description: "The floor's WhatsApp bots as declared citizens (ADR-0098 D8, ADR-0105 The Second Number, ADR-0122 The Face MCP Door). Run /dsi-whatsapp bare — or ask 'is my WhatsApp bot up, which DSI is it on' — for the status table of every floor's bots; /dsi-whatsapp --probe (verb probe) says whether each bot's blueprint is listed, flagged broken by the host, and which copy is mounted (ADR-0132); /dsi-whatsapp --on starts every paired bot of THIS floor detached; /dsi-whatsapp --off stops them by their verified pids; /dsi-whatsapp --pair --bot <name> [--allow <number>]… adds a WhatsApp number on the Face machine and opens/prints the /pair QR screen; /dsi-whatsapp --unpair --bot <name> logs the number out and removes its entry. Agents call the DSI Face MCP tool of their OWN floor's door — mcp__<server>__whatsapp, loaded on demand via mcp__<server>__load_tools; the door is resolved from the session's stamp (ADR-0138 The Face Picker; the slot 1 door is mcp__dsi__whatsapp) — never touching Brain disk or local ~/.dsi/settings.yaml."
---

# dsi-whatsapp — status · on · off · pair · unpair

Companions: ADR-0122 (The Face MCP Door — DSI serves `/api/mcp` and DSH connects via `dsh-mcp-manager` with `toolLoading: on-demand` so split-floor agents never touch Brain disk); ADR-0105 (The Second Number — WhatsApp declares its bots like Telegram, and pairing is the act that adds one); ADR-0098 for WHY there is a second door; ADR-0100 for the many-bot floor; ADR-0091 for the slot; ADR-0090 for the choke point; ADR-0137 for the nine doors of one Harness and ADR-0138 for how this skill picks yours; KB `dev/kb/whatsapp/whatsapp-bridge.md` for day to day. This skill is the DO-path: one MCP tool call, read its output verbatim. Its sibling is `dsi-telegram`; the two faces are separate citizens of the same floor (Telegram 4k90 +, WhatsApp 4k50 +) and never stop each other.

## The one recipe (DSI Face MCP — Setups 1–5)

## Which door — the Face Picker (ADR-0138)

Resolve your door BEFORE step 1. One Harness holds one door per floor (ADR-0137): floor 1 is `dsi`, floor *k* is `dsi-k`. The rule is ONE pure function — `doorFromStamp` in `packages/chat-bridge/src/face-door.ts` — and this skill spells nothing twice:

1. `--slot k` given → the door is `dsi-k` (floor 1: `dsi`) and the call carries `slot: k` — explicit intent beats the stamp (ADR-0138 D2).
2. No `--slot` → read your session's stamp `DSI_UI` (`http://127.0.0.1:5k7x`, written by the desk that spawned you): slot *k* → `dsi-k`; the bare stamp (`:5174` / `:5175`) → `dsi`. The call carries the stamp's slot, so a bare `/dsi-SKILL` is explicit about the floor it meant (ADR-0138 D1).
3. No stamp AND no `--slot` → **the loud stop** (ADR-0138 D3 / ADR-0122 D4): tell the operator, do nothing else. Never default to floor 1, never fall back to a local CLI — a session that does not know its floor must not act on any floor's bots.

The tool prefix is `mcp__<server>__`: `mcp__dsi__whatsapp` on floor 1 (the slot 1 example), `mcp__dsi-2__whatsapp` on floor 2.

## The one recipe (DSI Face MCP — Setups 1–5)

1. Resolve your door (above): `<server>` is `dsi` (your desk's stamp, the slot 1 default) or `dsi-k` when `--slot k` was given. If `mcp__<server>__whatsapp` is not yet in your active tool list (`toolLoading: on-demand`), call **`mcp__<server>__load_tools`** first to load `whatsapp`.
2. Call **`mcp__<server>__whatsapp`** directly with typed JSON arguments — **zero `bash`, zero `curl`**. DSI executes its own local Face CLI against the Face machine's `~/.dsi/settings.yaml`, Face loopback `DSI_UI`, and Face Chrome `/pair`. Without `--slot` the call carries the stamp's slot (the floor you are on); with it, that *k*.

| The operator says | You call |
|---|---|
| "is my WhatsApp bot up?" / bare `/dsi-whatsapp` | `mcp__<server>__whatsapp({ verb: "status", slot: <your stamp's slot> })` |
| "start the WhatsApp bot(s)" / `/dsi-whatsapp --on` | `mcp__<server>__whatsapp({ verb: "on", slot: <k> })` (every declared bot; add `bot: "<name>"` for one) |
| "stop the WhatsApp bot(s)" / `/dsi-whatsapp --off` | `mcp__<server>__whatsapp({ verb: "off", slot: <k> })` (every declared bot; add `bot: "<name>"` for one) |
| `/dsi-whatsapp --pair --bot <name>` — add a second number | `mcp__<server>__whatsapp({ verb: "pair", bot: "<name>", slot: <k>, allow?: ["<digits>"], preset?: "<name>" })` |
| `/dsi-whatsapp --unpair --bot <name>` — remove a number | `mcp__<server>__whatsapp({ verb: "unpair", bot: "<name>", slot: <k> })` |
| `/dsi-whatsapp --slot k …` / "…on floor 3" / "…on the second Mac window (Setup 3)" | **door `dsi-k`** (ADR-0138 D2), and every call carries `slot: k` (floor 1's door stays `dsi`) |
| "is the blueprint healthy?" / "which blueprint does the bot run?" / bare health check / a chat bubble that says `Something went wrong: …` | `mcp__<server>__whatsapp({ verb: "probe", slot: <k> })` — one row per declared bot (add `bot: "<name>"` for one) |

### ⛔ If `mcp__<server>__*` is unavailable — STOP LOUDLY, NEVER fall back locally

Do **NOT** fall back to running local `dsi-whatsapp` in `bash` or reading local `~/.dsi/settings.yaml`! On Setup 4 the Brain VM has no `~/.dsi/settings.yaml`, and on Setup 5 a local fallback **silently mutates and kills the wrong machine's bots** on the Mac instead of the VM (ADR-0122 D4). Stop and tell the operator:

- Ensure the DSH host's active profile carries your door's row — `mcp-server-dsi` for floor 1, `mcp-server-dsi-k` for floor *k* — `dsi dsh --blueprints` (or any `--tg`/`--wa` start) writes one row per floor with a home on this machine into `~/.dsh/profiles/<profile>/cordis.patch.yml`; restart `dsh web` once (ADR-0129 D1/D3, ADR-0137 D1). A floor whose desk is down is harmless: its door reconnects with backoff.
- Ensure `dsh web` carries the Face address in `DSI_UI` (for Setup 4: `DSI_UI=http://host.internal:<dsi-port>`, e.g. `http://host.internal:5274`; for Setup 5: `DSI_UI=http://127.0.0.1:5174`) and that DSI is running.

*(Operator-only Face terminal note: an operator sitting directly in a terminal on the Face machine can still run `dsi-whatsapp …` or `pnpm --dir packages/whatsapp-bot floor …` by hand — that is never an agent fallback.)*

## How it works (so you never improvise)

- Floor *k* owns the WhatsApp row **4k50 + i**: bot *i* of the list answers on 4k50, 4k51 … 4k56 — seven per floor; an eighth is "floor full" (the slot table: host 3k80 · Telegram 4k90 + · WhatsApp 4k50 + · UI 5k74 build / 5x75 dev). The formula lives in `packages/chat-bridge/src/slot.ts` and nowhere else. The first bot of every install is named `whatsapp`.
- **A list of bots.** `whatsapp.bots[]` in `~/.dsi/settings.yaml` declares them (a flat `whatsapp:` block is the one bot `whatsapp`; the first `pair` lifts it into the list and changes nothing else). Each bot has its own allow-list, groups flag, preset and cwd. Paths are keyed by the NAME: the bot `whatsapp` keeps `~/.dsi/whatsapp-auth-<k>/` and `~/.dsi/whatsapp-chats.json`; every other bot gets `~/.dsi/whatsapp-auth-<k>-<name>/` and `~/.dsi/whatsapp-chats.<name>.json`; the log is always `~/.dsi/logs/whatsapp-bot-<k>-<name>.log`.
- Every session a floor spawns carries the stamp `DSI_UI=http://127.0.0.1:5x75` (or 5x74). The same stamp names your door (`doorFromStamp`, ADR-0138) — `dsi` for the bare stamp, `dsi-k` otherwise. `floor on` reads it, derives the slot, and spawns each paired bot **detached** (ppid 1) with `DSI_URL=<the stamp>` and `--bot <name>` on its command line. The bot outlives your session — do NOT start it as a background job of your own turn.
- **Pairing is a handoff — for every pair (ADR-0117).** `floor pair --bot <name>` writes the entry FIRST (backup, temp file, rename), then starts the bot inside a three-minute pair window. The bot publishes each live QR matrix best-effort to DSI (`POST /api/dsh/whatsapp/pair`) and also prints the fallback QR to the log (`[whatsapp-bot] QR version N — … raw: <qr>`). On desktop hosts `pair` automatically opens `http://localhost:<port>/pair?bot=<name>`; on SSH / OrbStack VMs / headless Linux / `DSI_NO_BROWSER=1` it prints a copy-paste URL hint so the operator can open `/pair?bot=<name>` in their host browser. The bot answers its status port with a number only **after** the operator scans it (WhatsApp → Settings → Linked devices → Link with phone). Only the operator can scan. Give the operator the `/pair` URL (and fallback log QR if needed), **ask them to scan**, then re-run `floor`. Never claim a pairing you did not see answer.
- **Declared but not paired is a normal, visible state**: the entry exists, the bot has no credentials. `floor` shows it `unpaired`; `floor on` skips it (one line, exit 0); `--pair --bot <name>` re-pairs it; `--unpair --bot <name>` removes it. When no scan comes inside the window the bot logs `no scan within 3 minutes — this bot is declared but not paired` and exits 1 — the entry stays.
- The credentials live in the bot's folder (mode 0700), one per bot per floor. A logout moves them aside to `…logged-out-<ts>` and the bot exits 1 — the entry stays and the row shows `unpaired`.
- The bot answers `GET http://127.0.0.1:<its 4k50 + i port>/` with `{ok, slot, pid, upstream, startedAt, allowCount, bot, number}` — `number` is the paired number's digits, null until paired. `status` asks every slot 1–9; `off` asks the port, takes the pid it names, verifies `ps -o command= -p <pid>` is the bot **and carries `--bot <name>`**, then SIGTERMs it (SIGKILL only after 3 s, and it says so).
- **One number is one live bot**, between the bots of one floor: at every open a bot asks its siblings' ports; a bot whose number a sibling already serves exits 1 with `not pairing: bot <sibling> is already paired to <number> — one number is one bot (ADR-0105 D7)`. A reconnect is never killed.
- **The settings write needs full file access** (ADR-0105 D8): `pair` and `unpair` edit `~/.dsi/settings.yaml` themselves — a backup `settings.yaml.bak-<ts>` first, a temp file beside it, a rename over. The bot never edits the file. A session that cannot write it is told so and nothing is started.
- `--slot k` overrides WHICH slot/port is used; `DSI_UI` is always the upstream. Slot 0 does not exist.
- `/new --coder` answers on WhatsApp as on Telegram: that one session is built from `bot-coder`; `/new` with anything else answers `usage: /new [--coder]`.
- Every prompt a bot forwards begins with `[crid:<message id>] via WhatsApp · <bot> · <group | private>` (ADR-0115; the builder lives in `@deepseek-insight/chat-bridge/crid.ts` since ADR-0154), and that bot's `message from …` log line ends with the same tag — the first line of a session and the log name one message the same way (a GUI-typed prompt and the notebook beat carry no line).

## What you report — verbatim

### `floor` (always exit 0 — a report, never a gate)

```
slot  bot      pairing   running  pid   uptime  upstream
----  -------  --------  -------  ----  ------  ---------------------
1     whatsapp paired    up       <pid> 3m12s   http://127.0.0.1:5x75
1     sales    unpaired  down     —     —       —
…
this floor: slot 1 (DSI_UI http://127.0.0.1:5x75)
```

`running` is `up`, `down`, or `foreign` (the port is held by something that is not the bot — a note line says what; `--off` will refuse). The `bot` column appears when the floor declares more than one bot; the `pairing` column is always there on this face.

### `floor probe` (always exit 0 — a report, never a gate; opens NO session, changes nothing)

``
bot · preset · listed · broken · mounted from · host message
<bot> · bot-ops · yes · no · ~/.dsi/bundles/dsh-telegram-presets · —
@local/dsh-tool-dispatch (dispatch row of bot-ops) · ~/.dsi/bundles/dsh-tool-dispatch
```

One row per declared bot (`--bot <name>` keeps one). `preset` is the blueprint the bot builds every session from (its `agentPreset`). `listed: no` — the host does not list that preset. `broken: yes` — the host could not load the blueprint; `host message` is the host's own sentence, paths and ids stripped. `mounted from` is `~/.dsi/bundles/<bundle>` (installed by the shelf) or the profile's dependency spec verbatim; a `link:` anywhere else carries **`— stale link`**: the bot runs an old copy, and that is the operator's edit to make (ADR-0132 D3), never yours. `—` means the profile's `package.json` could not be read (a note line says so).

- `probe: DSI_UI is unset` / `probe: DSI_UI <url> did not answer — /api/dsh/presets` — this session is unstamped or DSI is down; report the line, change nothing.
- `no bot named "<name>" — declared: …` — the same refusal `on`/`off` give; ask which bot.

A refusal bubble in chat now reads `Something went wrong: <the host's cause>` + `→ dsi-whatsapp --probe`: run the probe and report both, verbatim.
### `floor on` / `floor on --bot <name>`

- `slot 1, bot whatsapp: running (slot 1, bot whatsapp, pid <pid>, upstream …, log ~/.dsi/logs/whatsapp-bot-1-whatsapp.log)` — started (a bare `on` prefixes every line with `slot k, bot <name>: `).
- `slot 1, bot whatsapp: already running (slot k, bot whatsapp, pid N, upstream U)` — nothing was started; just report it.
- `skipped (slot k, bot <name>) — not paired — /dsi-whatsapp --pair --bot <name>` — the bot is declared but has no pairing; the exit code stays 0. Offer the pair.
- `--bot <name> is required — which bot? declared: …` — the TELEGRAM face's rule; on this face a bare `on`/`off` means every declared bot.
- `slot k, bot <name>: not starting: another floor's bot <name> is already running — slot 2, pid N, upstream U … One WhatsApp number = one live bot (ADR-0105 D7); --off slot 2 --bot <name> first.` — **refuse.** Report the running floor and STOP. Ask the operator before stopping the other floor's bot.
- `not starting: DSI_UI is unset — …` — this session is unstamped. Ask the operator to run from a session the floor launched, or to name the floor explicitly. Never invent a port.
- `slot k, bot <name>: spawned pid N but http://127.0.0.1:<port>/ did not answer within 5 s — read <log>` — read the log tail and report it.

### `floor pair --bot <name> [--allow <number>]… [--preset <name>]`

- `pairing (slot k, bot <name>, pid N, log <path>) — opened QR in browser: <url> (scan within 3 minutes)` (desktop host) OR `pairing (slot k, bot <name>, pid N, log <path>) — scan within 3 minutes` followed by `browser cannot auto-launch here (<reason>) — copy and paste this URL into your browser to see the QR: <url>` (SSH / OrbStack VM / headless / `DSI_NO_BROWSER=1`) — the entry is written and the bot is waiting. **Share the `/pair` URL (or fallback QR from the log tail) and ask the operator to scan**; then re-run `floor` until the row is `up`.
- `not pairing: bot <name> is already paired to <number> — /dsi-whatsapp --unpair --bot <name> first` — refuse; exit 1, nothing written.
- `not pairing: the floor is full — 7 WhatsApp bots on slot k already (ADR-0105 D2)` — refuse; an eighth number needs another floor.
- `not pairing: this session cannot write <path> — run from a session with full file access` — the settings file is outside this session's sandbox; exit 1, NOTHING was written or started. Tell the operator; never paste a YAML for them to apply by hand.
- `not pairing: --bot <name> is required — which bot? declared: …` / `not pairing: which floor? DSI_UI is unset — …` — ask; never guess a name or a floor.
- `not starting: <url> is held by something that is not the bot (…)` — the entry is written, the start is refused; report what holds the port.
- In the log afterwards: `[whatsapp-bot] paired as <number>@s.whatsapp.net` means paired; `no scan within 3 minutes — this bot is declared but not paired` means the window closed (the entry stays; `--pair` again to re-pair).

### `floor unpair --bot <name>`

- `stopped (slot k, bot <name>, pid N)` (or `no bot for this floor (… closed)`), then `unpaired (slot k, bot <name>) — credentials moved to <path>` — done: the number is logged out, its credentials moved aside, its entry removed.
- `logged out locally only — remove the device in WhatsApp → Linked devices` — the bot could not reach WhatsApp within 30 s; the entry is still removed. Tell the operator to remove the device on the phone.
- `no bot named <name> — declared: …` — nothing was done; exit 1.
- `not unpairing: this session cannot write <path> — run from a session with full file access; the credentials are at <path>` — the number is logged out but the entry stays; say exactly that.

### `floor off --bot <name>`

- `stopped (slot k, bot <name>, pid N)` — and `SIGTERM was ignored for 3 s — sent SIGKILL to pid N` when it had to escalate (report both).
- `no bot for this floor (slot k, bot <name> — http://127.0.0.1:<port>/ closed)` — exit 0; nothing was running.
- `refusing: … names pid N but that process is not the bot <name> — <command> (ADR-0091 D5)` — **do not work around it.** Tell the operator what it is and stop.
- `which floor? DSI_UI is unset — …` — unstamped session; ask which floor, then `--slot k`.

## Rules

1. Never type a port. The stamp and the slot own the arithmetic; you only read output aloud.
2. Never scan (`pgrep`/`lsof`/`ps | grep`) for the bot, never kill by name or pattern. The status port is the only way to find it; the pid it names is the only pid `off` touches.
3. Every spawn carries `--bot <name>`; bare `on`/`off` means every declared bot of this face. Never a bare `on` on the Telegram face.
4. One WhatsApp number = one live bot: between the bots of a floor the bot itself enforces it; across floors `on` refuses.
5. The bots are floor citizens, not your children: they are spawned detached on purpose. Do not "help" by restarting them inside your turn.
6. The Telegram bots (4k90 +) and these (4k50 +) are separate citizens. Stopping one never touches the other; never stop the Telegram bot to test WhatsApp.
7. The settings (`~/.dsi/settings.yaml`) are machine-wide: `whatsapp.bots[]` (each bot's `allowJids` — digits-only numbers or `<number>@s.whatsapp.net` — `allowGroups`, `agentPreset`, `cwd`), and the top-level bridge secret `dsitoken` directly above `telegram:` that both doors share (auto-generated on DSI boot and before `pair`/`on` spawns; older configs upgrade automatically on restart — ADR-0116). `agentPreset` absent → `bot-std`, sealed; the host default is never used by a bot (ADR-0108 D2; whatsapp-bot 0.3.0). Change the list with `pair`/`unpair`, not by hand; a bot with an empty `allowJids` answers nobody in a private chat (pairing mode). Your JID: text the bot once it is up and read `phone <n>@s.whatsapp.net` on the `private message ignored — sender not allowed` line in its log — a stranger is never answered, `/id` included (ADR-0153; `strangers: notAuthorized` on the bot restores the `Not authorized.` reply, and the boot line says `strangers: <silent | notAuthorized>`). In a group a bot answers only an @mention **by either of its names** — its phone number or its LID, the handle a group lists it under (ADR-0112) — from an allow-listed sender; a refusal is written to the bot's log (`group message ignored — …`), never to the chat. The **shared inbox** (ADR-0113, amended ADR-0117 D6): `whatsapp.wakeupBot` is the one character that wakes a bot in a private chat — `@` when absent, **written quoted** — and each bot's `privateMessage` is `mention` (default: answered only when the first word starts with that character, any name, or a contact chip, and that word is stripped), `allow` (every private message answered — for dedicated bot numbers) or `disabled` (no private reply at all — a stranger's `/id` included); a message left for the operator is silent in the chat and one line in the log (`private message ignored — …`), both keys are hand-edited (`pair`/`unpair` leave them), and the boot line `private messages: <mode>` says what a running bot loaded. And a **mention picked from the contact list is a chip, and a chip is an address** (ADR-0114): in a group the chip is read from a photo, document, audio or video too, and in a private chat `@Bot /new --coder` runs on an `allow` bot as well as a `mention` one (the first word is stripped); a hand-typed `@name` carries no list, so it is ... (line truncated to 2000 chars)
8. The agent's Markdown reaches the phone as WhatsApp's own markers with the marker characters in prose backslash-escaped; when WhatsApp rejects a send the bot resends the same chunk as plain text and logs one line. Over-long replies arrive as several messages, cut on a paragraph.
9. Verify on the surface via MCP: after `on`, `pair`, or `off`, re-call `mcp__<server>__whatsapp({ verb: "status" })` on the SAME door (passing the same `slot` if one was specified) instead of probing local `127.0.0.1:<port>`. Confirm the bot row reports `up` (with its Face `upstream` and `paired` state once scanned) after `on`/`pair`, or `down` after `off`. Report what you saw verbatim, not what you expect.
10. Never fall back to local `dsi-whatsapp` CLI or local `~/.dsi/settings.yaml` when `mcp__<server>__*` is missing or errors, and never switch doors to make a call succeed — another floor's bots are not yours to touch — fail loud and point the operator at `dsi dsh --blueprints` and `DSI_UI` (ADR-0122 D4, ADR-0129).

## Open question

Teaching `dsi-restart` about the WhatsApp bots (its before/after snapshot knows the Telegram bot today) — until then a restart reports at most one of up to seven WhatsApp bots per floor.
