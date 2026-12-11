# @deepseek-insight/whatsapp-bot

WhatsApp as a simple chat client for DeepSeek Harness agents — text, photos, documents — bridged **through DSI** exactly as the Telegram door is (ADR-0090 *The Side Door*, ADR-0098 *The Second Side Door*). The bot is an ordinary HTTP client of the routes the browser already uses (`/api/dsh/*`) plus the two guarded additions. It never talks to the DSH host itself.

> **Read this first.** This bot connects to WhatsApp with [Baileys](https://github.com/WhiskeySockets/Baileys), a reverse-engineered WhatsApp Web client — it is **not** an official WhatsApp product and is not supported by Meta. Automating a personal account is against WhatsApp's Terms of Service; the accepted risk is that **the number can be banned** (ADR-0098 §7). Use a number you can afford to lose, or your own with that knowledge. The bridge token, the allow-list and the floor's status port are the only things it exposes; it listens on nothing but `127.0.0.1`.

- Node-only ESM package, run as its own process beside DSI (ADR-0090 D7). DSI's Vite build does not bundle it; nothing under `src/` imports it. It ships as its **own npm package** — `@deepseek-insight/whatsapp-bot`, installed on its own (ADR-0093).
- One session per WhatsApp chat, persisted in `~/.dsi/whatsapp-chats.json` (any other bot: `~/.dsi/whatsapp-chats.<name>.json`).
- **No edit loop.** While the agent works you see `typing…` (a presence refreshed every 8 s); the reply is **one final message**, quoted to yours, plus follow-ups when it is long (ADR-0098 D4).
- Replies are **rendered to WhatsApp's own markers**: `*bold*`, `_italic_`, `~strike~`, `` `code` ``, ``` fences; headings bold; lists, quotes, tables as text. Baileys 7 carries no formatting ranges, so marker characters that appear in the agent's *prose* are backslash-escaped (`a\*b`, `node\_modules`) to reach you literally; when WhatsApp rejects a send the same chunk is resent as plain text with one log line (ADR-0098 D6 as amended).
- The bots are *declared citizens of their floor* (ADR-0091): floor k's WhatsApp bot *i* answers its identity on `GET 127.0.0.1:<4k50 + i>/` — up to seven per floor, one per WhatsApp number (ADR-0105) — is started detached by the `dsi-whatsapp` skill, and is found — never remembered. They live beside the Telegram bots (4k90 +); the two faces never stop each other.

## Setup

Five steps, once per floor: put your phone number in the settings file, start the bot, scan a QR with your phone, tell the bot your id. After that every message from your number reaches an agent.

### 1. Add the `whatsapp:` section to `~/.dsi/settings.yaml`

A floor runs **up to seven WhatsApp bots, one per number** (ADR-0105 *The Second Number*). They are declared as a list; the flat block below is the one bot `whatsapp` that every install starts with — the first `--pair` lifts it into `whatsapp.bots[]` for you and touches nothing else in the file:

```yaml
whatsapp:
  allowJids: ["628123456789"]       # your WhatsApp number — country code first, no "+" needed
  allowGroups: false                  # true = also answer inside a group when someone @mentions you — by either of its names (ADR-0112)
  agentPreset: bot-ops                # optional: the blueprint its sessions are built from (ADR-0104 D3); absent: bot-std (ADR-0108 D2)
  wakeupBot: "@"                    # optional: the character that wakes the bot in a private chat — write it QUOTED, a bare @ does not parse (ADR-0113 D2)
  # privateMessage: mention          # optional: allow (default) | mention | disabled — what this bot does with a private chat (ADR-0113 D1)
telegram:
  token: "<random 48-hex secret>"    # the password the bot uses to talk to DSI — SHARED with the Telegram door
```

- `allowJids` is **who may talk to your agents** — just phone numbers: digits only, country code first (`+62 812 3456 789` → `"628123456789"`). A leading `+`, spaces and dashes are tolerated, and WhatsApp's long form (`"628123456789@s.whatsapp.net"`) still works. **Quote the number** — an unquoted one is read by YAML as a number and silently ignored.
- You may leave it empty (`[]`) for now. The bot then starts in **pairing mode**: it answers `/id` and refuses everything else with `Not authorized.` That is the normal path the first time, because you learn your id *from* the bot (step 4).
- The bridge token is the **same `telegram.token`** the Telegram door reads (ADR-0098 D3) — no second secret. If the `telegram:` section already exists, add nothing to it. `openssl rand -hex 24` makes a token.
- `agentPreset` is optional and mirrors the Telegram bots' key: it names an agent preset the host lists (`GET /api/dsh/presets`), and every session this door creates (a first message, `/new`, a lazy `/skills`) is built from it. Absent or blank → `bot-std`, a sealed blueprint: with no key the bot builds every session from the sealed `bot-std`, never the host default (ADR-0108 D2). Like the Telegram door, the settings are read once at start: change it, then restart the bot. Every create also says `door: whatsapp`, so DSI's sidebar marks these sessions with a `bot` badge (ADR-0104). `/new [--coder]` answers here as on Telegram (ADR-0104 D5, ADR-0105 D10): `--coder` builds that one session from `bot-coder`; the chat map stores no preset.
- `privateMessage` and `wakeupBot` are the **shared inbox** (ADR-0113): one number is both you and a bot, and the sender chooses which. `privateMessage` sits on the bot and has three modes — **`allow`** answers every private message from an allow-listed sender (today's behaviour, and the default when the key is absent or not one of the three), **`mention`** answers only a private message whose **first word starts with the wake character** — any name counts (`@Widi`, `@Boss`, `@Sidekick`), because `@` is only a wake word and never names a skill — and **`disabled`** keeps the bot out of every private chat (`/id` still answers). `wakeupBot` sits once on the `whatsapp:` section and is that character, `@` when absent. In `mention` the wake word is **stripped** and the rest is handled as a normal message, so `@Widi /status` runs the command, a bare `/status` is left for you, and a photo needs a caption that starts with the wake word. A message left for you is **never answered**: the chat stays silent and the log gets one line. **Write `wakeupBot` quoted** — a bare `@` does not parse and the bot will not start. Both keys are hand-edited; `pair`/`unpair` leave them as they are. The lines: at boot `[whatsapp-bot] private messages: <allow | mention (wake "@") | disabled>` (plus the default it took, when it took one); per message `[whatsapp-bot] private message ignored — disabled` or `[whatsapp-bot] private message ignored — no wake word (chat <chatId>, sender <sender>)`. The settings are read once at start: change a key, then restart the bot.
- A **mention picked from the contact list is an address** (ADR-0114 The Chip Is an Address): a chip carries a list of addressed contacts, and the bot now reads it from every box a message arrives in. In a group it works on a photo, a document, audio or a video too. In a private chat `@Bot /new --coder` runs on an `allow` bot as well as a `mention` one — a chip of this bot in the **first word** is stripped and the rest handled as a normal message, in both modes. A hand-typed `@name` is not a chip (it carries no list), so it changes nothing; a chip that is not the first word (`ask @Bot tomorrow`) is left in the text. One message may name several bots: `@A @B /new --coder` runs on both, because every chip at the front is the address line and the whole run is stripped (amendment 2026-12-11). The same holds in a group: once a bot is named by a chip, the chips at the front come off, so `@Bot /new --coder` is the command and not a prompt.
- Every prompt the bot forwards to the model begins with a **correlation line** (ADR-0115 The CRID Tag): `[crid:<message id>] via WhatsApp · <bot> · <group | private>`, then a blank line, then the message. A prompt typed in the Web GUI has no such line, so the transcript says which is which, and every bot answer can be traced to the one message that caused it. The bot's `message from` log line carries the same `[crid:<id>]`. Commands (`/new`, `/status`) never reach the model and carry it on the log line only. Nothing is added to the reply on the phone. A caption is still not a command and still reaches the agent once.

### 2. Install the bot once (outside a checkout)

```bash
npm i -g @deepseek-insight/whatsapp-bot
dsi-whatsapp <status|on|off|pair|unpair> [--bot <name>] [--slot k]    # bare = status; on/off with no --bot = every declared bot
dsi-whatsapp pair --bot <name> [--allow <number>]… [--preset <name>]   # add (or re-pair) a number
```

### 3. Start it and pair by QR (first boot only)

The sanctioned way is the `dsi-whatsapp` skill: ask any session on the floor `/dsi-whatsapp` (bare = status table), `/dsi-whatsapp --on` starts this floor's bot, `--off` stops it. Behind the skill is ONE command (ADR-0091 / ADR-0098 D8) — the one installed above. `--on` reads the floor's own `DSI_UI` stamp, derives the slot, and spawns the bot **detached** — it outlives the terminal or agent session that started it — logging to `~/.dsi/logs/whatsapp-bot-<k>.log`.

The first `on` for a floor has no credentials. The bot prints a QR to the terminal and logs one line naming the version and the raw string; **scan it with WhatsApp → Settings → Linked devices → Link with phone**. Only you can scan. The bot answers `GET 127.0.0.1:4k91/` only **after** the scan, so `on` may say the port did not answer within 5 s — that is the waiting state, not a failure: read the log, scan, then run `status` again.

The credentials live in `~/.dsi/whatsapp-auth-<k>/` (mode 0700) for the bot `whatsapp`, `~/.dsi/whatsapp-auth-<k>-<name>/` for any other bot — pair once per bot. A logout moves the directory aside to `…logged-out-<ts>` and the bot exits; the entry stays and the bot shows `unpaired` until the next `--pair`.

### 3a. Add a second number — `pair` and `unpair`

```bash
dsi-whatsapp --pair --bot sales --allow 628123456789 [--preset bot-coder]   # writes the entry, then waits for the scan
dsi-whatsapp --unpair --bot sales                                           # logout, credentials aside, entry removed
```

`--pair` refuses before it writes anything (a declared bot that is already paired, a full floor, no floor named, a session that cannot write the file). Then it writes the entry **first** — a backup `settings.yaml.bak-<ts>`, a temp file beside it, a rename over — and starts the bot inside a three-minute pair window: the QR is in `~/.dsi/logs/whatsapp-bot-<k>-<name>.log`. A bot that is listed but not yet paired is a normal state: the table shows it `unpaired`, bare `on` skips it, `--pair` re-pairs it. One WhatsApp number is one live bot — a bot whose number a sibling on the same floor already serves exits at its first open.

### 4. Allow yourself — the `/id` step

Send the bot `/id` from your phone. `/id` is the one command that answers **before** the allow-list checks anything — it is how you learn what to put in it. The reply has two lines:

```
chat id: 628123456789@s.whatsapp.net
your id: 628123456789:13@s.whatsapp.net
```

`your id` is you in WhatsApp's addressing (the `:13` is the paired device; under LID addressing it may show `…@lid` instead). Copy the digits before the `@` into `allowJids` — or simply write your phone number, it normalises to the same thing — then **restart the bot** (`dsi-whatsapp --off`, then `--on`): the settings are read once at start, never re-read. From then on your prompts reach an agent; anyone else still gets `Not authorized.` (gate first, no DSI call).

### 5. In a checkout (developers)

```bash
pnpm --dir packages/whatsapp-bot floor <status|on|off> [--slot k]
```

The npm tarball ships **compiled JavaScript in `dist/`**, with the shared bridge modules compiled inside it (`dist/chat-bridge/src/*.js`) — the package is self-contained and never depends on a published `chat-bridge` (ADR-0098 D1 amendment E1). `pnpm publish` runs the whole ritual by itself: `prepack` builds, `prepublishOnly` = typecheck → test → publint.

## Commands

| Command | What it does |
|---|---|
| `/id` | print the chat id and your WhatsApp id |
| `/new` | fresh session in the chat's current cwd (--coder: build it from bot-coder) |
| `/ws <path>` | set the cwd for the next /new (never moves a live session) |
| `/status` | is the agent running? |
| `/cancel` | stop the running turn |
| `/N` | answer the pending question with option 1 (/2, /3 …) |
| `/skills` | list the host's skills for this chat's session, or run one: /skills <name> [args] (ADR-0092) |
| anything else | a prompt — text, photo, or document |

The table is **pinned by test** to `src/commands.ts` (`COMMANDS`), the one list the router and the `unknown command` hint read; `/N` is one row (`/1`). There is no menu to declare — WhatsApp has none. Bare `/skill-name` is not a skill invocation here; the door is `/skills <name>` (ADR-0092 D4). A slash word that is not a command is never a prompt.

Photos ride inline as `prompt.images[]` (the agent sees them). Documents, audio and video are landed by DSI under `<workspace>/.telegram-inbox/<ts>/<name>` — the file route has one inbox for both doors (ADR-0098 D7 / R3) — and the path is prepended to the prompt as `Attached files:`. The 20 MB cap applies; a larger file is noted in the prompt, not downloaded. In a group the bot answers only when `allowGroups: true`, it is @mentioned, and the sender is allow-listed. A mention counts by **either of the bot's names** — its phone-number identity, or its LID (the handle a group lists it under; ADR-0112) — compared by identity number. A group message the bot refuses is **written to the log, never to the chat**: one line, `[whatsapp-bot] group message ignored — <groups off | not mentioned | sender not allowed> (chat <chatId>, sender <sender>)`. At boot the bot prints both names: `group names: me <phone identity>, lid <lid or unknown>`. In a **private** chat the bot follows its `privateMessage` mode (ADR-0113): `allow` answers as above, `mention` answers only when the first word starts with the wake character (`wakeupBot`, `@` by default) and strips that word, `disabled` answers nobody but `/id`; a message left for you is silent in the chat and one line in the log — `private message ignored — disabled`, or `private message ignored — no wake word (chat <chatId>, sender <sender>)`.

## Tests

```bash
pnpm test        # build (tsc + bundle-bridge) then vitest, node environment — one suite per module
pnpm typecheck   # tsc --noEmit, NodeNext + strict
```

Module map: `index.ts` (socket lifecycle + the router — the only wiring point), `auth.ts` (the credential directory), `qr.ts` (the QR render and version gate), `presence.ts` (the typing signal), `attachments.ts` (the media split), `markdown-whatsapp.ts` (the translator, pure), `whatsapp-out.ts` (the only `sendMessage` caller), `commands.ts` (the vocabulary), `floor-cli.ts` (the one command behind the skill). The neutral half both doors share is `packages/chat-bridge`.

Diagnosis: `WA_BAILEYS_LOG=info` routes Baileys' own log through `[whatsapp-bot] baileys <level>:` lines (default `warn`).

Companion docs: ADR-0098 (the second door), ADR-0090 (the choke point), ADR-0091 (the slot), ADR-0093 (the bot ships alone) under `dev/architectural-decission/2026-12/`; KB `dev/kb/whatsapp/whatsapp-bridge.md`; `RELEASE.md` for the version history.
