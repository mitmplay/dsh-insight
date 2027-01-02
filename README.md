<p align="center">
	<img src="https://raw.githubusercontent.com/mitmplay/dsh-insight/refs/heads/main/docs/images/dsi-insight-pich.png"></img>
</p>

<p align="center">
	<strong>Harness-bot</strong> — Harness on the go · <strong>DSI mobile client</strong>
</p>

<p align="center">
	<strong>DSI</strong> — A Different Style of Opinionated <strong>DSH web client</strong>
</p>

<p align="center">
Screenshot: Sidebar, Workspace-explorer, Agent, Glass-browser, Subagent
</p>
<p align="center">
<strong>A multi-agent workspace where you can see multiple agents and sub-agents working side by side, alongside non-conversational content, in resizable and zoomable multi-column panels:</strong>
</p>

<p align="center">
	(repo: dsh-insight / @deepseek-insight/dsi on npm — <strong>DSI</strong> is the name)
</p>

- **Web desk panels:** **Agent**, **Sub-agent**, **Workspace-explorer**, **Glass-browser**, **Terminal** — plus **Prompt**, **Skill**, **Plugin** and **Config** managers
- **Mobile doors (Harness-bot):** **Telegram** (`--tg`) and **WhatsApp** (`--wa`) — sealed **Ops** and **Coder** bots wired straight into your running floor

> [!NOTE]
> ["in a nutshell" - DSI](https://github.com/mitmplay/dsh-insight) puts multiple `Harness` conversations (**Agent** and **Sub-agent**) alongside **workspace**, **browser**, **terminal** and **management** panels **side by side** in resizable, zoomable columns — and extends the same live floor to your phone through **Harness-bot**.

# TL;DR

**DSI is both a web desk and a mobile front door for [DeepSeek Harness](https://github.com/mitmplay/dsh-insight).** At your laptop, every conversation (agents and sub-agents) sits side by side in resizable panels alongside a file explorer, terminals, a browser you can watch agents work in, your real Chrome, and managers for prompts, skills and plugins — all in one page. Away from your desk, **Harness-bot** reaches the same live floor over Telegram or WhatsApp through sealed blueprints: an **Ops bot** paired with `browse-url` to help crank through walled web apps (X, DeepSeek, Gmail, etc.), and a **Coder bot** for repo engineering over chat.

- **Nothing to configure to start.** One command fetches DSI, installs the sealed bot blueprints, starts the Harness host and the web desk together, and opens your browser. Both browser drivers are wired for your desk sessions from this one command — your real Chrome through `@opencode/browse` (once its CLI is installed) and the clean Glass browser (from the moment you open a Browser panel). Stop both with one Ctrl-C.
- **Three optional flags.** `--zai` wires in the GLM (Z.AI) provider if you have an account — leave it off otherwise. `--tg` opens the Telegram door after a one-time bot token and user-id setup. `--wa` opens the WhatsApp door the same way — its first run opens DSI's live **`/pair` QR screen** in your browser (or prints a copy-paste URL on SSH/OrbStack VMs) and walks you through next steps after you scan.
- **Multiple floors or split between your Mac and a VM?** Run a second local floor with one digit (`DSI_SLOT=2`), or keep the agent Harness in an OrbStack VM while your web desk and WhatsApp stay on your Mac (`dsi web`). See [Choose your setup](#choose-your-setup-local-multi-floor-or-host-and-vm).

# Quick start

```bash
npx -y @deepseek-insight/dsi@latest dsh --sync --zai
```

<details>
<summary><strong>Need a different Harness version? Pin it in front:</strong></summary>

```bash
DSH_VERSION=0.3.0-alpha.1 npx -y @deepseek-insight/dsi@latest dsh --sync
```

</details>

<details>
<summary><strong>Commands &amp; flags reference</strong></summary>

DSI has three commands — one for running everything on one computer, one for connecting to a Harness running somewhere else, and one for preparing a standalone/VM Harness:

| Command / Flag | What it does |
|---|---|
| `dsh --sync` | **All-in-one (same machine):** starts both the Harness engine (`dsh web`) and the DSI web desk together, keeps the login token synced automatically, and installs the bot blueprints — and wires the browser MCP rows (`browse` when its CLI is on `PATH`, glass always). One Ctrl-C stops both — the teardown signals the Harness's **whole process chain** (the `npx` layer a first run adds, included), then verifies the host port is free before exiting; anything left over is one loud line naming its pid |
| `web` | **Web desk only (connect to a running Harness):** starts DSI (plus optional `--tg`/`--wa`) and connects over HTTP to a Harness already running in another window or inside a VM. Never edits `~/.dsh` or overwrites another floor's saved login token |
| `dsh --blueprints [--zai] [--ov]` | **One-time Harness prep (on a standalone or VM Harness machine):** installs the sealed bot blueprints (and optional `--zai` / `--ov`) into `~/.dsh` — or into the slot's `~/.dsh-k` when `DSI_SLOT=k` is set, exactly like `--sync` — and exits; starts no web server and downloads no browser |
| `--port <n>` | Picks the Harness port on `127.0.0.1` — moves the spawned Harness on `dsh --sync`, or tells `web` which port to connect to |
| `--dsh-url <url>` | On `web`, connects to any Harness URL (e.g. `http://127.0.0.1:3080/?token=<TOK>` or `http://host.internal:3180/?token=<TOK>`). If `?token=` is in the URL, DSI extracts it automatically |
| `--token <token>` | Passes the Harness launch token. On `web`, keeps it in memory for this run only (never overwrites `~/.dsi/settings.yaml`). On `dsh --token`, saves it into `~/.dsi/settings.yaml` |
| `--zai` | **Optional (on the Harness machine: `dsh --sync` or `dsh --blueprints`).** Adds the GLM (Z.AI) provider to `~/.dsh`. Refused on `dsi web` so an attached desk never accidentally edits the wrong machine's `~/.dsh`. **No GLM account? Leave it off** |
| `--tg[=<name>]` | **Optional (one-time setup).** Installs `@deepseek-insight/telegram-bot` (matching this DSI release) and starts your declared Telegram bots once the desk is up — or just `<name>` |
| `--wa[=<name>]` | **Optional (one-time QR scan).** Installs `@deepseek-insight/whatsapp-bot` (matching this DSI release) and starts your declared WhatsApp bots once the desk is up — or just `<name>`. Unpaired bots open the live `/pair?bot=<name>` QR screen (or print a copy-paste URL on SSH/OrbStack VMs) |
| `--voice` | **Optional (one-time setup).** Installs `whisper-cpp` and `ffmpeg` via Homebrew when missing, downloads the whisper model into `~/.dsi/models/`, runs a speech smoke test — idempotent, nothing downloads unless you pass it. `--tg`/`--wa` print one hint when voice notes are off; they never install it. The same engine serves the desk's microphone (ADR-0156, ADR-0158 D1) |
| `--tls[=<hostname>]` | **Optional (the desk over https — the phone's microphone needs the padlock).** Installs `xcaddy` (`go install`; `brew install go` first when Go is missing), builds Caddy with the Dynu DNS module into `~/.dsi/bin`, writes the `tls` block into `~/.dsi/settings.yaml` (the basic-auth password is printed once, here, and never again) and a Caddyfile into `~/.dsi/caddy` that fronts the DSI page only. `DYNU_API_KEY` must be exported — it is read from the environment and never written to disk. On `--sync` it starts Caddy with the pair and prints the `https://` URL once the page answers. Floor 1 only (`DSI_SLOT` unset). Nothing is installed or built without this flag (ADR-0158 D4–D7) |
| `DSI_SLOT=2` *(env)* | Adds a second floor on the same machine with one digit — picks non-colliding ports for the web desk, Harness, Glass helper, and bots automatically, and gives the floor its own homes (`~/.dsi-2`, `~/.dsh-2`). **One Vite dev floor per checkout** (both `dsh --sync` and `web`): a `--dev` boot is refused, exit 64 naming the holder, when another `--dev` floor already runs from the same folder; a built floor (`dsh --sync` without `--dev`) is always admitted beside it (ADR-0141 D4) |

</details>

### Voice on the desk

Click the **Mic** beside the paperclip, speak, click **stop** — the sentence lands in the draft at the cursor, *unsent*; you read it, then press Enter yourself (ADR-0158 D3). Nothing is dispatched for you. A recording stops by itself at three minutes. The transcript is produced on the floor's own machine by the same whisper engine the bots use — nothing leaves the computer — so run `dsi dsh --voice` once before the first use: it installs the engine and the model, and the Mic's popover names that command when the engine is off. On the desk at `http://localhost:…` the microphone works as is. On the phone it does not: a browser gives a microphone only to an `https://` page, so the floor needs a padlock — run `dsi dsh --tls` once with `DYNU_API_KEY` exported (see the flag above), then open the desk at your hostname; the Mic's popover says exactly this on a plain-`http` origin. The bot-side voice notes are documented under [Telegram → Voice notes](#voice-notes).

# Harness-bot — Harness on the go

Telegram (`--tg`) and WhatsApp (`--wa`) are not separate chatbots bolted beside DSI — they are **mobile doors into the same running floor**. Both adapters speak the same `/api/dsh/*` routes the web desk uses, so a conversation you start from your phone appears live in DSI's sidebar with a `bot` badge (while keeping its normal auto-generated title), and you can watch it stream or take over from your laptop at any point.

Every bot builds its sessions from a **sealed blueprint** rather than your whole global skill shelf. Each `dsi dsh --sync` start installs and verifies the shipped blueprints automatically before any bot opens (if your Harness runs separately in a VM, run `dsi dsh --blueprints` once on the Harness machine), so a phone session only sees the exact skills meant for its job:

<details>
<summary><strong>What bots we build on top of DSI (Ops, Coder & Standard)</strong></summary>

Instead of giving a chat window every tool and skill on your machine, Harness-bot splits mobile work into clear roles. Each blueprint seals its skill root to `~/.dsi/skills/<blueprint>/` so a bot session never drifts into your open `~/.agents/skills` shelf:

| Bot role (`agentPreset`) | Intent | How you use it | Sealed skill shelf |
|---|---|---|---|
| **Ops bot** (`bot-ops`) | An assistant that pairs chat with `browse-url` (your real, logged-in Chrome via `@opencode/browse`) to help crank through walled web apps — e.g. **X, DeepSeek, Gmail**, and other authenticated dashboards — plus day-to-day floor operations. Reads, searches, drafts and screenshots freely in your browser, and hands back anything irreversible (login, 2FA, posting, sending, paying). | Bind a bot with `agentPreset: bot-ops` in `~/.dsi/settings.yaml`. On Telegram, also carries watchable hand-off (`tool-dispatch`) to delegate work to a peer bot in a shared group while you watch the exchange. | `browse-url`, `dsi-telegram`, `dsi-whatsapp`, `dsi-settings` *(+ optional global skills when present)* |
| **Coder bot** (`bot-coder`) | A dedicated coding agent over chat — architecture decisions, specs, task execution and root-cause analysis against your repositories. Release, publish and mirror skills (`dsi-bump-up`, `dsi-publish`, `dsi-sync`) stay off the sealed shelf on purpose, and it has no cross-bot dispatch tool. | Send `/new --coder` in any chat to spin up one coding session (your next plain `/new` returns to the bot's default blueprint), or bind a dedicated bot with `agentPreset: bot-coder`. | `dsi-adr`, `dsi-spec`, `dsi-spcheck`, `dsi-task`, `dsi-rca`, `browse-url` *(+ optional global skills when present)* |
| **Standard bot** (`bot-std`) | The sealed fallback for any bot declared without an `agentPreset` — a lightweight general assistant over chat that still never falls back to the unsealed host default (`standard`). | Automatic whenever `agentPreset` is omitted in settings. | `browse-url` |

**Shared across both Telegram and WhatsApp:**

- **One command set:** `/new`, `/new --coder`, `/ws <path>`, `/status`, `/cancel`, `/skills`, `/id`, `/ctx`, `/notebook`, plus `/1`, `/2`… to answer agent questions.
- **The notebook (ADR-0133):** a long-running chat keeps its goal outside the conversation. `/notebook on` stamps one line on every prompt telling the agent to read `GOAL.md` and `STATE.md` in the workspace; after each reply the bot measures the session's context from the ledger, and at the threshold (`notebook.rotateAtPercent`, default 40) it asks the old session to write `STATE.md`, opens a fresh session in the same cwd, and logs the decision under `~/.dsi/notebook/`. `/ctx` shows the load; `/ctx rotate` forces it. Set `notebook.contextWindow` in `~/.dsi/settings.yaml` (the wire carries no window — without it the bot reports tokens only and never rotates by itself). The writing discipline is the `notebook` skill on the ops bot's shelf.
- **Diagrams arrive as pictures:** a mermaid block in a reply is rendered on the Face machine's Chrome and sent as a photo after the text (same rule on both doors, ADR-0125).
- **Text, photos and documents:** vision-capable models see photos directly; if the active model cannot read images, the bot tells you honestly, saves the file into the workspace, and asks the agent again by path.
- **Many bots on one floor:** declare multiple Telegram bots (`telegram.bots[]`) and up to seven WhatsApp numbers (`whatsapp.bots[]`) — each with its own blueprint, allow-list and chat map.
- **Traceable back at your desk:** every bot-born session carries a `bot` badge in DSI's sidebar, and WhatsApp prompts include a `[crid:<id>]` origin line in the transcript so you can tell phone prompts from desk prompts at a glance.
- **Platform-native replies:** Telegram streams live edits in HTML, renders Mermaid diagrams as photos via local Chrome, and routes forum-topic replies back into the same topic; WhatsApp shows `typing…` presence, formats replies natively, supports a shared-inbox wake word (`privateMessage: allow | mention | disabled` with `wakeupBot`) when a bot shares your personal number, and understands contact-list `@` mention chips on text and media alike.

</details>

## Telegram (`--tg`)

```bash
npx -y @deepseek-insight/dsi@latest dsh --sync --zai --tg
```

`--tg` and `--wa` also open the Face MCP door for **your own desk session**: the bootstrap writes the `mcp-server-dsi` row into the active profile (`~/.dsh/profiles/web/cordis.patch.yml`), so `/dsi-telegram` and `/dsi-whatsapp` work from the desk — on `dsi web` (attaching to a running Harness), restart `dsh web` once after the first `--tg`/`--wa` run.

Telegram needs two one-time values only you can create: a bot token from [@BotFather](https://t.me/BotFather) and your own Telegram user id (so nobody else can drive your agents). Set them up **once**, and `--tg` handles every start after that:

1. In Telegram, message **@BotFather** → `/newbot` → copy the token.
2. Message [@userinfobot](https://t.me/userinfobot) → copy your `Id`.
3. Add a `telegram:` block to `~/.dsi/settings.yaml` (created on your first run). Declare each bot under `bots[]` by its Telegram username, lowercased and hyphenated — top-level `dsitoken` (the shared bridge secret directly above `telegram:`) is **auto-generated on DSI boot** (older configs migrate automatically on restart). Set `agentPreset` to `bot-ops` or `bot-coder`, or omit it to use the sealed `bot-std` default:

<details>
<summary><strong>Telegram Settings</strong></summary>

```yaml
dsitoken: "<auto-generated 48-hex secret>" # bearer for two guarded DSI routes (auto-minted on boot)
telegram:
  bots:
    - name: my-bot                 # your bot's Telegram username, lowercased, hyphenated
      agentPreset: bot-ops         # optional: bot-ops | bot-coder | omit for bot-std
      botToken: "1234567890:AA..." # from @BotFather
      allowUserIds: [123456789]    # your Telegram USER id
```

</details>

`--tg` installs `@deepseek-insight/telegram-bot` globally the first time (you watch it run), reads `telegram.bots[]`, and starts every declared bot once the page answers — following `DSI_PORT` / `DSI_SLOT` automatically so a second floor gets its own bot slots. Start a single bot with `--tg=<name>`. Invalid settings print one clear warning quoting the parser and boot the floor without the bot. Bots run detached so Ctrl-C on the floor leaves them up; check status with `dsi-telegram` (or `/dsi-telegram` at the desk once the `mcp-server-dsi` row is in your profile — `--tg`/`--wa` or `dsi dsh --blueprints` writes it) and stop one with `dsi-telegram off --bot <name>`. Full command list and manual controls live in the `@deepseek-insight/telegram-bot` README on npm.

### Voice notes

A voice (push-to-talk) note is transcribed on the bot host — nothing leaves the machine — and the transcript replaces the file in the prompt as `Voice note (N s): "…"` (ADR-0126 D3). A note that cannot be heard answers `Voice note could not be transcribed (<reason>)`; when the reason is `engine-missing` or `model-missing` the line ends with `— send /voice to enable voice`, and `/voice` replies with what is off and the command to run: `voice notes: off — <detail>. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)`. The bot's boot block prints the same status — `[telegram-bot] voice: on (whisper-cli, model ggml-base.bin)` or `off — <detail>; run: dsi dsh --voice`. The desk has a microphone of its own over the same engine — see [Voice on the desk](#voice-on-the-desk).

Install once, before anything boots: `dsi dsh --voice` (also accepted on `--sync`, `--blueprints` and `web`). It installs the engine, downloads `ggml-base.bin` (pinned sha256) into `~/.dsi/models/`, and proves the chain on a spoken clip — `dsi dsh: voice notes ready — smoke heard "…"`. Without Homebrew it prints one line with the command for your platform: macOS `brew install whisper-cpp ffmpeg`; Debian/Ubuntu `sudo apt-get install ffmpeg whisper-cpp` (the binary is `whisper-cpp`; other distros: whisper.cpp and ffmpeg from your package manager). A `--tg`/`--wa` launch on a machine where voice is off prints one hint — `dsi dsh: voice notes are off — <detail>. Run: dsi dsh --voice` — and never installs.

## WhatsApp (`--wa`)

```bash
npx -y @deepseek-insight/dsi@latest dsh --sync --zai --wa
```

WhatsApp opens the same mobile door on **your own WhatsApp number**, with two differences worth knowing upfront:

- **Unofficial client.** The bot connects through [Baileys](https://github.com/WhiskeySockets/Baileys), a reverse-engineered WhatsApp Web client — not an official Meta product. Automating a personal account is against WhatsApp's Terms of Service and **the number can be banned**. Use a dedicated number, or your own knowing that risk.
- **One-time QR scan in your browser.** A launcher cannot scan for you, so `--wa` starts an unpaired bot in a three-minute pairing window and opens DSI's live **`/pair?bot=<name>`** QR page on desktop hosts (or prints an explicit copy-paste URL hint on OrbStack VMs, SSH, headless Linux, or `DSI_NO_BROWSER=1`). The QR refreshes automatically every ~20 s; once scanned, `/pair` switches to a guided next-steps checklist (`/dsi-whatsapp`, `/id`, `allowJids`, and the `@` mention wake rule). Every later `--wa` starts directly from the saved credentials.

Setup is once per floor:
1. Add `whatsapp:` to `~/.dsi/settings.yaml` (top-level `dsitoken` directly above `telegram:` is the shared bridge secret — **auto-generated on DSI boot** and before `pair`/`on` spawns; older configs migrate automatically on restart). List one entry per WhatsApp number under `whatsapp.bots[]`; quote phone numbers so YAML keeps them as strings:
2. Start the floor with `--wa` — it installs `@deepseek-insight/whatsapp-bot` the first time and brings the bot up once the page answers:
3. Send `/id` to the bot from your phone — when it replies with your id, the door is open.

If the bot is not paired yet, the terminal opens a three-minute pairing window and launches DSI's live QR page on desktop hosts (or prints a copy-paste URL hint on SSH / OrbStack VMs / headless hosts, with the log file always available as fallback):
```
dsi dsh: --wa — whatsapp-1 is not paired: starting it for the QR — scan within 3 minutes
pairing (slot 1, bot whatsapp-1, pid 4242, log ~/.dsi/logs/whatsapp-bot-1-whatsapp-1.log) — opened QR in browser: http://localhost:5174/pair?bot=whatsapp-1 (scan within 3 minutes)
```
On SSH or headless Linux VMs (such as OrbStack `ssh debian@orb`), the CLI skips `xdg-open` and prints the exact URL to paste into your host browser. Scan the live QR in **WhatsApp → Settings → Linked devices → Link a device** (or inspect the fallback log `cat ~/.dsi/logs/whatsapp-bot-1-whatsapp-1.log`). With multiple unpaired bots, bare `--wa` pairs one per run and prints the command for the rest (`/dsi-whatsapp --pair --bot <name>`), or target one with `--wa=<name>`.

Credentials persist per floor in `~/.dsi/whatsapp-auth-<k>/` so scanning is a one-time step. Like Telegram, bots stay detached across Ctrl-C; check them with `dsi-whatsapp` (or `/dsi-whatsapp` at the desk once the `mcp-server-dsi` row is in your profile — `--tg`/`--wa` or `dsi dsh --blueprints` writes it) and stop one with `dsi-whatsapp off --bot <name>`. **The floor must be running** when using manual commands (`dsi-whatsapp …`, `/dsi-whatsapp …`), because they read the floor's address from the live page. Full command table and multi-number pairing details live in the `@deepseek-insight/whatsapp-bot` README on npm.

<details>
<summary><strong>WhatsApp Settings</strong></summary>

```yaml
dsitoken: "<auto-generated 48-hex secret>" # shared bridge password (auto-minted on boot)
whatsapp:
  wakeupBot: "@"                   # optional: wake character for privateMessage: mention (must be quoted)
  bots:
    - name: whatsapp-1             # add more with /dsi-whatsapp --pair --bot <name> (or --wa=<name>)
      agentPreset: bot-ops         # optional: bot-ops | bot-coder | omit for bot-std
      privateMessage: mention      # optional: mention (default) | allow | disabled (shared inbox)
      allowJids: ["628123456789"]  # your WhatsApp number, country code first, no "+"
      allowGroups: false           # true = also reply in a group when @mentioned
```

Only numbers in `allowJids` may drive your agents; anyone else gets `Not authorized` (the long `"…@s.whatsapp.net"` JID form also works, and an older flat `whatsapp:` block is lifted into `whatsapp.bots[]` automatically on the first pair).
</details>

# What you get

Each surface below is a panel you can open, resize and combine with the others:

<details>
<summary><strong>Sidebar</strong></summary>
<p>The sidebar is DSI's list of every conversation on this floor, kept in one slim rail so agents stay findable at a glance. Type a few letters to filter by session name, jump to a day with the date picker, tuck sub-agents out of sight when the list gets busy, and flip to the scheduler view to see what is queued to run later. When you need the full width for panels, the whole rail folds away and comes back with one key.</p>
<img src="https://raw.githubusercontent.com/mitmplay/dsh-insight/refs/heads/main/docs/images/dsi-insight-1.sidebar.png"/>
</details>

<details>
<summary><strong>Macros (<code>!</code>)</strong></summary>
<p><code>!</code> works the same way, but choosing a prompt runs it right away instead of filling the input. Save the prompts you use every day as macros, and routines like a code review or a session summary become a single short line. Use <code>?</code> when you want to look first, and <code>!</code> when you already know what you want.</p>
<img src="https://github.com/mitmplay/dsh-insight/blob/main/docs/images/dsi-insight-8.ac-macro.png?raw=true"/>
</details>

<details>
<summary><strong>Autocomplete (<code>?</code>)</strong></summary>
<p>Type <code>?</code> followed by a few letters, for example <code>?commit</code>, and a small list appears showing the prompts you have saved before, best match first. Choosing one puts its text into the input, so you can read it and change a detail before sending. It keeps you from typing the same long prompts over and over, and from trying to remember where you saved them.</p>
<img src="https://raw.githubusercontent.com/mitmplay/dsh-insight/refs/heads/main/docs/images/dsi-insight-8.ac-complete.png"/>
</details>

<details>
<summary><strong>Prompt Manager (<code>/dsi-prompts</code>)</strong></summary>
<ul><li><code>/dsi-prompts</code> — Open prompt manager</li></ul>
<p>The prompt manager is where your saved prompts live, so the <code>?</code> and <code>!</code> tricks above always have something to find. Search across everything you have kept, open a prompt to tweak its wording, flag the ones you use daily as macros, and send a keeper straight back into the input with one click. A prompt you were proud of today becomes a shortcut tomorrow.</p>
<img src="https://github.com/mitmplay/dsh-insight/blob/main/docs/images/dsi-insight-7.prompt-manager.png?raw=true"/>
</details>

<details>
<summary><strong>Plugin Manager (<code>/dsi-plugins</code>)</strong></summary>
<ul><li><code>/dsi-plugins</code> — Open plugin manager</li></ul>
<p>Plugins add whole features to DSI — the plugin manager shows what is on the rack. A simple install tab lists what you can add, uninstall lists what is already on, and each row shows the plugin's state so you always know what is running. You never touch a config file to add or remove one.</p>
<img src="https://github.com/mitmplay/dsh-insight/blob/main/docs/images/dsi-insight-7.plugin-rack.png?raw=true"/>
</details>

<details>
<summary><strong>Skill Manager (<code>/dsi-skills</code>)</strong></summary>
<ul><li><code>/dsi-skills</code> — Open skill manager</li></ul>
<p>Skills are the instructions your agents can follow, and this panel is their shelf. Browse what is installed group by group, tick the ones you want gone, and anything you remove can come back later. If a skill stopped being useful, it is two clicks away from being off the shelf.</p>
<img src="https://github.com/mitmplay/dsh-insight/blob/main/docs/images/dsi-insight-7.skill-shelf.png?raw=true"/>
</details>

<details>
<summary><strong>Terminal (<code>/dsi-terminal</code>)</strong></summary>
<ul><li><code>/dsi-terminal</code> — Open a terminal session</li></ul>
<p>One terminal is rarely enough when agents are working, so this one opens several, each in its own tab. Open a tab per task, keep a long build running in the background, and your tabs survive a page refresh — come back and they are still there. When a session has ended, the tab tells you instead of leaving you to guess.</p>
<img src="https://github.com/mitmplay/dsh-insight/blob/main/docs/images/dsi-insight-9.terminall.png?raw=true"/>
</details>

<details>
<summary><strong>Workspace explorer</strong></summary>
<p>The workspace explorer is DSI's window into the folder your agents are working in. Click the workspace chip at the top of a conversation — or a file name in one of the assistant's replies — and the panel opens with that file ready. A directory tree shows the whole project, every opened file keeps its own tab so several can sit side by side, and files your agents have changed are marked in the tree, so the work is visible at a glance. One click turns any tab into a before-and-after diff when you want to see exactly what was edited.</p>
<img src="https://github.com/mitmplay/dsh-insight/blob/main/docs/images/dsi-insight-5.ws-explorer.png?raw=true"/>
</details>

<details>
<summary><strong>Glass browser</strong></summary>
<p>The Glass browser is a real browser living inside DSI. While you work, agents build and change DSI itself — plugins, panels, settings — and instead of telling you "it's done", they can prove it: the work runs right there in the Glass panel, and you watch it live. If a plugin breaks, you see exactly what broke with your own eyes instead of trusting a green test report — the browser is the receipt. It is a clean, disposable browser: none of your logins, none of your bookmarks — perfect for checking DSI's own work and for opening any ordinary web page in a panel.</p>
<img src="https://raw.githubusercontent.com/mitmplay/dsh-insight/refs/heads/main/docs/images/dsi-insight-3.glass-browser.png"/>
</details>

<details>
<summary><strong>Your real Chrome (<code>@opencode/browse</code>)</strong></summary>
<p>Some things a clean browser simply cannot do: read a page you are logged into, crank through walled web apps like <strong>X, DeepSeek, or Gmail</strong>, or test with the extensions you actually use. For that — both at the web desk and behind the <strong>Ops bot</strong> (<code>bot-ops</code>) over Telegram or WhatsApp — DSI can drive <strong>your real Chrome</strong> through a small helper called <code>@opencode/browse</code>. It works per Chrome profile: install the tiny <strong>browse extension</strong> in the profile you want to hand over, pair it once with a code (the agent prints one, you paste it at Extensions menu → browse → Options → "Pair with a code"). DSI's bootstrap writes the `browse` MCP row for you on every `dsh --sync` / `dsh --blueprints` (and says so in its output), so the pairing click is the only step that is yours. From then on agents can open tabs, read, click and screenshot in that profile — with your logins, as you. Because it is genuinely you behind the wheel, agents read freely but hand anything irreversible (sending, posting, buying, deleting) back to you first.</p>
<p><strong>Which browser gets used? Once both drivers are wired, you don't have to choose — the skills do it for you.</strong> Each way of driving a browser has a skill with its own intent cues: say "on the glass", "in a glass panel" or nothing at all about Chrome and <code>glass-url</code>/<code>glass-dsi</code> take the clean Glass browser; say "in my Chrome", "logged in as me" or name one of your Chrome profiles and <code>browse-url</code> takes the real one via <code>@opencode/browse</code>. A profile name picks <em>which</em> Chrome person is driven (each paired profile is a separate identity, recorded in a small local registry); when both browsers would fit and the prompt is silent about anything irreversible, the agent asks you once which one it should be — it never guesses with your real Chrome.</p>
</details>

# Included skills
Skills ship with DSI and are ready in your desk sessions (and linked selectively into the sealed bot blueprints):

- Coding agents (`bot-coder` & desk): `/dsi-adr`, `/dsi-spec`, `/dsi-spcheck`, `/dsi-task`, `/dsi-rca`
- Browsers (`bot-ops` & desk): `/browse-url` (your real Chrome via `@opencode/browse`), plus `/glass-url`, `/glass-dsi`, `/glass-dsh` (the clean Glass browser), and `/dsi-browse-setup` (the one-time Chrome pairing)
- Mobile doors: `/dsi-telegram`, `/dsi-whatsapp` — the door follows the desk: a session on desk *k* manages floor *k*'s bots by default, and `--slot k` names another floor on purpose (ADR-0137 The Multi-Door, ADR-0138 The Face Picker)
- Integration helper for [OpenViking](https://openviking.ai/): `/dsi-ov-setup`

# Choose your setup (local, multi-floor, or Host and VM)

Before picking a command, there is **only one mental model to know**:

- **DSH (the Harness engine)** runs your agents, shell commands, plugins, and workspaces — it owns **`~/.dsh`**.
- **DSI (the Web desk + phone bots)** is the page in your browser plus Telegram/WhatsApp (`--tg`/`--wa`) — it owns **`~/.dsi`**.

> **The golden rule:** **each machine owns its own folder; across machines, DSH and DSI talk over HTTP only.**
> - Running **both on one computer** → use `dsi dsh --sync`. Both folders sit side by side, so everything works locally (settings, plugins, skills, restarts).
> - Running **DSH and DSI on different machines** (or opening a second DSI window against a running DSH) → start `dsh web` on the DSH machine and `dsi web` on the DSI machine. Because `dsi web` only attaches over HTTP, it **never edits `~/.dsh` on its own disk** and **never overwrites another floor's saved login token** — so clicking Plugins, DSH Settings, or Restart on one machine can never accidentally break the other.

## Which setup am I? Pick by what you want to keep apart

| # | Your situation | Where DSH runs | Where DSI (+ `--tg`/`--wa`) runs | Recipe |
|---|---|---|---|---|
| # | Your situation | Where DSH runs | Where DSI (+ `--tg`/`--wa`) runs | Home (settings, pairings, logs) | Recipe |
|---|---|---|---|---|---|
| **1** | **Just me, one machine** — simplest way to start | Your computer (`:3180`) | Your computer (`:5174`) | `~/.dsi` | [Setup 1](#setup-1-all-in-one-on-one-machine) |
| **2** | **Two separate workspaces on one machine** — own Harness, own bots, own home, nothing shared | Your computer (`:3280`) | Your computer (`:5274`) | `~/.dsi-2` | [Setup 2](#setup-2-second-independent-floor-on-one-machine) |
| **3** | **Nine windows, one Harness** — save RAM and share one plugin set | Your computer (`:3180`) | DSI pages on `:5274`, `:5374`, … (`DSI_SLOT=2…9`) | one `~/.dsi-k` per desk | [Setup 3](#setup-3-nine-dsi-windows-sharing-one-harness) |
| **4** | **Split: DSH in OrbStack VM, DSI + `--wa` on your Mac** — keep agent shell/code sandboxed in Linux while Chrome, `/pair` QR, and WhatsApp stay on your Mac | OrbStack VM (`:3080`, auto-forwarded to Mac) | Host Mac (`:5174`, or `:5274` with `DSI_SLOT=2`) | [Setup 4](#setup-4-dsh-in-an-orbstack-vm-dsi-and-whatsapp-on-your-mac) |
| **5** | **Split: DSH on your Mac, DSI + `--wa` in OrbStack VM** — keep your main Harness on Mac while running a separate desk/bot inside a VM | Host Mac (`:3180` with `--trusted-host`) | OrbStack VM (`:5174`, auto-forwarded to Mac browser) | [Setup 5](#setup-5-dsh-on-your-mac-dsi-and-whatsapp-in-an-orbstack-vm) |
| **6** | **Whole floor inside a VM, visible Glass browser on your Mac** — both DSH and DSI sandboxed in the VM, only the visible browser window lives on your Mac screen | OrbStack VM | OrbStack VM (Glass helper on Mac `:8115`) | [Setup 6](#setup-6-whole-floor-in-a-vm-visible-glass-browser-on-your-mac) |

---

### Setup 1: All-in-one on one machine

The default — one command starts DSH (`:3180`), DSI (`:5174`), and any mobile doors you ask for. One Ctrl-C stops both:

```bash
npx -y @deepseek-insight/dsi@latest dsh --sync --zai --tg --wa
```

### Setup 2: Second independent floor on one machine

Need a second, completely isolated floor beside a running one? Add **`DSI_SLOT=2`** — one digit shifts every port cleanly so the two floors never collide:

```bash
DSI_SLOT=2 npx -y @deepseek-insight/dsi@latest dsh --sync --zai --tg --wa
```

On one machine, the middle digit *k* of every port is the floor number — and, since ADR-0136, of its **home** too: floor *k* keeps its settings, `dsitoken`, pairings, chat maps, logs and sqlite files under `~/.dsi-k`, so two floors can never pair the same number or write one database (the bare floor stays `~/.dsi`, byte for byte):

| Floor | DSH Harness | DSI Web desk (build / dev) | Glass helper | Home |
|---|---|---|---|---|
| **DSI-1** *(default)* | `3180` | `5174` / `5175` | `8115` | `~/.dsi` · Harness `~/.dsh` |
| **DSI-2** (`DSI_SLOT=2`) | `3280` | `5274` / `5275` | `8215` | `~/.dsi-2` · Harness `~/.dsh-2` |
| **DSI-3** (`DSI_SLOT=3`) | `3380` | `5374` / `5375` | `8315` | `~/.dsi-3` · Harness `~/.dsh-3` |

A new floor's home starts **empty** — nothing migrates: its first `--wa` pairs fresh (`dsi: floor 2 has its own home ~/.dsi-2 — empty on first run`), and the heavy read-only assets (`models/`, `bundles/`) are looked up in `~/.dsi-k` first and fall back to the shared `~/.dsi`.

The **Harness** follows the digit too (ADR-0141): floor *k* keeps its sessions, profile, plugins and keys under `~/.dsh-k` (`DSH_HOME`, set by the slot sugar; a typed value wins), so two floors never list one conversation store. That home is a **greenfield boot** — no key is copied from `~/.dsh`: supply one with `ZAI_API_KEY=…`, a `.env` in `~/.dsh-k`, or the settings page (`dsi: floor 2 has its own harness home ~/.dsh-2 — greenfield boot, nothing copied`). A built floor also needs `build/` in the checkout (`pnpm build first`, exit 64 when missing); `--dev` on slot ≥ 2 is admitted only while no other `--dev` floor holds that checkout — in practice when slot 1 there runs the built page.

*(Long form of `DSI_SLOT=2` if you ever want to override individual ports: `DSI_PORT=5274 DSH_PORT=3280 GLASS_PORT=8215 npx -y @deepseek-insight/dsi@latest dsh --sync --zai` — use `DSI_PORT=5275` for `--dev`.)*

*In releases before 0.23.3 the brain was `9515 + 10000·(k−1)`; an install that must keep it sets `GLASS_PORT=9515` (ADR-0134).*

### Setup 3: Nine DSI windows sharing one Harness

Already running DSI-1 on `:3180` and want more windows (or a separate WhatsApp desk per number) connected to that **same** Harness? Each extra window is one floor: `DSI_SLOT=k` moves its page to `:5k74`, its bots' ports and — its own home `~/.dsi-k` (ADR-0136 The Home Slot). Use **`dsi web`** per window (not `dsh --sync`, which would try to start a second Harness on `:3180`):

```bash
# one recipe per desk — k = 2 … 9; the first --wa of a new floor pairs FRESH (its home starts empty)
DSI_SLOT=2 DSH_PORT=3180 npx -y @deepseek-insight/dsi@latest web --wa   # desk 2 → :5274, home ~/.dsi-2
DSI_SLOT=3 DSH_PORT=3180 npx -y @deepseek-insight/dsi@latest web --wa   # desk 3 → :5374, home ~/.dsi-3
```

Each desk reads the shared Harness's login token, talks to `:3180` over HTTP without touching `~/.dsh`, never restarts DSI-1, and — a desk on slot *k* reads its own `~/.dsi-k` (ADR-0136): its bots, pairings and logs are that floor's alone. The Harness holds **one door per floor** (ADR-0137 The Multi-Door): `--tg`/`--wa` or `dsi dsh --blueprints` on the Harness machine writes a row for every `~/.dsi-k` it finds, so a session on desk *k* reaches floor *k*'s bots by default and `--slot j` names another floor on purpose (ADR-0138 The Face Picker). **The real Chrome is carried by floor 1's door only (ADR-0137 D3)** — `dsi-k` doors serve the bots, and `browse` on them answers with the door that carries Chrome. *(A session on desk *k* manages floor *k*'s bots by default; to name another floor on purpose, pass `slot: 2` / `--slot 2`.)*

A slot-*k* `web` desk does not take the slot's `~/.dsh-k`: the Harness it attaches to is not its own, so the digit fills only its ports and `~/.dsi-k` — its disk-side reads the `DSH_HOME` it is handed (default `~/.dsh`), and the startup line names that home (ADR-0141 D1, verb-scoped).

### Setup 4: DSH in an OrbStack VM, DSI and WhatsApp on your Mac

Run agents safely inside a Linux VM (or test a new DSH release candidate like `0.3.0-rc.4`) while keeping the DSI desk, desktop Chrome `/pair` QR screen, and WhatsApp credentials on your Mac. OrbStack automatically forwards the VM's port `3080` to your Mac's `127.0.0.1:3080`.

**Step 1 — Inside the VM (once, only needed if you use `--tg` or `--wa`):** install the sealed bot blueprints into the VM's `~/.dsh`:
```bash
DSH_VERSION=0.3.0-rc.4 npx -y @deepseek-insight/dsi@latest dsh --blueprints
```
*(Drop `DSH_VERSION=...` to use DSI's default pinned Harness version; add `--zai` here if the VM Harness needs the Z.AI provider.)*

**Step 2 — Inside the VM:** start DSH with `DSI_UI` pointing at your Mac DSI desk (so `/dsi-whatsapp` and `/dsi-telegram` talk to your Mac over `/api/mcp`) and copy the printed `http://127.0.0.1:3080/?token=<TOK>` URL (or just `<TOK>`):
```bash
DSI_UI=http://host.internal:5274 npx @deepseek-ai/dsh@0.3.0-rc.4 web
```
*(Use `http://host.internal:5174` if you omit `DSI_SLOT=2` on your Mac, or `5275`/`5175` when running `dsi web --dev`.)*

**Step 3 — On your Mac:** connect DSI + WhatsApp to the VM over HTTP. Add `DSI_SLOT=2` if you already have a local DSI-1 running on your Mac (`:5174`), or omit `DSI_SLOT=2` if this is your only DSI:
```bash
# Option A: paste the VM's printed launch URL directly (easiest)
DSI_SLOT=2 npx -y @deepseek-insight/dsi@latest web --dsh-url 'http://127.0.0.1:3080/?token=<TOK>' --wa

# Option B: pass the port and token as env vars
DSI_SLOT=2 DSH_PORT=3080 DSI_AUTH_TOKEN=<TOK> npx -y @deepseek-insight/dsi@latest web --wa
```

On startup, DSI prints a single confirmation line showing its version and which Harness it connected to (for example `dsi web v0.19.x: serving http://127.0.0.1:5274 → DSH host http://127.0.0.1:3080`) and opens `http://localhost:5274/`. Your Mac's `~/.dsh` and `~/.dsi/settings.yaml` login token are never modified.

*(Working inside a `deepseek-insight` source checkout? Keep `@latest` or run `pnpm dsi ...` — `pnpm install` also wires `node_modules/.bin/dsi` automatically so pinned `npx @deepseek-insight/dsi@<version>` runs resolve locally instead of falling through to `$PATH`.)*

### Setup 5: DSH on your Mac, DSI and WhatsApp in an OrbStack VM

The exact same split in reverse — keep your Harness on your Mac while running a disposable DSI desk + bots inside an OrbStack VM. Inside OrbStack Linux, your Mac is reachable at `host.internal`.

**Step 1 — On your Mac:** start DSH with `DSI_UI` pointing at the VM's DSI desk (OrbStack auto-forwards VM `:5174` to Mac `127.0.0.1:5174`, or use `http://<vm>.orb.local:5174`), tell it to trust requests arriving via `host.internal`, and copy the printed `?token=<TOK>`:
```bash
DSI_UI=http://127.0.0.1:5174 dsh web --port 3180 --trusted-host host.internal
```
*(If your Mac has never run `dsi dsh --sync`, run `npx -y @deepseek-insight/dsi@latest dsh --blueprints` once on your Mac first so `--tg`/`--wa` blueprints are loaded.)*

**Step 2 — Inside the OrbStack VM:** point `dsi web` at `http://host.internal:3180`:
```bash
# Option A: paste the full URL with the Mac's token
npx -y @deepseek-insight/dsi@latest web --dsh-url 'http://host.internal:3180/?token=<TOK>' --wa

# Option B: env vars
DSH_BASE_URL=http://host.internal:3180 DSI_AUTH_TOKEN=<TOK> npx -y @deepseek-insight/dsi@latest web --wa
```
OrbStack forwards the VM's `:5174` back to your Mac browser, and `--wa` prints the copy-paste `http://localhost:5174/pair?bot=...` link for your Mac Chrome.

**Good to know on any split setup (Setups 3, 4, and 5):**
- **What stays on the DSH machine (`~/.dsh`):** editing DSH settings (`/dshsettings`), installing/removing DSH plugins (`/dsi-plugins`), installing skills, and restarting DSH belong to the DSH machine. An attached `dsi web` refuses those local-disk actions cleanly so a click on one machine never edits or restarts the other.
- **What stays on the DSI machine (`~/.dsi`):** DSI UI settings (`/dsi-settings`), saved prompts, `dsitoken`, Telegram/WhatsApp bot settings, pairings, and the live `/pair` QR screen.
- **Sending files over WhatsApp/Telegram:** chat text and photos work over HTTP on every workspace path. Non-image documents (like PDFs or zips) are saved into `<workspace>/.telegram-inbox/` by DSI, so they work seamlessly when the workspace lives on a shared OrbStack path (`/Users/...`) and return a clear explanation if the workspace only exists privately inside the VM (`/home/...`).
- **Your real Chrome (`@opencode/browse`) is a Face capability:** a VM agent or phone bot loads it with `mcp__dsi__load_tools([browse])` and calls `mcp__dsi__browse({ tool, args })` (`status`, `tabs`, `execute`); nothing is installed in the VM. On Setup 5 the door runs where DSI runs, so the Face has no Chrome unless it is paired there.

### Setup 6: Whole floor in a VM, visible Glass browser on your Mac

<details>
<summary><strong>Run both DSH and DSI inside a VM while keeping the visible Glass browser window on your Mac screen</strong></summary>

Because a Linux VM has no screen, you can run a full `dsi dsh --sync` floor inside OrbStack while pointing its Glass helper (`GLASS_BRAIN_URL`) at your Mac — where Shift+Click can open a real, visible Playwright window. Multiple VM floors can even share **one** Glass helper on your Mac (one Chromium instead of *n*):

```bash
# Inside the VM — DSH and DSI live in the VM, Glass helper lives on your Mac (:8115)
DSI_SLOT=2 GLASS_BRAIN_URL=http://host.internal:8115/sse npx -y @deepseek-insight/dsi@latest dsh --sync
```

```mermaid
sequenceDiagram
  participant M as Host Mac
  participant V as VM floor (OrbStack)
  participant G as Glass helper (Mac 8115)
  M->>M: Run DSI with Glass helper on Mac
  V->>V: Run dsi dsh --sync with GLASS_BRAIN_URL exported
  V->>G: Agents dial the Mac Glass helper
  G->>G: Shift+Click opens a visible window on Mac screen
  V->>G: Tabs, panels, and clicks stream over the wire
```

```mermaid
flowchart TD
  A["Floor starts"] --> B{"GLASS_BRAIN_URL set?"}
  B -->|"yes"| C["Dial remote Glass helper on Mac"]
  B -->|"no"| D["Dial local Glass helper on 127.0.0.1:GLASS_PORT"]
  C --> E["Visible Glass window opens where the helper runs"]
  D --> E
```

</details>

---

<details>
<summary><strong>Environment variables reference (ports, URLs, and Glass options)</strong></summary>

A floor started through `dsi` automatically passes its own addresses (`DSI_UI`, `GLASS_BRAIN_URL`) to every session it spawns so drivers and bots never guess a port. You only need to set these when moving ports or splitting across machines:

| Variable | Default | Plain meaning |
|---|---|---|
| `DSI_SLOT` | `1` *(range `1–9`)* | One digit that shifts the whole floor's ports (`5k74/5k75`, `3k80`, `8k15`) **and its home** (`~/.dsi-k`). Any explicit variable below always wins |
| `DSI_HOME` | `~/.dsi` *(bare)* / `~/.dsi-k` | The floor's home: settings.yaml, `dsitoken`, pairings, chat maps, logs, sqlite. Set by the slot sugar and stamped into every child; a typed value wins (ADR-0136) |
| `DSH_HOME` | `~/.dsh` *(bare)* / `~/.dsh-k` | The floor's **harness home** — sessions, profile, plugins, keys. Set by the slot sugar and stamped into the Harness child; typed wins. Every DSI-side `~/.dsh` path reads it through the one resolver (ADR-0141 D1/D2) |
| `DSI_PORT` | `5174` *(build)* / `5175` *(`--dev`)* | Port for the DSI web desk. `--tg` and `--wa` bots follow this port automatically |
| `DSH_PORT` | `3180` | Loopback Harness port (`127.0.0.1:<n>`). Moves the spawned Harness on `dsh --sync`, or sets the target port on `dsi web` (CLI `--port` wins) |
| `DSH_BASE_URL` | *(from `DSH_PORT`)* | Full `http://` or `https://` URL for a Harness on another host (e.g. `http://host.internal:3180`). Beats `DSH_PORT` and `DSI_SLOT`; CLI `--dsh-url` wins |
| `DSI_AUTH_TOKEN` | *(from `~/.dsi/settings.yaml`)* | In-memory Harness launch token for one DSI run — never writes to `~/.dsi/settings.yaml` (CLI `--token` wins) |
| `DSH_VERSION` | *(pinned in `package.json`)* | Run a specific `@deepseek-ai/dsh` npm version on `dsh --sync` or `dsh --blueprints` (e.g. `0.3.0-rc.4`) |
| `GLASS_PORT` | `8115` | Port for the local Glass browser MCP helper |
| `GLASS_BRAIN_URL` | `http://127.0.0.1:<GLASS_PORT>/sse` | Full URL when the Glass helper lives on another machine (e.g. `http://host.internal:8115/sse`) |
| `GLASS_CHASSIS_URL` | *(unset = this machine)* | Host companion URL where Shift+Click opens a visible browser window when DSI runs on a headless VM |

</details>

<details>
<summary><strong>Advanced: Glass browser helper modes (<code>--playwright-mcp</code> &amp; <code>dsi-chassis</code>)</strong></summary>

- **Separate helper vs `--playwright-mcp`:** by default, the Glass browser's MCP helper runs as its own background process so a browser crash cannot take down your DSI page. Adding `--playwright-mcp` moves that helper inside the DSI page server for a slightly faster start with one fewer process; drop the flag anytime to switch back.
- **Remote visible window (`dsi-chassis`):** if DSI runs on a screenless VM and you want Shift+Click to pop open a fresh disposable browser window on your Mac (never your real Chrome profile), run the host companion on your Mac (`node bin/dsi-chassis.mjs --bind <mac-ip> --port 9525`) and set `GLASS_CHASSIS_URL=http://<mac-ip>:9525` on the VM floor.
- **Bare `dsh web` + DSI Face MCP & Glass drivers:** a bare `dsh web` boot (outside `dsi dsh --sync`) does not automatically stamp `DSI_UI`; export `DSI_UI=http://127.0.0.1:<dsi-port>` (or `http://host.internal:<dsi-port>` inside an OrbStack VM) in that Harness's environment so agents can reach both DSI's Face MCP door (`/api/mcp` for `/dsi-whatsapp` and `/dsi-telegram`) and Glass/session drivers. The door's config row itself (`mcp-server-dsi`) is written into the active profile's `cordis.patch.yml` by `--tg`, `--wa`, or `dsi dsh --blueprints` (ADR-0129). The glass MCP client row is written by the same bootstrap for every slot; the hands appear in sessions created after a Browser panel is open.

</details>

# License

[Apache-2.0](LICENSE) — Copyright © 2026 [Widi Harsojo](https://www.linkedin.com/in/wharsojo/)
> OPEN TO WORK (SG_PR)

**Your language.** The interface speaks English, Chinese, Indonesian & Spanish.
