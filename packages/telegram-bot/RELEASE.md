# RELEASE — @deepseek-insight/telegram-bot

## 0.15.0

2026-12-29 — **The Voice Shelf (ADR-0156).** Publish is **operator-gated**. Bumped from 0.14.1 as MINOR (pre-1.0: feature). Lockstep: root `bots.telegram` pin = 0.15.0; the bot compiles `@deepseek-insight/chat-bridge` 0.15.0 sources in.

- **The boot block names the flag (ADR-0156 D4/D5).** `[telegram-bot] voice: <on (whisper-cli, model ggml-base.bin) | off — <detail>; run: dsi dsh --voice>` prints after the `bridging Telegram →` line, and `/voice` answers the bridge's `voiceReplyText(st)` — `off` now ends with `. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)`. The prompt line for `engine-missing`/`model-missing` ends with `— send /voice to enable voice`; the four other reasons are byte-identical. Pinned by `tests/commands.test.ts` (AC8–AC10) and the `tests/boot.test.ts` source gate (AC11–AC12). Tg 445/445.

## 0.14.1

2026-12-29 — **The log line carries the prompt's tag (ADR-0154 D3/D6, live-gate finding).** Publish is **operator-gated**. Bumped from 0.14.0 as PATCH (pre-1.0: fix). Lockstep: root `bots.telegram` pin = 0.14.1; the bot compiles `@deepseek-insight/chat-bridge` 0.14.1 sources in.

- **The `message from` log line uses `cridTagFor` (`src/index.ts`, `c9cd74fc`)** — `[crid:<chatId>/<messageId>]` with the `-` and `/` intact, byte-equal to the tag at the start of the prompt (the 0.14.0 line went through `cridTag` and read `[crid:100381712185415859]`). `cridTag` is no longer imported here. Pinned by `tests/crid.test.ts` (AC36: the prompt's tag `toBe` `cridTagFor` on the same facts and `not.toBe` the cleaning tag; a source pin that the handler's suffix is `cridTagFor({ … channel: 'Telegram' })` and `cridTag(` is nowhere in `index.ts`). Tg 441/441.

## 0.14.0

2026-12-29 — **The CRID Base (ADR-0154).** Publish is **operator-gated**. Bumped from 0.13.2 as MINOR (pre-1.0: feature). Lockstep: root `bots.telegram` pin = 0.14.0; the bot compiles `@deepseek-insight/chat-bridge` 0.14.0 sources in (`dist/chat-bridge/src/crid.js` is the 21st bridge module — the dist lists in `tests/publish/*.test.ts` grew with it).

- **A Telegram prompt says where it came from (`src/index.ts`, `d10e4b14`)** — `routeUpdate` builds `[crid:<chatId>/<messageId>] via Telegram · <bot> · <group | private>` once, under an armed chat's notebook header and above the `From …` line; `BotDeps.botName` is the declared name; the skill launch prefixes it; the per-update log line ends with the tag (commands included). The notebook beat carries none. Tests: `tests/crid.test.ts` (AC15–AC26). Tg 436/436.
- **The line is stacked after the shapers (`src/index.ts`, `081a5a5b`)** — `promptAndStream(deps, sessionId, input, lead?: { header?, crid? })` stacks the notebook header and the crid line on the first prompt AND the model-no-images retry, so an `Attached files:` block never sits above them (ruling A of 2026-12-29 — the WhatsApp shape); `routeUpdate` passes the bare body with `{ header, crid }`, the skill launch passes `{ crid }`, the notebook beat passes nothing. Tests AC20b (flipped), AC31–AC34. Tg 441/441.

## 0.13.2

2026-12-23 — **The Bots Read the Stamp (ADR-0140, D1–D3).** Publish is **operator-gated**. Bumped from 0.13.1 as PATCH (fix). Lockstep: root `bots.telegram` pin = 0.13.2; the bot compiles `@deepseek-insight/chat-bridge` 0.11.0 sources in (`dist/chat-bridge/src/home.js` carries the resolver).

- **The resolver reads the env it is handed (`src/index.ts`, `src/floor-cli.ts`, `9c8915a0`)** — `settingsPathFor(env) = env.DSI_CONFIG_PATH ?? join(dsiHome(env), 'settings.yaml')`, defined once in `index.ts` and re-exported by the face; the module-scope `DEFAULT_SETTINGS_PATH` is gone. Pinned by `tests/floor-cli.test.ts` (+4, probe P4 turned green) and `tests/boot.test.ts` (+2, child-process boots from `<home>/settings.yaml`).
- **Boot identity and notebook logs follow the handed env (`src/index.ts`)** — `bootIdentity(argv, env, settingsPath, settings)` puts the chat map under `dsiHome(env)` (the base-dir parameter is gone); `notebookLogFor(env, …)`; `startCadenceTimer` takes `deps.env` for its fallback path. Pinned by `tests/index-coverage.test.ts` (+2), `tests/notebook-wiring.test.ts` (+1).
- **Token notice base is the caller's (`src/floor-cli.ts`, `6dc67a0f`)** — `formatDsiTokenNotice(tok.action, file, homedir())`; the display base is no longer a default inside chat-bridge (guard finding F-1).

- **Test isolation — the default-path test can no longer write over the operator's home** (`tests/index-coverage.test.ts`, 2026-12-23) — it unsets `DSI_HOME` before resolving the default settings path: a typed home beat the mocked `homedir()` and, in a DSH-child shell, named the real `~/.dsi`. Found the hard way at 06:47 that day — the fixture overwrote the operator's live `settings.yaml` during the release gates. Proven by running the test unguarded with `DSI_HOME` inherited: passes, real file untouched.

Bare boot (`~/.dsi`) and a typed `DSI_CONFIG_PATH` are unchanged. Tg 423/423.
## 0.13.1

2026-12-21 — **The tick settles the record after the wait (ADR-0133 Amendment 4, D19–D22).** Publish is **operator-gated**. Bumped from 0.13.0 as PATCH (fix). Lockstep with `@deepseek-insight/dsi` 0.23.2 (root `bots.telegram` pin = 0.13.1) and `@deepseek-insight/chat-bridge` 0.10.1.

- **`startCadenceTimer` calls `settleCadence` (`src/index.ts`, `5f26b5f2`)** — `firedOn` captured before the fire; `fire` wrapped in `try/catch`, a rejection is `beat-skip / failed` + settle + save (never a frozen clock); the ownership branch settles `busy`; the settle runs from `now()` after the wait, never from the pre-wait `t`. RCA `dev/kb/rca/2026-12/2026-12-21 - RCA — The Beat That Couldn't Fail`. Pinned by `tests/notebook-wiring.test.ts` (+4: a rejecting fire, a mid-flight re-arm, a long turn, `off` mid-flight).

## 0.13.0
2026-12-20 — **The Notebook, the Notebook Cadence and the Notebook Hand on the Telegram door (ADR-0133, Amendment 1–2).** Publish is **operator-gated**. Bumped from 0.12.0 as MINOR (ADR-0093 D5: feature). Lockstep with `@deepseek-insight/dsi` 0.23.0 (root `bots.telegram` pin = 0.13.0) and `@deepseek-insight/chat-bridge` 0.10.0.

- **`/notebook every <Nm|Nh> <task>` and `/notebook off` (`src/index.ts`, `0ceeb7c4`)** — the bot owns the beat; the cadence record is keyed by chat and fires from the bot's own tick.
- **Cadence write-through (`src/index.ts`, `00b3020f`)** — the Telegram door wires `cadenceSeam(map, save, now?)` into `startStatusListener`; `POST /cadence` writes through the router's own `setCadence` / `clearCadence` / `touchChat` / `save`. Pinned by the door's cadence tests (+3).
- **`cadence` and `ctx` verbs on `floor-cli.ts` (`eadb713d`, `4520dba6`)** — `dsi-telegram cadence --bot … --chat … --every <…|off>` and `dsi-telegram ctx --bot … --chat …`; `defaultEffects` gains the production `httpPost`.
- **`probe` verb (ADR-0132, `35fd462b`)** — the blueprint bubble carries the cause; broken blueprints are reachable through the presets route.

## 0.12.0

2026-12-18 — **The Start Handshake (ADR-0130, `d739ebc7`).** Publish is **operator-gated**. Bumped from 0.11.0 as MINOR (ADR-0093 D5: feature). **Stale-package bump**: this feature merged after `telegram-bot-v0.11.0` landed on npm, so the published 0.11.0 never carried it; lockstep with `@deepseek-insight/dsi` 0.22.1 (root `bots.telegram` pin = 0.12.0).

- **`/start` and `/help` answer a greeting derived from `COMMANDS`** (`src/index.ts`) — the Telegram door's first reply is built from the command table, so help never drifts from the commands the bot actually answers. Pinned by the package's `tests/commands.test.ts`.
## 0.11.0

2026-12-16 — **The Heard Voice Note on the Telegram door (ADR-0126 D3/D4/D5/D6, `b5d17295`, `0e2d69eb`) and the diagram pipeline re-pointed at chat-bridge (ADR-0125 D1/D3, `b0c5c812`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` 0.21.0 and `@deepseek-insight/chat-bridge` 0.9.0. Bumped from 0.10.0 as MINOR (ADR-0093 D5: features).

- **Voice as a media kind (`src/attachments.ts`, `src/index.ts`)** — a Telegram voice message is downloaded, passed to the bot as `msg.voice`, transcribed through the injected chat-bridge transcriber, and reported by `/voice`; the D5 log line gets its production fallback. Pinned by `tests/attachments.test.ts`, `tests/commands.test.ts`, `tests/boot.test.ts`.
- **Diagram pipeline re-pointed (`b0c5c812`)** — mermaid rendering now comes from chat-bridge's `mermaid-sources` / `mermaid-image` / `diagram-pictures`; behaviour unchanged.

## 0.10.0
## 0.10.0

2026-12-14 — **The Self-Healing Notebook (verified stale-session recovery, split media download/landing, stale `/cancel` cleanup, `dtime`/`crid` audit stamping, ADR-0123 W2, `6bcaf002`, `a9f5abd1`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` and `@deepseek-insight/chat-bridge` 0.8.0.

- **Split Telegram media download from session file landing** (`src/attachments.ts`) — separated `downloadTelegramMedia` from `landTelegramMedia` (keeping `shapeAttachments` backwards-compatible) and rethrew `isSessionNotFound(err)` on `client.file()` failure so stale-session recovery retries landing without re-downloading Telegram media. Pinned by `tests/attachments.test.ts`.
- **Verified one-shot stale-session recovery & `dtime`/`crid` audit stamping** (`src/index.ts`) — wrapped `[landTelegramMedia + promptAndStream]` (preserving per-attempt `ownership.claim`/`release` discipline) and `/skills` `catalog` in `recoverStaleSession`, cleared confirmed stale pointers on `/cancel` via `clearSession` (replying `nothing to cancel` without creating a session), added optional `messageId?: number` to `BotUpdate`/`toBotUpdate`, and stamped `dtime` + `crid` onto chat-map records across prompts, heals, `/new`, `/ws`, `/skills`, and `/cancel`. Pinned by `tests/commands.test.ts` and `tests/index-coverage.test.ts`.
- **ADR-0122 Face MCP `skill.test.ts` alignment & bundled `chat-bridge` 0.8.0 refresh** (`tests/skill.test.ts`, `tests/publish/manifest.test.ts`) — updated `tests/skill.test.ts` to assert the ADR-0122 Face MCP recipe (`mcp__dsi__load_tools`, `mcp__dsi__telegram`) and rebuilt `dist/` bundling `chat-bridge` 0.8.0.

## 0.9.1

2026-12-13 — **Lockstep bundled `chat-bridge` 0.7.0 refresh & test pins (ADR-0117 D4, `e96c60e7`, `2b3252f4`).** Publish is **operator-gated**.

- **Bundled `chat-bridge` 0.7.0 lockstep** (`tests/publish/manifest.test.ts`, `tests/publish/install.test.ts`, `tests/index-coverage.test.ts`) — updated tarball module pins to include the 11th shared bridge module (`dist/chat-bridge/src/browser-launch.js`), updated the `DsiClient` test harness with `publishWhatsAppPair`/`getWhatsAppPair`, and rebuilt `dist/` against `chat-bridge` 0.7.0.
- No Telegram runtime source changes in `src/`.

## 0.9.0

2026-12-12 — **The Bridge Secret (`dsitoken` clean cut & lazy pre-spawn ensure, ADR-0116, `ea2ca74d`, `8fe8162a`).** Publish is **operator-gated**. Breaking lockstep upgrade with `@deepseek-insight/dsi` and `@deepseek-insight/chat-bridge`.

- **Top-level `dsitoken` clean cut** (`src/index.ts`) — reads `dsitoken` via `chat-bridge/dsi-token.ts`; missing secret exits `1` naming `dsitoken`. Pinned by `tests/boot.test.ts` (27), `tests/settings.test.ts` (4), and `tests/index-coverage.test.ts` (35).
- **Lazy `beforeSpawn` `dsitoken` ensure (`stderr` notices only)** (`src/floor-cli.ts`) — `floor on` upgrades/mints `dsitoken` atomically (backup + mode-preserving temp + rename) before spawning when absent; zero writes when already set or on non-spawn paths. Pinned by `tests/floor-cli.test.ts` (12) and `tests/floor-cli-coverage.test.ts` (15).

## 0.8.1

2026-12-12 — **bot coverage test suites** (`5b0851ba`). Publish is **operator-gated**. Stale on npm: `0.8.0` was published before `5b0851ba` (and `3cd93aa0` landed after the `telegram-bot-v0.8.0` tag).

- **Coverage tests** — added five coverage test suites (+2,034 lines): `tests/attachments-coverage.test.ts`, `tests/floor-cli-coverage.test.ts`, `tests/index-coverage.test.ts`, `tests/markdown-telegram-coverage.test.ts`, and `tests/mermaid-image-coverage.test.ts`.
- No runtime source changes in `src/`.

## 0.8.0

2026-12-11 — **the topic line, and the topic as the reply's return address** (ADR-0100 D5 and D5-R; `ba8b313c`, `2b4d99bd`). Publish is **operator-gated**, as every publish is.

**The who-and-where line names the forum topic (D5, amendment 2026-12-11).**

- **A group message written in a forum topic now tells the agent which topic thread it came from** — the From line gains `, topic thread N` right after the group clause. Information only: one session per bot is unchanged, so topics do not become sessions.
- **The topic's name is asked for, and shown when Telegram gives one** — then the clause reads `, topic "<name>" (thread N)`. **As of 2026-12-11 it does not:** the Bot API answers `404 Not Found` to `getForumTopicInfo` (probed with a real token; an invented method name gets the same answer), so the live line is the number-only form. The seam stays armed and needs no code change the day Telegram serves such a method.
- **Nothing else moves.** The clause appears only when Telegram marks the message as a topic message (`is_topic_message`); General, a plain group, a reply thread in a non-forum group and private chats keep today's line byte for byte. The three group rules, commands, attachments and `TelegramOut` are untouched.
- **One best-effort Telegram call, at most once per topic per 60 s** (`getForumTopicInfo`, through grammY's raw api — untyped, built in `main()`); a failure is remembered and never fails, drops or duplicates a prompt. The boot log says `topic names on (getForumTopicInfo, best-effort)`.
- Tests: `tests/topic.test.ts` (new — `topicOf`, `topicClause`, `createTopicNamer` with a fake clock); `tests/commands.test.ts` (AC1–AC5, AC9 and a source gate keeping the router free of Telegram); `tests/boot.test.ts` (the seam is built in `main()`). 248 passed, 1 skipped.

**The topic is the reply's return address (D5-R, amendment 2026-12-11).** Verified live on the phone 2026-12-11; ADR-0100 D5-R is Accepted (`58da3d90`).

- **A reply to a message written in a forum topic is sent into that topic.** The bot remembers, per chat, the last topic a message came from (`createTopicMemory`, in the process, never saved) and the sender asks for it at every send: `message_thread_id` on `sendMessage` (plain, HTML and the plain fallback) and on `sendPhoto`, never on `editMessageText` (ADR-0100 D5-R1/R2). Before this change every reply landed under the forum's General topic.
- **A turn the bot was never asked for goes there too** — work started elsewhere and forwarded by the turn watcher is posted in the topic the chat last wrote in, else General (D5-R3). After a restart the note is empty, so the first unprompted turn goes to General.
- **Only a message that gets the topic clause is remembered** (D5-R4): a private chat's reply thread, a command, a message outside a topic and General itself never set the note and never send a thread. The prompt line in all three forms is byte-identical.
- **A deleted topic never swallows a reply** (D5-R5): when a send that named a topic is rejected (`error_code` 400), the bot forgets the note, logs one line — `[telegram-bot] topic rejected, sent without one (…)` — and sends once more with no topic. A 429 or a network error propagates as before; a second rejection propagates too.
- **What does not change:** one session per bot (topics share it), the `TelegramOut` interface, the plain-text fallback for rejected HTML, private chats, non-forum groups, WhatsApp. One optional fourth and fifth argument on `createTelegramOut` (`current`, `onDeadTopic`); existing calls compile and behave exactly as before. The boot log gains `topic replies on (last topic per chat)`.
- Tests: `tests/telegram-out.test.ts` (AC1–AC8: the thread on send, HTML and photo, never on edit, the one retry); `tests/topic.test.ts` (`createTopicMemory`); `tests/commands.test.ts` (the router seam: remembered only where the clause is built); `tests/turn-watcher-wiring.test.ts` (a foreign turn goes to the remembered topic); `tests/boot.test.ts` (one memory, two readers, and where the option may be named). 279 passed, 1 skipped. **Live-verified on a phone: pending** — the gate is in the spec's `W2 - Completion Notes.md`.

## 0.7.0

2026-12-10 — **busy means busy, and the photo is kept** (ADR-0110 W2/W3, `f0608745`, `607cf9d5`). Publish is **operator-gated**.

- **The chatter is told the host's reason** — a failed turn reports the details `DsiClientError` carries (chat-bridge 0.4.0); busy means busy on this door too (`src/index.ts`).
- **On the model-no-images refusal the door says so, lands each image as a file, and asks once more with its path** — one shot by construction; a document is never landed twice (D5, D6, D7).
- Tests: `tests/commands.test.ts` (the reason, the refusal, the one shot); `tests/publish/manifest.test.ts` and `install.test.ts` count nine bridge modules.

## 0.6.0

2026-12-10 — **the sealed default** (ADR-0108 D2/D3, `164f8f93`). Published by the executing session on the operator's spec instruction (task 3.1); every other publish stays **operator-gated**.

- **A bot with no `agentPreset` builds every session from the sealed `bot-std`** — `/new`, a first message, a lazy `/skills`. The default is applied where settings are read (chat-bridge 0.3.0); no line of this package's `src/` changed.
- **`/new --coder` is unchanged** — it still builds `bot-coder`; the default never shadows a flag.
- README: `agentPreset` is optional and defaults to `bot-std`. Tests: `commands.test.ts` gains the flag-not-shadowed cases (settings read through the real reader from a file with no key); hand-built fixtures carry a preset.

## 0.5.0

2026-12-10 — **diagrams as pictures, the coder door, the armed turn** (ADR-0103, ADR-0104, ADR-0106). Publish is **operator-gated** — never run from an agent turn. Stale on npm: the commits below landed after the `telegram-bot-v0.4.0` tag with the version left unchanged.

- **Mermaid replies as pictures, made by the local Chrome** (ADR-0103 D5-D9, `d0ff2da5`, `54cf1158`) — the bot sees the diagrams in a reply, reports them, and sends each as a photo; a picture no longer waits ~5 s for Chrome to close (`b61fc0b9`).
- **`/new --coder`** (ADR-0104 D5, `16f4c8bc`) — a new session built from the `coder` preset, as on the WhatsApp door.
- **The Armed Turn** (ADR-0106, `d648934c`) — the door reads the ledger baseline before the prompt and passes it as `since`; one never-started line, never "no reply text". Phone-proven on the operator's Telegram (ADR-0106 Accepted).

## 0.4.0

2026-12-07 — **groups, names and the turn watcher** (ADR-0100 D5 + D1/D2 amendment, ADR-0101 D7). Publish is **operator-gated** — never run from an agent turn.

- **@mention routing in a shared group** (ADR-0100 D5, `mention.ts`; `e1ce4f29` → `591b9c09`, `0fb5419c`, `b3db439c`, merged `b204d55e`; the final three rules `c0faea0a`) — no leading `@name`: every bot answers, each from its own session; `@me …`: this bot alone answers; any other leading `@name`: nobody answers. Only a LEADING mention counts (case-insensitive). Every group prompt is prefixed `From <name> (<@user>) in the Telegram group "<title>" (sender id N):`. Each bot learns its own and every peer's username with `getMe` at boot (`resolveBotUsernames`, best effort) — one boot line: `group mentions on: me @…; other bots @…`. A stranger's plain message gets silence; a stranger's direct `@` gets `Not authorized.` Private chats are byte-identical to 0.3.0 (BC-4). Telegram privacy mode must be OFF for every bot in the group.
- **The lesson of the two boots (RCA 2026-12-07, *The Bot That Answered From Yesterday*)** — the 0.3.0 tarball was still the registry's latest a day after D5 merged, so `--tg` started a bot with no `routeGroupMessage` and both bots answered an `@mention`. If the boot log lacks `group mentions on` and `turn watcher on`, the process is on an old `dist`.

- **Breaking:** a flat `telegram:` block (no `bots[]`) **no longer boots** — `BotsConfigError` prints the exact YAML to add. Wrap the flat `botToken` / `allowUserIds` in a `bots[]` entry and give the bot a real name (its Telegram username, lowercased and hyphenated).
- **Breaking:** every `floor on` / `floor off` needs `--bot <name>`; without it exit 1 naming the declared bots and **nothing is spawned**. WhatsApp: `floor on --bot whatsapp` (its face declares exactly that one bot).
- Every bot process is started as `node dist/index.js --bot <name>`; every chat map is `~/.dsi/telegram-chats.<name>.json`; every log is `~/.dsi/logs/telegram-bot-<k>-<name>.log`; `off --bot <name>` verifies the name on every face. A bot literally called `default` is an ordinary name. `DEFAULT_BOT` / `DEFAULT_BOT_NAME` are gone from `packages/*/src`.
- `floor status` prints the `bot` column when a face declares more than one bot — derived from the list, never from the word `default`.
- Pinned by tests: `chat-bridge/tests/floor-plan.test.ts` (43), `bots-config.test.ts` (14), `tests/boot.test.ts` (22), `floor-cli.test.ts` (7), `settings.test.ts` (3); `whatsapp-bot/tests/boot-argv.test.ts` (4), `floor-cli.test.ts` (11).
- **The bridge streams EVERY turn on its mapped sessions, whoever started it (ADR-0101 D7, 2026-12-06).** A per-process turn watcher (`chat-bridge/src/turn-watcher.ts`, face-neutral) polls each un-owned mapped session every 2 s for `turn.running`; a turn the local prompt path did not start — a `dispatch` steer, a report-back — is streamed with the ordinary `streamReply` to the chat(s) mapped to that session. `promptAndStream` claims its session (ownership) from just before the prompt until its stream ends, so a turn is never streamed twice; a second prompt during a watched turn still gets the busy reply. One boot line: `turn watcher on: N mapped session(s)`. The watcher rides in BOTH faces' `dist/` (the bridge's eighth module — the pack gates pin it). Pinned by `chat-bridge/tests/turn-watcher.test.ts` (10), `tests/turn-watcher-wiring.test.ts` (13).

## 0.3.0

2026-12-06 — **many bots per floor** (ADR-0100, waves `f6e6d633`, `b3058a56`, `c49c7dae`; merged into main `f57b7bc4`). One Telegram token = one process, found by declaration like the first; a floor runs up to seven. Publish is **operator-gated** — never run from an agent turn.

- **`telegram.bots[]`** (`packages/chat-bridge/src/bots-config.ts`, D1) — `{name, botToken, allowUserIds, agentPreset?, cwd?}` per bot; a settings file with no `bots` key was, in 0.3.0, the one-element `default` alias *(removed by the 0.4.0 entry above)*. Dies loud naming the bot on a duplicate name, a duplicate token, a missing token / allow-list, a bad name (`^[a-z][a-z0-9-]{0,31}$`), an empty list. Pinned by `tests/bots-config.test.ts` (14).
- **`--bot <name>` on every verb** (`floor-cli.ts`, `floor-plan.ts`, D2) — `floor on|off|status [--bot name]`. A named bot is spawned as `node dist/index.js --bot <name>`, answers on `4k92`…`4k97` (the default bot keeps `4k90`; WhatsApp's `4k91` is skipped — `slot.ts` `BOT_SLOTS_PER_FLOOR = 7`), keeps its own chat map (`~/.dsi/telegram-chats.<name>.json`) and log (`~/.dsi/logs/telegram-bot-<k>-<name>.log`), and reports `bot` in its status body. In 0.3.0 a bare `floor on` was byte-identical to 0.2.1's spawn *(removed by the 0.4.0 entry above)*.
- **An unambiguous kill** — `off --bot <name>` requires that name on the pid's command line (in 0.3.0 the default bot's required none — now every bot's requires its own); one bot's `--off` can never take the other's process. The one-token rule is per bot: another floor running the *same* bot refuses, a different declared bot does not.
- **`agentPreset` on every session** (`dsi-client.ts`, D3) — `createSession(cwd, agentPreset)`; a bot whose entry names a preset builds every session (`/new`, first touch, lazy `/skills`) from it. No preset → the one-argument call, as before. A preset with `skill-filesystem {includeDefaultRoots: false, customSkillDirs: […]}` seals the bot's skills — proven by catalog: `[office, ops-marker]`, no global skill.
- **Live-verified** on the operator's phone (slot 1): two bots, `/id` per allow-list, a sealed turn, `off --bot` leaving the first bot's pid untouched.
- **E1, learned again** — both faces' `tsconfig.build.json` sweep `../chat-bridge/src/**`, so the new bridge module rides in both `dist/`s; the self-contained-dist pins now list seven modules (`bots-config.js`).
- Pinned by tests: `chat-bridge/tests/slot.test.ts` (13), `floor-plan.test.ts` (43), `dsi-client.test.ts` (13), `tests/boot.test.ts` (17), `commands.test.ts` (42), `floor-cli.test.ts` (7), `settings.test.ts` (2) — 120 in this package, 107 in chat-bridge.

## 0.2.1

Patch (2026-12-05): **the 0.2.0 tarball could not start from an npm install** — it imported `@deepseek-insight/chat-bridge` by name, and that package is workspace-only (`private`, never on the registry): `ERR_MODULE_NOT_FOUND` for a global install. Same class as the 0.1.1 lesson, new cause. Publish is **operator-gated**.

- **Neutral half extracted** (ADR-0098 D1, `34a3c373`) — the chat map, turn loop, slot arithmetic, status listener, floor planners and the typed `/api/dsh/*` client moved to `packages/chat-bridge` so the WhatsApp bot can share them; `chat-bridge` moved from `dependencies` to `devDependencies` — it is a build-time input now, and as a runtime dep the tarball demanded a package that is not on the registry. Tests: 11 files / 105 tests here, 7 files / 73 in the bridge.
- **E1 (2026-12-05, ADR-0098 D1 amendment) — `dist/` is self-contained.** `@deepseek-insight/chat-bridge` is a workspace-only package (`private`, `.ts` source), so a tarball that imported it by name could not run from npm (`ERR_MODULE_NOT_FOUND`; `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` with the bridge linked). Build = `tsc -p tsconfig.build.json` with `rootDir` lifted to `packages/` (both packages emit: `dist/telegram-bot/src/*.js`, `dist/chat-bridge/src/*.js`) **then** `scripts/bundle-bridge.mjs`, which moves the face's modules back to `dist/` root (bin and `start` import `dist/index.js` / `dist/floor-cli.js`), rewrites every `@deepseek-insight/chat-bridge/<m>.ts` specifier to the relative `./chat-bridge/src/<m>.js` (tsc `paths` does not rewrite bare specifiers — probed), and exits non-zero if one survives. The six bridge modules ship inside `dist/chat-bridge/src/`. `chat-bridge` moved from `dependencies` to `devDependencies`: it is a build-time input now, and as a runtime dep the tarball demanded a package that is not on the registry. Pinned by `tests/publish/install.test.ts` (5): `pnpm pack` → a fresh consumer project in a `mkdtemp` **outside** the checkout installs the tarball as a dependency → `import` from under its `node_modules/` and the linked bin both run. The old test unpacked inside the checkout and passed vacuously.

## 0.2.0

2026-12-04 — **rendered replies** (ADR-0097, waves 1–3). The bot renders Markdown to Telegram HTML with its own emitter over the `marked` lexer; `parse_mode: "HTML"` on every reply send and edit; link previews are off. Publish is **operator-gated**.

- **D1 — one renderer, one owner** — `src/markdown-telegram.ts`: `marked.lexer` → seven-tag Telegram HTML, block-boundary grouping, tag-aware splitter, plain-text + parse-error rule. `src/telegram-out.ts` is the only module naming `parse_mode` (HTML, previews off, plain fallback with one log line). Dependency `marked ^18.4.0`.
- **D2 — chunking** — block-boundary first, tag-aware second; the limit is **4 000 visible characters** (the old 5 000-char case re-pinned). `src/reply-stream.ts`: `TelegramOut` gains `{ html }`; preview edits carry the first chunk's html; finals are `renderTelegramChunks`.
- **D3 — one fallback owner** — a parse rejection resends the same chunk as plain text; nothing else changes.
- **D4 / D5 — the seam** — `createTelegramOut(ctx.api, chatId)` replaces the hand-built `BotOut` in `src/index.ts`; every command reply keeps one-argument `sendMessage(text)`; headings render bold on their own line, command replies stay plain.
- Pinned by tests: `tests/markdown-telegram.test.ts` (12), `tests/telegram-out.test.ts` (7), `tests/reply-stream.test.ts` (10), `tests/commands.test.ts` (+6 plain-only), `tests/boot.test.ts` (seam source gates); the manifest pin (grammy + marked + yaml at 0.2.0) and the pack gate naming the two new dist files. Package gates at the time: 15 files / 157 tests, typecheck clean, publint clean. (Since ADR-0098 D1 the neutral half and its tests live in `packages/chat-bridge`: 11 files / 105 tests here + 7 files / 73 there.) Verified live on the lane bot (`html rejected = 0`).

## 0.1.1

Patch (2026-12-03): **the 0.1.0 tarball could not start from an npm install.** `npx @deepseek-insight/dsi@latest dsh --sync --tg` installed the bot globally, then `dsi-telegram on` died with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` — Node strips TypeScript types itself, but **refuses for any file under `node_modules`**, unconditionally, on every Node version. 0.1.0's D2 ("the tarball is the source tree") and D4 ("spawns src/index.ts, works from an npm install") were both false for an installed package; they held only in the checkout, where the path has no `node_modules`. The floor itself booted (the `--tg` door never blocks on the bot), so the symptom was a silent no-bot floor. Publish stays **operator-gated**.

- **D2 (amended)** — the tarball ships **compiled JavaScript in `dist/`**, built by `tsc -p tsconfig.build.json` (`rewriteRelativeImportExtensions` turns the source's `.ts` imports into `.js`; the checkout keeps running `src/*.ts` on Node's own stripping for tests and typecheck). `files` = `dist`, `bin`, `README.md` — `src/` stays out.
- **D4 (amended)** — `floor on` spawns `process.execPath <PKG_ROOT>/dist/index.js`; the `--off` pid check accepts `dist/index.js` **or** `src/index.ts`, so a 0.1.0 bot still running from a source tree can be retired by the 0.1.1 CLI.
- **D7 (new) — package.json owns the publish ritual**, so no release can forget the build: `prepack` = `pnpm run build`; `prepublishOnly` = `pnpm typecheck && pnpm test && pnpm lint:package`; `test` builds first; the checkout spelling `pnpm floor` builds then runs `dist/floor-cli.js`. Both spellings (`dsi-telegram` bin and `pnpm floor`) now run the same compiled file.
- Pinned by tests: `tests/publish/manifest.test.ts` (dist in the pack list, src out, the ritual scripts) and the new `tests/publish/install.test.ts` — unpacks the real tarball under a `node_modules` path and runs its bin on plain node (the exact 0.1.0 failure, zero network).

## 0.1.0

First publish, created for ADR-0093 (*The Bot Ships Alone*, 2026-12-03). Publish is **operator-gated** — never run from an agent turn. The agent's gates are `npm pack --dry-run --json`, `publint` (`pnpm lint:package`) and the bin dry run, all pinned by `tests/publish/`.

- D1 — a second package, `@deepseek-insight/telegram-bot`, installed on its own (`npm i -g`); never a dependency of `@deepseek-insight/dsi`, which never learns the bot exists.
- D2 — the tarball is the source tree: `files` = `src`, `bin`, `README.md`; no `dist`, no build step, no `tsx` — Node >= 22.19 strips the types itself.
- D3 — the bin is `dsi-telegram <status|on|off> [--slot k]` (bare = status); `pnpm --dir packages/telegram-bot floor …` is the checkout spelling of the same `floor-cli.ts`.
- D4 — `floor on` spawns `process.execPath <PKG_ROOT>/src/index.ts` with no loader flags, so it works from an npm install as well as a checkout; `--off`'s pid verification is untouched.
- D5 — own semver from 0.1.0, recorded in this file; the first `## ` heading is pinned to `package.json` by test (the container-base 0.3.3 lesson).
- D6 — the `dsi-telegram` skill names both spellings in prose; there is no layout detection in a command line.
