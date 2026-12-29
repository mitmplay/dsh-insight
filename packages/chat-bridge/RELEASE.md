# RELEASE — @deepseek-insight/chat-bridge

## 0.15.0

2026-12-29 — **The Voice Shelf (ADR-0156).** Publish is **operator-gated**. Bumped from 0.14.1 as MINOR (pre-1.0: new exports). Lockstep with `@deepseek-insight/dsi` 0.29.0, `telegram-bot` 0.15.0 and `whatsapp-bot` 0.14.0.

- **One home for the voice text (ADR-0156 D5).** `voice-note.ts` exports `VOICE_ENABLE_HINT` (`send /voice to enable voice`), `VOICE_INSTALL_CMD` (`dsi dsh --voice`, the one spelling) and `voiceReplyText(st)` (the `/voice` reply from the door-seam's status). `voiceNoteLine` appends the hint for `engine-missing` and `model-missing` only; the other four reasons and the ok line are byte-identical. No new module, so the bots' bundled dist list is unchanged. Pinned by `tests/voice-note.test.ts` (AC1–AC7). CB 421 passed + 1 skipped.

## 0.14.1

2026-12-29 — **The log line carries the prompt's tag (ADR-0154 D3/D6, live-gate finding).** Publish is **operator-gated**. Bumped from 0.14.0 as PATCH (pre-1.0: fix). Lockstep with `@deepseek-insight/dsi` 0.28.1 and `@deepseek-insight/telegram-bot` 0.14.1.

- **`cridTagFor({ id, channel })` exported (`src/crid.ts`, `c9cd74fc`)** — the channel-aware tag (`cridLine` already used it privately): WhatsApp ids cleaned, a Telegram id verbatim under `^-?\d+/\d+$`. The 0.14.0 live gate read two different tags for one message because the Telegram log line went through the cleaning `cridTag` (`[crid:100381712185415859]` against the prompt's `[crid:-1003817121854/15859]`). Pinned by `tests/crid.test.ts` (AC35). CB 414 passed + 1 skipped.

## 0.14.0

2026-12-29 — **The CRID Base (ADR-0154).** Publish is **operator-gated**. Bumped from 0.13.0 as MINOR (pre-1.0: feature). Lockstep with `@deepseek-insight/dsi` 0.28.0, `@deepseek-insight/telegram-bot` 0.14.0 and `@deepseek-insight/whatsapp-bot` 0.13.1 (both bots compile these sources in).

- **`crid.ts` — the CRID base (ADR-0154 D1–D3) (`src/crid.ts`, `20381044`)** — `cleanCrid` (the one cleaner; `chat-map.ts` re-exports it), `cridTag`, `cridLine({ id, channel, botName, scope })`, `withCridLine`, `telegramCridId(chatId, messageId)`. Pure, imports nothing. Pinned by `tests/crid.test.ts` (AC1–AC14). CB 413 passed + 1 skipped.

## 0.13.0

2026-12-27 — **The Silent Stranger (ADR-0153).** Publish is **operator-gated**. Bumped from 0.12.0 as MINOR (pre-1.0: feature). Lockstep with `@deepseek-insight/dsi` 0.27.3 and `@deepseek-insight/whatsapp-bot` 0.13.0 (the bot compiles these sources in).

- **`strangers` on a WhatsApp bot entry (`src/bots-config.ts`, `d17bd75e`)** — `WhatsAppBotSpec.strangers?: 'notAuthorized' | null` and `strangersRaw?: unknown`, parsed beside `privateMessage` (`isStrangersMode`): the one understood value is `notAuthorized`, absent adds no property, a value not understood is `null` with the file's value in `strangersRaw` for the bot's boot line. Pinned by `tests/bots-config.test.ts`.

## 0.12.0

2026-12-24 — **The Brain Home Follows the Digit (ADR-0141).** Publish is **operator-gated**. Bumped from 0.11.0 as MINOR (new exports).

- **The harness-home resolver (`src/home.ts`, `2edb0e6a`)** — `harnessHome(env = process.env, base = homedir())` (typed `DSH_HOME` wins, `~` expanded, else `join(base, '.dsh')`) and `harnessJoinIn(env, base, ...rel)` / `harnessJoin(...rel)` beside `dsiHome`; this file is the only builder of `~/.dsh` (`tests/unit/dsh-home-resolver.test.ts`, `dsh-home-guard.test.ts`).
- **`profileDirFor` reads the resolver (`src/floor-plan.ts`, `44058c98`)** — the floor plan's harness profile path follows `DSH_HOME` instead of a hand-built `~/.dsh`.

## 0.11.0

2026-12-23 — **Nine Floors, One Harness (ADR-0136/0137/0138) + The Bots Read the Stamp (ADR-0140).** Publish is **operator-gated**. Bumped from 0.10.1 as MINOR (features): new exports since `chat-bridge-v0.10.1`. Lockstep with `@deepseek-insight/dsi` 0.24.0, telegram-bot 0.13.2, whatsapp-bot 0.12.2 (both bots compile these sources in).

- **The home resolver (`src/home.ts`, Wave 2 `8ab0259d`)** — `dsiHome(env, base?)`, `dsiJoin(...)`, `dsiJoinIn(base, ...)`: `DSI_HOME` (absolute, or against `~`) else `~/.dsi`; the deprecated `DSI_HOME_DIR` alias stays read-only. Pinned by `tests/home.test.ts` (+54). Small sweep edits in `bots-config.ts`, `notebook.ts`, `floor-plan.ts`, `voice-note.ts` with their tests.
- **The face-door helper (`src/face-door.ts`, Wave 1 `d3a8bf05`)** — the one door row a Face registers into the Harness profile, keyed per floor. Pinned by `tests/face-door.test.ts` (+34).
- **Token notice display base is the caller's (`src/dsi-token.ts`, `6dc67a0f`)** — `tildePath(filePath, home | undefined)` and `formatDsiTokenNotice(action, filePath, home?)`: no `homedir()` default outside `home.ts` (ADR-0140 D3, guard finding F-1); 2-argument calls still compile, unabbreviated when `home` is absent.

### Bug fixes
- `dsh-web-synced.sh` and `init-config.mjs` resolve `settings.yaml` through `DSI_HOME` (ADR-0139 D3) — covered above; root 0.24.0 carries it.
## 0.10.1

2026-12-21 — **The settle rule (ADR-0133 Amendment 4, D19–D22).** Publish is **operator-gated**. Bumped from 0.10.0 as PATCH (fix). Lockstep with `@deepseek-insight/dsi` 0.23.2, `@deepseek-insight/telegram-bot` 0.13.1 and `@deepseek-insight/whatsapp-bot` 0.12.1.

- **`settleCadence(rec, firedOn, outcome, now)` (`src/cadence.ts`, `5f26b5f2`)** — one pure rule for after the beat's wait: a cadence replaced mid-flight (`rec.cadence !== firedOn`) keeps its `nextAt` and only counts a sent beat; `failed` → `failStreak + 1`, `nextAt = now + failBackoffMs`; `busy` → advance from `now`, streak carried; `sent` → advance from `now`, `beats + 1`, streak reset. `advanceCadence` carries `failStreak`. Pinned by `tests/cadence.test.ts` (+10).
- **`failBackoffMs(everyMs, streak)` and `FAIL_BACKOFF_CAP_MS` (6 h)** — `min(everyMs · 2^(streak − 1), 6 h)`; an outage costs one beat per step.
- **`ChatCadence.failStreak?: number` (`src/chat-map.ts`)** — read by `cadenceOf` (finite or absent). Pinned by `tests/chat-map.test.ts` (+1).

## 0.10.0
2026-12-20 — **The Notebook Hand (ADR-0133 Amendment 2, D14–D17).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` 0.23.0, `@deepseek-insight/telegram-bot` 0.13.0 and `@deepseek-insight/whatsapp-bot` 0.12.0. Bumped from 0.9.0 as MINOR (pre-1.0: features).

- **`POST /cadence` seam on the status listener (`src/status-listener.ts`, `c5cc88a0`)** — a door that wires `onCadence` accepts `POST /cadence` with `{every, task}` and binds it into the router's own `every` grammar (`parseEveryArg` stays the only parser); a door without the seam keeps the old status-only behaviour (404). Pinned by `tests/status-listener.test.ts` (12 tests, +5).
- **Header clock line (`src/notebook.ts`, D15)** — `NOTEBOOK_HEADER(cwd, rec?, now?)` gains exactly one second line when a record exists: armed (`cadence: every … · next … · beats N`) or the no-clock warning, never both. Pinned by the header tests (+3) and the ADR-0133 export contract.
- **`ctx` seam (`4520dba6`, D17)** — `POST /ctx` on the status listener answers the chat's `/ctx` line so the model can read its own context and cadence.
- **The Notebook Cadence (ADR-0133 Amendment 1, `0ceeb7c4`)** — the bot owns the beat: `setCadence` / `clearCadence` / cadence tick on the router; the hook sees foreign turns.
- **The Notebook file-state (`7564ad9e`)** — `GOAL.md` / `STATE.md` per chat, session rotation.

## 0.9.0

2026-12-16 — **Pictures Through Both Doors (ADR-0125 D1/D3) and The Heard Voice Note (ADR-0126 D1/D2/D5/D6).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` 0.21.0, `@deepseek-insight/telegram-bot` 0.11.0 and `@deepseek-insight/whatsapp-bot` 0.11.0. Bumped from 0.8.0 as MINOR (pre-1.0: features).

- **Voice-note transcription behind an injected spawn (`src/voice-note.ts`, `32121fd0`, `0e2d69eb`)** — whisper.cpp is spawned through an injected seam so the bridge stays platform-neutral; the wav is written to a 0600 temp file instead of `-f -` (the dash that routed the transcript away from stdout — RCA `b38acce6`), unlinked on every exit, with a stale-file sweep. The WhatsApp audio branch becomes a `voice:` prompt line (D3/D5). Pinned by `tests/voice-note.test.ts` (5 tests, the directory-as-model result asserted whole, `f5e94958`).

- **Three new modules** — `src/mermaid-sources.ts` (the pure block finder `mermaidSources`, the closed-fence helper, and the shared pointer label `picturePointerLabel` / `PICTURE_POINTER`), `src/mermaid-image.ts` (the Chrome → PNG renderer `renderMermaidImage`, `MermaidImageError`, `fitWithin`), `src/diagram-pictures.ts` (`diagramPictures(deps)` — the `beforeFinal` + `send` pair: all-or-nothing pointers, one log line per failure, never fails a turn). Exports are the existing per-file `./*.ts` + `./*.js` twin; there is no barrel.
- **Env rename** — `DSI_MERMAID_CHROME_PATH` is the Chrome override; the legacy `TELEGRAM_MERMAID_CHROME_PATH` is honoured for one release (`configuredChromePath`: the new name wins).
- **Limits renamed with aliases** — `PHOTO_MAX_BYTES` / `PHOTO_MAX_PX_SUM`; `TELEGRAM_PHOTO_MAX_BYTES` / `TELEGRAM_PHOTO_MAX_PX_SUM` alias them.
- **Two new dependencies** — `playwright-core` 1.61.0 and `mermaid` ^11.17.0 (the same pins the root and telegram-bot declare), plus `marked` ^18.4.0 for the pure finder. A door that compiles this package into its own `dist/` declares the renderer's two deps itself (ADR-0098 E1).

## 0.8.0

2026-12-14 — **The Self-Healing Notebook (`dtime`/`crid` chat-map audit keys, full-ledger `events()` option, verified one-shot `recoverStaleSession`, ADR-0123 W1, `167a2f15`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi`, `@deepseek-insight/telegram-bot`, and `@deepseek-insight/whatsapp-bot`.

- **4-key chat-map schema with backwards-compatible legacy load** (`src/chat-map.ts`) — extended `ChatRecord` with `dtime?: string | null` and `crid?: string | null` while always materializing and serializing all four keys (`sessionId`, `cwd`, `dtime`, `crid`) in `loadChatMap`, `get`, `saveChatMap`, and every mutator; exported `ChatTouchMeta`, `cleanCrid`, `clearSession`, and `touchChat`, and extended `setSession`/`setCwd` with optional metadata while preserving zero-warning reads of legacy 2-key `{ sessionId, cwd }` files. Pinned by `tests/chat-map.test.ts` (16 tests).
- **Full-ledger query option on `DsiClient.events()`** (`src/dsi-client.ts`) — added `DsiEventsOptions` (`{ full?: boolean }`) appending `&full=1` only when `opts?.full === true` so callers can verify whether a `sessionId` exists on DSH's full session ledger. Pinned by `tests/dsi-client.test.ts` (20 tests).
- **Verified one-shot stale-session recovery** (`src/prompt-fallback.ts`) — exported `isSessionNotFound`, `confirmSessionMissing`, and strictly one-shot `recoverStaleSession` inside the existing module (keeping the exact 11-module bridge footprint), confirming absence via `events(..., { full: true })` before creating one replacement session and refusing recovery on transient errors (`503`, `busy`, `401`) or a second `session/not-found`. Pinned by `tests/prompt-fallback.test.ts` (29 tests).

## 0.7.0

2026-12-13 — **The Pairing Screen (`browser-launch` module, `DsiClient` pair methods, honest live-port probe, ADR-0117, `deaed2cc`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi` and `@deepseek-insight/whatsapp-bot`.

- **`browser-launch` is the eleventh bridge module** (`src/browser-launch.ts`) — pure desktop vs SSH / OrbStack Linux VM / headless / `DSI_NO_BROWSER` browser-launch decision policy, `/pair?bot=<name>` URL builder, and platform opener launcher. Pinned by `tests/browser-launch.test.ts`.
- **WhatsApp pairing RPC methods on `DsiClient`** (`src/dsi-client.ts`) — added `publishWhatsAppPair()` (`POST /api/dsh/whatsapp/pair`) and `getWhatsAppPair()` (`GET /api/dsh/whatsapp/pair`), plus exported `WhatsAppPairState`, `WhatsAppPairPrivateMessage`, `WhatsAppPairReport`, `WhatsAppPairSnapshot`, and `WhatsAppPairGetResult` types. Pinned by `tests/dsi-client.test.ts`.
- **Honest live-port pairing probe** (`src/floor-plan.ts`) — `runStatus()` reports `paired` when a verified live bot answers its status port with a paired `number`, and `runOn()` checks the live status port before skipping a bot on missing disk credentials. Pinned by `tests/floor-plan.test.ts`.
- **Documentation alignment** (`src/bots-config.ts`) — updated `WhatsAppBotSpec.privateMessage` JSDoc to reflect ADR-0117 D6 (`mention` default).

## 0.6.0

2026-12-12 — **The Bridge Secret (`dsitoken` module & `beforeSpawn` seam, ADR-0116, `0d289dcd`, `8fe8162a`).** Publish is **operator-gated**. Lockstep upgrade with `@deepseek-insight/dsi`, `@deepseek-insight/whatsapp-bot`, and `@deepseek-insight/telegram-bot`.

- **`dsi-token` is the tenth bridge module** (`src/dsi-token.ts`) — single source of truth for `generateDsiToken()`, `readDsiToken()` (top-level `dsitoken` only), comment-preserving YAML-AST `ensureDsiTokenInText()`, `formatDsiTokenNotice()`, and atomic `ensureDsiTokenFile()`. Pinned by `tests/dsi-token.test.ts` (16 tests).
- **`FloorEffects.beforeSpawn?`** (`src/floor-plan.ts`) — optional pre-spawn gate invoked inside `startBot()` immediately before `spawnBot()` (strictly after unpaired-skip, already-running, foreign-port, and other-floor checks). Pinned by `tests/floor-plan.test.ts` (59 tests).

## 0.5.1

2026-12-12 — **turn-loop coverage test suite** (`5b0851ba`). Publish is **operator-gated**. Stale on npm: `0.5.0` was published before `5b0851ba`.

- **Coverage tests** — added `tests/turn-loop-coverage.test.ts` (+149 lines) covering edge paths in `src/turn-loop.ts`.
- No runtime export or source changes in `src/`.

## 0.5.0

2026-12-11 — **the private-chat mode of a WhatsApp bot** (ADR-0113 The Shared Inbox, `ccdff901`). Publish is **operator-gated**.

- **`WhatsAppBotSpec.privateMessage?`** (`src/bots-config.ts`) — `'allow' | 'mention' | 'disabled'` when the entry's value is one of the three; `null` when the key is present with any other value (and `privateMessageRaw?` carries what was written, for the bot's boot line); **absent when the key is absent**, so every spec that never declared it keeps its exact shape (ADR-0113 D1, amendment 2026-12-11a).
- No other export changes. Tests: 184 → 189 passed (11 files); the seven `toEqual` rows pass unedited.

## 0.4.0

2026-12-10 — **the reason reaches the chatter** (ADR-0110 D4, `f0608745`). Publish is **operator-gated**.

- **`DsiClientError` carries the host's details** (`src/dsi-client.ts`) — a failed call keeps what the host said, so a door can pass the reason on instead of a bare status. Pinned by `tests/dsi-client.test.ts`.
- **`prompt-fallback` is the ninth bridge module** (`src/prompt-fallback.ts`) — the fallback for a prompt that does not resolve. Pinned by `tests/prompt-fallback.test.ts`.
- **The pack pins list nine modules** — both bots' `tests/publish/manifest.test.ts` count the modules this package ships.

## 0.3.0

2026-12-10 — **the sealed default** (ADR-0108 D2/D3, `164f8f93`). Published by the executing session on the operator's spec instruction (task 3.1); every other publish stays **operator-gated**.

- **`DEFAULT_BOT_PRESET = 'bot-std'`** (`bots-config.ts`) — the one constant both doors share.
- **Both readers always return a preset** — `parseBots` (Telegram row) and `readWhatsAppBots` (WhatsApp row, list and flat block) return `agentPreset: <key> ?? DEFAULT_BOT_PRESET`; a blank or non-string value falls to `bot-std` too. `agentPreset` is now required (`string`) on `BotSpec` and `WhatsAppBotSpec`. A bot session can no longer be built on the host default, whatever the settings say.
- **Unchanged on purpose** — `createSession` and the four create sites; `parseBots`' three-argument calls, its die-loud messages and their order.
- Pinned by tests: `bots-config.test.ts` (22 → 26: the constant, both readers on absent / blank / named, the same default from both; every earlier `toEqual` kept and given the key), BC-4 purity still green.

## 0.2.0

2026-12-10 — **the second number, the birth door and the armed turn** (ADR-0105, ADR-0104, ADR-0106). Publish is **operator-gated** — never run from an agent turn. Stale on npm: the code below was merged after 0.1.0 with the version left unchanged.

- **WhatsApp row and face policy** (ADR-0105 D1/D2/D4/D6/D7, `b2bd4b6e`) — bot *i* answers on `4k50 + i` (`slot.ts`), a WhatsApp reader, the live status body, `pair` / `unpair` verbs and bare `on` / `off` in `floor-plan.ts`; `bots[]` list reading (`bots-config.ts`).
- **The birth door** (ADR-0104 D1/D3, `16f4c8bc`) — every door sends `door` on create; `dsi-client.ts` carries it.
- **The Armed Turn** (ADR-0106 D1/D2/D6, `87678ac1`, `d648934c`, `52abe05c`) — `turn-loop.ts` takes its baseline before the long-poll, arms on turn-owned lines, guards an open start; the turn watcher baselines a foreign turn at the line before its latest turn-lifecycle start.
- Pinned by tests: `floor-plan.test.ts`, `bots-config.test.ts`, `turn-loop.test.ts`, `turn-watcher.test.ts`, `status-listener.test.ts`, `slot.test.ts`, `dsi-client.test.ts`.

## 0.1.0

First publish — ADR-0102 D5 (The Door Learns the Names, 2026-12-07). Exports both spellings
(`./*.ts` → `src/`, `./*.js` → `dist/`); `files` ships `dist` + `src` + this file + `README.md`.
Nothing in `src/` changed: the same nine modules the bots have always bundled (ADR-0098 D1) are now
also installable as compiled JavaScript, so the `dsi` launcher's `--tg` door can import `parseBots`
instead of copying the settings shape. Pinned by `tests/manifest.test.ts` and
`tests/publish/manifest.test.ts`.
