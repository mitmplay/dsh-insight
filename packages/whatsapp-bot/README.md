# @deepseek-insight/whatsapp-bot

WhatsApp as a simple chat client for DeepSeek Harness agents — text, photos, documents — bridged **through DSI** exactly as the Telegram door is (ADR-0090 *The Side Door*, ADR-0098 *The Second Side Door*). The bot is an ordinary HTTP client of the routes the browser already uses (`/api/dsh/*`) plus the two guarded additions. It never talks to the DSH host itself.

> **Read this first.** This bot connects to WhatsApp with [Baileys](https://github.com/WhiskeySockets/Baileys), a reverse-engineered WhatsApp Web client — it is **not** an official WhatsApp product and is not supported by Meta. Automating a personal account is against WhatsApp's Terms of Service; the accepted risk is that **the number can be banned** (ADR-0098 §7). Use a number you can afford to lose, or your own with that knowledge. The bridge token, the allow-list and the floor's status port are the only things it exposes; it listens on nothing but `127.0.0.1`.

- Node-only ESM package, run as its own process beside DSI (ADR-0090 D7). DSI's Vite build does not bundle it; nothing under `src/` imports it. It ships as its **own npm package** — `@deepseek-insight/whatsapp-bot`, installed on its own (ADR-0093).
- One session per WhatsApp chat, persisted in `~/.dsi/whatsapp-chats.json`.
- **No edit loop.** While the agent works you see `typing…` (a presence refreshed every 8 s); the reply is **one final message**, quoted to yours, plus follow-ups when it is long (ADR-0098 D4).
- Replies are **rendered to WhatsApp's own markers**: `*bold*`, `_italic_`, `~strike~`, `` `code` ``, ``` fences; headings bold; lists, quotes, tables as text. Baileys 7 carries no formatting ranges, so marker characters that appear in the agent's *prose* are backslash-escaped (`a\*b`, `node\_modules`) to reach you literally; when WhatsApp rejects a send the same chunk is resent as plain text with one log line (ADR-0098 D6 as amended).
- The bot is a *declared citizen of its floor* (ADR-0091): floor k's bot answers its identity on `GET 127.0.0.1:4k91/`, is started detached by the `dsi-whatsapp` skill, and is found — never remembered. It lives beside the Telegram bot (4k90); the two never stop each other.

## Setup

### 1. Add the `whatsapp:` section to `~/.dsi/settings.yaml`

```yaml
whatsapp:
  allowJids: ["<your number>@s.whatsapp.net"]   # your WhatsApp JID — see step 3
  allowGroups: false                            # true = also answer inside a group when mentioned
telegram:
  token: "<random 48-hex secret>"                 # bearer for the two guarded DSI routes — SHARED with the Telegram door
```

The bridge token is the same `telegram.token` the Telegram door reads (ADR-0098 D3) — no second secret. If the `telegram:` section already exists, add nothing to it. `openssl rand -hex 24` makes a token.

### 2. Run — the sanctioned way is the `dsi-whatsapp` skill

Ask any session on the floor `/dsi-whatsapp`: bare shows the status table, `--on` starts this floor's bot, `--off` stops it. Behind the skill is ONE command (ADR-0091 / ADR-0098 D8):

```bash
dsi-whatsapp <status|on|off> [--slot k]    # installed (npm i -g) — bare = status
# in a checkout: pnpm --dir packages/whatsapp-bot floor <status|on|off> [--slot k]
```

`--on` reads the floor's own `DSI_UI` stamp, derives the slot, and spawns the bot **detached** — it outlives the terminal or agent session that started it — logging to `~/.dsi/logs/whatsapp-bot-<k>.log`.

### 3. Pair by QR (first boot only)

The first `on` for a floor has no credentials. The bot prints a QR to the terminal and logs one line naming the version and the raw string; **scan it with WhatsApp → Settings → Linked devices → Link with phone**. Only you can scan. The bot answers `GET 127.0.0.1:4k91/` only **after** the scan, so `on` may say the port did not answer within 5 s — that is the waiting state: read the log, scan, then run `status` again.

The credentials live in `~/.dsi/whatsapp-auth-<k>/` (mode 0700), one directory per floor — pair once per floor. A logout moves the directory aside to `…logged-out-<ts>` and the bot exits; the next `on` prints a fresh QR.

### 4. Find your WhatsApp JID

The gate comes first, so the JID has to be in `allowJids` before the bot will answer. It is `<your number>@s.whatsapp.net` — country code, no `+`: `+62 812…` → `62812…@s.whatsapp.net`. Put it in `allowJids`; once the bot is up, its `/id` reply confirms it (`your id: …`).

### 5. Install the bot (outside a checkout)

```bash
npm i -g @deepseek-insight/whatsapp-bot
dsi-whatsapp <status|on|off> [--slot k]
```

The npm tarball ships **compiled JavaScript in `dist/`**, with the shared bridge modules compiled inside it (`dist/chat-bridge/src/*.js`) — the package is self-contained and never depends on a published `chat-bridge` (ADR-0098 D1 amendment E1). `pnpm publish` runs the whole ritual by itself: `prepack` builds, `prepublishOnly` = typecheck → test → publint.

## Commands

| Command | What it does |
|---|---|
| `/id` | print the chat id and your WhatsApp id |
| `/new` | fresh session in the chat's current cwd |
| `/ws <path>` | set the cwd for the next /new (never moves a live session) |
| `/status` | is the agent running? |
| `/cancel` | stop the running turn |
| `/N` | answer the pending question with option 1 (/2, /3 …) |
| `/skills` | list the host's skills for this chat's session, or run one: /skills <name> [args] (ADR-0092) |
| anything else | a prompt — text, photo, or document |

The table is **pinned by test** to `src/commands.ts` (`COMMANDS`), the one list the router and the `unknown command` hint read; `/N` is one row (`/1`). There is no menu to declare — WhatsApp has none. Bare `/skill-name` is not a skill invocation here; the door is `/skills <name>` (ADR-0092 D4). A slash word that is not a command is never a prompt.

Photos ride inline as `prompt.images[]` (the agent sees them). Documents, audio and video are landed by DSI under `<workspace>/.telegram-inbox/<ts>/<name>` — the file route has one inbox for both doors (ADR-0098 D7 / R3) — and the path is prepended to the prompt as `Attached files:`. The 20 MB cap applies; a larger file is noted in the prompt, not downloaded. In a group the bot answers only when `allowGroups: true`, it is @mentioned, and the sender is allow-listed.

## Tests

```bash
pnpm test        # build (tsc + bundle-bridge) then vitest, node environment — one suite per module
pnpm typecheck   # tsc --noEmit, NodeNext + strict
```

Module map: `index.ts` (socket lifecycle + the router — the only wiring point), `auth.ts` (the credential directory), `qr.ts` (the QR render and version gate), `presence.ts` (the typing signal), `attachments.ts` (the media split), `markdown-whatsapp.ts` (the translator, pure), `whatsapp-out.ts` (the only `sendMessage` caller), `commands.ts` (the vocabulary), `floor-cli.ts` (the one command behind the skill). The neutral half both doors share is `packages/chat-bridge`.

Diagnosis: `WA_BAILEYS_LOG=info` routes Baileys' own log through `[whatsapp-bot] baileys <level>:` lines (default `warn`).

Companion docs: ADR-0098 (the second door), ADR-0090 (the choke point), ADR-0091 (the slot), ADR-0093 (the bot ships alone) under `dev/architectural-decission/2026-12/`; KB `dev/kb/whatsapp-bridge.md`; `RELEASE.md` for the version history.
