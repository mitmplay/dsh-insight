# @deepseek-insight/telegram-bot

Telegram as a simple chat client for DeepSeek Harness agents — text, photos, documents — bridged **through DSI** (ADR-0090, *The Side Door*). The bot is an ordinary HTTP client of the routes the browser already uses (`/api/dsh/*`) plus two guarded additions (`POST /api/dsh/session/:id/file`, `GET /api/dsh/session/:id/turn`). It never talks to the DSH host itself.

- Node-only ESM package, run as its own process beside DSI (ADR-0090 D7). DSI's Vite build does not bundle it; nothing under `src/` imports it. It ships as its **own npm package** — `@deepseek-insight/telegram-bot`, installed on its own (ADR-0093, *The Bot Ships Alone*).
- One session per Telegram chat, persisted in `~/.dsi/telegram-chats.<name>.json` — one chat map per bot, every bot named (D4; ADR-0100 D2 as amended 2026-12-06).
- Replies stream into **one edited message** (≈1 edit/s); long replies split on Markdown block boundaries at 4 000 visible chars; reasoning text is never forwarded (D6).
- Replies are **rendered**: the agent's Markdown becomes Telegram HTML (bold, italic, strike, code with language, quotes, links; headings bold; lists and tables as text) with `parse_mode: HTML`; link previews are off; chunks are cut on Markdown block boundaries at 4 000 visible chars; a Telegram parse rejection resends the same chunk as plain text (ADR-0097).
- The bot is a *declared citizen of its floor* (ADR-0091, *The Bot Slot*): floor k's bot answers its identity on `GET 127.0.0.1:4k90/`, is started detached by the `dsi-telegram` skill, and is found — never remembered.

## Setup

### 1. Create the bot with @BotFather

In Telegram, message [@BotFather](https://t.me/BotFather) → `/newbot` → copy the token it prints (shape `1234567890:AA...`).

### 2. Add the `telegram:` section to `~/.dsi/settings.yaml`

```yaml
telegram:
  botToken: "1234567890:AA..."      # from @BotFather
  allowUserIds: [123456789]        # your Telegram USER id (not the chat id)
  token: "<random 48-hex secret>"  # bearer for the two guarded DSI routes
```

Generate the bridge token with `openssl rand -hex 24`. The same file is read by DSI's two guarded routes (`src/lib/server/telegram-config.ts`) — no second config.

### 3. Find your Telegram user id

Message [@userinfobot](https://t.me/userinfobot) in Telegram; it replies with your `Id`. Put that number in `allowUserIds`. (Once you are allowed, the bot's `/id` also prints it.)

### 4. Run — the sanctioned way is the `dsi-telegram` skill

Ask any session on the floor `/dsi-telegram`: bare shows the status table (every floor's bot: running, pid, uptime, upstream), `--on` starts this floor's bot, `--off` stops it. Behind the skill is ONE command (ADR-0091):

```bash
dsi-telegram <status|on|off> [--slot k] [--bot name]   # installed (npm i -g) — bare = status
# in a checkout: pnpm --dir packages/telegram-bot floor <status|on|off> [--slot k] [--bot name]
```

There is no `dsi-telegram floor …`: `floor` is only the checkout's pnpm script name — installed, the verb comes first. Both spellings run the same `floor-cli`, compiled to `dist/` (ADR-0093 D3).

`--on` reads the floor's own `DSI_UI` stamp (every session `bin/dsi.mjs` spawns carries one), derives the slot from it, and spawns the bot **detached** — it outlives the terminal or agent session that started it — logging to `~/.dsi/logs/telegram-bot-<k>.log`. The bot answers its identity on the floor's Telegram port (`GET 127.0.0.1:4k90/` → `{ok, slot, pid, upstream, startedAt, allowCount, bot}`); `--off` reads the pid from there and verifies the process before stopping it. Nothing is typed, remembered or scanned — which is why the skill is preferred over a manual run.

#### Manual run (debugging only)

`pnpm start` runs `node dist/index.js` (after `pnpm build`) — plain node, no loader.

```bash
cd packages/telegram-bot
DSI_URL=<your DSI_UI stamp> DSI_TELEGRAM_PORT=<4k90> DSI_SLOT=k pnpm start
```

There is **no default DSI_URL**: without it the bot prints one line naming `DSI_UI` and exits 1. The stamp's last digit says which mode runs (`…75` dev, `…74` build), so the bot dials exactly the port the stamp names. Without `DSI_TELEGRAM_PORT` no status listener runs — a manual bot is invisible to the skill's table, so stop it yourself.

On start it prints one line: `[telegram-bot] bridging Telegram → <DSI_URL> (…; status: http://127.0.0.1:<4k90>/)` then `[telegram-bot] long-polling — send /id to any chat to see your id`. If the `telegram:` section is missing or half-configured it prints **one** clear line naming the missing keys and exits 1 — never a crash loop.

On start the bot declares this command list to Telegram (setMyCommands), so the client's `/` menu matches this table after the first boot (ADR-0092 D1).

### 5. Install the bot (outside a checkout)

The bot is its own npm package (ADR-0093) — it does **not** come with `@deepseek-insight/dsi`. Install it on its own, then drive it with the same command the skill uses:

```bash
npm i -g @deepseek-insight/telegram-bot
dsi-telegram <status|on|off> [--slot k] [--bot name]
```

In a repo checkout nothing is installed: `pnpm --dir packages/telegram-bot floor <status|on|off> [--slot k] [--bot name]` builds `dist/` (tsc, about a second) and runs the same `floor-cli`. The npm tarball ships **compiled JavaScript in `dist/`** — Node strips TypeScript types itself inside the checkout, but **refuses to do so for any file under `node_modules`** (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), which is why 0.1.0 could not start from a global install and 0.1.1 ships `dist/` (ADR-0093 D2 as amended). `pnpm publish` runs the whole ritual by itself: `prepack` builds, `prepublishOnly` = typecheck → test → publint. `--on` works from anywhere on the machine; the slot still comes from the session's `DSI_UI` stamp (or `--slot k`), never from a guess.

## Diagrams

A reply with a `mermaid` diagram arrives as **the text first, then the diagram as a picture**: the text shows a one-line pointer where the diagram was (`📊 diagram 1 of 2 — sent as a picture`), and the pictures follow in order.

The picture is made **on this machine** by the Chrome installed on it, through `playwright-core` — nothing is sent to any rendering service, and no browser is ever downloaded. Chrome is found in this order:

1. `TELEGRAM_MERMAID_CHROME_PATH` — the path of a Chrome executable, when it is not the standard install;
2. the installed Google Chrome (playwright-core's `chrome` channel).

**Without Chrome the reply still arrives**: the diagram's source is sent as text, exactly as before, and one line is logged. A diagram mermaid cannot parse goes out the same way. A picture never delays a reply by more than 10 s per diagram.

```bash
TELEGRAM_MERMAID_CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  node node_modules/@deepseek-insight/telegram-bot/dist/index.js --bot default
```

## Commands

| Command | What it does |
|---|---|
| `/id` | print the chat id and your user id |
| `/new` | fresh session in the chat's current cwd (--coder: build it from bot-coder) |
| `/ws <path>` | set the cwd for the next /new (never moves a live session) |
| `/status` | is the agent running? |
| `/cancel` | stop the running turn |
| `/N` | answer the pending question with option 1 (/2, /3 …) |
| `/skills` | list the host's skills for this chat's session, or run one: /skills <name> [args] (ADR-0092) |
| anything else | a prompt — text, photo, or document |

The table is **pinned by test** to `src/commands.ts` (`COMMANDS`), the one list the menu, the `unknown command` hint and this README all read; `/N` is one menu row (`/1`). Bare `/skill-name` is not a skill invocation here — the door is `/skills <name> (ADR-0092 D4)`.

Photos ride inline as `prompt.images[]` (the agent sees them). Any other document is landed by DSI under `<workspace>/.telegram-inbox/<ts>/<name>` and its path is prepended to the prompt as `Attached files:` — the agent reads it with its own tools (D5). Telegram's 20 MB download cap applies.

## Many bots

One floor can run several Telegram bots — a different door for different people, each with only its own skills (ADR-0100). Each bot is **one process with its own token**, found by declaration like the first: nothing is scanned, nothing is remembered, a kill is never ambiguous.

### Declare them in `~/.dsi/settings.yaml`

```yaml
telegram:
  token: <the ONE bridge token — shared by every bot and both faces>
  bots:
    - name: relaywizard-bot     # the bot's name = its Telegram username, lowercased and hyphenated
      botToken: <token 1>
      allowUserIds: ["7349902759"]
    - name: ops                # a second door, for the ops group
      botToken: <token 2>      # never the same token twice: one Telegram token = one live bot
      allowUserIds: ["123456789"]
      agentPreset: bot-ops        # optional: the blueprint its sessions are built from; absent: bot-std (ADR-0108 D2)
```

`/new` takes one optional argument (ADR-0104 D5): `--coder` builds that one session from the sealed `bot-coder` blueprint instead of the bot's configured preset. Any other argument is answered with `usage: /new [--coder]` and creates nothing. The chat map never stores a preset — the next plain `/new` is the configured one again.

Every session this bot creates (`/new`, a first message, a lazy `/skills`) is born through the **telegram door**: the create body carries `door: telegram` and DSI records the birth in its registry, so the sidebar row wears a `bot` badge (ADR-0104). The bot never titles a session — the harness names it from the first message.

- **`bots[]` is mandatory — there is no flat block any more** (ADR-0100 D1 as amended 2026-12-06). A `telegram:` section with no `bots` key is a **config error** that prints the exact YAML to add: `telegram-bot has no bots list — wrap the block in bots:` … **Breaking for older installs:** wrap the flat `botToken` / `allowUserIds` in a `bots[]` entry and give the bot a real name. A bot may still be *called* `default` — it is then an ordinary named bot like any other.
- A bot's name is its Telegram username, lowercased and hyphenated (`Relaywizard_bot` → `relaywizard-bot`); it must match `^[a-z][a-z0-9-]{0,31}$` — it becomes a file name and a command-line token. A duplicate name, a duplicate token, or a bot without `botToken` / `allowUserIds` is a **config error**: `floor on` (and the bot) print one line naming the bot and exit 1.
- `bots: []` is an error too — zero bots is a config error.

### Start, stop, look — per bot

```bash
dsi-telegram                          # one row per declared bot (a `bot` column appears once there are two)
dsi-telegram on --bot relaywizard-bot  # start ONE bot — --bot is REQUIRED; bare `on` spawns nothing and names the declared bots
dsi-telegram off --bot relaywizard-bot # stop exactly that bot — no other bot's pid is ever touched
```

| | `bots[0]` (e.g. `relaywizard-bot`) | a later bot (`ops`) |
|---|---|---|
| command line | `node …/telegram-bot/dist/index.js --bot relaywizard-bot` | `… /dist/index.js --bot ops` — every bot carries `--bot` |
| status port, floor *k* | `4k90` | `4k92` for `bots[1]`, `4k93` … `4k97` for the next (seven bots per floor; `4k91` is WhatsApp's) |
| status body | `{…, bot: "relaywizard-bot"}` | `{…, bot: "ops"}` |
| chat map | `~/.dsi/telegram-chats.relaywizard-bot.json` | `~/.dsi/telegram-chats.ops.json` |
| log | `~/.dsi/logs/telegram-bot-<k>-relaywizard-bot.log` | `~/.dsi/logs/telegram-bot-<k>-ops.log` |
| allow-list | its own `allowUserIds` — a user on `ops` but not on `default` is `Not authorized.` on `default` |

`off --bot <name>` verifies the pid's command line carries **that** `--bot` name — uniformly, for every bot — so one bot's `--off` can never take another's. `on` / `off` **without `--bot`** exit 1 naming the declared bots and spawn nothing; `on --bot <name>` for a name that is not declared exits 1 naming the declared bots too. Another floor already running **the same bot** (same token) refuses, as before. The pre-amendment bare `~/.dsi/logs/telegram-bot-<k>.log` and `telegram-chats.json` files are history — nothing writes them now; nothing deletes them either.

### Skills per bot: a sealed preset

`agentPreset` names an agent preset the host lists (`GET /api/dsh/presets`). For a bot that must see **only its own skills**, the preset seals the skill scan: a `skill-filesystem` row with `includeDefaultRoots: false` and `customSkillDirs: [~/.dsi/skills/<bot-name>]`. With the flag false the scanner pushes neither the project roots nor `~/.dsh/skills` nor `~/.agents/skills` — the session's `/skills` shows exactly that folder, and `/ws` cannot get around it (the flag ignores the cwd). Every session the bot creates (`/new`, a first message, a lazy `/skills`) is built from it. With no `agentPreset` at all, the bot builds every session from the sealed `bot-std`, never the host default (ADR-0108 D2). The full recipe — the preset row, the marker skill, how to register the bundle, and how to prove the seal by catalog — is in the KB: `dev/kb/telegram/telegram-bridge.md`, *Many bots*.

## Forum topics: the reply stays in the topic

In a group switched to *Topics*, a message written inside a topic is answered **inside that topic** (ADR-0100 D5-R, amendment 2026-12-11). The bot keeps one note per chat — *the last topic this chat wrote in* — and the sender reads it at every send: the first message of a reply and a diagram picture carry `message_thread_id`, an edit of an already-sent message carries nothing (that call has no such field). A turn nobody asked for from Telegram (started on the web, forwarded by the turn watcher) goes to that same last topic. The note lives in the process only: after a restart the first such turn goes to **General**, until a topic message arrives. Private chats, groups without topics and General itself send exactly as before. If a topic was deleted, Telegram refuses the send, one line is logged (`topic rejected, sent without one (…)`) and the reply is sent once more with no topic — under General, never lost. One session per bot is unchanged: topics share the group's session. The boot log says `topic replies on (last topic per chat)`.

## Tests

```bash
pnpm test        # vitest, node environment — one suite per module
pnpm typecheck   # tsc --noEmit, NodeNext + strict
```

Module map: `index.ts` (the bot — socket, the pure router, the only wiring point), `reply-stream.ts` (the Telegram strategy around the shared turn loop), `markdown-telegram.ts` + `telegram-out.ts` (the rendered reply), `attachments.ts`, `commands.ts`, `floor-cli.ts` (the one command behind the skill). The platform-neutral half — `dsi-client`, `chat-map`, `turn-loop`, `slot` (the ONLY home of the port arithmetic), `status-listener`, `floor-plan` — lives in `packages/chat-bridge` (ADR-0098 D1) and is compiled into this package's `dist/chat-bridge/src/` at build time (amendment E1), so the npm tarball is self-contained.

Companion docs: ADR-0090 (the bot), ADR-0091 (the slot) and ADR-0093 (the second npm package) under `dev/architectural-decission/2026-12/`; KB `dev/kb/telegram/telegram-bridge.md`; `RELEASE.md` for the version history.
