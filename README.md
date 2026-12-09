<p align="center">
	<img src="https://raw.githubusercontent.com/mitmplay/dsh-insight/refs/heads/main/docs/images/dsi-insight-pich.png"></img>
</p>

<p align="center">
	<strong>DSI</strong> — A Different Style of Opinionated <strong>DSH web client</strong>
<p>

<p align="center">
Screenshot: Sidebar, Workspace-explorer, Agent, Glass-browser, Subagent
<p>
<p align="center">
<strong>A multi-agent workspace where you can see multiple agents and sub-agents working side by side, alongside non-conversational content, in resizable and zoomable multi-column panels:</strong>
</p>

<p align="center">
	(repo: dsh-insight / @deepseek-insight/dsi on npm — <strong>DSI</strong> is the name)
<p>

- keys panel: **Agent**, **Sub-agent**, **Workspace-explorer**, **Glass-browser**, **Terminal**, 
- management panel: **Prompt**, **Skill**, **Plugin** and **Config** Manager

> [!NOTE]
> ["in a nutshell" - DSI](https://github.com/mitmplay/dsh-insight) makes `Harness` present multiple conversations (**Agent** or **Sub-agent**), **keys** and **management** panels **side-by-side** `INSIDE Container` that can be **re-size** or **scale**.

# TL;DR

**DSI is a web desk for [DeepSeek Harness](https://github.com/mitmplay/dsh-insight):** every conversation (agents and sub-agents) side by side in panels you can resize, with a file explorer, terminals, a browser you can watch agents work in, and managers for prompts, skills and plugins — all in one page.

- **Nothing to configure to start.** One command fetches DSI, starts the Harness host and the page together, and opens your browser. Stop both with one Ctrl-C.
- **Two optional flags.** `--zai` wires in the GLM (Z.AI) provider if you have an account — leave it off otherwise. `--tg` opens the Telegram door — *after* a one-time setup only you can do (your bot token and user id), see below. `--wa` opens the WhatsApp door the same way — on the very first run it ends at a **QR code** you scan with your phone, and the terminal tells you where that QR is — also below.
- **Several floors on one machine?** `DSI_SLOT=2` gives the second floor its own ports with one digit; the [Ports](#ports--the-browser-brain-in-plain-words) section explains the setups.

# Quick start

```bash
npx @deepseek-insight/dsi@latest dsh --sync --zai      # opens http://127.0.0.1:5174 by itself
```

Need a different Harness version? Pin it in front:

```bash
DSH_VERSION=0.2.2-rc.3 npx @deepseek-insight/dsi@latest dsh --sync
```

Every flag means the same thing on any command that accepts it:

<details>
<summary><strong>CLI Params</strong></summary>
<table>
<tr><th>Argument</th><th>What it does</th></tr>
<tr><td><code>dsh</code></td><td>starts <strong>DSH</strong> (<code>dsh web</code>) and <strong>DSI</strong> together, as one pair and runs it</td></tr>
<tr><td><code>--sync</code></td><td>copies the DSH token into DSI's config — <strong>one window, one Ctrl-C stops both</strong></td></tr>
<tr><td><code>--zai</code></td><td><strong>optional.</strong> Bootstraps the GLM (Z.AI) provider into the harness settings (<code>~/.dsh/settings.yaml</code>). <strong>No GLM account? Leave it off</strong> — DSI uses whatever provider your harness already has</td></tr>
<tr><td><code>--tg[=&lt;name&gt;]</code></td><td><strong>optional, needs a one-time setup.</strong> Installs the Telegram bot package (<code>@deepseek-insight/telegram-bot</code>, once) and starts every bot declared under <code>telegram.bots[]</code> in <code>~/.dsi/settings.yaml</code> once the page is up — or just <code>&lt;name&gt;</code>. Invalid settings → one warning and the floor boots without the bot</td></tr>
<tr><td><code>--wa[=&lt;name&gt;]</code></td><td><strong>optional, needs a one-time scan.</strong> Installs the WhatsApp bot package (<code>@deepseek-insight/whatsapp-bot</code>, once) and starts every bot declared under <code>whatsapp.bots[]</code> in <code>~/.dsi/settings.yaml</code> once the page is up — or just <code>&lt;name&gt;</code>. A bot that is not paired yet is paired for you, <strong>one per run</strong>, and the terminal says where its QR is; the others are named. Invalid settings → one warning and the floor boots without the bot</td></tr>
<tr><td><code>DSI_SLOT=2</code> <em>(env)</em></td><td>a second floor on this machine with one digit — fills the page, host and browser-brain ports from the slot table. See <em>Ports</em> below</td></tr>
</table>
</details>

## Optional: talk to your agents from Telegram (`--tg`)

The Telegram bot is **not zero-config, and cannot be** — two of the things it needs exist only after *you* make them: a bot token from [@BotFather](https://t.me/BotFather), and your own Telegram user id (so nobody else can drive your agents). Do this **once**, then `--tg` does the rest every time you start a floor:

1. In Telegram, message **@BotFather** → `/newbot` → copy the token.
2. Message [@userinfobot](https://t.me/userinfobot) → it replies with your `Id`.
3. Add this to `~/.dsi/settings.yaml` (the file exists after your first run; create the `telegram:` block if it is not there). Every bot is **declared** under `bots[]` with a name — its Telegram username, lowercased and hyphenated (ADR-0100). The bridge `token` is any random secret — `openssl rand -hex 24`:

```yaml
telegram:
  token: "<random 48-hex secret>"  # bearer for two guarded DSI routes
  bots:
    - name: my-bot                 # your bot's Telegram username, lowercased, hyphenated
      botToken: "1234567890:AA..." # from @BotFather
      allowUserIds: [123456789]    # your Telegram USER id
```

4. Start the floor with `--tg`:

```bash
npx @deepseek-insight/dsi@latest dsh --sync --zai --tg
```

What `--tg` automates: it installs `@deepseek-insight/telegram-bot` globally the first time (you watch it run), reads the bots declared under `telegram.bots[]`, and starts **each of them** for this floor once the page answers — it follows `DSI_PORT` / `DSI_SLOT` automatically, so a second floor gets its own bot slots. Want just one? `--tg=<name>` starts that bot alone (a name you did not declare → one line naming the declared bots, nothing started). Invalid settings → **one warning quoting the parser** — it prints the exact YAML to add — and the floor boots without the bot. The bot is detached on purpose: Ctrl-C on the window leaves it running; stop one with `dsi-telegram off --bot <name>`, check them with `dsi-telegram` (bare = status). Full details, the command list (`/new`, `/skills`, …) and the manual way: the `@deepseek-insight/telegram-bot` README on npm.

> **Prerequisite for installed copies (ADR-0102):** the launcher reads the declared bots through `@deepseek-insight/chat-bridge`, so `--tg` from an `npx` install needs that package on npm (0.1.0 — its first publish). From a checkout it resolves through the workspace link and works today.

## Optional: talk to your agents from WhatsApp (`--wa`)

DSI can also reach you on **your own WhatsApp number**, the same way it does on Telegram. Two things make this door different, and both are worth knowing before you open it:

- **It is unofficial.** The bot connects through [Baileys](https://github.com/WhiskeySockets/Baileys), a reverse-engineered WhatsApp Web client — not a WhatsApp product. Automating a personal account is against WhatsApp's Terms of Service, and **the number can be banned**. Use a number you can afford to lose, or your own knowing that.
- **The first run ends at a QR.** A launcher cannot scan, so `--wa` does the next best thing: it starts the bot for you and tells you which file holds the QR. You scan it within three minutes and the door is open; every later `--wa` just starts the bot. Everything else — the settings file, the stop-it and check-it commands — works the same way as Telegram.

Setup is once per floor:

1. Add two blocks to `~/.dsi/settings.yaml` (the file exists after your first run). The bridge `token` is the **same one the Telegram door uses** — there is no second secret, so if you already have a `telegram:` block with a `token`, keep it as it is. Your bots are a list, one per WhatsApp number (ADR-0105); the first one is `whatsapp`:

```yaml
whatsapp:
  bots:
    - name: whatsapp             # add more with /dsi-whatsapp --pair --bot <name> (or dsi dsh … --wa=<name>)
      allowJids: ["628123456789"] # your WhatsApp number, country code first, no "+"
      allowGroups: false          # true = also reply in a group when someone @mentions you
telegram:
  token: "<random 48-hex secret>"  # `openssl rand -hex 24` — the password the bot uses to talk to DSI
```

Only the numbers in `allowJids` may talk to your agents; anyone else gets `Not authorized`. Keep the number in quotes — unquoted, YAML reads it as a number and the bot silently ignores it. (The long form `"…@s.whatsapp.net"` works too — the bot's `/id` reply shows it.) An older flat `whatsapp:` block still works: the first pair lifts it into the one bot `whatsapp` — `settings.yaml` is backed up first and rewritten atomically.

2. Start the floor with `--wa` — the package is installed for you the first time, and the bot starts once the page answers:

```bash
npx @deepseek-insight/dsi@latest dsh --sync --zai --wa
```

On the very first run the bot is not paired yet, so the terminal says so and starts it for the QR:

```
dsi dsh: --wa — whatsapp is not paired: starting it for the QR — scan within 3 minutes
pairing (slot 1, bot whatsapp, pid 4242, log ~/.dsi/logs/whatsapp-bot-1-whatsapp.log) — scan the QR in the log; the bot gives up after 3 minutes
```

The QR itself is in that log file (`cat` it) — scan it with WhatsApp → Settings → Linked devices → Link with phone. Only you can scan it. The bot comes alive only *after* the scan, so the status may say the port did not answer within 5 s — that is not a failure, it is waiting for you: scan, then ask `/dsi-whatsapp` again to see it running.

One QR per run: with several unpaired bots, a bare `--wa` pairs the **first** one and names the rest with the command to run next (`/dsi-whatsapp --pair --bot <name>`); `--wa=<name>` pairs that one bot. Invalid settings → **one warning quoting the parser**, and the floor boots without the bot. A name you did not declare → one line naming the declared bots, nothing started. The bot is detached on purpose: Ctrl-C on the window leaves it running; stop one with `dsi-whatsapp off --bot <name>`, check them with `dsi-whatsapp` (bare = status).

3. Message the bot `/id` from your phone. When it answers with your id, the door is open.

2. Install the bot once. It is its own package, not part of DSI:

```bash
npm i -g @deepseek-insight/whatsapp-bot
```

3. Start it for this floor: ask any session `/dsi-whatsapp --on` (or run `dsi-whatsapp on` in a terminal). The very first start has no phone attached yet, so it prints a **QR code** — scan it with WhatsApp → Settings → Linked devices → Link with phone. Only you can scan it. The bot comes alive only *after* the scan, so `on` may say the port did not answer within 5 s — that is not a failure, it is waiting for you: scan, then ask `/dsi-whatsapp` again to see it running.

From then on: one conversation per chat; send text, photos or documents as prompts; you see `typing…` while the agent works; the reply arrives as one message in WhatsApp's own formatting. The commands are the same as Telegram — `/new`, `/ws`, `/status`, `/cancel`, `/skills`, and `/1`, `/2`… to answer a question. The bot keeps running after you close the terminal or stop the floor; stop it with `dsi-whatsapp off --bot <name>`, check it with `dsi-whatsapp`. The pairing is saved per floor in `~/.dsi/whatsapp-auth-<k>/`, so the QR is a one-time thing. **The floor must be running** for the manual commands (`dsi-whatsapp …`, `/dsi-whatsapp …`): they read the floor's own address from the page they are asked on.

Full command table and the manual way: the `@deepseek-insight/whatsapp-bot` README.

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
<p>Some things a clean browser simply cannot do: read a page you are logged into, click around your own accounts, or test with the extensions you actually use. For that, DSI can drive <strong>your real Chrome</strong> through a small helper called <code>@opencode/browse</code>. It works per Chrome profile: install the tiny <strong>browse extension</strong> in the profile you want to hand over, pair it once with a code (the agent prints one, you paste it at Extensions menu → browse → Options → "Pair with a code"), and from then on agents can open tabs, read, click and screenshot in that profile — with your logins, as you. Because it is genuinely you behind the wheel, agents read freely but hand anything irreversible (sending, posting, buying, deleting) back to you first.</p>
<p><strong>Which browser gets used? You don't have to choose — the skills do it for you.</strong> Each way of driving a browser has a skill with its own intent cues: say "on the glass", "in a glass panel" or nothing at all about Chrome and <code>glass-url</code>/<code>glass-dsi</code> take the clean Glass browser; say "in my Chrome", "logged in as me" or name one of your Chrome profiles and <code>browse-url</code> takes the real one via <code>@opencode/browse</code>. A profile name picks <em>which</em> Chrome person is driven (each paired profile is a separate identity, recorded in a small local registry); when both browsers would fit and the prompt is silent about anything irreversible, the agent asks you once which one it should be — it never guesses with your real Chrome.</p>
</details>

# Included skills
Skills ship with DSI and are ready in every session:

- Coding agents: `/dsi-adr`, `/dsi-spec`, `/dsi-task`
- Browsers: `/glass-url`, `/glass-dsi`, `/glass-dsh` (the clean Glass browser) and `/browse-url` (your real Chrome)
- Integration helper for [OpenViking](https://openviking.ai/): `/dsi-ov-setup` 

# Ports & the browser brain, in plain words

**One floor = three things that talk to each other:** the **DSI page** you watch, the **DSH host** (the harness brain behind it), and the **glass brain** (the helper that lets an agent click and type in a browser). Each has its own port. On one machine they follow the **slot table** (ADR-0089 D1) — the digit *k* in the middle of each port IS the floor number:

| Floor | DSH host | DSI page (build / dev) | Glass brain |
|---|---|---|---|
| DSI-1 | **3180** | 5174 / 5175 | 9515 |
| DSI-2 | **3280** | 5274 / 5275 | 19515 |
| DSI-3 | **3380** | 5374 / 5375 | 29515 |

### Which setup am I? Pick by *what you want to keep apart*

| Your situation | What you run | What it gives you |
|---|---|---|
| **One big, trusted machine** — just me, everything local | `DSI_SLOT=2 npx @deepseek-insight/dsi@latest dsh --sync --zai --tg` | a second, fully independent floor (own host, own page, own brain, own Telegram bot) beside a live one — nothing on the other floor is touched. `DSI_SLOT` fills all three ports from one digit so they cannot disagree |
| **Two pages, one brain** — I want two windows but one harness (less memory, one set of plugins) | `DSI_SLOT=2 DSH_PORT=3180 npx … dsh --sync` | the second page dials the FIRST floor's host. You set `DSH_PORT` on purpose — the slot pattern is broken *legally*, the launcher never argues |
| **Paranoia: the host is not trusted** — agents run code I did not read | DSI/DSH inside a VM (OrbStack…), the glass brain on the Mac: `DSI_PORT=5171 DSH_PORT=3081 GLASS_BRAIN_URL=http://host.internal:9515/sse npx … dsh --sync` (inside the VM) | the harness is sandboxed; the visible browser window is born where your screen is. Only the host display can show a headed glass, so the brain stays on the Mac |
| **Paranoia + little RAM** — a VM per floor, but one browser helper for all of them | each VM floor sets its own `DSI_PORT`/`DSH_PORT` and the **same** `GLASS_BRAIN_URL` | every floor boots its own host in its sandbox; they share one brain on the Mac (one Chromium instead of *n*) |

**The rule underneath (stamp-first boot, ADR-0089 D2):** a floor writes its own addresses (`DSI_UI`, `GLASS_BRAIN_URL`) into every session it spawns. Drivers and agents — and the Telegram and WhatsApp bots — follow that **stamp**, never a guessed port. That is why a legal break of the pattern (a shared host, a brain on another machine) simply works: the stamp carries the truth.

```bash
# DSI-1 — the defaults, nothing to type
npx @deepseek-insight/dsi@latest dsh --sync --zai --tg
# DSI-2 — one digit does it: page 5274 · host 3280 · brain 19515 · bot on 4290
DSI_SLOT=2 npx @deepseek-insight/dsi@latest dsh --sync --zai --tg
# DSI-2 sharing DSI-1's harness — you name the host, the page still follows the slot
DSI_SLOT=2 DSH_PORT=3180 npx @deepseek-insight/dsi@latest dsh --sync --zai
# the long spelling of DSI-2 (what DSI_SLOT=2 fills in for you)
DSI_PORT=5275 DSH_PORT=3280 GLASS_PORT=19515 npx @deepseek-insight/dsi@latest dsh --sync --zai
```

A bare `dsh web` boot (no floor launcher) writes no stamp: that session's glass drivers die loud naming `DSI_UI` and the fix — launch through a floor, or `export DSI_UI=http://127.0.0.1:<floor-ui-port>` yourself. Full ledger: `dev/kb/open-ports/` Port Ledger KB.
<details>
<summary><strong>Env vars</strong></summary>
<table>
<tr><th>What</th><th>Default</th><th>How to move it</th><th>Plain meaning</th></tr>
<tr><td><b>The whole floor</b></td><td><em>(DSI-1)</em></td><td><code>DSI_SLOT=&lt;k&gt;</code> (1–9)</td><td>one digit for a floor on this machine: fills the three ports below from the slot table. Anything you set yourself wins (ADR-0094 D1)</td></tr>
<tr><td>DSI page</td><td><code>5174</code> <em>(DSI-1 build; dev pair 5175)</em></td><td><code>DSI_PORT=&lt;n&gt;</code> env var</td><td>the page you open in the browser — slot pair 5k74/5k75. The Telegram bot (<code>--tg</code>) follows this port automatically</td></tr>
<tr><td>DSH host</td><td><code>3180</code> <em>(DSI-1)</em></td><td><code>--port &lt;n&gt;</code> or <code>DSH_PORT=&lt;n&gt;</code> env var (flag wins)</td><td>the harness brain of the floor — slot host 3k80. Point it at ANOTHER floor's host to share that harness</td></tr>
<tr><td>Browser brain</td><td><code>9515</code></td><td><code>GLASS_PORT=&lt;n&gt;</code> env var, or a full <code>GLASS_BRAIN_URL=&lt;url&gt;</code> when the brain lives on another machine</td><td>the MCP endpoint agents use to drive the glass browser</td></tr>
<tr><td>Glass chassis</td><td><em>(this machine)</em></td><td><code>GLASS_CHASSIS_URL=&lt;url&gt;</code> env var</td><td>where Shift+click births its visible window — unset means right here</td></tr>
</table>
</details>

<details>
<summary><strong>The browser brain.</strong></summary>
<p>By default the glass browser's assistant (the MCP brain that lets an agent click and type in the browser) runs as its <strong>own separate helper process</strong> — if it fails, you lose only the glass panel. Adding <code>--playwright-mcp</code> moves that brain <strong>inside the DSI page server</strong>: one less background process and a faster start, but a brain failure can now touch the page server itself. DSI prints a banner saying so whenever you use the flag — drop the flag to go back to the helper process.</p>
<p><strong>Example — a second, self-contained floor beside a live one</strong> (nothing on the running floor is touched):</p>
<pre><code>DSI_PORT=5176 DSH_PORT=3081 GLASS_PORT=19515 npx @deepseek-insight/dsi@latest dsh --sync --playwright-mcp
# Page: http://localhost:5176 · host: 3081 · brain: http://127.0.0.1:19515/sse</code></pre>
</details>

<details>
<summary><strong>DSI in a VM, Glass on the host.</strong></summary>
<p>Run DSI/DSH inside OrbStack (or any VM) while the Glass brain stays on your Mac — that is where the headed glass can be seen (Shift+Click opens a visible Playwright window, and only the host display can show one). The VM floor boots <strong>brain-less</strong> (no brain flag — never spawn a second, invisible brain) and exports <code>GLASS_BRAIN_URL</code> pointing at the host; OrbStack exposes the Mac to its VMs at <code>host.internal</code>:</p>
<pre><code># inside the VM — floor lives here, brain dials the host
DSI_PORT=5171 DSH_PORT=3081 GLASS_BRAIN_URL=http://host.internal:9515/sse npx @deepseek-insight/dsi@latest dsh --sync</code></pre>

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
