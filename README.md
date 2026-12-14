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

- **Nothing to configure to start.** One command fetches DSI, installs the sealed bot blueprints, starts the Harness host and the web desk together, and opens your browser. Stop both with one Ctrl-C.
- **Three optional flags.** `--zai` wires in the GLM (Z.AI) provider if you have an account — leave it off otherwise. `--tg` opens the Telegram door after a one-time bot token and user-id setup. `--wa` opens the WhatsApp door the same way — its first run opens DSI's live **`/pair` QR screen** in your browser (or prints a copy-paste URL on SSH/OrbStack VMs) and walks you through next steps after you scan.
- **Several floors on one machine?** `DSI_SLOT=2` gives the second floor its own ports and bot slots with one digit; see [Ports & the browser brain](#ports--the-browser-brain-in-plain-words).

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
<summary><strong>CLI Params</strong></summary>

Every flag means the same thing on any command that accepts it:

| Argument | What it does |
|---|---|
| `dsh` | **Together (one machine):** with `--sync`, starts **DSH** (`dsh web`) and **DSI** side by side as one pair, ensuring the sealed bot blueprints before any bot door opens |
| `dsh --blueprints [--zai] [--ov]` | **Provision Brain (DSH machine only):** one-shot setup that installs the sealed bot blueprints (and optional `--zai` / `--ov`) into `~/.dsh` and exits — no DSH spawn, no DSI server, no browser bootstrap |
| `web` | **Attach Face (DSI machine only):** serves DSI (plus optional `--tg`/`--wa`) against an already-running DSH over HTTP. Never touches `~/.dsh`, fences local DSH settings/plugins/skill-install/restart routes (`409 host-not-owned`), and keeps any `--token` in memory |
| `--sync` | with `dsh`, copies the DSH token into `~/.dsi/settings.yaml` and serves host + page together — **one window, one Ctrl-C stops both** |
| `--port <n>` | on `dsh --sync`, forwards the host port to `dsh web`; on `web`, dials `http://127.0.0.1:<n>` (cannot be combined with `--dsh-url`) |
| `--dsh-url <url>` | on `web`, dials any `http://` or `https://` DSH host (e.g. `http://host.internal:3180/?token=<tok>`) — strips `?token=` into in-memory auth automatically |
| `--token <token>` | on `dsh --token`, saves `dsh.authToken` in `~/.dsi/settings.yaml`; on `web`, passes the launch token in memory only without modifying `~/.dsi/settings.yaml` |
| `--zai` | **optional (Brain machine: `dsh --sync` or `dsh --blueprints`).** Bootstraps the GLM (Z.AI) provider into `~/.dsh/profiles/<profile>/cordis.patch.yml`. Refused on `dsi web` (exit `64`) so an attached Face never mutates the wrong machine's `~/.dsh`. **No GLM account? Leave it off** |
| `--tg[=<name>]` | **optional, needs a one-time setup.** Installs the Telegram bot package (`@deepseek-insight/telegram-bot`, once) and starts every bot declared under `telegram.bots[]` in `~/.dsi/settings.yaml` once the page is up — or just `<name>`. Invalid settings → one warning and the floor boots without the bot |
| `--wa[=<name>]` | **optional, needs a one-time scan.** Installs the WhatsApp bot package (`@deepseek-insight/whatsapp-bot`, once) and starts every bot declared under `whatsapp.bots[]` in `~/.dsi/settings.yaml` once the page is up — or just `<name>`. A bot that is not paired yet is paired for you, **one per run**: opens DSI's live `/pair?bot=<name>` QR page in your browser on desktop hosts (or prints a copy-paste URL hint on SSH/OrbStack/headless VMs) alongside the fallback log path. Invalid settings → one warning and the floor boots without the bot |
| `DSI_SLOT=2` *(env)* | a second floor on this machine with one digit — fills the page, host, browser-brain and bot ports from the slot table. See *Ports* below |

</details>

# Harness-bot — Harness on the go

Telegram (`--tg`) and WhatsApp (`--wa`) are not separate chatbots bolted beside DSI — they are **mobile doors into the same running floor**. Both adapters speak the same `/api/dsh/*` routes the web desk uses, so a conversation you start from your phone appears live in DSI's sidebar with a `bot` badge (while keeping its normal auto-generated title), and you can watch it stream or take over from your laptop at any point.

Every bot builds its sessions from a **sealed blueprint** rather than your whole global skill shelf. Each `dsi dsh` start installs and verifies the shipped blueprints automatically before any bot opens, so a phone session only sees the exact skills meant for its job:

<details>
<summary><strong>What bots we build on top of DSI (Ops, Coder & Standard)</strong></summary>

Instead of giving a chat window every tool and skill on your machine, Harness-bot splits mobile work into clear roles. Each blueprint seals its skill root to `~/.dsi/skills/<blueprint>/` so a bot session never drifts into your open `~/.agents/skills` shelf:

| Bot role (`agentPreset`) | Intent | How you use it | Sealed skill shelf |
|---|---|---|---|
| **Ops bot** (`bot-ops`) | An assistant that pairs chat with `browse-url` (your real, logged-in Chrome via `@opencode/browse`) to help crank through walled web apps — e.g. **X, DeepSeek, Gmail**, and other authenticated dashboards — plus day-to-day floor operations. Reads, searches, drafts and screenshots freely in your browser, and hands back anything irreversible (login, 2FA, posting, sending, paying). | Bind a bot with `agentPreset: bot-ops` in `~/.dsi/settings.yaml`. On Telegram, also carries watchable hand-off (`tool-dispatch`) to delegate work to a peer bot in a shared group while you watch the exchange. | `browse-url`, `dsi-telegram`, `dsi-whatsapp` *(+ optional global skills when present)* |
| **Coder bot** (`bot-coder`) | A dedicated coding agent over chat — architecture decisions, specs, task execution and root-cause analysis against your repositories. Release, publish and mirror skills (`dsi-bump-up`, `dsi-publish`, `dsi-sync`) stay off the sealed shelf on purpose, and it has no cross-bot dispatch tool. | Send `/new --coder` in any chat to spin up one coding session (your next plain `/new` returns to the bot's default blueprint), or bind a dedicated bot with `agentPreset: bot-coder`. | `dsi-adr`, `dsi-spec`, `dsi-spcheck`, `dsi-task`, `dsi-rca`, `browse-url` *(+ optional global skills when present)* |
| **Standard bot** (`bot-std`) | The sealed fallback for any bot declared without an `agentPreset` — a lightweight general assistant over chat that still never falls back to the unsealed host default (`standard`). | Automatic whenever `agentPreset` is omitted in settings. | `browse-url` |

**Shared across both Telegram and WhatsApp:**

- **One command set:** `/new`, `/new --coder`, `/ws <path>`, `/status`, `/cancel`, `/skills`, `/id`, plus `/1`, `/2`… to answer agent questions.
- **Text, photos and documents:** vision-capable models see photos directly; if the active model cannot read images, the bot tells you honestly, saves the file into the workspace, and asks the agent again by path.
- **Many bots on one floor:** declare multiple Telegram bots (`telegram.bots[]`) and up to seven WhatsApp numbers (`whatsapp.bots[]`) — each with its own blueprint, allow-list and chat map.
- **Traceable back at your desk:** every bot-born session carries a `bot` badge in DSI's sidebar, and WhatsApp prompts include a `[crid:<id>]` origin line in the transcript so you can tell phone prompts from desk prompts at a glance.
- **Platform-native replies:** Telegram streams live edits in HTML, renders Mermaid diagrams as photos via local Chrome, and routes forum-topic replies back into the same topic; WhatsApp shows `typing…` presence, formats replies natively, supports a shared-inbox wake word (`privateMessage: allow | mention | disabled` with `wakeupBot`) when a bot shares your personal number, and understands contact-list `@` mention chips on text and media alike.

</details>

## Telegram (`--tg`)

```bash
npx -y @deepseek-insight/dsi@latest dsh --sync --zai --tg
```

Telegram needs two one-time values only you can create: a bot token from [@BotFather](https://t.me/BotFather) and your own Telegram user id (so nobody else can drive your agents). Set them up **once**, and `--tg` handles every start after that:

1. In Telegram, message **@BotFather** → `/newbot` → copy the token.
2. Message [@userinfobot](https://t.me/userinfobot) → copy your `Id`.
3. Add a `telegram:` block to `~/.dsi/settings.yaml` (created on your first run). Declare each bot under `bots[]` by its Telegram username, lowercased and hyphenated — top-level `dsitoken` (the shared bridge secret directly above `telegram:`) is **auto-generated on DSI boot** (existing configs migrate automatically on restart, ADR-0116). Set `agentPreset` to `bot-ops` or `bot-coder`, or omit it to use the sealed `bot-std` default:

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

`--tg` installs `@deepseek-insight/telegram-bot` globally the first time (you watch it run), reads `telegram.bots[]`, and starts every declared bot once the page answers — following `DSI_PORT` / `DSI_SLOT` automatically so a second floor gets its own bot slots. Start a single bot with `--tg=<name>`. Invalid settings print one clear warning quoting the parser and boot the floor without the bot. Bots run detached so Ctrl-C on the floor leaves them up; check status with `dsi-telegram` (or `/dsi-telegram`) and stop one with `dsi-telegram off --bot <name>`. Full command list and manual controls live in the `@deepseek-insight/telegram-bot` README on npm.

## WhatsApp (`--wa`)

```bash
npx -y @deepseek-insight/dsi@latest dsh --sync --zai --wa
```

WhatsApp opens the same mobile door on **your own WhatsApp number**, with two differences worth knowing upfront:

- **Unofficial client.** The bot connects through [Baileys](https://github.com/WhiskeySockets/Baileys), a reverse-engineered WhatsApp Web client — not an official Meta product. Automating a personal account is against WhatsApp's Terms of Service and **the number can be banned**. Use a dedicated number, or your own knowing that risk.
- **One-time QR scan in your browser.** A launcher cannot scan for you, so `--wa` starts an unpaired bot in a three-minute pairing window and opens DSI's live **`/pair?bot=<name>`** QR page on desktop hosts (or prints an explicit copy-paste URL hint on OrbStack VMs, SSH, headless Linux, or `DSI_NO_BROWSER=1`). The QR refreshes automatically every ~20 s; once scanned, `/pair` switches to a guided next-steps checklist (`/dsi-whatsapp`, `/id`, `allowJids`, and the `@` mention wake rule). Every later `--wa` starts directly from the saved credentials.

Setup is once per floor:
1. Add `whatsapp:` to `~/.dsi/settings.yaml` (top-level `dsitoken` directly above `telegram:` is the shared bridge secret — **auto-generated on DSI boot** and before `pair`/`on` spawns; existing configs migrate automatically on restart, ADR-0116). List one entry per WhatsApp number under `whatsapp.bots[]`; quote phone numbers so YAML keeps them as strings:
2. Start the floor with `--wa` — it installs `@deepseek-insight/whatsapp-bot` the first time and brings the bot up once the page answers:
3. Send `/id` to the bot from your phone — when it replies with your id, the door is open.

If the bot is not paired yet, the terminal opens a three-minute pairing window and launches DSI's live QR page on desktop hosts (or prints a copy-paste URL hint on SSH / OrbStack VMs / headless hosts, with the log file always available as fallback):
```
dsi dsh: --wa — whatsapp-1 is not paired: starting it for the QR — scan within 3 minutes
pairing (slot 1, bot whatsapp-1, pid 4242, log ~/.dsi/logs/whatsapp-bot-1-whatsapp-1.log) — opened QR in browser: http://localhost:5174/pair?bot=whatsapp-1 (scan within 3 minutes)
```
On SSH or headless Linux VMs (such as OrbStack `ssh debian@orb`), the CLI skips `xdg-open` and prints the exact URL to paste into your host browser. Scan the live QR in **WhatsApp → Settings → Linked devices → Link a device** (or inspect the fallback log `cat ~/.dsi/logs/whatsapp-bot-1-whatsapp-1.log`). With multiple unpaired bots, bare `--wa` pairs one per run and prints the command for the rest (`/dsi-whatsapp --pair --bot <name>`), or target one with `--wa=<name>`.

Credentials persist per floor in `~/.dsi/whatsapp-auth-<k>/` so scanning is a one-time step. Like Telegram, bots stay detached across Ctrl-C; check them with `dsi-whatsapp` (or `/dsi-whatsapp`) and stop one with `dsi-whatsapp off --bot <name>`. **The floor must be running** when using manual commands (`dsi-whatsapp …`, `/dsi-whatsapp …`), because they read the floor's address from the live page. Full command table and multi-number pairing details live in the `@deepseek-insight/whatsapp-bot` README on npm.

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
<p>Some things a clean browser simply cannot do: read a page you are logged into, crank through walled web apps like <strong>X, DeepSeek, or Gmail</strong>, or test with the extensions you actually use. For that — both at the web desk and behind the <strong>Ops bot</strong> (<code>bot-ops</code>) over Telegram or WhatsApp — DSI can drive <strong>your real Chrome</strong> through a small helper called <code>@opencode/browse</code>. It works per Chrome profile: install the tiny <strong>browse extension</strong> in the profile you want to hand over, pair it once with a code (the agent prints one, you paste it at Extensions menu → browse → Options → "Pair with a code"), and from then on agents can open tabs, read, click and screenshot in that profile — with your logins, as you. Because it is genuinely you behind the wheel, agents read freely but hand anything irreversible (sending, posting, buying, deleting) back to you first.</p>
<p><strong>Which browser gets used? You don't have to choose — the skills do it for you.</strong> Each way of driving a browser has a skill with its own intent cues: say "on the glass", "in a glass panel" or nothing at all about Chrome and <code>glass-url</code>/<code>glass-dsi</code> take the clean Glass browser; say "in my Chrome", "logged in as me" or name one of your Chrome profiles and <code>browse-url</code> takes the real one via <code>@opencode/browse</code>. A profile name picks <em>which</em> Chrome person is driven (each paired profile is a separate identity, recorded in a small local registry); when both browsers would fit and the prompt is silent about anything irreversible, the agent asks you once which one it should be — it never guesses with your real Chrome.</p>
</details>

# Included skills
Skills ship with DSI and are ready in your desk sessions (and linked selectively into the sealed bot blueprints):

- Coding agents (`bot-coder` & desk): `/dsi-adr`, `/dsi-spec`, `/dsi-spcheck`, `/dsi-task`, `/dsi-rca`
- Browsers (`bot-ops` & desk): `/browse-url` (your real Chrome via `@opencode/browse`), plus `/glass-url`, `/glass-dsi`, `/glass-dsh` (the clean Glass browser)
- Mobile doors: `/dsi-telegram`, `/dsi-whatsapp`
- Integration helper for [OpenViking](https://openviking.ai/): `/dsi-ov-setup`

# Ports & the browser brain, in plain words

**The KISS boundary (Brain vs Face, ADR-0119):** **each machine owns its own folder; across machines, they speak HTTP only.**

- **Brain (DSH)** owns `~/.dsh` — plugins, providers (`--zai`), blueprints, sessions, and agent workspaces.
- **Face (DSI)** owns `~/.dsi` — UI settings, prompts, `dsitoken`, and Telegram/WhatsApp bots (`/pair`).
- **Together (`dsi dsh --sync`):** one machine runs Brain + Face side by side, so every local management route works.
- **Provision Brain (`dsi dsh --blueprints [--zai] [--ov]`):** run once on a standalone or VM DSH machine to install the sealed bot blueprints into `~/.dsh` without starting DSI, DSH, or Chromium.
- **Attach Face (`dsi web`):** connects a DSI page (+ optional `--tg`/`--wa`) to an already-running DSH anywhere over HTTP. Because `dsi web` does not own the DSH machine, it never touches `~/.dsh`, never overwrites `~/.dsi/settings.yaml`'s `dsh.authToken`, and fences local DSH settings, plugins, skill installs, and host restarts (`409 host-not-owned`).

**One floor = three things that talk to each other:** the **DSI page** you watch, the **DSH host** (the harness brain behind it), and the **glass brain** (the helper that lets an agent click and type in a browser). Each has its own port. On one machine they follow the **slot table** (ADR-0089 D1) — the digit *k* in the middle of each port IS the floor number:

| Floor | DSH host | DSI page (build / dev) | Glass brain |
|---|---|---|---|
| DSI-1 | **3180** | 5174 / 5175 | 9515 |
| DSI-2 | **3280** | 5274 / 5275 | 19515 |
| DSI-3 | **3380** | 5374 / 5375 | 29515 |

<details>
<summary><strong>Which setup am I? Pick by `what you want to keep apart`</strong></summary>

| Your situation | What you run | What it gives you |
|---|---|---|
| **One big, trusted machine** — just me, everything local | `DSI_SLOT=2 npx -y @deepseek-insight/dsi@latest dsh --sync --zai --tg --wa` | a second, fully independent floor (own host, own page, own brain, own bots) beside a live one — nothing on the other floor is touched. `DSI_SLOT` fills all three ports from one digit so they cannot disagree |
| **Two pages, one brain** — I want two windows (or a separate `--wa` desk) sharing one live harness | `DSI_SLOT=2 DSH_PORT=3180 npx -y @deepseek-insight/dsi@latest web --wa` | attaches a second DSI Face on `:5274` to DSI-1's live `:3180` host over HTTP without colliding on port `3180` or mutating `~/.dsh` |
| **Split A: Brain in OrbStack VM, Face + `--wa` on Host Mac** — agents stay sandboxed in the VM while your browser and WhatsApp live on the Mac | VM: `dsi dsh --blueprints` (once), then `npx @deepseek-ai/dsh@0.3.0-rc.1 web` (`:3080` auto-forwards); Mac: `DSH_PORT=3080 DSI_AUTH_TOKEN=<tok> npx -y @deepseek-insight/dsi@latest web --wa` | agents run inside the VM sandbox; desktop Chrome, `/pair` QR, and WhatsApp pairings stay on your Mac (add `DSI_SLOT=2` beside a live host DSI-1) |
| **Split B: Brain on Host Mac, Face + `--wa` in OrbStack VM** — keep the main harness on the Mac while a VM runs a disposable Face | Mac: `dsh web --trusted-host host.internal`; VM: `DSH_BASE_URL=http://host.internal:3180 DSI_AUTH_TOKEN=<tok> npx -y @deepseek-insight/dsi@latest web --wa` | same clean HTTP-only boundary in reverse — the VM Face talks to the Mac Brain over `host.internal` and never touches the VM's `~/.dsh` |
| **Paranoia: the host is not trusted** — whole floor inside a VM, glass brain on the Mac | DSI/DSH inside a VM (OrbStack…), the glass brain on the Mac: `DSI_PORT=5171 DSH_PORT=3081 GLASS_BRAIN_URL=http://host.internal:9515/sse npx … dsh --sync` (inside the VM) | the harness is sandboxed; the visible browser window is born where your screen is. Only the host display can show a headed glass, so the brain stays on the Mac |
| **Paranoia + little RAM** — a VM per floor, but one browser helper for all of them | each VM floor sets its own `DSI_PORT`/`DSH_PORT` and the **same** `GLASS_BRAIN_URL` | every floor boots its own host in its sandbox; they share one brain on the Mac (one Chromium instead of *n*) |

</details>

**The rule underneath (stamp-first boot, ADR-0089 D2):** a floor writes its own addresses (`DSI_UI`, `GLASS_BRAIN_URL`) into every session it spawns. Drivers and agents — and the Telegram and WhatsApp bots — follow that **stamp**, never a guessed port. That is why a legal break of the pattern (a shared host, a brain on another machine) simply works: the stamp carries the truth.

### DSI-1 — the defaults, nothing to type
```bash
npx -y @deepseek-insight/dsi@latest dsh --sync --zai --tg --wa
```
### DSI-2 — one digit does it: page 5274 · host 3280 · brain 19515 · bot on 4290
```bash
DSI_SLOT=2 npx -y @deepseek-insight/dsi@latest dsh --sync --zai --tg --wa
```
### DSI-2 sharing DSI-1's harness — attach a second Face with `dsi web` (no second host spawned)
```bash
DSI_SLOT=2 DSH_PORT=3180 npx -y @deepseek-insight/dsi@latest web --wa
```
### the long spelling of DSI-2 (what `DSI_SLOT=2` fills in for you — build page `5274`; `--dev` uses `5275`)
```bash
DSI_PORT=5274 DSH_PORT=3280 GLASS_PORT=19515 npx -y @deepseek-insight/dsi@latest dsh --sync --zai
```

<details>
<summary><strong>Split floors: VM Brain ↔ Host Face (both directions)</strong></summary>

#### Split A — DSH in OrbStack VM (`:3080`), DSI + `--wa` on Host Mac
```bash
# 1. Once inside the VM (installs sealed bot blueprints into the VM's ~/.dsh; drop DSH_VERSION for the pinned default)
DSH_VERSION=0.3.0-rc.1 npx -y @deepseek-insight/dsi@latest dsh --blueprints

# 2. Inside the VM — starts DSH on :3080 (OrbStack auto-forwards :3080 to the Mac) and prints http://127.0.0.1:3080/?token=<TOK>
npx @deepseek-ai/dsh@0.3.0-rc.1 web

# 3. On the Host Mac — attaches DSI + WhatsApp to the VM without touching host ~/.dsh or ~/.dsi/settings.yaml
#    (Add DSI_SLOT=2 if host DSI-1 is already running on :5174)
DSI_SLOT=2 DSH_PORT=3080 DSI_AUTH_TOKEN=<TOK> npx -y @deepseek-insight/dsi@latest web --wa
#    Or paste the launch URL directly (token stays in memory):
DSI_SLOT=2 npx -y @deepseek-insight/dsi@latest web --dsh-url 'http://127.0.0.1:3080/?token=<TOK>' --wa
```

#### Split B — DSH on Host Mac (`:3180`), DSI + `--wa` in OrbStack VM
```bash
# 1. On the Host Mac — allow the VM's host.internal authority (ensure blueprints are installed once with dsi dsh --blueprints or dsi dsh --sync)
dsh web --port 3180 --trusted-host host.internal

# 2. Inside the OrbStack VM — attach the Face to the Host Mac over HTTP
DSH_BASE_URL=http://host.internal:3180 DSI_AUTH_TOKEN=<TOK> npx -y @deepseek-insight/dsi@latest web --wa
#    Or paste the URL directly:
npx -y @deepseek-insight/dsi@latest web --dsh-url 'http://host.internal:3180/?token=<TOK>' --wa
```

**What stays where on a split floor:**
- **Brain machine (`~/.dsh`):** DSH settings (`/dshsettings`), Plugin Rack (`/dsi-plugins`), skill installs/uninstalls, and host restarts belong to the Brain machine — an attached `dsi web` refuses them cleanly with `409 host-not-owned` so a click on one machine never edits or bounces the other.
- **Face machine (`~/.dsi`):** DSI UI settings (`/dsi-settings`), saved prompts, `dsitoken`, Telegram/WhatsApp bots, and live `/pair` QR screens stay local to the Face machine.
- **Files & documents across machines:** chat text and inline photos travel over DSH RPC on every workspace path. Non-image document uploads (`POST /api/dsh/session/[id]/file`) write into `<workspace>/.telegram-inbox/` on the Face machine, so they work seamlessly on local or OrbStack-shared paths (`/Users/...`) and return an honest `422 workspace-not-local` on VM-private paths (`/home/...`).

</details>

A bare `dsh web` boot (no floor launcher) writes no stamp: that session's glass drivers die loud naming `DSI_UI` and the fix — launch through a floor, or `export DSI_UI=http://127.0.0.1:<floor-ui-port>` yourself. Full ledger: `dev/kb/open-ports/` Port Ledger KB.
<details>
<summary><strong>Env vars</strong></summary>

| What | Default | How to move it | Plain meaning |
|---|---|---|---|
| **The whole floor** | *(DSI-1)* | `DSI_SLOT=<k>` (1–9) | one digit for a floor on this machine: fills the three ports below from the slot table. Anything you set yourself wins (ADR-0094 D1) |
| DSI page | `5174` *(DSI-1 build; dev pair 5175)* | `DSI_PORT=<n>` env var | the page you open in the browser — slot pair 5k74/5k75. Telegram (`--tg`) and WhatsApp (`--wa`) bots follow this port automatically |
| DSH host (port) | `3180` *(DSI-1)* | `--port <n>` or `DSH_PORT=<n>` env var (flag wins) | loopback harness port — slot host `3k80`. On `dsi dsh --sync` it moves the spawned host; on `dsi web` (and direct server runs) it dials `http://127.0.0.1:<n>` |
| DSH host (full URL) | *(computed from `DSH_PORT`)* | `--dsh-url <url>` or `DSH_BASE_URL=<url>` (flag wins; both beat `DSH_PORT` / `DSI_SLOT`) | full `http://` or `https://` address of a DSH host on another machine (e.g. `http://host.internal:3180`). Strips `?token=` into in-memory auth on `dsi web` |
| DSH launch token | *(from `~/.dsi/settings.yaml`)* | `--token <tok>` (on `dsi web`), URL `?token=`, or `DSI_AUTH_TOKEN=<tok>` env var | in-memory auth secret for one DSI server process — overrides `dsh.authToken` without modifying `~/.dsi/settings.yaml` |
| Browser brain | `9515` | `GLASS_PORT=<n>` env var, or a full `GLASS_BRAIN_URL=<url>` when the brain lives on another machine | the MCP endpoint agents use to drive the glass browser |
| Glass chassis | *(this machine)* | `GLASS_CHASSIS_URL=<url>` env var | where Shift+click births its visible window — unset means right here |

</details>

<details>
<summary><strong>The browser brain.</strong></summary>
<p>By default the glass browser's assistant (the MCP brain that lets an agent click and type in the browser) runs as its <strong>own separate helper process</strong> — if it fails, you lose only the glass panel. Adding <code>--playwright-mcp</code> moves that brain <strong>inside the DSI page server</strong>: one less background process and a faster start, but a brain failure can now touch the page server itself. DSI prints a banner saying so whenever you use the flag — drop the flag to go back to the helper process.</p>
<p><strong>Example — a second, self-contained floor beside a live one</strong> (nothing on the running floor is touched):</p>
<pre><code>DSI_PORT=5176 DSH_PORT=3081 GLASS_PORT=19515 npx -y @deepseek-insight/dsi@latest dsh --sync --playwright-mcp
# Page: http://localhost:5176 · host: 3081 · brain: http://127.0.0.1:19515/sse</code></pre>
</details>

<details>
<summary><strong>DSI in a VM, Glass on the host.</strong></summary>
<p>Run DSI/DSH inside OrbStack (or any VM) while the Glass brain stays on your Mac — that is where the headed glass can be seen (Shift+Click opens a visible Playwright window, and only the host display can show one). The VM floor boots <strong>brain-less</strong> (no brain flag — never spawn a second, invisible brain) and exports <code>GLASS_BRAIN_URL</code> pointing at the host; OrbStack exposes the Mac to its VMs at <code>host.internal</code>:</p>
<pre><code># inside the VM — floor lives here, brain dials the host
DSI_PORT=5171 DSH_PORT=3081 GLASS_BRAIN_URL=http://host.internal:9515/sse npx -y @deepseek-insight/dsi@latest dsh --sync</code></pre>

```mermaid
sequenceDiagram
  participant M as host Mac
  participant V as VM floor (OrbStack)
  participant G as Glass brain (host 9515)
  M->>M: dsi dsh --sync with the brain flag — Glass lives here
  V->>V: dsi dsh --sync brain-less with GLASS_BRAIN_URL exported
  V->>G: preset dials the host stamp
  G->>G: Shift+Click opens a HEADED window on the host display
  V->>G: tabs, panels, viewport — driven over the wire
```

```mermaid
flowchart TD
  A[floor boots] --> B{GLASS_BRAIN_URL exported?}
  B -- yes --> C[dial that address — VM floor, host brain]
  B -- no --> D[dial 127.0.0.1:GLASS_PORT — same machine]
  C --> E[headed glass opens where the brain runs]
  D --> E
```

<p><strong>Second floors are fully drivable.</strong> At boot, a floor stamps its own addresses (<code>DSI_UI</code>, <code>GLASS_BRAIN_URL</code>) into everything it starts — so agents in <em>that</em> floor's conversations drive <em>that</em> floor's glass automatically, and the preset brain entry follows the stamped port. Nothing on the primary floor changes: without a stamp (a bare <code>dsh web</code> boot), the brain falls back to <code>9515</code>, and the glass drivers die loud naming <code>DSI_UI</code> — launch through a floor so its stamp fills the seam (ADR-0089 D2; guessing a port is retired). One conversation = one glass owner; the driver refuses to touch another conversation's glass, and a session busy in the live floor shows <code>writer-held</code> if you try to prompt it from the second window (watch it there, prompt it on its own floor).</p>
</details>

<details>
<summary><strong>Two glass addresses: brain vs chassis.</strong></summary>
<p>The glass has two halves and each has its own stamp. The <strong>brain</strong> (<code>GLASS_BRAIN_URL</code>) is where <em>agents</em> dial in — the MCP endpoint. The <strong>chassis</strong> (<code>GLASS_CHASSIS_URL</code>) is where a Shift+click's <em>visible window</em> is born. By default both are "this machine" and nothing changes. When DSI runs on a machine with no screen (a VM) but your screens live on the host, stamp the chassis at the host and the window opens where you are looking:</p>
<pre><code># in the VM — the window is born on the host, the panel mirrors it
node bin/dsi-chassis.mjs --bind 192.168.1.9 --port 9525   # on the HOST: the chassis companion
DSI_PORT=5171 DSH_PORT=3081 GLASS_CHASSIS_URL=http://192.168.1.9:9525 pnpm dsi dsh --sync</code></pre>
<p>The host-side <strong>companion</strong> (<code>dsi-chassis</code>) births each Shift+click glass on a fresh disposable profile — never your real Chrome profile — enforces the same one-conversation-one-glass rule on its side, binds only the address you name (never all interfaces), and bridges CDP back to the floor. When the stamp is set and the companion is down, the panel says so honestly instead of silently falling back to a screenless local launch; unset the stamp and every floor behaves exactly as before.</p>
</details>

# License

[Apache-2.0](LICENSE) — Copyright © 2026 [Widi Harsojo](https://www.linkedin.com/in/wharsojo/)
> OPEN TO WORK (SG_PR)

**Your language.** The interface speaks English, Chinese, Indonesian & Spanish.
