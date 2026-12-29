# RELEASE — @deepseek-insight/whatsapp-bot

## 0.14.0

2026-12-29 — **The Voice Shelf (ADR-0156).** Publish is **operator-gated**. Bumped from 0.13.1 as MINOR (pre-1.0: feature). Lockstep: root `bots.whatsapp` pin = 0.14.0; the bot compiles `@deepseek-insight/chat-bridge` 0.15.0 sources in.

- **The boot block names the flag (ADR-0156 D4/D5).** `[whatsapp-bot] voice: <on (…) | off — <detail>; run: dsi dsh --voice>` prints after the `bridging WhatsApp →` line, and `/voice` answers the bridge's `voiceReplyText(st)` — `off` now ends with `. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)`. An audio note whose engine is missing answers `… (engine-missing) — send /voice to enable voice`. Pinned by `tests/router.test.ts` (AC13, AC14, AC16) and a new voice source gate in `tests/boot.test.ts` (AC15). Wa 511/511.

## 0.13.1

2026-12-29 — **The CRID Base (ADR-0154).** Publish is **operator-gated**. Bumped from 0.13.0 as PATCH (pre-1.0: an internal move — the line is byte for byte the same). Lockstep: root `bots.whatsapp` pin = 0.13.1; the bot compiles `@deepseek-insight/chat-bridge` 0.14.0 sources in (`dist/chat-bridge/src/crid.js` — the dist list in `tests/publish/manifest.test.ts` grew with it).

- **The line builder moved to the bridge (`src/index.ts`, `20381044`)** — `cridLine`, `cridTag`, `withCridLine` are imported from `@deepseek-insight/chat-bridge/crid.ts` and called with `channel: 'WhatsApp'`; `src/crid.ts` is gone and the line is byte for byte the same (the router's crid block and the moved `crid.test.ts` rows AC1–AC9 verbatim). Wa 507/507.

## 0.13.0

2026-12-27 — **The Silent Stranger (ADR-0153).** Publish is **operator-gated**. Bumped from 0.12.2 as MINOR (pre-1.0: feature; the default for unknown private senders changes from a reply to silence). Lockstep: root `bots.whatsapp` pin = 0.13.0; the bot compiles `@deepseek-insight/chat-bridge` 0.13.0 sources in.

- **Strangers are silent by default (`src/index.ts`, `d17bd75e`, `fc82cf92`)** — a private sender not on `allowJids` gets nothing on every `privateMessage` mode — no reply, no DSI call, `/id` included — and one log line `[whatsapp-bot] private message ignored — sender not allowed (chat <chatId>, sender <sender>, phone <alt or unknown>)` (`privateRefusalLine`); `strangers: notAuthorized` on the bot entry restores the `Not authorized.` reply (the log line is still written); `disabled` keeps its own line, a listed sender's `/id` still answers on every bot; the boot line gains `— strangers: <silent | notAuthorized>` and `— strangers "<value>" not understood, using silent` on a typo. README step 4 reads the sender id from the log line. Pinned by `tests/router.test.ts`, `tests/settings.test.ts`, `tests/boot.test.ts`.

## 0.12.2

2026-12-23 — **The Bots Read the Stamp (ADR-0140, D1–D3).** Publish is **operator-gated**. Bumped from 0.12.1 as PATCH (fix). Lockstep: root `bots.whatsapp` pin = 0.12.2; the bot compiles `@deepseek-insight/chat-bridge` 0.11.0 sources in (`dist/chat-bridge/src/home.js` carries the resolver).

- **The resolver reads the env it is handed (`src/floor-cli.ts`, `src/index.ts`, `9c8915a0`)** — `settingsPath(env) = env.DSI_CONFIG_PATH ?? join(dsiHome(env), 'settings.yaml')`, the three-term order shell, launcher, server and bots now share. The module-scope `DEFAULT_SETTINGS_PATH` (a home frozen at import — the reason 0.12.1 answered `no bot named “whatsapp-1” — declared: whatsapp-2` on floor 2) is gone. Pinned by `tests/floor-cli.test.ts` (+4, probe P1 turned green) and `tests/boot.test.ts` (+3, child-process boots from `<home>/settings.yaml`); `tests/boot-argv.test.ts`'s source-text pin became a behavior pin.
- **Every home path follows the handed env (`src/index.ts`, `src/auth.ts`)** — chat map `chatMapPathFor(name, env)`, credential folders `authDirForSlot(k, env)` / `authDirFor(k, name, env)`, notebook logs `notebookLogFor(env, …)`, the face log; no `homedir()` base default remains, the unused `CHAT_MAP_PATH` constant is removed. Pinned by `tests/auth.test.ts`, `tests/index-coverage.test.ts`, `tests/notebook-wiring.test.ts`.
- **Token notice base is the caller's (`src/floor-cli.ts`, `6dc67a0f`)** — `formatDsiTokenNotice(action, file, homedir())`; the display base is no longer a default inside chat-bridge (guard finding F-1).

- **Test isolation — `tests/publish/bin.test.ts` runs the shim in an isolated temp home** (2026-12-23) — the two `status` cases inherited the environment and read the operator's live settings (red the moment it declared no WhatsApp bot). Filed, unchanged: `status` exits 1 with `the face declares no bots` when no bot is declared, where ADR-0105 D6 says exit 0 always — pre-existing.

Bare boot (`~/.dsi`) and a typed `DSI_CONFIG_PATH` are unchanged. Wa 502/502.
## 0.12.1

2026-12-21 — **The tick settles the record after the wait (ADR-0133 Amendment 4, D19–D22).** Publish is **operator-gated**. Bumped from 0.12.0 as PATCH (fix). Lockstep with `@deepseek-insight/dsi` 0.23.2 (root `bots.whatsapp` pin = 0.12.1) and `@deepseek-insight/chat-bridge` 0.10.1.

- **`startCadenceTimer` calls `settleCadence` (`src/index.ts`, `5f26b5f2`)** — the same four edits as the Telegram door in the WhatsApp copy of the loop: `firedOn`, `try/catch` around `fire` (`beat-skip / failed` on a rejection), `busy` arriving as `fire === false`, the settle from `now()` after the wait. Pinned by `tests/notebook-wiring.test.ts` (+4, mirror of the Telegram cases).

## 0.12.0
2026-12-20 — **Parity with the Telegram door: the Notebook, the Notebook Cadence and the Notebook Hand on WhatsApp (ADR-0133, Amendment 1–2).** Publish is **operator-gated**. Bumped from 0.11.0 as MINOR (pre-1.0: features). Lockstep with `@deepseek-insight/dsi` 0.23.0 (root `bots.whatsapp` pin = 0.12.0) and `@deepseek-insight/chat-bridge` 0.10.0.

- **`/notebook every` and cadence write-through (`src/index.ts`, `0ceeb7c4`, `00b3020f`)** — the same `cadenceSeam` as the Telegram door, keyed by the JID chat map; the header reads the record once. Pinned by the door's cadence tests (+3).
- **`cadence` and `ctx` verbs on `floor-cli.ts` (`eadb713d`, `4520dba6`)** — `--chat` accepts digits, negative supergroup ids, `…@s.whatsapp.net`, `…@g.us` (`CHAT_ID_RE`, shared with the Face runner).
- **`probe` verb (ADR-0132, `35fd462b`)** — parity with the Telegram door.

## 0.11.0

2026-12-16 — **Pictures Through the WhatsApp door (ADR-0125 D2/D4, `b25f9748`) and The Heard Voice Note on the WhatsApp door (ADR-0126 D3/D5/D6, `296fdc1f`, `32121fd0`, `f27f8b44`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` 0.21.0 and `@deepseek-insight/chat-bridge` 0.9.0. Bumped from 0.10.0 as MINOR (pre-1.0: features).

- **`sendPhoto` seam and `picturePointers` (`src/whatsapp-out.ts`)** — diagram pictures from chat-bridge's `diagramPictures` are wired into the send strategy, so mermaid blocks ship as photos instead of text. Pinned by `tests/whatsapp-out.test.ts`, `tests/markdown-whatsapp.test.ts`.
- **The heard voice note (`src/attachments.ts`, `src/index.ts`)** — the transcriber is injected from the voice block, one `voice:` log line per failure, `/voice` reports; `composePrompt` literals carry `voice: []` since `ShapedInbound.voice` became required (`f27f8b44`). Pinned by `tests/router.test.ts`, `tests/attachments.test.ts`, `tests/index-coverage.test.ts`.

## 0.10.0
## 0.10.0

2026-12-14 — **The Self-Healing Notebook (verified stale-session recovery, pre-downloaded media retry safety, stale `/cancel` cleanup, `dtime`/`crid` audit stamping, ADR-0123 W2, `6bcaf002`, `a9f5abd1`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` and `@deepseek-insight/chat-bridge` 0.8.0.

- **Rethrow `isSessionNotFound` on file landing while preserving plain landing notes** (`src/attachments.ts`) — `landFiles` now rethrows `session/not-found` errors from `client.file()` so stale-session recovery can heal and retry landing using already-downloaded Baileys media without a second `downloadMediaMessage` call. Pinned by `tests/attachments.test.ts`.
- **Verified one-shot stale-session recovery & `dtime`/`crid` audit stamping** (`src/index.ts`) — pre-downloaded inbound media once via `shapeInbound` before `recoverStaleSession`, wrapped `[landFiles + promptAndTurn]` and `/skills` `catalog` in `recoverStaleSession`, updated `/cancel` to clear confirmed stale pointers via `clearSession` and reply `nothing to cancel` without creating a new session, and stamped `dtime` + `cleanCrid(msg.key.id)` onto chat-map records across prompts, heals, `/new`, `/ws`, `/skills`, and `/cancel` (`private-gate.ts` untouched). Pinned by `tests/router.test.ts`, `tests/index-coverage.test.ts`, and Live-Verify Gate on `:5201`.
- **ADR-0122 Face MCP `skill.test.ts` alignment & bundled `chat-bridge` 0.8.0 refresh** (`tests/skill.test.ts`, `tests/publish/manifest.test.ts`) — updated `tests/skill.test.ts` to assert the ADR-0122 Face MCP recipe (`mcp__dsi__load_tools`, `mcp__dsi__whatsapp`) and rebuilt `dist/` bundling `chat-bridge` 0.8.0.

## 0.9.0

2026-12-13 — **The Pairing Screen (QR matrix publisher, live pairing lifecycle, desktop/VM browser launch & hint, `privateMessage` default `mention`, ADR-0117, `5ab7b81e`, `b89ac4d7`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` and `@deepseek-insight/chat-bridge` 0.7.0.

- **QR matrix & live pairing lifecycle publisher** (`src/qr.ts`, `src/index.ts`) — added `qrMatrix()` using `qrcode-terminal/vendor/QRCode` (zero new runtime dependencies) and best-effort lifecycle publishing (`qr`, `paired`, `expired`, `error`, 1500 ms exit flush cap) to `/api/dsh/whatsapp/pair` via `chat-bridge`. Pinned by `tests/qr.test.ts`, `tests/boot.test.ts`, and `tests/index-coverage.test.ts`.
- **Honest desktop browser launch & VM/headless URL hint** (`src/floor-cli.ts`) — `pair` opens DSI's live `/pair?bot=<name>` screen on desktop hosts via `chat-bridge/browser-launch.ts` and prints a copy-paste URL hint alongside the fallback log path on SSH, OrbStack Linux VMs, headless hosts, or when `DSI_NO_BROWSER=1`. Pinned by `tests/floor-cli.test.ts` and `tests/floor-cli-coverage.test.ts`.
- **`privateMessage` defaults to `mention`** (`src/private-gate.ts`, ADR-0117 D6) — changed `DEFAULT_PRIVATE_MODE` from `'allow'` to `'mention'` so newly paired bots sharing the operator's personal WhatsApp number stay silent on bare 1:1 messages unless woken with the wake word or contact chip (`allow` remains opt-in). Pinned by `tests/private-gate.test.ts`, `tests/router.test.ts`, `tests/settings.test.ts`, and `tests/settings-edit.test.ts`.
- **Docs & manifest lockstep** (`README.md`, `tests/publish/manifest.test.ts`) — documented the `/pair` flow and `mention` default; updated bundled bridge module pin to 11 modules (`browser-launch.js`).

## 0.8.0

2026-12-12 — **The Bridge Secret (`dsitoken` clean cut, lazy pre-spawn ensure, honest `pair` exit gate, ADR-0116, `ea2ca74d`, `8fe8162a`).** Publish is **operator-gated**. Breaking lockstep upgrade with `@deepseek-insight/dsi` and `@deepseek-insight/chat-bridge`.

- **Top-level `dsitoken` clean cut** (`src/index.ts`) — reads `dsitoken` via `chat-bridge/dsi-token.ts`; missing secret exits `1` naming `dsitoken`. Pinned by `tests/boot.test.ts` (34), `tests/settings.test.ts` (9), and `tests/index-coverage.test.ts` (24).
- **Lazy `dsitoken` ensure on `pair` and `on` (`stderr` notices only)** (`src/floor-cli.ts`) — `pair` upgrades/mints `dsitoken` + writes `whatsapp.bots[]` in ONE atomic write; `on` runs `beforeSpawn` lazily (zero writes when already set or skipped); notices emit strictly on `stderr` so `firstLine(on.stdout)` stays intact. Pinned by `tests/floor-cli.test.ts` (26) and `tests/floor-cli-coverage.test.ts` (26).
- **Honest `pair` exit gate** (`src/floor-cli.ts`) — exits `0` with `pairing ... — scan the QR` only when `startBot()` answers its status port (`code === 0`); exits `1` with diagnostics when the bot dies on boot.

## 0.7.1

2026-12-12 — **bot coverage test suites** (`5b0851ba`). Publish is **operator-gated**.

- **Coverage tests** — added three coverage test suites (+1,879 lines): `tests/floor-cli-coverage.test.ts`, `tests/index-coverage.test.ts`, and `tests/whatsapp-out-coverage.test.ts`.
- No runtime source changes in `src/`.

## 0.7.0

2026-12-11 — **the chip is an address: a contact-list mention is read from every envelope and stripped in every private mode** (ADR-0114 The Chip Is an Address, `8a904c4e`, `1655b6e2`, `287a9c7f`; ADR-0115 The CRID Tag, `d9eeeeed`). Publish is **operator-gated**. Both ADRs are Accepted by the operator after a phone proof (`32d135b9`, `bacfe645`).

- **One reader opens every box** — `src/envelope.ts`: the text from the text box as before, the addressed list from the text, image, document, audio and video boxes. A tagged photo in a group is answered; the caption still reaches the agent once (D1).
- **A chip of this bot in the first word of a private message is an address in `allow` and `mention` alike** — stripped, the rest handled as a normal message; `@Bot /new --coder` runs on both (D2–D5).
- **Several chips are one address line** (amendment 2026-12-11, after the phone gate): `@A @B /new --coder` runs on both bots — the whole run of leading `@`-words is stripped, not only the first.
- **In a group the chip comes off too** (amendment 2026-12-11b, found by the phone gate): once the group gate names this bot, the chips at the front are removed, so `@Bot /new --coder` in a group is the command, not a prompt.
- **The CRID tag** (ADR-0115): every prompt a bot forwards begins with `[crid:<id>] via WhatsApp · <bot> · <group | private>`, so a prompt from a chat and one typed in the Web GUI are told apart in the transcript, and every answer traces to the one message that caused it. The `message from` log line carries the same id.
- **Unchanged:** the group gate's three questions — whether a bot is named —, `mention`'s typed wake word, `disabled`, a hand-typed `@name`, the commands, the reply side.
- Tests: 284 → 355 passed (19 → 21 files). One existing source pin (`tests/boot.test.ts`, the exact `privateGate` call line) is updated in lockstep with the third argument the ADR prescribes.

## 0.6.0

2026-12-11 — **the shared inbox: a private message wakes the bot only when it starts with the wake word** (ADR-0113 The Shared Inbox, `ccdff901`, `01c81f45`). Publish is **operator-gated**; a bot picks the feature up at its next `on`. Proven by its tests and on the phone (ADR-0113 Accepted, `ca37cf81`: bare messages left alone with a log line, `@`-prefixed ones answered, `allow` unchanged).

- **Each bot has a `privateMessage` mode** — `allow` (today's behaviour and the default: absent or not one of the three → `allow`), `mention` (a private message wakes the bot only when its first word starts with the wake character; the word is stripped and the rest handled as a normal message) or `disabled` (no private reply at all, `/id` excepted) (D1, D3–D5).
- **One wake character on the section: `whatsapp.wakeupBot`**, `@` when absent, written **quoted** (D2).
- **A message left for the human is silent in the chat and one line in the log** — `private message ignored — disabled`, `private message ignored — no wake word (chat …, sender …)` (D6).
- **One boot line** — `private messages: <mode>` (+ ` (wake "@")` for `mention`, + the default it took) (D8).
- **The rule is one pure module** — `src/private-gate.ts`, asked at one place in `routeUpdate` (D9); `settings-edit.ts` is unchanged and keeps both hand-edited keys (D10).
- Needs `@deepseek-insight/chat-bridge` from the same change (`WhatsAppBotSpec.privateMessage`).
- Tests: 245 → 284 passed (19 files); no existing test line changed.

## 0.5.0

2026-12-11 — **a bot answers to either of its names, and a silence says why in the log** (ADR-0112 W1–W2, `808d69cc`, `ceb75dae`; proven on the phone, ADR Accepted `a2b9fcf2`). Publish is **operator-gated**; restart each declared bot onto the build.

- **The group gate honours a mention of either name** — the bot's phone identity or its LID, compared by identity number so the pairing file's `<digits>:<device>@lid` and a mention's `<digits>@lid` are one name (D1, D3). `isMentioned` replaces the exact-string `includes`.
- **The bot keeps its second name** — `meLid`, seeded from the pairing file before every socket and re-read on every `creds.update` (D2). Until it is known the gate behaves exactly as before (D5).
- **An ignored group message writes one log line, never a chat reply** — `group message ignored — groups off | not mentioned | sender not allowed (chat …, sender …)`, naming the first failed question (D4).
- **The boot line prints both names** — `group names: me <phone identity>, lid <lid or unknown>` (D6); the inbound line gains the sender's `participantAlt`.
- Tests: `tests/router.test.ts` gains AC1–AC9, `tests/boot.test.ts` gains AC10–AC12 and the BC-4 source gate — 231 → 245 passed.

## 0.4.0

2026-12-10 — **the envelope, the reason, and the photo kept** (ADR-0110 W1–W3, `d560a699`, `f0608745`, `607cf9d5`; proven live `81592aa2`). Publish is **operator-gated**.

- **The door hands Baileys the whole message** (`src/attachments.ts`, `src/index.ts`, D1, D2) — a failed download is logged with the shape it was handed (D8); the real downloader is pinned offline (D9).
- **The chatter is told the host's reason** — the details `DsiClientError` carries (chat-bridge 0.4.0); busy means busy on this door too.
- **On the model-no-images refusal the door says so, lands 1 of 2 images as a file, and asks once more with its path** — one shot by construction; a document is never landed twice (D5–D7).
- Tests: `tests/attachments.test.ts`, `tests/media-shape.test.ts` (new), `tests/router.test.ts`; `tests/publish/manifest.test.ts` counts nine bridge modules.

## 0.3.0

2026-12-10 — **the sealed default** (ADR-0108 D2/D3, `164f8f93`). Published by the executing session on the operator's spec instruction (task 3.1); every other publish stays **operator-gated**.

- **A bot with no `agentPreset` builds every session from the sealed `bot-std`** — all three create sites (first message, `/new`, lazy `/skills`). The default is applied where settings are read (chat-bridge 0.3.0); no line of this package's `src/` changed. A bot declared without `--preset` is sealed from its first session.
- **`/new --coder` is unchanged** — it still builds `bot-coder`; the chat map stores no preset.
- README: `agentPreset` is optional and defaults to `bot-std`. Tests: `router.test.ts` gains the flag-not-shadowed cases; `settings.test.ts` expects `bot-std` for an absent, blank or junk key.

## 0.2.0

2026-12-10 — **several WhatsApp bots per floor, one per number, declared as a list — and `pair` / `unpair` as floor verbs** (ADR-0105 *The Second Number*, `9bb78612`, `f6f4fb24`). Publish is **operator-gated** — never run from an agent turn.

**Stale on npm.** npm's 0.1.1 is a build from before ADR-0100: its `floor` command knows neither `--bot` nor `pair`. Everything since the `whatsapp-bot-v0.1.1` tag ships here for the first time — the one declared bot `whatsapp` (`0d9f42c6`), the turn watcher (`c72d96d9`), the birth door (`16f4c8bc`), and this wave.

- **The list.** `whatsapp.bots[]` in `~/.dsi/settings.yaml`; a flat `whatsapp:` block still reads as the one bot `whatsapp` (nothing to migrate). Each bot has its own `allowJids`, `allowGroups`, `agentPreset` and `cwd`.
- **The row.** Bot *i* answers its status port on `4k50 + i` (seven per floor); the bot `whatsapp` is `4k50`. `4k91` is unclaimed. A status body carries `bot` and `number` (null until paired).
- **Paths keyed by name.** `whatsapp` keeps its credential folder, chat map and log character for character; any other bot gets `whatsapp-auth-<k>-<name>/`, `whatsapp-chats.<name>.json`, `whatsapp-bot-<k>-<name>.log`.
- **`floor pair --bot <name> [--allow <number>]… [--preset <name>]`** — refusals first, the entry written first (backup, temp file, rename — the write needs full file access), then a start inside a three-minute pair window with the QR in the log. A declared-but-unpaired bot is a normal, visible state.
- **`floor unpair --bot <name>`** — stop → logout → credentials aside → entry removed.
- **Bare `on` / `off`** visit every declared bot (an unpaired one is skipped with exit 0); the table gains a `pairing` column.
- **One number is one live bot** — enforced between the bots of a floor at every open, never on a reconnect.
- **`/new --coder`** answers on this door as on Telegram (ADR-0104 D5, ADR-0105 D10).
- Requires `@deepseek-insight/chat-bridge` ≥ the ADR-0105 build (the row, the face policy, the live status body).


## 0.1.1

Patch (2026-12-05): **README only — the Setup chapter rewritten to the shipped truth and for a first-time reader** (`272965d9`). No code changes; the npm page of 0.1.0 showed the stale setup. Publish is **operator-gated**.
