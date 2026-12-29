## 0.29.0

Bumped from 0.28.1 — The Voice Shelf (ADR-0156): `dsi dsh --voice` installs what the bots only look up, and every surface that reports a missing voice engine names the flag.

### Features
- **`dsi dsh --voice` (ADR-0156 D1/D2)** — a bootstrap flag beside `--zai`/`--ov`: checks `whisper-cli` and `ffmpeg` (Homebrew installs them when present, otherwise one line says what to run and the exit is non-zero), downloads `ggml-base.bin` into `~/.dsi/models/` through `resolveAsset` with a pinned size and sha256 (`.part` unlinked on mismatch), then smoke-tests the real pipeline on a committed speech clip and requires words. Idempotent; accepted on `--sync`, `--blueprints`, `web` and standalone; never runs at note time. `bin/lib/voice-shelf.mjs`, `bin/lib/assets/voice-smoke.wav`; pinned by `tests/unit/voice-shelf.test.ts` (AC17–AC30) and `tests/unit/dsi-cli.test.ts` (AC31–AC35).
- **The door flags say it (ADR-0156 D3)** — `--tg`/`--wa` print one line when voice is off (`voice notes are off — <reason>. Run: dsi dsh --voice`), after the bot packages are ensured and before the host boots; they never install it (`bin/dsi.mjs`).
- **README** — the `--voice` row in the flags table and a `### Voice notes` section under Telegram.

### Bug fixes
- **A voice note that could not be transcribed said a code, not a remedy (RCA 2026-12-29)** — the prompt line for `engine-missing`/`model-missing` now ends with `— send /voice to enable voice`; `/voice` ends with `. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)`; both bots print `[<door>] voice: on (…) | off — …; run: dsi dsh --voice` in their boot block. Pinned by `tests/voice-note.test.ts` (AC1–AC7), telegram `tests/commands.test.ts` + `tests/boot.test.ts` (AC8–AC12), whatsapp `tests/router.test.ts` + a new voice source gate in `tests/boot.test.ts` (AC13–AC16).

### Sub-packages
- chat-bridge 0.14.1 → 0.15.0 — `VOICE_ENABLE_HINT`, `VOICE_INSTALL_CMD`, `voiceReplyText(st)`; the failure-line suffix (published separately; the installed dsi requires it through its range)
- telegram-bot 0.14.1 → 0.15.0 — boot line + `/voice` text (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)
- whatsapp-bot 0.13.1 → 0.14.0 — boot line + `/voice` text (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)

## 0.28.1

Bumped from 0.28.0 — one fix from the CRID live gate: the Telegram bot's `message from` log line carries the prompt's tag byte for byte, so a ledger row and a log row are matched by one grep.

### Bug fixes
- **The Telegram log line's tag was cleaned (ADR-0154 D3/D6)** — 0.28.0's log line went through `cridTag`, which keeps letters and digits only, so for one message the ledger read `[crid:-1003817121854/15859]` and the log `[crid:100381712185415859]`. `cridTagFor({ id, channel })` is exported from `packages/chat-bridge/src/crid.ts` and the handler's suffix uses it; a Telegram id is written verbatim, a WhatsApp id still cleaned. Pinned by `packages/chat-bridge/tests/crid.test.ts` (AC35) and `packages/telegram-bot/tests/crid.test.ts` (AC36 — the two tags compared) — `c9cd74fc`. Spec wave 5 `dev/specs/2026-12/2026-12-29 - The CRID Base` — `9d7e3804`, `c9cd74fc`.

### Sub-packages
- chat-bridge 0.14.0 → 0.14.1 — `cridTagFor` exported (published separately; the installed dsi requires it through its range)
- telegram-bot 0.14.0 → 0.14.1 — the log line's tag equals the prompt's (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)

## 0.28.0

Bumped from 0.27.3 — the CRID base: a Telegram prompt says it came from Telegram, with a chat-and-message id that is unique across every chat and bot, built by one module both doors import; a folder link reveals the tree instead of opening a file tab; `/new` resolves its workspace from the chip list.

### Features
- **The CRID Base (ADR-0154; amends ADR-0115 D3/D7)** — `packages/chat-bridge/src/crid.ts` is the one builder (`cleanCrid`, `cridTag`, `cridLine({ id, channel, botName, scope })`, `withCridLine`, `telegramCridId`), pure and import-free; WhatsApp's line is byte for byte what it was (`20381044`). A Telegram prompt begins `[crid:<chatId>/<messageId>] via Telegram · <bot> · <group | private>`, stacked under an armed chat's notebook header and above the `From …` line on every path — the funnel stacks it after the media shapers, so an `Attached files:` block never sits above it (`d10e4b14`, `081a5a5b`); the bot's `message from` log line carries the same tag; the notebook beat carries none. Pinned by `packages/chat-bridge/tests/crid.test.ts` (AC1–AC14) and `packages/telegram-bot/tests/crid.test.ts` (AC15–AC34); suites chat-bridge 413 + 1 skipped, telegram-bot 441, whatsapp-bot 507. Spec `dev/specs/2026-12/2026-12-29 - The CRID Base` — `aa5c8797`, `20381044`, `d10e4b14`, `21532e21`, `081a5a5b`.
- **The Folder Link (ADR-0155, D2–D4)** — a directory link reveals the tree, never a file tab: the file-link resolver returns `{ path, kind }` and the workspace gate reads the kind (`a7e0dc1c`); `openWorkspaceFolder` publishes a folder intent and the drag gate dispatches on it (`fa702ee6`); the explorer consumes the intent — expand, highlight, persist (`22426f4e`); every file-active path clears the revealed folder — tree open, tab activate, intent (`134a7f84`, `acd2f1d7`).
- **`/new` resolves its workspace from the chip list (ADR 2026-09-15 D5′)** — the `/new` resolver matches the chip list (`5ca17f47`).

### Bug fixes
- Ghost rows are normalized before the `/new` resolver ladder (D5″) — `079e1bdb`.
- Mermaid no longer leaks stray error diagrams onto `document.body` — `00b57d85`.
- Five suites caught up to ADR-0152/0155 and the lockstep gate — `5beb4b25`.

### Docs & decisions
- ADR-0154 The CRID Base (approved 2026-12-29; amendments — D1 cleaner direction, D3 verbatim Telegram id, D5 ruling A), spec with four waves and executor records, KB `dev/kb/telegram/telegram-bridge.md` and `dev/kb/whatsapp/whatsapp-bridge.md`, the dsi-telegram and dsi-whatsapp skills — `116e76a0`, `07d90c80`, `21532e21`, `53a20317`.
- ADR-0155 The Folder Link and its spec; The Ghost in the Chip List amendment; bootstrap notes for slots 2–9; the DSI summary refresh — `d7929fbf`, `3bc5f306`, `afc3f387`, `bb0aba3f`, `035bbf46`.

### Sub-packages
- chat-bridge 0.13.0 → 0.14.0 — `crid.ts`, the CRID base (published separately; the installed dsi requires it through its range)
- telegram-bot 0.13.2 → 0.14.0 — the Telegram door signs its prompts and stacks the line after the shapers (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)
- whatsapp-bot 0.13.0 → 0.13.1 — the builder imported from the bridge, the line unchanged (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)
## 0.27.3

Bumped from 0.27.2 — a WhatsApp bot is silent to strangers by default: no `Not authorized.`, no `/id` answer, one log line naming the sender; `strangers: notAuthorized` brings the reply back per bot (ADR-0153, The Silent Stranger). The behavior ships in the two sub-packages. The root also carries the /pair page's one-click Re-pair (The Refresh That Re-Pairs) and the `bots.whatsapp` pin.

### Features
- **The Silent Stranger on WhatsApp (ADR-0153 D1–D6)** — `packages/whatsapp-bot/src/index.ts`: a private sender not on `allowJids` gets nothing on every `privateMessage` mode, `/id` included, and one log line `[whatsapp-bot] private message ignored — sender not allowed (chat <chatId>, sender <sender>, phone <alt or unknown>)` (`privateRefusalLine`); `strangers: notAuthorized` on the bot entry restores the reply; a listed sender's `/id` still answers on every bot, `disabled` ones included; the boot line names an unrecognized value. Pinned by `packages/whatsapp-bot/tests/router.test.ts`, `settings.test.ts`, `boot.test.ts` — `d17bd75e`, `fc82cf92`. README step 4 (first pairing) now reads the sender id from that log line.
- **Re-pair from the /pair page (The Refresh That Re-Pairs, D1–D5)** — on an expired or error card Refresh becomes Re-pair: one call to the new `POST /api/dsh/whatsapp/pair/retry` (`src/routes/api/dsh/whatsapp/pair/retry/+server.ts`), guarded by same-origin + bot/slot validation (`src/lib/server/bots/pair-retry-guard.ts`), which runs the Face machine's own `dsi-whatsapp pair` through `runBotFloorCli` — no new spawn path or credentials. The card shows retry-in-flight, surfaces the CLI's refusal line, and falls back to the idle card after eviction; the QR card's Refresh stays read-only. Copy in en/zh/id/es (`pair_retryButton`, `pair_retryInFlight`, `pair_retryFailed`). Pinned by `tests/unit/routes/api-whatsapp-pair-retry.test.ts`, `tests/unit/server/bots/pair-retry-guard.test.ts`, `tests/unit/routes/pair-page-states.test.ts` — `d89db079`, `632eaf47`, `39bd67c1`, `25b01e2c`, merge `6aa80677`.

### Docs & decisions
- ADR-0153 The Silent Stranger (amends ADR-0098 D3), spec folder `dev/specs/2026-12/2026-12-27 - The Silent Stranger`, KB `dev/kb/whatsapp/whatsapp-bridge.md`, the dsi-whatsapp skill (three copies byte-identical) — `fc82cf92`, `538beec7`.
- The Refresh That Re-Pairs — ADR (D1–D5), spec folder `dev/specs/2026-12/2026-12-27 - Pair Page Re-Pair Refresh`, lane merged with the planner's DoD verified (live gate on port 5201) — `b76d83ef`, `6aa80677`.
- AGENTS.md: questions to the operator are options with a recommendation — `538beec7`.

### Sub-packages
- chat-bridge 0.12.0 → 0.13.0 — parses the new `strangers` key beside `privateMessage` (`strangers`, `strangersRaw`) (published separately; the installed dsi requires it through its range)
- whatsapp-bot 0.12.2 → 0.13.0 — the silent-by-default router, the boot line, the README (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)

## 0.27.2

Bumped from 0.27.1 — the hub is finished: every stream a tab opens is the hub's (git and file pulses included), glass frames ride ONE wire per tab instead of one socket per mirror, and a starving floor says so out loud instead of hanging on "Loading…".

### Features
- **One glass wire per tab (ADR-0152 D2, The Hub Left Half-Built)** — every glass mirror used to hold its own SSE to `/api/browser/[id]/stream`, so a tab with N glasses spent N of Chrome's six connections per site. New `src/lib/services/floor/glass-wire.svelte.ts` (refcount per glassId, ONE deferred re-open per set change, ONE 1 s→8 s reconnect ladder resuming from the newest seq seen, listener-bomb tolerance, EventSource-missing safety, globalThis pin) over the new route `src/routes/api/glass/stream/+server.ts` and `glass-wire.server.ts` (`openGlassSubscriptions`: refusal, fromSeq resume, active re-bind, the died announcement, reaper liveness). The attach logic lives in the service because SvelteKit rejects named exports from `+server.ts` (live-gate finding) — `218a4db4`, `9a93abcb`. Pinned by `tests/unit/glass-wire.test.ts`, `tests/unit/browser-controller-glass-session.test.ts`, `tests/unit/browser-header-proxy.test.ts`; `scripts/check-stream-sites.mjs` allowlists exactly the two wire modules (`tests/unit/check-stream-sites.test.ts`).
- **The floor hub owns git and file pulses (ADR-0152 D1)** — `git-events` / `file-events` are hub channels (`stream-hub.server.ts`, `stream-hub.svelte.ts`); `WorkspaceFilePanel` and `WorkspaceExplorerPanel` subscribe through the hub and never connect on their own (`tests/unit/workspace-panels-pulse.test.ts`: a throwing `EventSource` global proves it; a generation ring after the baseline triggers the same refreshes the old per-panel listeners did) — `d22f0f0d`.
- **Starvation speaks (ADR-0152 D3)** — a poll deadline in the conversation store sets `starved` (never `error`) at `pollStarveMs` and the next answering poll clears it (`tests/unit/polling-starve.test.ts`); a new `tab-beacon.svelte.ts` counts open DSI tabs over `BroadcastChannel` (15 s silence → back to 1, no channel → 1, `tests/unit/tab-beacon.test.ts`); `FloorStarvedBanner.svelte` renders the beacon's count in the catalogued `floorStarvedBanner` copy (en/zh/es/id, `tests/unit/floor-starved-banner.test.ts`) — `218a4db4`, `eedd01e6`.

### Bug fixes
- **The starved banner missed stores registered after it mounted** — it subscribed only to the live stores present at mount, so a panel opened later starved silently; it now tracks late registrations (ADR-0152 D3 live-gate finding) — `eedd01e6`.
- **Glass-wire coverage: the per-file 80% gate was red on two files** — `api/glass/stream/+server.ts` (branches 50%) and `glass-wire.svelte.ts` (branches 72.3%, no dedicated suite). Five new suites, 56 tests: the route's closed-guard / enqueue-catch / request-abort / body-cancel arms and `data: <JSON>\n\n` framing (`tests/unit/glass-stream-route-arms.test.ts`); the client wire's frame validation and seq resume floor (`glass-wire-client-frame-arms.test.ts`), reconnect ladder and deferred refresh (`glass-wire-client-reconnect.test.ts`), subscribe/detach lifecycle, refcount and apiBase capture (`glass-wire-client-subscribe.test.ts`); `glass-wire.server.ts`'s remaining branches 80 → 96% (`glass-wire-server-branches.test.ts`). Gate: 0 files under 80%.

### Docs & decisions
- ADR-0152 The Hub Left Half-Built — RCA (The Floor That Starved Behind Its Own Streams), ADR D1–D4, spec folder, lane merged with DoD D1–D12 verified — `d22f0f0d`, `218a4db4`, `9a93abcb`, `eedd01e6`, `0a9b675e`, `f83be5c3`.
- ADR-0151 marked Accepted with the planner's DoD verification and the executor-deviation amendments — `298d931b`.

## 0.27.1

Bumped from 0.27.0 — the door the bootstrap builds: `dsi dsh --sync` now writes the browse and glass rows itself, and a percent-encoded file link opens like a raw one.

### Features
- **`dsi dsh --sync` wires the browse and glass rows (ADR-0150, The Door the Bootstrap Builds)** — the one-command install built the Face door but neither of these two. New `bin/lib/patch-row-kit.mjs` (the shared read-patch / row-present / append-rows kit; `face-door-patch.mjs` now imports it and its private copies are gone, `FaceDoorPatchError` still exported), `bin/lib/browse-patch.mjs` (`browseRow`, `planBrowseDoor`, `resolveBrowseCommand`, `addBrowseRow`), `bin/lib/glass-patch.mjs` (`GLASS_ROW`, `addGlassRow`); `bin/dsi.mjs` gains `addBrowseDoor` + `addGlassDoor` at both call sites, exit 65 on a refused patch — `879f4efb`. Pinned by `tests/unit/patch-row-kit.test.ts`, `tests/unit/dsi-browse-patch.test.ts`, `tests/unit/dsi-glass-patch.test.ts`, `tests/unit/browser-rows-wiring.test.ts` (W1 scoped gate: 8 files / 101 tests green).
- **`dsi-browse-setup` is a versioned skill** — `skills/dsi-browse-setup/SKILL.md` ships in the package (description names the writer: the Cordis MCP row is written by `dsi dsh --sync` / `--blueprints`), README says so in six places, and parity with the repo copy is pinned against git history — `46932f25`. Pinned by `tests/unit/browse-setup-skill.test.ts`; hermetic greenfield Live-Verify R1 PASS.

### Bug fixes
- **A percent-encoded file-link href now opens (ADR-0151, The Second Spelling)** — the resolver ran only the spelling as written, so of fifty-eight links the raw ones worked and the one that encoded a space as `%20` refused. `resolveFileLinkTarget` now runs the raw spelling completely first, then — only if every probe refuses — the percent-decoded spelling: `decodePercentPath` admits it only when the value contains `%`, decodes without throwing, differs from the input, passes `isFileLinkHref` and carries no `..` segment; the root listing is hoisted so `listRoot` runs at most once across both spellings. `src/lib/utils/file-link.ts` — `20c2fd92`; renderer, handler, consumer, gate and routes untouched. Pinned by `tests/unit/file-link-percent-decoded.test.ts` (cases a–l) and `tests/e2e/file-link-intent.spec.ts` (+1 spaced-file case).
- **`pnpm check` type error in `tests/unit/browser-navigate-route-branches.test.ts`** — the `it.each` rows carry a label column for the two `%s` placeholders, so vitest typed the callback as a 2-element tuple; the callback accepts the label — `8842e5c6` (check: 0 errors / 0 warnings, file 28/28).

### Docs & decisions
- ADR-0150 The Door the Bootstrap Builds — RCA (…And a One-Command Install That Wired Neither), ADR D1–D8, spec folder, lane `adr-0150-browser-rows` merged with DoD D1–D12 verified — `02bb5644`, `cc2742b9`, `61750146` (Accepted).
- ADR-0151 The Second Spelling — RCA (Fifty-Eight Raw Links Worked, the One That Encoded Did Not), ADR, spec folder, lane `adr-0151-second-spelling` merged — `9aa3fae1`, `52e8efdd`, `6018aa9a`, `ecc41310` (§5 fence fix), `6bd69f08`, `836231c9`, `83bb7cc0`.
## 0.27.0

Bumped from 0.26.1 — the surface DSI actually uses is now a registry with a guard: every DSH dial is named, audited against the installed host, and locked to the ADR that decided it.

### Features
- **The Used Surface (ADR-0147)** — a registry of every DSH surface DSI dials (`src/lib/server/dsh-surface.ts`) with a two-way guard: a dial in code without a registry row, or a row without a dial, fails `tests/unit/dsh-surface-contract.test.ts` (commit `29fadeaa`). A deprecation audit (`scripts/audit-dsh-deprecations.mjs` + `scripts/lib/dsh-deprecation-audit.mjs`) and the `dsi-release` skill step that runs it (`tests/unit/dsh-deprecation-audit.test.ts`, commit `3da75d20`). The planning-chain lockstep — every ADR ≥ 0147 carries a spec folder, enforced, older ones censused (`scripts/lib/adr-spec-lockstep.mjs`; `tests/unit/adr-spec-lockstep.test.ts`, `adr-spec-lockstep-rules.test.ts`, commit `238dfb6c`).
- **The Governed Token (ADR-0148)** — the audit reads the governed wire token from the registry (never from a regex over env/cli), reports an `ABSENT` row, and maps `--plugin-restart` to `cli.dsi` (commit `3b1a9910`); a brace in a spec folder segment is a placeholder, and the `dsi-release` legend gains `ABSENT` (commit `81ac7141`).
- **Control-stream projection frames (ADR-0149)** — `onControlItem` folds the host's `changes[]` projection envelope so the control stream alone carries the pair; the twin pins both shapes (`src/lib/server/connection/downlinks.ts`, `tests/unit/server/downlinks-coverage.test.ts`, commit `2578cc43`).

### Bug fixes
- **Headed browser surface sat one chrome short after a height-growing resize** — `Page.captureScreenshot` answers in device pixels (2× on Retina) while the repair ladder compares in CSS px, so a converged surface read as a miss and the ABSOLUTE correction shrank the window (`src/lib/server/browser/viewport.ts`: capture dims are now divided by the page's `devicePixelRatio`, lazy, bounded and sync-throw safe). Pinned by `tests/unit/browser-registry-resize-seed.test.ts`.
- **Spanish catalog lacked the six dead-session keys** (`deadMigration*`, `deadWireLost*`, `deadRefused*`) — added to `messages/es.json`; `tests/unit/messages-parity.test.ts` green.
- **26 failing unit tests → 0; `pnpm test:coverage` exits 0 with every file ≥ 80%** — the inherited `DSI_HOME`/`DSH_HOME` of a DSH session's shell leaked past the fake-home seams (`blueprint-shelf`, `settings-home`, `settings-home-extra` tests now scrub and set them); the live-floor lock shadowed the `dsi web` exit-64 paths (`dsi-web-attach` sets `DSI_ALLOW_SHARED_CHECKOUT=1`); the dead-session card pins follow ADR-0145 D4's wire-lost card with a new session-unknown arm test (`page-branches`, `page-floor-interactions`); the history forward pins `session/events` (`rpc-forwards`); the Glass Bootstrap pin is a pure ordering check (`glass-bootstrap-wiring`).

### Docs
- ADR-0147 *The Used Surface*, ADR-0148 *The Governed Token*, ADR-0149 *The Frame That Never Matched* — all Accepted after their Live-Verify gates; RCAs *The Frame That Never Matched* and *The Well-Argued Stop* (first draft retracted as lie-by-softening); KB note on control-stream projection frames; spec folders with Tasks twins and completion notes under `dev/`.

## 0.26.1

Bumped from 0.26.0 — the chip that watched the cache: the access chip keeps the ledger's truth, and a dead session says which of five things went wrong.

### Features
- **The Failure That Named Itself (ADR-0145)** — a typed `ColdFailure` contract with five kinds (`src/lib/services/conversation/cold-failure.ts`: session-unknown, migration-required, host-refused, wire-lost, tail-failed); the cold-reply frame carries a typed failure from a typed-first catch in `stream-hub.server.ts`; both fetchers in `drag.svelte.ts` classify their own; `page-feeds.svelte.ts` gates the auto-heal to `session-unknown` only; `DeadSessionCard.svelte` renders per kind with en/zh/id copy (commits `cce23e7a`, `a8ba392e`, `34abe583`). Pinned by `tests/unit/cold-failure.test.ts`, `cold-from-wire.test.ts`, `page-feeds*.test.ts`, `dead-session-card-retry.test.ts`.
- **The Chip That Watched the Cache (ADR-0146)** — a poll delta now folds its knob events and never resets the ledger's triple; the host's `permissions` projection is a fallback and the options source only (`store.svelte.ts` `applyPoll`), so the access chip and the header badge keep showing a mode changed anywhere (DSH GUI, approval card, `/permission`) instead of reverting one tick later; a folded `custom` state explains its two knobs in the chip tooltip in en/zh/id/es (`AccessModeChip.svelte`) (commits `7c942546`, `1603615f`). Pinned by `tests/unit/permission-state.test.ts` cases (a)–(d) and `access-mode-chip.test.ts`.

### Bug fixes
- **Sessions rendered as "reaped" after DSH 0.4.0-alpha.1 deleted `session/page`** — the cold read now dials `session/events`; release KB *The Deprecated Dial* and the `dsi-release` skill's deprecation check (commit `cdb59f48`, `349b72b2`).
- **A dead host PORT was classified as a tail failure** — undici rejects with `TypeError: fetch failed` before the status check; now `wire-lost` (commit `cdbf4497`, Live-Verify gate (a) finding).
- **29 `svelte-check` errors → 0** — JSDoc on `bin/lib` port-probe and face-door-patch, typed test fakes, the planted-stray fixture excluded from type-check (commit `91e79fe5`).
- **Per-file coverage gate (<80%) pinned** for the browser close/navigate routes and the terminal session (commit `efe1510a`).

### Docs
- ADR-0144 *The Renamed Dial* with its retroactive spec; ADR-0145 with RCA *The Null That Meant Nine Things*; ADR-0146 — all Accepted after their Live-Verify gates; spec folders with Tasks twins and completion notes under `dev/` (commits `c2b025b6`, `a1a0a92f`, `b049ae51`, `48a39bc5`, `ca499d5d`, `2752aff6`); the dsi-preset prompts database refreshed (`7a4f046e`).

## 0.26.0

Bumped from 0.25.0 — the contract that tests itself: AGENTS.md can no longer shrink silently, and a wave dispatch is built by a script, not by hand.

### Features
- **The Contract That Tests Itself (ADR-0142)** — a shared anchors module (`scripts/lib/agents-md-contract.mjs`) pins the AGENTS.md passages the skills quote, and a lockstep test fails when either copy drifts (`tests/unit/agents-md-contract.test.ts`).
- **Pre-commit shrink guard for AGENTS.md** (`scripts/agents-md-guard.mjs`, ADR-0142 D2) — a commit that shrinks a pinned passage is refused unless it carries an `AGENTS-CHANGE` trailer naming the change; refused live in the Live-Verify gate, a witnessed change accepted (`tests/unit/agents-md-guard.test.ts`).
- **Dispatch envelopes are built by `scripts/dispatch-wave.mjs`** (ADR-0142 D3, ADR-0143 D1/D4) — the Step 5 HANDOFF checklist is itemized only; a short render is refused; `--port` is optional (ADR-0143 D3); the checklist is persisted (`tests/unit/dispatch-wave.test.ts`).
- **`dsi-spec` Step 5 carries the handoff statement** (`skills/dsi-spec/SKILL.md`, ADR-0143 D1) — AGENTS.md L48 is now a one-line pointer to it, so the contract sits at the point of action instead of 230k tokens upstream (`AGENTS.md`).

### Docs
- ADR-0142 (The Contract That Tests Itself) and ADR-0143 (Where the Attention Is) Accepted after the Live-Verify gate on main; RCA *The Report That Had No Address* extended (lesson 7, 22-commit history correction); KB note *agents-md-contract*; spec PRD/Tasks (4 waves, 18 tasks, 4 twins) — all under `dev/`.


## 0.25.0

Bumped from 0.24.0 — the brain home follows the digit: every `DSI_SLOT=k` is a second machine (its own `~/.dsh-k`), bootable from one checkout beside a live dev floor.

### Features
- **The Brain Home Follows the Digit (ADR-0141 D1–D6)** — `DSH_HOME=~/.dsh-k` is filled from the slot and stamped into the spawned Harness (slot 1 keeps bare `~/.dsh`); a slot's first boot is greenfield — the Harness creates its profile, `--zai` writes GLM rows, blueprints install, nothing is copied, keys arrive by env/`.env`/settings page (`tests/unit/dsi-slot-sugar.test.ts`, `dsh-home-resolver.test.ts`).
- **One resolver for the harness home** — `harnessHome()` / `harnessJoin()` in `packages/chat-bridge/src/home.ts`; every DSI-side `~/.dsh` path (`--zai`, blueprint shelf, Face-door row, `--ov`, sessions root, settings explorer, `floor-plan.ts`) reads through it; the blueprint shelves read `DSI_HOME` (`tests/unit/dsh-home-guard.test.ts` with planted strays, `bot-presets-shelves.test.ts`).
- **Per-slot floor locks with mode + dynamic `--dev` admission per checkout** (ADR-0082 D2 narrowed) — `.dsi-floor-k.lock` records `dev|build`; a `--dev` boot is refused with the holder's name when a live dev floor holds the checkout, on both verbs; built floors preflight `build/` (`tests/unit/floor-lock.test.ts`, `dsi-dev-admission.test.ts`).
- **Attached `web` desks keep the host's home** — the slot fills `DSH_HOME` only for `--sync`/`--blueprints`/`--plugin`; `web` reads the `DSH_HOME` it is handed (`dsi web: attached — harness home …`) (`tests/unit/dsi-web-attach.test.ts`).
- **Slot homes before every writer, in every verb** — `applySlotHomes()` is the first statement of the `dsh` command; `--blueprints` honours `DSI_SLOT`; the `--plugin` bounce's port set is slot-aware (`tests/unit/dsi-sugar-order.test.ts`).

### Bug fixes
- **Pair teardown leaked the host chain** (ADR-0082 D3 amendment) — the sync script is a pipeline `sh → npx → node dsh web`; the old teardown signalled only the `sh` and the Harness survived Ctrl-C with ppid 1 (Live-Verify 2026-12-23). Now: chain snapshot → signal every pid → wait for the host port → SIGKILL survivors → a loud line for any leftover (`tests/unit/launcher-teardown.test.ts`).
- **`--zai` / `--ov` / Face-door rows wrote floor 1's profile on a slot** — they ran before the slot sugar; fixed by the homes-first order above, proven live (`dsi zai: ~/.dsh-2/profiles/web/cordis.patch.yml updated`).

### Notes
- ADR-0141 Accepted 2026-12-24 after two live gates on floor 2; `vite build` beside a live `--dev` floor rewrites `.svelte-kit/generated/root.svelte` (observed; floor survived) — the launcher never auto-builds.
- AGENTS.md: lane gates run under `env -u DSI_HOME -u DSH_HOME`; dispatch prompts name the report-back target.

### Sub-packages
- chat-bridge 0.11.0 → 0.12.0 — the `harnessHome`/`harnessJoin` resolver beside `dsiHome` (published separately; the installed dsi requires it through its range)

## 0.24.0

Bumped from 0.23.3 — nine floors on one Mac: every `DSI_SLOT=k` gets its own home, its own door into one Harness, and bots that read the stamp they are handed.

### Features
- **The Home Slot (ADR-0136, Wave 2 `8ab0259d`)** — `~/.dsi-k` follows the floor digit: `DSI_HOME` is stamped into every spawned child beside `DSI_UI`, with one resolver `dsiHome(env)` in chat-bridge `home.ts`; shared assets fall back to `~/.dsi`. Pinned by `tests/unit/settings-home.test.ts`, `tests/unit/stamped-floor.test.ts`, `packages/chat-bridge/tests/home.test.ts`.
- **The Multi-Door (ADR-0137, Wave 1 `d3a8bf05`)** — one Harness holds a Face MCP door per floor; Chrome pins to one Face. Pinned by `tests/unit/server/mcp/dsi-face-server.test.ts`.
- **The Face Picker (ADR-0138, Wave 1 `d3a8bf05`)** — a skill opens the door of the floor it was born on; `--slot` names another. Pinned by `tests/unit/skills-face-door.test.ts`, `packages/chat-bridge/tests/face-door.test.ts`.
- **Slot sugar fills `DSI_HOME`** (`bin/lib/slot-sugar.mjs`); the floor runner stamps it beside the ports (`tests/unit/server/bots/floor-runner.test.ts`). Live-verified on floor 2 (Wave 3 `0f978106`): own Harness `:3280`, own desk `:5275`, token in `~/.dsi-2` only.

### Bug fixes
- **`dsh-web-synced.sh` and `init-config.mjs` resolve `settings.yaml` through `DSI_HOME`** (ADR-0139 D3, `4bef88fe`) — a slot-2 Harness no longer writes its token into floor 1's settings. The home guard now sweeps by resource (shell + `scripts/` + `template/`) and proves itself on planted strays (`tests/unit/dsi-home-guard.test.ts`, fixtures under `tests/unit/fixtures/home-guard-strays/`).
- **Bots read the stamp they are handed** (ADR-0140 D1/D2, `9c8915a0`, `26423bb4`) — `settingsPath(env) = DSI_CONFIG_PATH ?? join(dsiHome(env), 'settings.yaml')`; auth folders, chat maps and notebook logs follow the handed env; no module-scope home constant, no `homedir()` default. Pinned by the bots' `floor-cli`, `boot`, `auth`, `notebook-wiring` suites (whatsapp 502, telegram 423).
- **The slot sugar refuses an inherited `DSI_HOME` that names another floor** (ADR-0140 D5, `6dc67a0f`) — exit 64 with the remedy line; the 2026-12-22 floor-1 `authToken` clobber cannot recur silently. Pinned by `tests/unit/dsi-slot-sugar.test.ts` (probe P6).
- **The home guard asks the env question** (ADR-0140 D3, `6dc67a0f`) — module-scope `dsiJoin` constants and `= homedir()` parameter defaults are flagged; two planted strays prove it.
- **Token notice display base is the caller's** (`packages/chat-bridge/src/dsi-token.ts`, `6dc67a0f`) — `home?: string`, no `homedir()` default (guard finding F-1).

- **Bot test suites can no longer write to the operator's live home** (2026-12-23) — telegram's default-path test unsets `DSI_HOME` before resolving; whatsapp's shim test runs in an isolated temp home. Found the hard way: an inherited `DSI_HOME` in a DSH-child shell let the telegram test overwrite the operator's `settings.yaml` during the release gates.

### Docs
- ADR-0136/0137/0138/0139/0140, RCAs (*The Sugar That Moved the Target*, *The Guard That Guarded the Known*), KB *Scenario A* / *Scenario B* (second floor on one Mac), specs *Nine Floors, One Harness*, *The Guard Asks the Resource*, *The Bots Read the Stamp* — all under `dev/`.

### Sub-packages
- chat-bridge 0.10.1 → 0.11.0 — the `dsiHome`/`dsiJoinIn` resolver and the face-door helper (new exports); token-notice display base no longer defaulted (published separately; the installed dsi requires it through its range)
- telegram-bot 0.13.1 → 0.13.2 — reads the handed env for settings, boot identity and notebook logs (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)
- whatsapp-bot 0.12.1 → 0.12.2 — the same, plus auth folders and chat maps (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)

## 0.23.3

Bumped from 0.23.2 — the Glass helper takes the floor's middle digit (8k15); the bot-door gate asks the page instead of probing an empty chair.

### Breaking
- **The Glass helper's port follows the floor digit: 8k15** (`724b8fd7`, ADR-0134 D1–D3). DSI-1 8115, DSI-2 8215, … DSI-9 8915 (each slot's brain scans +60). The bare `dsh web` preset literal and every fallback move with it to 8115. Before: `9515 + 10000·(k−1)`, which overflowed 65535 at slot 6. **Migrate** an install that must keep the old brain with `GLASS_PORT=9515` (a typed port always wins). The CDP band 9400..9499 and the unit-test band 19515 do not move.

### Bug fixes
- **The bot door's gate asks the page (`c3c1e0f4`, ADR-0135)** — `pnpm dsi … --tg` no longer prints "did not answer in time" beside a page that answers (the launcher's bind probe was blind to the `0.0.0.0` desk); the WhatsApp door's pass no longer rides on Telegram's probe. The readiness probe is a TCP connect to `probeHost(HOST)` in `bin/lib/port-probe.mjs` — one shared wait per `host:port`, the same predicate for the browser-open gate, the busy-port preflight and the takeover; USAGE names what `pnpm dsi` binds. RCA: `dev/kb/rca/2026-12/2026-12-22 - The Door That Asked the Empty Chair` (`0038559a`); Live-Verify H1 passed in lane `*:5202` (`5012a0d9`).

### Dependencies
- container-base root range `^0.3.4` → `^0.3.6` (`32c19243`) — the package itself is unchanged and is not republished; the package-entry test now derives the root range from the manifest.

### Docs
- ADR-0134 The Brain Slot accepted, Live-Verify H1 passed with `DSI_SLOT=2` (`1f60bf52`, `d075c7c6`); ADR-0093/0107 amendments (`5012a0d9`).
- KB: DSH `0.3.0-alpha.1 → 0.3.0-rc.4` release impact note and the slot-contract KB (`f9987e43`); notebook ADR-0133 Amendment 4 (`b1328bac`); `flux-render` skill (`7ea420fb`); dsi-preset prompt database refresh (`fbf44d34`).

## 0.23.2

Bumped from 0.23.1 — the notebook cadence survives a failed turn and a mid-flight re-arm; the Live-Verify gate learns which code a process runs.

### Bug fixes
- **The cadence tick settles the record after the wait (`5f26b5f2`)** — ADR-0133 Amendment 4, D19–D22. A rejected `fire` is an outcome (`beat-skip / failed` + settle + save, bounded backoff `min(everyMs · 2^(failStreak − 1), 6 h)`), and a re-arm landing mid-turn is no longer overwritten by a stale fire time: the tick settles only the cadence object it fired on, from `now()`. Lived as 134 beats during a DNS outage and two re-arms rewritten to the past (RCA `dev/kb/rca/2026-12/2026-12-21 - RCA — The Beat That Couldn't Fail`). Pinned by `chat-bridge/tests/cadence.test.ts` (+10) and both doors' `notebook-wiring.test.ts` (+4 each: a rejecting fire, a mid-flight re-arm). Live-Verify H1 still open — this floor's bots run the published packages, which is what this release ships.
- **`pnpm dsi` binds `0.0.0.0` (`9c31fb93`)** — `HOST=0.0.0.0` on the root script, so `dsi dsh --dev` is reachable on the LAN; the DSH host stays loopback (the page dials it server-side).

### Docs
- RCA "The Beat That Couldn't Fail", ADR-0133 Amendment 4, spec `dev/specs/2026-12/2026-12-21 - The Cadence Tick That Couldn't Fail/` and completion notes (`2ea825b4`).
- RCA "The Gate That Never Opened" — why the Live-Verify gate never ran (door boot race as hypothesis; bots run the published packages) — and the shift-left rules: AGENTS.md "F1 for a process, not a tab", fact discipline for deployment preconditions, dsi-rca hypothesis labelling, dsi-spec deployment facts (`ff551799`).

### Sub-packages
- chat-bridge 0.10.0 → 0.10.1 — `settleCadence`, `failBackoffMs`, `failStreak` on the record (published separately; the installed dsi requires it through its range)
- telegram-bot 0.13.0 → 0.13.1 — the tick calls the settle rule: failed beats advance with backoff, mid-flight re-arms survive (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)
- whatsapp-bot 0.12.0 → 0.12.1 — the same four edits in the WhatsApp copy of the tick (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)

## 0.23.1
Bumped from 0.23.0 — the transcript's context bodies fit their bubble and read in one voice.

### Bug fixes
- **The system-prompt body sized itself to its longest line (`c972dbca`)** — the disclosure body sat in a flex row as an item with `min-width: auto`, and its `<pre>` carried only Tailwind `break-words` (`overflow-wrap: break-word`), which the spec excludes from min-content sizing; the chip floored at the prompt line's unwrapped width (649px) inside a 577px bubble and was clipped by the transcript. Chip root `min-w-0 max-w-full`, body `w-full min-w-0`, `<pre>` `[overflow-wrap:anywhere]`; the bubble's 80% width rule is untouched. Live-measured body right edge 1103 → 979 against a 996 bubble edge. RCA: `dev/kb/rca/2026-12/2026-12-21 - RCA — The Body That Asked the Text How Wide to Be`.

### Features
- **Context popups go flat (`567ce691`)** — `ChipPopup` gains an opt-in `flat` look (near-transparent fill, muted border, no shadow); user approval, runtime-context, skills and time context now share the system-prompt body's fill. Tool/think/file popups keep the elevated card.
- **Section text contrast (`567ce691`)** — `ContextSnapshotBody` section text moves from the muted secondary to primary (measured `rgb(108,117,125)` → `rgb(33,37,41)`, the color the markdown skills body already used); the section `<p>` and `RuntimeContextChip` take `overflow-wrap:anywhere` + `min-w-0` (the RCA's latent siblings).
- **Every context body reads in one voice (`26b78e90`)** — 12px Inter instead of 11px mono: a `.context-body-text` rule beside the app's `.md-content` font contract; the system-prompt `<pre>` and runtime/time-context section `<p>` drop their override. Live-measured `12px Inter` on system prompt, user approval, runtime-context, skills, time context.

### Docs
- ADR-0133 Amendment 3 — 24h run evidence, Amendment 1 Accepted, D18 rotation needs a forced test (`898d2366`).

## 0.23.0

Bumped from 0.22.1 — the Notebook owns its clock: file-state and session rotation for bot chats, the bot owns the beat (`/notebook every`), and the model gets a hand (cadence armed by tool call, `ctx` verb, Face MCP headline that names the cadence). Plus the Blueprint Health Door.

### Features
- **The Notebook (ADR-0133, `7564ad9e`)** — bot chats keep file-state (`GOAL.md` / `STATE.md`) and rotate sessions; the header carries the notebook's first sentence and, when armed, a clock line.
- **The Notebook Cadence (ADR-0133 Amendment 1, `0ceeb7c4`)** — the bot owns the beat: `/notebook every <Nm|Nh> <task>` arms a cadence the bot itself fires (the hook sees foreign turns). Pinned by the cadence tests in chat-bridge and both bot doors.
- **The Notebook Hand (ADR-0133 Amendment 2, `c5cc88a0`, `00b3020f`, `eadb713d`, `4520dba6`)** — the model can arm, read and stop its own cadence by tool call: `POST /cadence` write route on the bot's status listener, both doors write through the router's writer, `cadence` and `ctx` verbs on the floor CLI and the DSI Face MCP (`mcp__dsi__telegram` / `mcp__dsi__whatsapp`, after `load_tools`). Live-Verified on `whezagl-bot`: *Stop the hourly run* → `verb cadence every off` → `ctx` shows no cadence line.
- **The bot tools advertise the notebook clock (`078f7a3b`)** — the `telegram` / `whatsapp` Face MCP tool headlines name `cadence` / `ctx` and the user's words for them (*stop the hourly run*), so the model finds the hand from the tool list before the tool is loaded. Pinned by `tests/unit/dsi-face-server-*.test.ts` (26 tests).
- **Blueprint Health Door (ADR-0132, `35fd462b`)** — `probe` verb on both doors' floor CLI; the blueprint bubble carries the cause; broken blueprints are reachable through the presets route.
- **tool-dispatch realpath anchor (ADR-0131, `a48c5504`)** — the dispatcher tries the entry's realpath as a host anchor before refusing.
- Docs: ADR-0131/0132/0133 accepted with completion notes; onboarding *run a bot 24h with the Notebook* (`6343831e`); RCA *The Hand the Model Never Saw*; LinkedIn article draft 03.

### Sub-packages
- chat-bridge 0.9.0 → 0.10.0 — cadence record + `POST /cadence` seam + header clock line + `ctx` seam (MINOR, feature).
- telegram-bot 0.12.0 → 0.13.0 — `/notebook every`, cadence write-through, `cadence`/`ctx`/`probe` verbs (MINOR, feature; root `bots.telegram` pin = 0.13.0).
- whatsapp-bot 0.11.0 → 0.12.0 — parity with the Telegram door (MINOR, feature; root `bots.whatsapp` pin = 0.12.0).

## 0.22.1

Bumped from 0.22.0 — the panel-row move chevrons leave the flow; the Desk Door; test-coverage additions.

### Features
- Sidebar panel rows — move chevrons as a stacked overlay (`e7c25983`, `3edc994e`, `bbf02c30`, `be59f5de`) — the up/down chevrons no longer sit in the row's flex cluster: they are a vertical stack in the close button's own column (Up above the X, Down below it), revealed on row hover/focus, each cell keeping its seat when edge gating leaves one. The X never moves and the `bot` Birth Mark pill (`BirthDoorBadge`, ADR-0104 D2) now renders on the panel row before the actions — the spine row's twin. Cells are ghost chips with a bold `--color-danger-github` border at rest, filled red on chip hover; calibrated to WCAG 1.4.11 3:1 on every row field in both themes (`status-fail` measured 2.50 light / 2.95 dark on selected+hover and was rejected). The stack is `pointer-events: none` so the X under it stays clickable. Pinned by the existing `tests/unit/components/sessions/sidebar-panel-list.test.ts`, `row-buttons.test.ts`, `sidebar-open-panels.test.ts` (159 tests); the e2e move-button clicks hover the row first (`tests/e2e/sidebar.spec.ts`, `panel-floor.spec.ts`, `loadinjected.spec.ts`).
- Desk Door (ADR-0129, `c387772f`, `fd02f753`) — `--tg` / `--wa` and `--blueprints` write the `mcp-server-dsi` row into the active DSH profile; a foreign or unmounted mount names its cost instead of failing silently. The bare `- id:` patch that composed to nothing became an insert entry (RCA 2026-12-17).
- dsi-task skill — Step 1 never resolves the dispatcher from `schedule_view` (it names the delivered-to session; verify by ledger, `c734634f`); Step 8 returns the flow to the dispatcher via `session_send_message` (`b31af7a3`).
- `dsh.webVersion` pinned to `0.3.0-rc.4` (was `0.3.0-alpha.1`).

### Bug fixes
- Panel rows overflowed on bot rows — every column (status, 6.5rem chip, SCH/Bot pills, ~54px of always-laid-out actions) was `flex-shrink: 0`, so the tail painted outside the row. Fixed by taking the chevrons out of the flow and clamping the row (`overflow: clip` with a clip margin for the stack's bleed).

### Test coverage
- `9bbd012e` — raise the 25 weakest files to ≥ 90% on all metrics (20/25 reached). New and extended unit tests: `tests/unit/a2a-watcher.test.ts`, `a2a-chip.test.ts`, `browser-tab-element-routes.test.ts`, `code-programs.test.ts`, `floor-toast-state.test.ts`, `git-watch-fs-errors.test.ts`, `components/composer/chat-components.test.ts`, `components/composer/composer-gaps.test.ts`, `components/composer/menu/history-menu.test.ts`, `components/composer/sibling/model-selector.test.ts`, `components/conversation/conversation-panel-wiring-gaps.test.ts`, `components/message/assistant/inline-tool-calls-branches.test.ts`, `components/message/prompt/message-images.test.ts`, `components/panels/workspace-explorer-panel-branches.test.ts`, `workspace-file-panel-*.test.ts`, `components/common/buttons/canvas-copy-button-src-branches.test.ts`, `server/skills/voice.test.ts`.
- Docs: ADR-0129 / ADR-0130 Accepted with completion notes; specs for The Desk Door and The Start Handshake.

### Sub-packages
- telegram-bot 0.11.0 → 0.12.0 — **stale**: the ADR-0130 Start Handshake (`/start` + `/help` greeting) merged after `telegram-bot-v0.11.0` and never reached npm. MINOR (feature). Pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it.
- container-base 0.3.5 → 0.3.6 — test-only PATCH: coverage additions in four test files. The root's `^0.3.4` range already covers it.
## 0.22.0

Bumped from 0.21.0 — The One-Line Blacklist: the read-fence bundle refuses `/etc/passwd` and nothing else (ADR-0128, Accepted; ADR-0127's whitelist kaput), plus the onboarding guide for spinning a second slot.

### Features
- **The One-Line Blacklist (`a56398b0`, ADR-0128 D1–D8)** — `template/dsh-fs-read-guard` is rewritten from a whitelist of roots to a deny list: the `fs-read-fence` row carries exactly `{ enforce: true, deny: ['/etc/passwd'] }` and refuses only the canonical paths on that list (`/etc/passwd` ↔ `/private/etc/passwd` on macOS, `..` escapes included); everything else passes untouched with nothing logged. Same mount / `_check` / `_report` / `_refuse` / `_decide` spine; the metadata truth rule now covers `stat`, `lstat` and `listDir` (existing → the four-part refusal, absent → answered as absent with a `masked` line); the refusal names the configured spelling, the mount and log lines the canonical one; a stale `roots:` / `workspaces:` / `tempRoots:` key fails the mount loudly; `index.js` binds two peers. Proven on the lane from the DSI page (`/new` → the reply carrying the sentence verbatim → a workspace preview) — `dev/specs/2026-12/2026-12-17 - The One-Line Blacklist/Completion Notes.md`. Pinned by `tests/unit/read-fence-{roots,refusal,fence,bundle}.test.ts` (57) and the `template-pack-gate` peer pin.
- **ADR-0127 marked kaput, ADR-0128 Accepted (`173cb07b`, `a56398b0`)** — the RCA *The Whitelist That Policed Its Own House* records why a whitelist cannot predict the harness's own reads; the KB note *How to Read a Refusal* gains a deny-list section; ADR-0128's amendments record the operator's lane test and that the bundle reached the floor through the Blueprint Shelf at boot.
- **Onboarding: spin a second slot without touching the active floor (`a56398b0`)** — `dev/onboard/spin-a-second-slot.md`: `DSH_HOME=.dsh-spin/home` + `DSI_CONFIG_PATH=.dsi-spin/settings.yaml`, slot ports, local build via `link:`, the collision checks, two diagrams.

### Bug fixes
- **`read-fence` `lstat` refused without looking (`a56398b0`)** — the kaput bundle answered `lstat` of an absent listed path with the refusal; PRD L2-(d) wants absent-as-absent. All three metadata probes now share one `_truth()` helper (`read-fence-fence.test.ts`: "a metadata probe of an ABSENT listed path answers as absent…").

## 0.21.0

Bumped from 0.20.1 — pictures and voice notes through both bot doors: the diagram pipeline lives in chat-bridge so Telegram and WhatsApp render mermaid to PNG the same way (ADR-0125), and an audio note is transcribed by whisper.cpp before it reaches the agent (ADR-0126). Plus the coverage gate is green again: 42 failing tests fixed, no file under 80%.

### Features
- **The Heard Voice Note (ADR-0126 D1–D6, `98725aea`, `0e2d69eb`)** — a voice message on the WhatsApp or Telegram door is transcribed through chat-bridge's injected whisper.cpp spawn and lands in the prompt as a `voice:` line; `/voice` reports the transcriber state on both doors. Live-Verified on the host pin (`voice:smoke` PASS, both doors heard real voice notes). The first cut read the wav via `-f -`, which routed the transcript away from stdout (`b38acce6` RCA); the fix reads a 0600 temp wav, unlinks it on every exit and sweeps stale ones.
- **Pictures Through Both Doors, Wave A (ADR-0125 D1–D4, `b0c5c812`, `b25f9748`)** — the mermaid → PNG pipeline is lifted out of telegram-bot into chat-bridge (`mermaid-sources`, `mermaid-image`, `diagram-pictures`); WhatsApp gains the `sendPhoto` seam and `picturePointers` so diagrams ship as photos on both doors. Env renamed `DSI_MERMAID_CHROME_PATH` (legacy name honoured one release).
- **`dsi-settings` bot skill (`1c6b373d`)** — the Blueprint Shelf bot-presets gain a skill that reads Face DSI settings via `/api/settings?target=dsi`; pinned in `tests/unit/blueprint-shelf.test.ts`.

### Bug fixes
- **Sidebar title regression (`dc713ec2` → `454349d9`)** — the BirthDoorBadge reformat of `SidebarSessionOpenHeader.svelte` introduced whitespace text nodes, so the open-panels header rendered `Focused - One ` instead of the exact `Focused - One` contract. Fixed at the source; `tests/unit/components/sessions/sidebar-panel-list.test.ts` is 82/82 and its `afterEach` now unmounts survivors so one failure can no longer cascade across 33 tests.
- **`template-pack-gate` tests leaked local sidecars (`454349d9`)** — gitignored `*.sqlite-shm/-wal` files in `template/dsi-preset/` were copied into every scratch copy; the tests now `clean(real)` first. README markdown pins refreshed for the unified setup guide (`26285c61`, `1bad9952`).
- **Coverage gate (`454349d9`)** — `pnpm test:coverage` exits 0 again: `browse-client.ts` 78.6 → 96.8% statements (`tests/unit/server/mcp/browse-client.test.ts` 8 → 16 tests), `hooks.server.ts` 100% (`tests/unit/hooks-server.test.ts`), `NextStepsCard` 100% lines (`next-steps-card-i18n-fallback.test.ts`), `SettingsSkillsPanel` 95% branches (`settings-skills-panel-arms.test.ts`), `birth-registry` 100%.

### Sub-packages
- chat-bridge 0.8.0 → 0.9.0 — the diagram pipeline moves in (ADR-0125) and the voice-note transcriber lands (ADR-0126); stale since `chat-bridge-v0.8.0` (published separately; the installed dsi requires it through its range)
- telegram-bot 0.10.0 → 0.11.0 — the heard voice note on the Telegram door, re-pointed at chat-bridge's diagram pipeline (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)
- whatsapp-bot 0.10.0 → 0.11.0 — pictures through the WhatsApp door and the heard voice note (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)
- container-base 0.3.4 → 0.3.5 — test-only: the `PanelsZoom` teardown guards are now covered; covered by the root's existing `^0.3.4` range

## 0.20.1

Bumped from 0.20.0 — `dsi dsh --blueprints` names its own version first: the verb runs via `npx -y @deepseek-insight/dsi@latest`, so the one fact the operator cannot know from the command line is which `dsi` just produced the output.

### Features
- **Version banner on `dsi dsh --blueprints`** (ADR-0121 D2, `e6ca8605`) — `bin/dsi.mjs` prints `dsi dsh v<version>: blueprints — provisioning ~/.dsh on this machine` as the FIRST line, before the flag check, so even the exit-64 `unknown flag` error names its producer; the closing `ready` / `provisioning incomplete` lines carry the version too. Reuses `dsiVersion()` from `bin/lib/host-launch.mjs`, the helper `dsi web` and `dsi dsh --sync` already print. Pinned in `tests/unit/dsi-cli.test.ts` (banner index < `unknown flag` index, both versioned closings); `dsi-cli` + `blueprint-shelf` 72/72.

### Docs
- `dev/best-practices/common-best-practices.md` — the operator's rule: a CLI that may be run from `npx …@latest` prints its version first, because the version is the fact everything else is read against.
## 0.20.0

Bumped from 0.19.18 — The Face Door Learns to Browse (ADR-0124): a DSH running in a VM (Setup 4) can now drive the Mac's real Chrome through `@opencode/browse` via the `/api/mcp` Face door — nothing installed in the VM, no relay token copied, no env var on `dsh web`.

### Features
- **`browse` tool on the Face MCP door** (ADR-0124 W1, `ada3e200`) — `src/lib/server/mcp/browse-client.ts` owns ONE lazy, single-flight, long-lived `browse mcp` stdio child on the Face machine (SDK `StdioClientTransport` only, `BROWSE_CALL_TIMEOUT_MS = 240_000`, binary resolution `BROWSE_BIN` → `~/.local/bin/browse` → `PATH`); `dsi-face-server.ts` exposes it as `mcp__dsi__browse({ tool, args })` with results passed through verbatim — text AND image blocks, `structuredContent`, `isError`. Pinned by `tests/unit/server/mcp/browse-client.test.ts` (8 cases over an `InMemoryTransport` fake child), `dsi-face-server.test.ts`, `api-mcp.test.ts`.
- **`browse-url` skill learns the Face door** (ADR-0124 W2, `091c1b3e`) — rule 1 gains a third branch: `mcp__dsi__*` held and no local driver → `mcp__dsi__load_tools([browse])` then `mcp__dsi__browse({ tool: "status" })`, driver line *"browse, via the Face door"*; it now tells *not installed* from *installed on the Face*. `dsi-browse-setup` probes topology first and never builds a second relay on a Brain. `~/.agents/skills` mirrors re-copied byte-identical. Pinned by `bot-skills-mcp.test.ts` (+3).
- **`mcp-server-dsi` row timeout 50000 → 300000** (ADR-0124 D3, `091c1b3e`) — browse `handoff()` waits for a human; the Brain no longer gives up at 50 s. Pin moved in `template-pack-gate.test.ts`.
- **README Setup 4/5** — your real Chrome is a Face capability: a VM agent or phone bot loads it with `mcp__dsi__load_tools([browse])`; nothing is installed in the VM.

### Docs
- RCA `dev/kb/rca/2026-12/2026-12-15 - RCA — The Browser That Stayed Home …`, ADR-0124 (Accepted, Live-Verified from `debian@orb`: HN top story read in the Mac's Chrome through the door, host DSH's own browse alive on the same relay), spec + Completion Notes (`35c276be`, `ab50bea0`).
- AGENTS.md: split-session dispatch computes `DTSTART` from the clock (a past `DTSTART` is rejected `not_future`); lane dev recipe is `pnpm exec vite dev --port 5200+N --strictPort --host 0.0.0.0` (`aa796f39`).
## 0.19.18

Bumped from 0.19.17 — The Self-Healing Notebook (ADR-0123): WhatsApp and Telegram bots now verify `session/not-found` against DSH's full session ledger (`events?since=-1&full=1`), perform strictly one-shot stale-session recovery without re-downloading media, clear dead pointers on `/cancel`, and stamp `dtime` + `crid` audit keys onto every chat-map record; root `bots.*` pins advance to `telegram-bot` `0.10.0` and `whatsapp-bot` `0.10.0`.

### Features
- **Chat-map `dtime`/`crid` audit keys & verified one-shot stale-session recovery (`chat-bridge`)** (ADR-0123 W1, `167a2f15`, merged `abae5c98`) — extended `ChatRecord` in `packages/chat-bridge/src/chat-map.ts` to always materialize and persist all four keys (`sessionId`, `cwd`, `dtime`, `crid`) while loading legacy 2-key `{ sessionId, cwd }` files with zero warnings, exported `ChatTouchMeta`, `cleanCrid`, `clearSession`, and `touchChat`, added `DsiEventsOptions` (`{ full?: boolean }` → `&full=1`) to `DsiClient.events()`, and exported `isSessionNotFound`, `confirmSessionMissing`, and strictly one-shot `recoverStaleSession` in `packages/chat-bridge/src/prompt-fallback.ts` (preserving the exact 11-module bridge footprint). Pinned by `packages/chat-bridge/tests/{chat-map,dsi-client,prompt-fallback}.test.ts` (242 tests total).
- **Self-healing stale-session recovery & `dtime`/`crid` stamping across WhatsApp and Telegram** (ADR-0123 W2, `6bcaf002`, merged `abae5c98`) — wired `recoverStaleSession` around `[landFiles/landTelegramMedia + promptAndTurn/promptAndStream]` (pre-downloading media once before the recovery loop so a stale-session retry never double-downloads) and `/skills` `catalog` on both doors, updated `/cancel` to clear confirmed stale pointers via `clearSession` and reply `nothing to cancel` without creating a new session, added optional `messageId` to Telegram `BotUpdate`/`toBotUpdate`, stamped `dtime` and `crid` across prompts, heals, `/new`, `/ws`, `/skills`, and `/cancel`, and advanced root `package.json` `bots.telegram` (`0.9.1` → `0.10.0`) and `bots.whatsapp` (`0.9.0` → `0.10.0`). Pinned by `packages/whatsapp-bot/tests/{attachments,router,index-coverage}.test.ts`, `packages/telegram-bot/tests/{attachments,commands,index-coverage}.test.ts`, Playwright `tests/e2e/whatsapp-pair.spec.ts` (4/4), and Live-Verify Gate on `:5201`.

### Bug fixes
- **Setup 4 WhatsApp and Telegram bots replied `502 session-not-found` instead of healing a stale chat-map pointer after switching Brain hosts** (RCA 2026-12-14, ADR-0123, `167a2f15`, `6bcaf002`) — root cause: a chat map retained an old `sessionId` belonging to another Brain host (e.g., host Mac vs OrbStack VM), and `routeUpdate`/`handleMessage` surfaced `502 session-not-found` straight to the phone instead of verifying absence against DSH's full ledger and creating a replacement session. Fixed with verified one-shot recovery (`events(..., { full: true })` → `session/not-found` → create once → retry once) while refusing recovery on transient errors (`503`, `busy`, `401`) or a second consecutive `session/not-found`. Regressed by `packages/chat-bridge/tests/prompt-fallback.test.ts`, `packages/whatsapp-bot/tests/router.test.ts`, and `packages/telegram-bot/tests/commands.test.ts`.
- **Package-local `skill.test.ts` suites in `whatsapp-bot` and `telegram-bot` still checked pre-ADR-0122 CLI/`node http` skill strings** (`a9f5abd1`) — root cause: ADR-0122 D4 (`ca23f1e8`) rewrote `dsi-whatsapp/SKILL.md` and `dsi-telegram/SKILL.md` to the Face MCP recipe without updating the package-local `tests/skill.test.ts` assertions. Aligned both suites to assert the ADR-0122 Face MCP verbs (`mcp__dsi__load_tools`, `mcp__dsi__whatsapp`, `mcp__dsi__telegram`) so `pnpm test` and `prepublishOnly` pass cleanly.

### Sub-packages
- chat-bridge 0.7.0 → 0.8.0 — 4-key `chat-map` (`dtime`/`crid` audit keys, `cleanCrid`, `clearSession`, `touchChat`), `DsiClient.events(..., { full: true })`, and verified one-shot `recoverStaleSession` in `prompt-fallback.ts` (published separately; the installed dsi requires it through its range)
- telegram-bot 0.9.1 → 0.10.0 — verified stale-session recovery on prompts/media/`/skills`, stale `/cancel` cleanup, `dtime`/`crid` stamping with `messageId`, and ADR-0122 `skill.test.ts` alignment (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)
- whatsapp-bot 0.9.0 → 0.10.0 — verified stale-session recovery on prompts/media/`/skills`, stale `/cancel` cleanup, `dtime`/`crid` stamping, and ADR-0122 `skill.test.ts` alignment (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)

### Notes
- Filed RCA `dev/kb/rca/2026-12/2026-12-14 - RCA — The Notebook From Yesterday (Why Setup 4 WhatsApp Replied 502 session-not-found Instead of Creating a VM Session).md` and Accepted ADR-0123 (`ac375592`, `bfd0574e`); full Karpathy context, PRD, `Tasks.md`, `Tasks.json`, `spec-check.md`, and Live-Verify `Completion Notes.md` (`995535dc`) archived under `dev/specs/2026-12/2026-12-14 - The Self-Healing Notebook/`.
- `@deepseek-insight/container-base` (`0.3.4`) was untouched and matches npm; no bump needed.

## 0.19.17

Bumped from 0.19.16 — The Face MCP Door (ADR-0122) & The Self-Linked Bin (ADR-0121): DSI now exposes a stateless Streamable-HTTP MCP server at `/api/mcp` wired natively into DSH via `dsh-mcp-manager` (`toolLoading: on-demand`) so split-floor `/dsi-whatsapp` and `/dsi-telegram` skills run on the Face machine instead of Brain VM disk; local checkouts also self-link `node_modules/.bin/dsi`, print their version on startup banners, and open `http://localhost:<port>/` on `dsi web`.

### Features
- **DSI Face MCP Door (`/api/mcp` + `dsi-face-server.ts` + `floor-runner.ts`)** (ADR-0122 D1/D2, `4abc23dd`, `446f4905`, merged `590528ec`) — added a pure shell-free Face bot runner (`src/lib/server/bots/floor-runner.ts` with strict allow-list validation, `execFile` `shell: false`, 45 s timeout, deterministic `PATH` → repo `dist/floor-cli.js` binary resolution, and Face-local `DSI_UI` / `DSI_CONFIG_PATH` stamping), a stateless `@modelcontextprotocol/sdk` MCP server (`src/lib/server/mcp/dsi-face-server.ts`, plain JSON Schema, zero `zod`) exposing `whatsapp` (`status|on|off|pair|unpair`) and `telegram` (`status|on|off`), and SvelteKit `src/routes/api/mcp/+server.ts` (`POST`/`GET`/`DELETE`, `Cache-Control: no-store`, open in both `owned` and `DSI_HOST_OWNERSHIP=attached` modes). Pinned by `tests/unit/server/bots/floor-runner.test.ts` (14), `tests/unit/server/mcp/dsi-face-server.test.ts` (6), and `tests/unit/api-mcp.test.ts` (4), plus 99–100% v8 coverage across all 4 new server modules.
- **Native DSH `mcp-server-dsi` registration, boot-order wake-up, and Vite OrbStack `allowedHosts`** (ADR-0122 D3/D5, `446f4905`, `ca23f1e8`) — added declarative `@deepseek-ai/dsh-mcp-manager/server` row (`serverName: dsi`, `transport: streamable-http`, `toolLoading: on-demand`, `toolCallTimeoutMs: 50000`, `url: !!js (process.env.DSI_UI ?? 'http://127.0.0.1:5174') + '/api/mcp'`) to `template/bot-presets/cordis.patch.yml`, added `DSH_METHODS.mcpRestart` (`mcpManager/restart`) + `DshConnection.restartMcpServer()` + coalesced non-fatal `src/lib/server/mcp/wake.ts` wired in `src/hooks.server.ts` (skipping `/api/mcp` and `VITEST=true`) so VM `dsh web` booted before Mac `dsi web` reconnects immediately on attach, and allowed `['host.internal', 'host.orb.internal']` in `vite.config.ts` so `dsi web --dev` matches build mode from OrbStack VMs. Pinned by `tests/unit/dsh-rpc.test.ts` (50), `tests/unit/server/mcp/wake.test.ts` (7), `tests/unit/template-pack-gate.test.ts` (17), and Playwright `tests/e2e/whatsapp-pair.spec.ts` + `tests/e2e/settings-home.spec.ts` (8/8).
- **Slim MCP bot skills & Setup 3/4/5 `DSI_UI` documentation** (ADR-0122 D4/D5, `ca23f1e8`) — updated `.agents/skills/dsi-whatsapp/SKILL.md`, `skills/dsi-whatsapp/SKILL.md` (byte-identical), and `.agents/skills/dsi-telegram/SKILL.md` to call `mcp__dsi__load_tools` + `mcp__dsi__whatsapp` / `mcp__dsi__telegram` directly with zero `bash`/`curl` and zero local `~/.dsi/settings.yaml` fallback (fixing both Setup 4 `ENOENT` and Setup 5's silent wrong-machine bot corruption), and documented `DSI_UI=http://host.internal:5274` (Setup 4), `DSI_UI=http://127.0.0.1:5174` (Setup 5), and Setup 3 `slot: 2` in `README.md`. Pinned by `tests/unit/bot-skills-mcp.test.ts` (4) and Live-Verify Gate from `ssh debian@orb` → Mac `http://host.internal:5201/api/mcp`.
- **Local self-bin linking, versioned startup banners, and `localhost` `openBrowser` on `dsi web`** (ADR-0121, `b2f4db4d`) — added `scripts/link-local-bin.mjs` (invoked in `package.json` `prepare`) so local checkouts link `node_modules/.bin/dsi -> ../../bin/dsi.mjs` and prevent `npx @deepseek-insight/dsi@<ver>` from falling through to stale global `$PATH` binaries, added `dsiVersion()` + `browserOpenUrl()` in `bin/lib/host-launch.mjs`, printed the running DSI version in startup banners, and opened `http://localhost:<port>/` on `dsi web` loopback starts. Pinned by `tests/unit/link-local-bin.test.ts` and `tests/unit/dsi-cli.test.ts`.

### Bug fixes
- **`/dsi-whatsapp` inside a Setup 4 VM crashed with `ENOENT` on `/home/wharsojo/.dsi/settings.yaml` (and risked silent wrong-machine mutation on Setup 5)** (RCA 2026-12-14, ADR-0122, `590528ec`) — root cause: split-floor audit (`session-2cc92ce4`) searched `.dsi` only in `template/` and missed agent skills executing inside the Brain VM's bash against local Face CLIs. Fixed by routing bot skills through `/api/mcp` on the Face machine with zero local disk fallback. Verified live across `ssh debian@orb` → `http://host.internal:5201/api/mcp` (`attached` mode).
- **`npx @deepseek-insight/dsi@0.19.16` inside a local checkout silently fell through to a forgotten global `v0.4.2` binary on `$PATH`** (RCA 2026-12-14 Ghost Binary, ADR-0121, `b2f4db4d`) — root cause: pnpm does not self-link the workspace root's own `bin` into `node_modules/.bin/dsi`, so `npx` matched the local package name, skipped install, and invoked the stale global binary. Fixed via `scripts/link-local-bin.mjs` in `prepare` and versioned startup banners. Pinned by `tests/unit/link-local-bin.test.ts`.

### Notes
- Filed RCA `dev/kb/rca/2026-12/2026-12-14 - RCA — The Skill That Looked Inside the Sandbox (Why Split-Floor Review Missed Agent Skills Calling Local .dsi on Setup 4).md` (`b6df3418`) and Accepted ADR-0122 (`202c8c72`) alongside RCA Ghost Binary & Accepted ADR-0121 (`31d653e0`); full specs and `Completion Notes.md` archived under `dev/specs/2026-12/`.
- All four workspace sub-packages (`chat-bridge` `0.7.0`, `telegram-bot` `0.9.1`, `whatsapp-bot` `0.9.0`, `container-base` `0.3.4`) were untouched and match npm; no sub-package bumps needed.

## 0.19.16

Bumped from 0.19.15 — The Honest Toast (ADR-0120): missing file links (including closed ADR-0072 worktree cards and transcript links) show a clean bottom-center auto-dismissing toast instead of silently dropping, while empty root `workspace-tree` probes normalize to `'.'` and `workspaceRootDirs` reads DSH's real `'directory'` entry type with bounded fallback.

### Features
- **Floor-level missing-file toast (`FloorToast.svelte` + `floor-registry/toast.svelte.ts`)** (ADR-0120 D1/D5, `932f1b57`, `f3abbbd1`, merged `9c25e021`) — clicking any missing file link across all four surfaces (`FilesEditedCard` MD cards, inline markdown links, injected prompt chips, and `DeliverablesPopup`) now surfaces an accessible (`role="status"`, `aria-live="polite"`) bottom-center viewport toast mounted outside `<PanelsZoom>` (`src/routes/+page.svelte`) displaying localized copy (`"File not found — it may have been moved or deleted"` across `messages/{en,zh,id,es}.json` via `fileNotFoundToast`, reusing existing `dismiss`) and the truncated missing path (`title` tooltip). Auto-dismisses after `4000 ms` (`FLOOR_TOAST_MS`), replaces cleanly on rapid clicks with a fresh timer, dismisses on `×` or non-blocking `Escape` (`{@attach escapeDismiss}`), uses semantic `src/app.css` light/dark tokens only, keeps strict path resolution (no redirect of closed `.worktrees/<lane>/` links to `main`, ADR-0120 D2), and keeps fragment-only (`#L3`) and traversal (`../etc/passwd`) links silent. Pinned by `tests/unit/floor-toast-state.test.ts` (6), `tests/unit/floor-registry.test.ts` (63), `tests/unit/components/panels/floor-toast.test.ts` (6), `tests/unit/messages-parity.test.ts` (3), `tests/unit/ui-i18n-clean.test.ts`, `verify-ui-i18n`, `dep-graph.mjs --check` (`31` frozen crossings, `0` new), `svelte-autofixer` (`0` issues), and Playwright `tests/e2e/file-link-intent.spec.ts` (4/4).

### Bug fixes
- **Clicking edited-file MD cards or links from a closed worktree session (`session-f137ce99`) stayed completely silent** (RCA 2026-12-14, ADR-0120 D1, `932f1b57`, `f3abbbd1`) — root cause: `openFileLinkFromMarkdown` (`src/lib/services/panels/floor-registry/drag.svelte.ts:204`) returned silently on `target === null` (inherited from File Link Intent 2026-09-25 D3). Fixed by firing `showFloorToast(path)` on `target === null` and clearing timers in `resetFloorState()` and `disposeFloorGestures()`. Verified live on `:5201` against `session-f137ce99` Turn 3 worktree MD cards (`README.md` / `Completion Notes.md`) and Playwright `tests/e2e/file-link-intent.spec.ts`.
- **Root-level file existence probes and `workspaceRootDirs` sent empty `path=` which live DSH rejected with HTTP `502 gateway/bad-request: path is required`** (RCA 2026-12-14 Bug 2, ADR-0120 D3, `807ab605`) — root cause: `src/routes/api/dsh/workspace-tree/+server.ts:37` defaulted absent/empty `path` to `''` and `src/lib/utils/file-link.ts` sent `path=` for root files and `workspaceRootDirs`. Fixed by normalizing empty/absent `path` to `'.'` on both server and client (and normalizing `raw === '.'` in `tests/e2e/dsh-stub.ts:1608`). Pinned by `tests/unit/workspace-tree-route.test.ts` (9), `tests/unit/file-link-wiring.test.ts` (17), and verified `200 OK` live on `:5175`.
- **`workspaceRootDirs` filtered `e.type === 'dir'` instead of DSH's `'directory'` and risked unbounded fallback probes on dead worktree paths** (RCA 2026-12-14 Bug 3, ADR-0120 D4, `807ab605`) — root cause: `src/lib/utils/file-link.ts:144` checked `'dir'` against mocked tests while live DSH (`dsh-rpc.ts:332`) emits `'directory'`. Fixed with a client-local `'file' | 'directory' | 'other'` type mirror, filtering visible `type === 'directory'` non-dot entries, and skipping the deep-fallback loop when `resolved`'s first segment already matches a top-level workspace directory (verified live: 2 probes instead of ~25 on deleted worktrees). Pinned by `tests/unit/file-link-prompt-tag-coverage.test.ts` (40) and `tests/unit/file-link-wiring.test.ts`.

### Notes
- Unified `README.md` setup guide for local, multi-floor, and Host/VM splits in plain language (`26285c61`).
- Filed 3-defect RCA `dev/kb/rca/2026-12/2026-12-14 - RCA — The Silent Drop That Hid Three Dead Doors (Closed Worktrees Go Mute, Root Probes 502, and a Fallback Looking for dir).md` (`bebbb256`) and Accepted ADR-0120 (`11a82797`); full Karpathy context, PRD, `Tasks.md`, `Tasks.json`, `spec-check.md`, and Live-Verify `Completion Notes.md` archived under `dev/specs/2026-12/2026-12-14 - The Honest Toast/`.
- All four workspace sub-packages (`chat-bridge` `0.7.0`, `telegram-bot` `0.9.1`, `whatsapp-bot` `0.9.0`, `container-base` `0.3.4`) were untouched and match npm; no sub-package bumps needed.

## 0.19.15

Bumped from 0.19.14 — The Split Floor (ADR-0119): KISS Brain (`~/.dsh`) vs Face (`~/.dsi`) separation making `dsi web` follow `DSH_PORT` / `--port` / `--dsh-url` with non-destructive in-memory auth, adding `dsi dsh --blueprints` for standalone/VM Brain provisioning, fencing local `~/.dsh` routes on attached floors (`409 host-not-owned`), and fixing `README.md` shared-host and split VM↔Host recipes.

### Features
- **Pure host-target & in-memory launch-token resolver for `dsi web` (`bin/lib/host-target.mjs`) and `DSH_PORT` server fallback (`src/lib/config.ts`)** (ADR-0119 D1/D2, `975f8b60`, `1cd4cc8e`, merged `c4dbf1db`) — `dsi web` now honors `--dsh-url <url>`, `--port <n>`, `DSH_BASE_URL`, `DSH_PORT`, and `DSI_SLOT` with strict precedence (`--dsh-url` / `--port` > `DSH_BASE_URL` > `DSH_PORT` > `127.0.0.1:3180`), exits `64` on malformed or contradictory targets, strips `?token=` from `--dsh-url` / `DSH_BASE_URL` into in-memory `DSI_AUTH_TOKEN`, passes `--token` in memory without overwriting `~/.dsi/settings.yaml`, preflights `uiPort` (hinting `DSI_SLOT=2` / `DSI_PORT`), and prints a single-line boot receipt (`page → DSH host + auth source`). Direct `dshBaseUrl()` in `src/lib/config.ts` also honors valid `DSH_PORT` (`1..65535`) when `DSH_BASE_URL` is unset. Pinned by `tests/unit/dsi-host-target.test.ts` (32 tests), `tests/unit/config.test.ts` (21 tests), and `tests/unit/dsi-web-attach.test.ts` (7 behavioral `spawnSync` tests).
- **One-shot Brain provisioning (`dsi dsh --blueprints [--zai] [--ov]`) & fail-fast HTTP `401` readiness diagnostics** (ADR-0119 D3/D4, `1cd4cc8e`) — added `dsi dsh --blueprints` to install sealed bot blueprints and optional `--zai`/`--ov` onto a standalone or VM DSH machine (honoring `DSH_VERSION` / `DSH_PATH`) without starting DSH, DSI, Chromium, or bots. Removed useless local `ensureBlueprints()` from attach-only `dsi web` and refused `dsi web --zai` / `--ov` (exit `64` pointing to `dsi dsh --blueprints`). Extended `bin/lib/blueprint-shelf.mjs` (`authRejected` + `failFastOnAuth`) so `dsi web --tg`/`--wa` surfaces DSH `HTTP 401` immediately with token hints instead of polling 60 s, and prints the `--blueprints` one-liner when presets are missing. Pinned by `tests/unit/blueprint-shelf.test.ts` (41 tests) and `tests/unit/dsi-cli.test.ts`.
- **Host-Ownership Fence (`DSI_HOST_OWNERSHIP=attached`, `src/lib/server/host-ownership.ts`)** (ADR-0119 D5, `975f8b60`, `5ad17805`) — `dsi web` stamps `DSI_HOST_OWNERSHIP=attached` (`dsi dsh --sync` and bare `pnpm dev` stay `'owned'`). Shared `requireOwnedHost()` fails closed with HTTP `409 host-not-owned` across all 10 local-`~/.dsh` / plugin / restart / skill-mutation routes (`/api/settings?target=dsh`, `/api/settings-home/{tree,file,file-write}?home=dsh`, `/api/plugins/{snapshot,reload,apply}`, `/api/floor/restart`, `/api/skills/{install,uninstall}`) while keeping `target=dsi` / `home=dsi` open, and `GET /api/floor/mode` exposes `hostOwnership`. Pinned by `tests/unit/host-ownership.test.ts` (4), `tests/unit/host-ownership-routes.test.ts` (6, `node` project), `tests/unit/floor-mode-route.test.ts` (5), and Playwright `tests/e2e/settings-home.spec.ts` (4/4).
- **Honest cross-VM non-image file inbox guard (`422 workspace-not-local`) & bot-door `DSI_CONFIG_PATH` parity** (ADR-0119 D6, `5ad17805`, `1cd4cc8e`) — `POST /api/dsh/session/[sessionId]/file` now checks `existsSync(workspace)` and catches `EACCES`/`EROFS`/`ENOENT`/`EPERM` writes to return structured `422 workspace-not-local` instead of crashing `500` on VM-private paths; `startWhatsAppBots` and `startTelegramBot` now default `settingsPath` from `env.DSI_CONFIG_PATH`. Pinned by `tests/unit/bridge-routes.test.ts` (16), `tests/unit/dsi-whatsapp-door.test.ts`, and `tests/unit/dsi-telegram-door.test.ts`.

### Bug fixes
- **`DSH_PORT=3080 dsi web --wa` (and `DSI_SLOT=2 dsi web`) silently ignored `DSH_PORT` and dialed host `3180`** (RCA 2026-12-14, ADR-0119, `975f8b60`, `1cd4cc8e`) — root cause: `bin/dsi.mjs` called `startDsiServer()` with zero arguments on the `web` branch while `src/lib/config.ts` read only `DSH_BASE_URL`, and `dsi web --token` overwrote the host's `~/.dsi/settings.yaml`. Fixed via `bin/lib/host-target.mjs`, `dshBaseUrl()` `DSH_PORT` fallback, and in-memory `DSI_AUTH_TOKEN`. Verified live on `:5201` against throwaway stub DSH `:4599` (boot receipt, `409 host-not-owned`, `200` on `target=dsi`, stub presets hit, `settings.yaml` untouched).
- **`README.md` prescribed a port-colliding `dsh --sync` command for sharing a live host and omitted `dsi web`** (RCA 2026-12-14, ADR-0119 D7, `7498f015`) — replaced `DSI_SLOT=2 DSH_PORT=3180 ... dsh --sync` (which exited `64` at `preflightPort`) with `dsi web --wa`, fixed `DSI_PORT=5275` → `5274` on the build slot-2 example, and added the KISS Brain-vs-Face overview plus symmetric Split A (DSH in OrbStack VM + DSI/`--wa` on host Mac) and Split B (DSH on host Mac `--trusted-host host.internal` + DSI/`--wa` in OrbStack VM) recipes.

### Notes
- Filed 6-defect RCA `dev/kb/rca/2026-12/2026-12-14 - RCA — The Page That Dialed Home (dsi web Ignores DSH_PORT, README Prescribes a Busy Port, and Split VM Floors Hit Three Hidden Walls).md` (`896d7ce7`) and Accepted ADR-0119 (`ff42265f`); full Karpathy context, PRD, `Tasks.md`, `Tasks.json`, `spec-check.md`, and Live-Verify `Completion Notes.md` archived under `dev/specs/2026-12/2026-12-14 - The Split Floor/`.
- All four workspace sub-packages (`chat-bridge` `0.7.0`, `telegram-bot` `0.9.1`, `whatsapp-bot` `0.9.0`, `container-base` `0.3.4`) were untouched and match npm; no sub-package bumps needed.

## 0.19.14

Bumped from 0.19.13 — The Bot Version Pin (ADR-0118): `--tg` and `--wa` compare the globally installed bot binary against exact `bots.*` pins in root `package.json` and automatically install/align on missing or mismatched installs.

### Features
- **Exact bot version pins & automatic version alignment on `--tg` / `--wa`** (ADR-0118, `15726ebe`, merged `a8b8c060`) — added `"bots": { "telegram": "0.9.1", "whatsapp": "0.9.0" }` beside `dsh.webVersion` in root `package.json` (preserving ADR-0093 D1: neither bot is a root dependency). Added `botPinnedVersion()` and `readInstalledBotVersion()` (`realpathSync(binPath)` → `../package.json` with `manifest.name === pkg` check) in `bin/lib/bot-door.mjs`, extended `planDoor()` with optional installed/pinned versions, and upgraded `ensureBot()` across all 6 branches: pinned fresh install (`npm i -g <pkg>@<pin>`), silent fast path on exact match, `DSI_SKIP_BOT_VERSION_CHECK=1` escape hatch, non-symlink wrapper-shim warning without reinstall loop, and mismatch upgrade with bounce reminder (`stopHint`) plus D7 warn-never-throw resilience. Wired both faces (`bin/lib/telegram-door.mjs`, `bin/lib/whatsapp-door.mjs`) and refreshed `--tg`/`--wa` `USAGE` lines in `bin/dsi.mjs` without altering call sites. Pinned by 84 tests across `tests/unit/dsi-bot-door.test.ts` (28, including root-to-workspace lockstep & real temp-dir symlinks), `tests/unit/dsi-telegram-door.test.ts` (28), and `tests/unit/dsi-whatsapp-door.test.ts` (28), plus Playwright `tests/e2e/whatsapp-pair.spec.ts` (4/4).

### Bug fixes
- **Stale global bot binaries silently broke new DSI wire contracts (`whatsapp-bot@0.8.0` left `/pair` QR empty on DSI `0.19.13`)** (ADR-0118, `15726ebe`) — root cause: `ensureBot()` checked only `command -v dsi-whatsapp` / `dsi-telegram` and skipped `npm i -g` whenever any older copy sat on `PATH`, leaving returning machines (`debian@orb`, macOS hosts) frozen on day-one bot installs without `/api/dsh/whatsapp/pair` publishing. Now resolves the installed version from the `PATH` symlink and runs `npm i -g <pkg>@<pin>` whenever it differs from root `package.json` `bots.*`. Regressed by the real-symlink `0.8.0` → `0.9.0` test in `tests/unit/dsi-whatsapp-door.test.ts`.

### Notes
- Updated `README.md` quick-start and multi-floor examples to use `npx -y @deepseek-insight/dsi@latest` (`0787ca8c`).
- Updated all three copies of `dsi-bump-up/SKILL.md` (`.agents/skills/`, `skills/`, `~/.agents/skills/` — byte-identical, pinned by contract test in `tests/unit/dsi-bot-door.test.ts`) to sync `bots.*` on bot bumps and require publishing bots before root `dsi` (`15726ebe`, `6906ba4e`).
- ADR-0118 Accepted (`3db36d68`); full ADR, Karpathy context, PRD, `Tasks.md`, `Tasks.json`, `spec-check.md`, and `Completion Notes.md` archived under `dev/specs/2026-12/2026-12-13 - The Bot Version Pin/`.

## 0.19.13

Bumped from 0.19.12 — The Pairing Screen (ADR-0117): WhatsApp publishes its live QR to DSI's `/pair` page, opens it automatically where a browser lives (or prints a copy-paste hint on SSH/OrbStack/headless hosts), probes live status ports honestly, and defaults private 1:1 chats to `mention`.

### Features
- **Live `/pair` QR screen and guarded `/api/dsh/whatsapp/pair` endpoint** (ADR-0117 W1/W3, `deaed2cc`, `2dbf6650`, merged `dd7e46f6`) — added HMR-safe `src/lib/server/whatsapp-pair-registry.ts` (bearer `dsitoken`-guarded `POST`, `no-store` `GET`, terminal-state QR/modules secret wipe), `src/routes/api/dsh/whatsapp/pair/+server.ts`, pure `src/lib/utils/qr-svg.ts`, `src/lib/components/pair/QrCard.svelte` (high-contrast white SVG card, version badge, live expiry countdown, raw QR copy fallback), `src/lib/components/pair/NextStepsCard.svelte` (post-pair tailored next steps), thin-shell `src/routes/pair/+page.svelte` (live 1 s polling across `waiting`/`qr`/`paired`/`expired`/`error`/`idle` states), and 4-locale Paraglide `pair_*` copy (`messages/{en,es,id,zh}.json`). Pinned by `tests/unit/whatsapp-pair-registry.test.ts` (5), `tests/unit/api-whatsapp-pair.test.ts` (5), `tests/unit/qr-svg.test.ts`, Playwright E2E `tests/e2e/whatsapp-pair.spec.ts` (4/4), and five DOM unit suites added in this release (`tests/unit/components/pair/{qr-card,next-steps-card-states,next-steps-card-clipboard}.test.ts` and `tests/unit/routes/{pair-page-states,pair-page-runtime}.test.ts` — 83 tests).
- **WhatsApp live QR matrix publisher, honest browser launch, and `mention` default for private chats** (ADR-0117 W1/W2, `deaed2cc`, `5ab7b81e`) — `bin/dsi.mjs` and `whatsapp-bot`'s `floor-cli.ts` now share `chat-bridge`'s `browser-launch.ts` policy (opens `/pair?bot=<name>` on desktop macOS/Linux/Windows; prints a copy-paste URL hint on SSH, OrbStack Linux VMs, headless Linux, or `DSI_NO_BROWSER=1`), `whatsapp-bot` publishes QR matrices via `qrMatrix()` (`qrcode-terminal/vendor/QRCode`, zero new deps) and lifecycle transitions (`qr`/`paired`/`expired`/`error`) to DSI, `floor-plan.ts` checks a bot's live status port before treating missing disk creds as unpaired, and `DEFAULT_PRIVATE_MODE` changes from `allow` to `mention` (`template/dsi-preset/settings.yaml` comment aligned). Ships in `chat-bridge` 0.7.0 and `whatsapp-bot` 0.9.0.

### Notes
- Refreshed root `README.md` (`de08c8ba`, `41dd440d`, `b89ac4d7`) to lead with `--tg`/`--wa` commands, fold secondary sections into `<details>` blocks, and document the live `/pair` screen; updated `packages/whatsapp-bot/README.md`, `dev/kb/whatsapp/whatsapp-bridge.md`, ADR-0113 post-implementation amendment, and all three copies of `dsi-whatsapp/SKILL.md` (`b89ac4d7`).
- ADR-0117 Accepted (`2b3252f4`); full ADR, Karpathy context, PRD, Tasks, `Tasks.json`, `spec-check.md`, and Live-Verify `Completion Notes.md` (5/5 probes on `:5201`) archived under `dev/specs/2026-12/2026-12-13 - The Pairing Screen/`.

### Sub-packages
- chat-bridge 0.6.0 → 0.7.0 — added 11th bridge module `src/browser-launch.ts`, `publishWhatsAppPair`/`getWhatsAppPair` on `DsiClient`, and honest live-port pairing probe in `src/floor-plan.ts` (published separately; the installed dsi requires it through its range)
- telegram-bot 0.9.0 → 0.9.1 — lockstep test updates (`manifest.test.ts`, `install.test.ts`, `index-coverage.test.ts`) and bundled `chat-bridge` 0.7.0 refresh (installed by `--tg`, unpinned)
- whatsapp-bot 0.8.0 → 0.9.0 — live QR matrix publisher (`src/qr.ts` + `src/index.ts`), desktop/VM browser-launch CLI & hint (`src/floor-cli.ts`), and `DEFAULT_PRIVATE_MODE = 'mention'` (`src/private-gate.ts`) (installed by `--wa`, unpinned)

## 0.19.12

Bumped from 0.19.11 — The Bridge Secret (ADR-0116): top-level `dsitoken` replaces `telegram.token`, auto-mints on greenfield boot and auto-migrates on restart, template refreshed to current `bots[]` schema, and `dsi-whatsapp pair` stops reporting false success on early bot crash.

### Features
- **Top-level `dsitoken` & automatic bridge-secret bootstrap/migration** (ADR-0116, `0d289dcd`, `fb221414`, `ea2ca74d`, merged `b7e270bc`) — moved the shared 48-hex bridge password from `telegram.token` to top-level `dsitoken` directly before `telegram:` with a clean cut across all readers (`src/lib/server/telegram-config.ts`, `bridge-guard.ts`, `telegram-bot`, `whatsapp-bot`). Added `packages/chat-bridge/src/dsi-token.ts` (comment-preserving YAML-AST upgrader + atomic backup/rename writer) and wired it into `dsi dsh` & `dsi web` (`bin/lib/dsi-config.mjs`, `bin/dsi.mjs`), server startup (`src/hooks.server.ts` `ServerInit` + `src/lib/server/settings-document.ts` fresh clone & widened `{ dsh, dsitoken }` ADR-0109 D5b stub repair), and lazy pre-spawn `FloorEffects.beforeSpawn` hooks on both bot CLIs (notices strictly on `stderr`). Pinned by `packages/chat-bridge/tests/dsi-token.test.ts` (16), `packages/chat-bridge/tests/floor-plan.test.ts` (59), `tests/unit/hooks-init.test.ts` (4), and updated unit suites across `dsi-config`, `dsi-cli`, `home-template`, `telegram-config`, `bridge-guard`, and `bridge-routes` (122 tests).
- **Refreshed greenfield `template/dsi-preset/settings.yaml`** (ADR-0116 D7, `fb221414`) — replaced the stale pre-ADR-0100 flat `telegram:` block with top-level `dsitoken: ""` above `telegram.bots[]` (`telegram-1`) and updated `whatsapp.bots[]` (`whatsapp-1`, `privateMessage: mention`, `agentPreset: bot-ops`, fail-closed empty allow-lists). Pinned by `tests/unit/template-default.test.ts` (13 top-level keys) and `pnpm run pack:gate` (20 expected files).

### Bug fixes
- **`dsi-whatsapp pair` returned exit `0` claiming "scan the QR" when the spawned bot died immediately** (ADR-0116 D7, `ea2ca74d`) — root cause: `pairOrUnpair()` in `packages/whatsapp-bot/src/floor-cli.ts` ignored `startBot()`'s exit code (`void code`) and returned `0` upon seeing the initial `spawned pid` line. Now gates exit `0` + the QR line strictly on `startBot()` returning `0` (status port answered), otherwise prints diagnostic lines naming the log path and exits `1`. Pinned by `packages/whatsapp-bot/tests/floor-cli.test.ts` (26) and `floor-cli-coverage.test.ts` (26), plus Live-Verify probes on `:5200`.
- **Stale `template/.dsi` path in `playwright.config.ts:63` & `settings-home.spec.ts` hydration race** (`fb221414`, `8fe8162a`) — updated `playwright.config.ts:63` from `template/.dsi` to `template/dsi-preset` (fixing ENOENT on E2E startup) and added `await expect(page).toHaveURL(/\/$/);` in `tests/e2e/settings-home.spec.ts` so `/dsi-settings` input waits for client hydration (4/4 passing across consecutive runs).

### Notes
- Refreshed root `README.md` with the Harness-bot overview, sealed blueprint table (`bot-ops`, `bot-coder`, `bot-std`), and `dsitoken` config snippets (`1bad9952`), plus updated `packages/{telegram,whatsapp}-bot/README.md`, active bridge KBs, and byte-identical `dsi-whatsapp` / `dsi-telegram` skill mirrors (`8fe8162a`).
- ADR-0116 Accepted (`b25ce843`); full design doc, Karpathy context, PRD, Tasks, spec-check, and Live-Verify `Completion Notes.md` archived under `dev/specs/2026-12/2026-12-12 - The Bridge Secret/`.

### Sub-packages
- chat-bridge 0.5.1 → 0.6.0 — added 10th bridge module `src/dsi-token.ts` (YAML-AST `dsitoken` reader/migrator/minter + atomic writer) and `FloorEffects.beforeSpawn` pre-spawn hook (published separately; the installed dsi requires it through its range)
- telegram-bot 0.8.1 → 0.9.0 — clean cut from `telegram.token` to top-level `dsitoken` plus lazy `beforeSpawn` auto-migrate/mint on `floor on` with `stderr`-only notices (installed by `--tg`, unpinned)
- whatsapp-bot 0.7.1 → 0.8.0 — clean cut to top-level `dsitoken`, single-write `pair` + lazy `on` auto-migrate/mint (`stderr`-only notices), and honest `pair` exit-code gate (installed by `--wa`, unpinned)

## 0.19.11

Bumped from 0.19.10 — DSH 0.3.0-alpha.1 compatibility: model catalog switched to `models/catalog`, `dsh.webVersion` bumped to `0.3.0-alpha.1`, browser coverage tests type-clean, and bot coverage suites added.

### Bug fixes
- **Model selector returned HTTP 404 / 503 against DSH 0.2.3-alpha.4 and 0.3.0-alpha.1** (`e6aed1f5`) — root cause: DSH 0.2.3-alpha.4 (`ec439093b54`) moved model discovery out of `SessionController` (`session/modelCatalog`) into `ModelController` (`models/catalog`). Switched `DSH_METHODS.modelCatalog` in `src/lib/server/dsh-rpc.ts` to `'models/catalog'`, updated `src/lib/server/connection/normalize.ts` and `tests/e2e/dsh-stub.ts`. Pinned by `tests/unit/dsh-connection.test.ts`, `tests/unit/rpc-relay-branches-b.test.ts`, and `tests/live/wire-spike.test.ts`.
- **31 `svelte-check` type errors in browser coverage suites** (`265dcd49`) — resolved type mismatches across `tests/unit/birth-chassis-coverage.test.ts`, `tests/unit/birth-local-coverage.test.ts`, and `tests/unit/browser-tabs-coverage.test.ts`, and updated `package.json` `dsh.webVersion` from `0.2.3-alpha.4` to `0.3.0-alpha.1`.

### Notes
- Added DSH release audit KB `dev/kb/releases/2026-12-12 - The Moved Catalog — DSH 0.2.3-alpha.2 to 0.3.0-alpha.1, One Wire Endpoint Moved and Patched.md` (`e6aed1f5`) and unused RPC surface KB `dev/kb/dsh/2026-12-12 - KB — DSH RPC Surface DSI Does Not Use — 304 Unused Endpoints and Why.md` (`2f19b900`).
- Moved 9 superpowers specs from `docs/superpowers/specs/` to `dev/superpowers/specs/` and removed two stray root verification screenshots (`df0d745d`).
- Added 9 coverage test files (+4,062 lines) across `chat-bridge`, `telegram-bot`, and `whatsapp-bot` (`5b0851ba`).

### Sub-packages
- chat-bridge 0.5.0 → 0.5.1 — added `tests/turn-loop-coverage.test.ts` coverage suite (`5b0851ba`); stale on npm (`0.5.0` published before `5b0851ba`) (published separately; the installed dsi requires it through its range)
- telegram-bot 0.8.0 → 0.8.1 — added five coverage test suites (`attachments`, `floor-cli`, `index`, `markdown-telegram`, `mermaid-image`, `5b0851ba`); stale on npm (`0.8.0` published before `5b0851ba`) (installed by `--tg`, unpinned)
- whatsapp-bot 0.7.0 → 0.7.1 — added three coverage test suites (`floor-cli`, `index`, `whatsapp-out`, `5b0851ba`) (installed by `--wa`, unpinned)

## 0.19.10

Bumped from 0.19.9 — a WhatsApp contact-list mention is an address: it is read from a photo as from a text, and `@Bot /new --coder` runs on every bot; every bot prompt says which message caused it.

### Features
- **Every WhatsApp bot prompt says where it came from** (ADR-0115 The CRID Tag, `d9eeeeed`) — a prompt forwarded by a bot begins with `[crid:<id>] via WhatsApp · <bot> · <group | private>`, and the `message from` log line carries the same id, so a prompt from a chat and one typed in the Web GUI are told apart and every answer traces to its cause. Ships in whatsapp-bot 0.7.0.

### Bug fixes
- **A tagged photo in a WhatsApp group was ignored as `not mentioned`** (ADR-0114 D1, `8a904c4e`) — the bot read the addressed list from the text box only; one reader now opens every box (`src/envelope.ts`). Pinned by AC1–AC10 of `tests/envelope.test.ts` and AC21–AC27 of `tests/router.test.ts`. Ships in whatsapp-bot 0.7.0.
- **`@Bot /new --coder` with a real chip reached the model as text on an `allow` bot** (ADR-0114 D2–D5, `8a904c4e`) — a chip of this bot at the front of a private message is now an address in `allow` and `mention` alike, and is stripped. Pinned by AC11–AC20 and AC28–AC35.
- **Two chips in front of a command left the second one in place** (ADR-0114 D4 amended, `1655b6e2`) — the whole run of leading `@`-words is removed.
- **In a group the chip stayed in front of the command** (ADR-0114 amendment 2026-12-11b, `287a9c7f`) — the strip now runs on the group path too; the group gate's three questions are unchanged.

### Notes
- The evidence: `dev/kb/rca/2026-12/2026-12-11 - RCA — The Chip the Router Never Read` (one root for both bugs: an address was believed to be text in the text box).
- ADR-0114 and ADR-0115 are Accepted by the operator after a phone proof (`32d135b9`, `bacfe645`); ADR-0112 and ADR-0113 carry dated pointers.
- The spec folders `dev/specs/2026-12/2026-12-11 - The Chip Is an Address` and `… - The CRID Tag` carry the PRDs, the tasks and the completion notes.
- The `dsi-whatsapp` skill names the chip rule in all three copies (`0a0ee1d4`, `82161254`); README and KB `whatsapp-bridge.md` state it (`2188841d`, `5aee3618`).
- whatsapp-bot tests: 284 → 355 passed (19 → 21 files).

### Sub-packages
- whatsapp-bot 0.6.0 → 0.7.0 — the chip is an address, read from every envelope and stripped in every private mode and in a group; the CRID tag on every bot prompt (installed by `--wa`, unpinned)

## 0.19.9

Bumped from 0.19.8 — one WhatsApp number is both a person and a bot: a private message wakes the bot only when it starts with the wake word.

### Features
- **A WhatsApp bot has a `privateMessage` mode per bot** (ADR-0113 D1, D3–D5, `ccdff9013`) — `allow` (today's behaviour and the default), `mention` (a private message wakes the bot only when its first word starts with the wake character; the word is stripped and the rest handled as a normal message) or `disabled` (no private reply at all, `/id` excepted). Ships in whatsapp-bot 0.6.0.
- **One wake character on the `whatsapp:` section: `wakeupBot`**, `@` when absent and written quoted (ADR-0113 D2, `ccdff9013`). Ships in whatsapp-bot 0.6.0.
- **A private message left for the human is silent in the chat and one line in the log** (ADR-0113 D6, D8, `ccdff9013`) — `private message ignored — disabled | no wake word`; the boot line prints the mode, `private messages: <mode>`. Ships in whatsapp-bot 0.6.0.

### Bug fixes
- None in this range.

### Notes
- ADR-0113 The Shared Inbox is Accepted by the operator after a phone proof (`ca37cf81`): on `whatsapp-1` (`mention`) seven bare messages were left alone with a log line and two `@`-prefixed ones answered; `whatsapp-2` (`allow`) answers bare messages as before.
- The spec folder `dev/specs/2026-12/2026-12-11 - The Shared Inbox` carries the PRD, the tasks, the Karpathy context and the completion notes (W1, W2, W3).
- The `dsi-whatsapp` skill, the README and KB `whatsapp-bridge.md` state the rule (`c3a9f633`, `01c81f456`).
- Execution ran in its own session (the split-session rule); its one finding that the ADR's matrix disagreed with the code was withdrawn on read-back (amendment 2026-12-11c).

### Sub-packages
- chat-bridge 0.4.0 → 0.5.0 — `WhatsAppBotSpec.privateMessage?`, the optional private-chat mode of a WhatsApp bot (published separately; the installed dsi requires it through its range)
- whatsapp-bot 0.5.0 → 0.6.0 — the shared inbox: a private message wakes the bot only with the wake word (installed by `--wa`, unpinned)

## 0.19.8

Bumped from 0.19.7 — a WhatsApp bot answers to its second name and says why it stayed silent; a Telegram bot speaks and replies in forum topics.

### Features
- **A WhatsApp bot recognises an @mention by either of its names** (ADR-0112 D1–D3, `808d69cc`) — its phone identity or its LID, compared by identity number; before, every hand-written mention in a group was dropped. Ships in whatsapp-bot 0.5.0.
- **An ignored WhatsApp group message says why, in the log and never in the chat** (ADR-0112 D4, `808d69cc`) — one line, `group message ignored — groups off | not mentioned | sender not allowed`; the boot line prints both names. Ships in whatsapp-bot 0.5.0.
- **A Telegram group message names the forum topic it came from** (ADR-0100 D5, `ba8b313c`) — the From line gains `, topic thread N`; the topic's name is asked for best-effort, and today Telegram's Bot API gives none. Ships in telegram-bot 0.8.0.
- **A Telegram reply goes back into the topic it was asked in** (ADR-0100 D5-R, `2b4d99bd`) — the reply and an unprompted turn are sent with `message_thread_id`; a deleted topic never swallows a reply (one retry without a topic). Ships in telegram-bot 0.8.0.

### Bug fixes
- **A mention of the WhatsApp bot by its LID was ignored** — root cause: the gate compared the mention with the one name the bot knew, as an exact string (`729ef7e90`); fix `808d69cc`. Regression tests: `tests/router.test.ts` AC1–AC9, `tests/boot.test.ts` AC10–AC12 (231 → 245 passed).
- **Every Telegram reply in a forum landed under General** — root cause: the sender never named a thread; fix `2b4d99bd`. Regression tests: `tests/telegram-out.test.ts` AC1–AC8, `tests/topic.test.ts`, `tests/turn-watcher-wiring.test.ts` (279 passed, 1 skipped).

### Notes
- ADR-0112 The Second Name is Accepted by a phone proof (`a2b9fcf2`): a mention by the LID is answered, a plain group message is ignored with its reason logged, a private message is answered.
- ADR-0100 D5 is amended to the number-only topic line — the Bot API serves no `getForumTopicInfo` (`85f3211d`) — and D5-R is Accepted by a live phone proof (`58da3d90`).
- Two RCAs: the WhatsApp mention that named a stranger (`8ffebb36`) and the Telegram reply that went to General (`69b8f131`).
- Three specs with their completion notes: The Topic Line, The Topic Return Address, The Second Name.

### Sub-packages
- telegram-bot 0.7.0 → 0.8.0 — the topic line, and the topic as the reply's return address (installed by `--tg`, unpinned)
- whatsapp-bot 0.4.0 → 0.5.0 — a bot answers to either of its names, and a silence says why in the log (installed by `--wa`, unpinned); stale on npm — 0.4.0 was published before ADR-0112

## 0.19.7

Bumped from 0.19.6 — the WhatsApp door sees a photo: a message reaches Baileys whole, the reason for a failure reaches the chatter, and a photo the model cannot look at is kept and asked for again by path (ADR-0110, W1–W4).

### Features
- **The WhatsApp door hands Baileys the whole message** (ADR-0110 D1, D2, `d560a699`) — the envelope, not a summary of it; a failed download is logged with the shape it was handed (D8). Ships in whatsapp-bot 0.4.0.
- **The chatter is told why** (ADR-0110 D4, `f0608745`) — `DsiClientError` carries the host's details; `prompt-fallback` is the ninth bridge module; busy means busy on both doors. Ships in chat-bridge 0.4.0, telegram-bot 0.7.0 and whatsapp-bot 0.4.0.
- **A photo is kept, never dropped** (ADR-0110 D5–D7, `607cf9d5`) — on the model-no-images refusal both doors say so, land each image as a file, and ask once more with its path; documents are never landed twice. Ships in telegram-bot 0.7.0 and whatsapp-bot 0.4.0.

### Notes
- ADR-0110 is Accepted by the phone proof: a photo to `whatsapp-2` reaches glm-5.4 as a 48 KB jpeg and is described (`81592aa2`). ADR-0111, the Blueprint Shelf, is Accepted by operator decision with desk point 6 waived (`3d51441b`); the spec of ADR-0110 carries its pre-implementation correction (`f1bba592`).
- The dsi-preset prompts database is refreshed (`8b5927e4`).

### Sub-packages
- chat-bridge 0.3.0 → 0.4.0 — the reason reaches the chatter, and prompt-fallback joins the bridge (published separately; the installed dsi requires it through its range)
- telegram-bot 0.6.0 → 0.7.0 — busy means busy, and the photo is kept (installed by `--tg`, unpinned)
- whatsapp-bot 0.3.0 → 0.4.0 — the whole envelope, the reason, and the photo kept (installed by `--wa`, unpinned)

## 0.19.6

Bumped from 0.19.5 — the dispatch bundle ships: `bot-ops` is no longer a listed-but-broken blueprint on a clean machine.

### Bug fixes
- **`bot-ops` opened every session with an error on a clean machine** — `DSH RPC gateway/internal: resume failed … tool-dispatch (@local/dsh-tool-dispatch): never started`. The `bot-ops` row names the dispatch plugin, but that plugin is a separate bundle which the package never shipped, and the blueprint bundle declares no dependency on it, so nothing installed it. The bundle now ships as `template/tool-dispatch/` (a byte-for-byte copy: plain JavaScript, no runtime dependency, no build step, an empty overlay), and `blueprints.json` lists it first, so a clean profile mounts it before the blueprints. Analysis: `dev/kb/rca/2026-12/2026-12-10 - RCA — The Blueprint That Borrowed a Tool`. Regression tests: `tests/unit/template-pack-gate.test.ts` ("the dispatch bundle is a prerequisite…", "a shipped bundle is self-contained…") and `tests/unit/blueprint-shelf.test.ts` ("lists the dispatch bundle before the blueprint bundle…").
- **The pack gate names the six new files** — `scripts/template-pack-gate.mjs` `EXPECTED` grows from 14 to 20, so a package cannot ship without the dispatch bundle.

### Still open
- Not yet shown live: no clean-machine run has yet opened a working `bot-ops` with this bundle.
- The start-up check still asks only whether the three blueprints are listed, not whether the host marks one `broken`.

### Sub-packages
- None bumped — chat-bridge 0.3.0, telegram-bot 0.6.0, whatsapp-bot 0.3.0 and container-base 0.3.4 are unchanged and match npm.

## 0.19.5

Bumped from 0.19.4 — the blueprint shelf: a machine that never ran DSI gets the three bot blueprints installed and checked before a bot door starts (ADR-0111).

### Features
- **The bot blueprints ship in the package** — `template/bot-presets/` carries the bundle (`@local/dsh-telegram-presets`: `bot-std`, `bot-ops`, `bot-coder`), `blueprints.json` (the 17 sealed entries and where each comes from) and the three markers, copied byte-for-byte from the source bundle. The pack gate's `EXPECTED` names the six files, so a package cannot ship without them (`tests/unit/template-pack-gate.test.ts`).
- **Every `dsi dsh` start ensures the blueprints** — new `bin/lib/blueprint-shelf.mjs`: the shipped skills are mirrored to `~/.agents/skills` (absent only), each sealed folder `~/.dsi/skills/<blueprint>/` is built as links to those skills plus copies of the markers, and each bundle the profile does not mount is copied to `~/.dsi/bundles/` and installed with `dsh plugin add`. It runs with or without `--tg` / `--wa`, before any child (`tests/unit/blueprint-shelf.test.ts`).
- **A sealed skill is a link, not a photocopy** — an edit to a global skill reaches a sealed bot without a re-copy. An entry already in a sealed folder is never replaced; a skill with no source on the machine (`brainstorming`, `bro`) is reported in one line and never invented (ADR-0111 D3/D4).
- **A profile that already mounts a bundle is left alone** — wherever it mounts it from; a mount from another path is named and untouched.
- **The skill mirror covers both shipped folders** — `skills/` (five of the eight sealed skills) now reaches a clean machine beside `.agents/skills` (ADR-0111 fact 8).
- **`local-chat` stops naming one operator's home directory** — its browse command is `!!js process.env.DSI_BROWSE || 'browse'`, resolved on the machine when the plugin activates (ADR-0111 D7; proven on dsh 0.2.3-alpha.4).

### Behaviour changes
- **A bot door starts only when the host lists the three blueprints.** The check sits inside the page-listening step and waits up to 60 s for a real preset list. If one is missing, `dsi dsh` prints `telegram not started — blueprint(s) missing from the host: <names>` (or `… blueprint check unreachable: <cause>`), the page keeps serving, and the floor's exit code becomes **70**. `local-chat` is reported and never gates (`tests/unit/dsi-cli.test.ts`, `dsi-telegram-door.test.ts`, `dsi-whatsapp-door.test.ts`).
- **A failed install is a loud line, not a silent dead bot** — dsh's own diagnostic is printed and the bundle is named; exit 127 from dsh means pnpm is not on PATH.
- `profileHasBundle` is extracted from `runOvPlugin` as the one definition of "this profile mounts a bundle"; `--ov` behaviour is unchanged (`tests/unit/dsi-ov-plugin.test.ts`).

### Not yet proven live
- The first-run proof on a clean machine (ADR-0111 D8: presets listed before the door, a `bot-std` session born with a sealed catalog) has **not** been run against this release — the logic is unit-tested only. Until its dispatch bundle ships, `bot-ops` is listed on a clean machine as `broken: tool-dispatch … never started`.

### Sub-packages
- None bumped — chat-bridge 0.3.0, telegram-bot 0.6.0, whatsapp-bot 0.3.0 and container-base 0.3.4 are unchanged and match npm.

## 0.19.4

Bumped from 0.19.3 — the template home: a first run gives `~/.dsi` the shipped settings, prompts and resources again (ADR-0109). 0.19.3 was never published, so this release also carries its sub-package ranges to npm for the first time.

### Bug fixes
- **A fresh machine got an empty settings file and no prompt library** — the shipped template was renamed to `template/dsi-preset` (0.14.3 → 0.19.3) and four readers still built `template/.dsi`. `dsiTemplatePath()` in `bin/lib/dsi-config.mjs` is now the launcher's one name for it (`bin/dsi.mjs` takes it at both sites), and the server's `templateHomePath` defaults to the same folder. Pinned by `tests/unit/dsi-config.test.ts`, `tests/unit/home-template.test.ts`, and `tests/unit/template-default.test.ts` — the test that leaves the `DSI_TEMPLATE_PATH` seam unset and resolves the real default.
- **The seed fell back in silence** — when no shipped `settings.yaml` is found the launcher still writes an empty settings file (a stripped package must start), and now prints one stderr line naming the path it looked at.
- **The package shipped another database's write log** — `template/.dsi/prompts.sqlite-shm` and `-wal` (gitignored, on the publisher's disk) reached npm because `files` ships the working tree. `scripts/template-pack-gate.mjs` runs first in `prepublishOnly`: it deletes `*-shm` / `*.sqlite-wal` under `template/` and refuses to publish while the file list differs from the eight expected files. Pinned by `tests/unit/template-pack-gate.test.ts`.
- **Homes the bug already touched repair themselves on their next start** — in the bootstrap's top-up branch only: `prompts.sqlite-shm` / `-wal` beside an absent `prompts.sqlite` are removed, and a settings file that holds nothing but `dsh.authToken` gains the template's top-level keys with the token kept. Every other existing settings file stays byte-identical (five tests).

### Sub-packages
- None bumped — chat-bridge 0.3.0, telegram-bot 0.6.0, whatsapp-bot 0.3.0 and container-base 0.3.4 are unchanged and match npm. This root publish is what finally delivers the chat-bridge 0.3.0 range recorded under 0.19.3.

## 0.19.3

Bumped from 0.19.2 — the sealed default: a bot with no blueprint builds `bot-std`, never the open shelf (ADR-0108). No root code changes; this release records the sub-packages.

### Sub-packages
- chat-bridge 0.2.0 → 0.3.0 — `DEFAULT_BOT_PRESET = 'bot-std'` in `bots-config.ts`: both settings readers return a preset for every bot (ADR-0108 D2). The installed dsi's caret range (`^0.2.0`) does not reach it; the root must be published with `pnpm publish` for that (not part of this run).
- telegram-bot 0.5.0 → 0.6.0 — a bot with no `agentPreset` builds every session from `bot-std`; `/new --coder` unchanged (ADR-0108 D2/D3). Installed by `--tg`, unpinned.
- whatsapp-bot 0.2.0 → 0.3.0 — the same default on the WhatsApp door's three create sites. Installed by `--wa`, unpinned.

## 0.19.2

Bumped from 0.19.1 — one change: the pinned DSH web release moves up one alpha.

### Features
- **DSH 0.2.3-alpha.4** — `package.json` `dsh.webVersion` goes `0.2.3-alpha.3` → `0.2.3-alpha.4`, the pin `dsi dsh` launches (`npx @deepseek-ai/dsh@<pin>`) and the page reports as `DSH_VERSION`. Pinned by `tests/unit/dsi-host-launch.test.ts`, `dsi-ov-plugin.test.ts`, `version.test.ts`, `vite-dsh-host.test.ts` (33 pass).

### Sub-packages
- None bumped — chat-bridge 0.2.0, telegram-bot 0.5.0, whatsapp-bot 0.2.0 and container-base 0.3.4 are unchanged and match npm.

## 0.19.1

Bumped from 0.19.0 — a repair release, no feature: the published 0.19.0 manifest is broken and npm will not let the same version go out twice.

### Bug fixes
- **A root that can be installed** — `dsi@0.19.0` was published with `npm publish`, which copies the manifest verbatim, so it declares `"@deepseek-insight/chat-bridge": "workspace:^"`; npm cannot resolve that and a clean install of 0.19.0 fails (`pnpm add` → `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND`). Nothing in the code changed for this: the release exists so the root goes out through `pnpm publish`, which rewrites the range to `^0.2.0` (pack gate: `workspace:` count 0 on the packed 0.19.1). The same fault was in 0.18.0.
- **Typecheck clean for the packages' prepublish chain** (`5bb9d4e3`) — 14 errors in the test files of `chat-bridge` and `whatsapp-bot` stopped `prepublishOnly` (typecheck → test → publint) for those two packages; all three bot packages now pass it. Test files only; none of them ships in a tarball.

### Docs
- The WhatsApp Flag's live gate rerun on the PUBLISHED `whatsapp-bot@0.2.0` passes — slot 1's bots answer `already running`, a first run on slot 9 ends at an announced QR against the npm build; ADR-0107 Amendment 6 (`0c032094`).

### Sub-packages
- None bumped — chat-bridge 0.2.0, telegram-bot 0.5.0, whatsapp-bot 0.2.0 and container-base 0.3.4 are unchanged since 0.19.0 and match npm.

## 0.19.0

Bumped from 0.18.0 — five waves on the bot side of the floor: Mermaid End to End (ADR-0103), The Birth Mark (ADR-0104), The Second Number (ADR-0105), The Armed Turn retry (ADR-0106) and The WhatsApp Flag, the second launcher door `--wa` (ADR-0107).

### Features
- **`--wa[=<name>]` — the WhatsApp door** (ADR-0107, `0542d58e`, `80240b77`, `ac0c30ae`) — `dsi dsh … --wa` starts the floor's declared WhatsApp bots once the page answers, on both launcher paths; an unpaired bot gets ONE announced `pair` per run (a first run ends at a QR in the log); `--wa=<name>` starts one. The face-neutral `bin/lib/bot-door.mjs` holds the five shared door decisions and `telegram-door.mjs` becomes its Telegram face. Pinned by `tests/unit/dsi-bot-door.test.ts` (12) and `tests/unit/dsi-whatsapp-door.test.ts` (24); the Telegram door's 28 cases pass unedited.
- **The Birth Mark** (ADR-0104, `aa9ff77b`, `16f4c8bc`, `dc713ec2`, `ba9795a0`, `9a73f33e`) — a session a bot creates carries a `birthDoor` (`src/lib/server/birth-registry.ts`, door on the create route, `birthDoor` in the sessions list); a bot badge on the spine row and the open-session header (`BirthDoorBadge.svelte`, i18n en/es/id/zh); Telegram `/new --coder` and WhatsApp `agentPreset` / `/new --coder`. Pinned by `tests/unit/birth-door-badge.test.ts`, `birth-chassis-coverage.test.ts`, `server/birth-registry.test.ts`, `server/session-directory-birth.test.ts`, `server/sessions-route-door.test.ts` and the e2e `birth-door-badge.spec.ts`.
- **Mermaid End to End** (ADR-0103, `9e10ee8a`, `c60adbe9`) — the markdown preview keeps a fence inside its list item under one block-starter rule (`src/lib/utils/markdown.ts`). Pinned by `tests/unit/markdown-list-blocks.test.ts`, `markdown-content-mermaid-gate.test.ts`, `markdown.test.ts`.
- **The Second Number** (ADR-0105, `06e8aaec`, `7b028599`) — the `dsi-whatsapp` skill names `pair` / `unpair`, bare `on` / `off`, the 4k50 row rule and the QR handoff; the template preset's `settings.yaml` follows.

### Bug fixes
- **The Armed Turn — a reply that was never sent** (ADR-0106, retry `87678ac1`, `d648934c`, `52abe05c`; the first attempt `c767d7aa`, `13aeae4b` was reverted by `1599d11c`, `1e95876a`) — both bridges now read the ledger baseline BEFORE the prompt and wait for the turn to begin, so a prompt is never answered from yesterday's last line; one never-started line per door. Phone-proven on both doors (ADR-0106 Accepted, `4f4d50d0`).
- **Quote the Vault** (`cff987a1`) — a tag quoted in inline code is data, not markup: the preview no longer revives a `<tag>` a note shows literally.
- **`pnpm check` 13 errors → 0** (`f903f427`) — the chat-bridge `dist` is typed and the `--tg` door's catch is narrowed.

### Docs, RCAs & skills
- ADR-0103 (Accepted, two amendments), ADR-0104 (Accepted), ADR-0105, ADR-0106 (Accepted), ADR-0107; specs for each under `dev/specs/2026-12/`.
- RCAs: *The Quote the Vault Could Not Read*, *The Fix That Silenced Every Reply*, *a receipt is not a start* (KB).
- Skills: `dsi-bump-up` now releases FIVE packages with a stale-on-npm check and `pnpm publish` for the root (`1ca4f827`); `dsi-whatsapp` rewritten for the second number; new `folder-analysis` skill.
- Coverage tests added from another session (`28ff9ce3`): birth chassis, browser tabs, browser registry resize seed.

### Sub-packages
- chat-bridge 0.1.0 → **0.2.0** — **stale on npm**: merged after 0.1.0 with the version unchanged; WhatsApp row 4k50 + i, `pair` / `unpair` verbs, the birth door, the Armed Turn baseline (the installed dsi requires it through its range).
- telegram-bot 0.4.0 → **0.5.0** — **stale on npm**: mermaid replies as pictures, `/new --coder`, the Armed Turn fix (installed by `--tg`, unpinned).
- whatsapp-bot 0.1.1 → **0.2.0** — **stale on npm**: npm's 0.1.1 predates `--bot` and `pair`; this is The Second Number (installed by `--wa`, unpinned).
- container-base — unchanged this release (root range `^0.3.4` covers it).

## 0.18.0

Bumped from 0.17.0 — three Telegram-door waves on one floor: group @mention routing (ADR-0100 D5), the watchable bot hand-off (ADR-0101), and the Named Door (`--tg` starts every declared bot, ADR-0102); plus the browse-url skill's site-search routes.

### Features
- **Group @mention routing** (ADR-0100 D5, `e1ce4f29` → `591b9c09`, `0fb5419c`, `b3db439c`, merged `b204d55e`; final shape `c0faea0a`) — in a shared Telegram group a message with no leading `@name` is answered by every bot, `@me …` by the named bot only, any other leading `@name` by nobody; every group prompt carries a `From … in the Telegram group "…"` header so the session shows who asked. Usernames are asked from Telegram at boot — nothing typed by hand. The relay design tried first was thrown away and recorded (KB `telegram-private-and-group.md`).
- **The watchable hand-off** (ADR-0101, `ac5449f6` spec/ADR, `c72d96d9` bridge, merged `779c380f`) — `dispatch(to, task)` carries a bot-to-bot ask through the harness, never through Telegram; every bridge streams every turn on its mapped sessions, whoever started it (boot line `turn watcher on`), so the group sees the peer's answer from the peer's own bridge.
- **No bot is bare-named** (ADR-0100 D1/D2 amendment, `377af599`, `95af0af6`, `a3e627f9`, `0d9f42c6`, `e59cdc22`) — `telegram.bots[]` is mandatory (a flat block dies loud with the exact YAML to add); `floor on|off` need `--bot <name>`; chat maps, logs and status bodies are per bot.
- **The Named Door** (ADR-0102, `ae88e083`, `bda6702f`, `a3eb4355`, `2885fe7f`, merged `fb911398`) — `dsi dsh … --tg` imports the bot contract (`parseBots` from the new published `@deepseek-insight/chat-bridge`), starts every bot declared under `telegram.bots[]` once the page answers, and takes `--tg=<name>` for one. `chat-bridge` becomes a compiled, publishable package (0.1.0) and a root dependency.
- **browse-url skill** (`dc1e2491`, `1f104e10`) — current-Chrome default, stale-browser-id diagnosis, predefined site search (X, Hacker News, LinkedIn), a DeepSeek chat route.

### Docs & RCAs
- RCA *The Door That Kept the Old Names* (`ac406ae9`) — the launcher recited the one-bot contract instead of importing it.
- RCA *The Bot That Answered From Yesterday* (this commit) — `--tg` started the globally installed 0.3.0 bot, which predates the group rules; the door checks that a bot exists, never which build it is. Carry-forward: a version gate at the door, a boot fingerprint in `floor status`, one artifact per invocation.
- ADR-0100 D5 amendment, ADR-0101, ADR-0102; KBs `telegram-private-and-group.md`, `Bot-to-Bot Dispatch`, `Many Bots, One Floor`; `dsi-telegram` skill recipe.

### Sub-packages
- telegram-bot 0.3.0 → **0.4.0** — group @mention routing, `--bot` required everywhere, the turn watcher (installed by `--tg`, unpinned).
- chat-bridge 0.1.0 — **first publish**, unchanged version: the compiled bridge the root and the door import (`workspace:^` becomes `^0.1.0` at publish — it must land on npm before `dsi`).
- container-base — unchanged this release (root range `^0.3.4` covers it).

## 0.17.0

Bumped from 0.16.0 — two feature waves: Composer Prompt Recall (ArrowUp on an empty box lists this session's prompts) and the Many-Bot Floor (one DSI floor runs several Telegram bots, each a session factory built from its own, optionally sealed, preset).

### Features
- **Composer prompt recall** (ADR-0099, `93b73ca7` spec → `76fe7aa1`, merged `e6b24fb8`) — ArrowUp on an empty composer opens the session's prompt history (`HistoryController`, the fifth router rung `1db6f8bd`; `HistoryMenu` listbox + i18n `7531f070`; Panel → Footer → Composer wiring `4cb120ce`; the ArrowUp rung `76fe7aa1`). A second ArrowUp moves up the list; a non-empty box is untouched. Pinned by the e2e spec (`a2e80bda`, `pnpm check` 0 errors).
- **Many-Bot Floor** (ADR-0100, spec `4aaf001b`, ADR `5b9de5ea`, KB `e4d7fa65`; waves `f6e6d633`, `b3058a56`, `c49c7dae`, `8f327b18`, merged `f57b7bc4`) — `telegram.bots[]` in `~/.dsi/settings.yaml` declares several bots; the flat block is a one-element alias, so a single-bot install changes nothing. `floor on|off|status --bot <name>`; a per-bot port band (4k90 + 4k92…4k97, WhatsApp's 4k91 untouched), chat map, log, status body (`bot`) and allow-list; a kill verified against the `--bot` name so it is never ambiguous; the one-token rule is per bot. A bot's `agentPreset` reaches the wire on every `createSession`, so a preset with `skill-filesystem {includeDefaultRoots: false}` seals its skills.
- **Live-verified 2026-12-06 on floor 1** — two bots on one floor: the second answered `/id`, ran a turn whose catalog was `[office, ops-marker]` (no global skill), and its `--off` left the first bot's pid untouched (`dev/specs/2026-12/2026-12-06 - Many-Bot Floor/W4 - Completion Notes.md`).

### Docs & skills
- ADR-0091 and ADR-0098 amendment entries (2026-12-06), ADR-0099 status; `dev/kb/telegram/telegram-bridge.md` gains *Many bots* (the exact sealed-preset recipe); the `dsi-telegram` skill and its mirror gain the `--bot` rows.
- `packages/telegram-bot/README.md` gains a *Many bots* section.

### Bug fixes
- **`dsi-telegram status` header pin** (`4b73bc5a`) — the two publish tests asserted the table's first line with exactly two spaces, which broke the moment the machine's settings declared a second bot (the `bot` column appears); the pin now allows the optional column and column padding.

### Sub-packages
- telegram-bot 0.2.1 → **0.3.0** — many bots per floor: `--bot`, the port band, per-bot chat map / status / log / allow-list, `agentPreset` on create (installed by `--tg`, unpinned).
- whatsapp-bot 0.1.0 → 0.1.1 — README-only patch (`621251e9`): the Setup chapter rewritten to the shipped truth (bare phone numbers in `allowJids`, pairing mode first, restart after the edit).
- container-base — unchanged this release (root range `^0.3.4` covers it).

## 0.16.0

Bumped from 0.15.2 — the second side door: WhatsApp walks the same choke point as Telegram on Baileys, as a sibling bot package that reuses the neutral half of telegram-bot through a new workspace-only `chat-bridge`.

### Features
- **WhatsApp door — `@deepseek-insight/whatsapp-bot`** (ADR-0098, `4452c547`; waves `729ef7e9` → `4f051fa4`) — Baileys 7 on the operator's own number, paired once per floor by QR; a JID allow-list (`whatsapp.allowJids`, mention-gated `allowGroups`) with the bridge token reused from `telegram.token`; `typing…` presence instead of edits and **one final reply**; Markdown → WhatsApp's own markers with escaped prose (the ADR-0097 renderer ported); attachments split like Telegram (images inline, documents through the file route); floor k owns `4k91`; started detached by the new `/dsi-whatsapp` skill (`dsi-whatsapp <status|on|off>`). There is no launcher flag yet — the skill is the door. 140 package tests, typecheck and publint clean; verified live on the operator's phone.
- **`packages/chat-bridge`** (ADR-0098 D1, `34a3c373`) — the platform-neutral half of both bots (typed `/api/dsh/*` client, chat map, turn loop, slot arithmetic, status listener, floor planners), extracted from telegram-bot. `private`, workspace-only, compiled into each bot's `dist/` — never published.
- **README + template** (`07a1ebb2`) — a WhatsApp section beside the Telegram one (settings, install, QR pairing, the `/id` green light, stop/check), written for a first-time reader; `template/dsi-preset/settings.yaml` ships an empty fail-closed `whatsapp:` block whose comment names the shared `telegram.token`.

### Bug fixes
- **QR pairing never completed** — with the stock Chrome client identity the phone accepted the first scan and the second never finished; identity is now `['dsi','whatsapp-bot',version]` with the live WAWeb version (`0e40d69a`). An empty `allowJids` boots and `/id` answers before the allow-list, because the JID cannot be known before the first scan (`06b1f99e`). Pinned: `boot.test` (allowJids not fatal), router +2.
- **`Not authorized` for the operator, three shapes** — the sender is resolved across LID and phone-number JIDs (`72f8a573`); a self-DM whose `remoteJid` is empty falls back to `remoteJidAlt` (`8abae5bb`); `allowJids` accepts a bare phone number, matched by identity across addressing forms (`e2167069`). Each was found on the phone, each carries a router test (+4).
- **`browse-url` skill** (`a0157cc0`) — pass the numeric tab id to `mcp__browse__execute`; a named id reached the harness unquoted and killed the whole call before browse ran it (2026-12-04, three times).

### Docs & skills
- ADR-0098 with two amendments, its spec folder and the KB note `dev/kb/whatsapp/whatsapp-bridge.md` (`8914a9eb`, `80dd649b`, `ab0cdca2`).

### Sub-packages
- telegram-bot 0.2.0 → **0.2.1** — self-contained `dist/`: the published 0.2.0 tarball imported `@deepseek-insight/chat-bridge` by name, a package that is not on npm, so it could not start from an npm install; the bridge is now compiled inside (installed by `--tg`, unpinned; publish operator-gated).
- whatsapp-bot 0.1.0 → **0.1.1** — first release, then a README-only patch that rewrites the Setup chapter to the shipped truth (plain phone numbers in `allowJids`, pairing mode first, restart after the edit); new package, `npm i -g @deepseek-insight/whatsapp-bot`; the door itself is the `/dsi-whatsapp` skill — publish operator-gated).
- container-base — unchanged this release (root range `^0.3.4` covers it).
## 0.15.2

Bumped from 0.15.1 — the fat files go thin: the browser registry and the five heaviest shells are decomposed to the ADR-0019 standard behind unchanged suites, a terminal reconnect resumes where it painted, and two skills reappear in the slash menu.

### Bug fixes
- **Terminal reconnect re-resumes from painted offsets** (`44bead4f`, ADR-0088 amendment) — the floor hub's reconnect ladder re-opened with each attach's mount-time payload snapshot; `services/panels/floor/stream-hub.svelte.ts` gains `FloorPayloadSource` (a payload may be a zero-arg getter, resolved at every open/re-open; a throwing getter degrades to null).
- **`/dsi-bump-up` and `/dsi-publish` were missing from every slash menu** (`f0393b2a`) — the DSH host drops a skill whose frontmatter is invalid YAML or absent: `dsi-bump-up`'s description carried an unquoted `: `, `dsi-publish` had no frontmatter at all. Both fixed at the source and re-mirrored; live catalog 36 → 38.

### Refactoring — behavior-neutral, ADR-0019 applied
- **The Browser Registry Decomposed** (ADR-0095, waves `29fc0cca`…`58ed2a21`, merged `677bc6ef`) — `server/browser/registry.ts` 1,557 → 59 raw lines into seven concern modules around one `RegistryEntry` (`entry-state`, `birth-local`, `birth-chassis`, `tabs`, `viewport`, `page-verbs`, `brain-lifecycle`); the pin test asserts the dependency arrows and that no file in `browser/` exceeds 500. `sloc` becomes a devDependency (the pin test and the census need it).
- **The Thin Batch R4** (ADR-0096, 19 waves, two worktree lanes) — `connection/rpc-relay.ts` 724 → 233 (`job-roster-mirror`, `session-directory`, `answer-registry`, `rpc-forwards`); `bin/dsi.mjs` 655 → 496 (`bin/lib/dev-floor-procs`, `host-launch`, `ov-plugin`, `dsi-config`); `components/browser/BrowserPanel.svelte` 750 → 312 (`browser/controller/` viewport-follow, zoom-control, proxy-verbs, input-mirror, glass-session); `components/terminal/TerminalDesk.svelte` 622 → 412 (`job-rows-controller.svelte.ts`); `routes/+page.svelte` 889 → 536 — its measured floor, operator-accepted (markup-bound; every machine moved). Batch-wide: +14 test files / +193 tests, **0 test lines removed**, suite 872/9,490 → 890/9,683 with 0 failures.

### Docs & skills
- `dsi-session-read` skill + RCA (the 25-millisecond door) (`558eec8f`); SLOC census and after-report (`0a92c87c`, `8ad747f3`); ADR-0095 / ADR-0096 / ADR-0097 with their amendments and spec folders.

### Sub-packages
- telegram-bot 0.1.1 → **0.2.0** — rendered replies (ADR-0097): Markdown → Telegram HTML with link previews off; first tagged release of 0.2.0, waves 2–3 folded into its notes (installed by `--tg`, unpinned; publish operator-gated).
- container-base — unchanged this release (root range `^0.3.4` covers it).

## 0.15.1

Bumped from 0.15.0 — the patch writer learns the house dialect: `--zai` no longer prints `YAMLWarning: Unresolved tag` on every launch and no longer strips the browse bridge's `!!js` tag when it has to write (The Packaged Insight, amendment 2026-12-03, D11–D13; RCA `dev/kb/rca/2026-12/2026-12-03 - RCA — The Guest Writer That Forgot the House Dialect`).

### Bug fixes
- **One dialect module (D11)** — `bin/lib/cordis-dialect.mjs` mirrors DSH Include's `yamlOptions` (core schema + the `tag:yaml.org,2002:js` custom tag) and is the only `bin/` file that spells the tag; `addZaiProvider` imports `parsePatchDocument` from it. The warning is gone because the tag is *taught*, not muted. Pinned by `tests/unit/dsi-cordis-dialect.test.ts` (6) and the structural pins in `tests/unit/dsi-cli.test.ts` ("the patch dialect lives in one module (D11)", +4).
- **Edit the document, never re-print the values (D12)** — `addZaiProvider` moved from `parse` → mutate → `stringify` to `parseDocument` → in-place `add`/`setIn` on the nodes DSI owns → `doc.toString()`. Untouched lines (tags, quotes, comments, foreign tags like `!!weird`) come out byte-for-byte; the no-write path leaves the file's bytes untouched. Pinned by the D13 text-proof fixture in `tests/unit/dsi-zai-patch.test.ts` ("dialect-faithful write (D12/D13)", 13 → 14) — asserted on the written TEXT, never a `yaml.parse` read-back.

### Sub-packages
- container-base — unchanged this release; telegram-bot — unchanged this release.

## 0.15.0

Bumped from 0.14.4 — the phone door and the desk that opens itself: Telegram becomes a first-class bridge (`/skills` reaches the host), the bot ships as its own npm package with a launcher flag, the terminal desk is born and opens by itself, the glass gains a third door and learns to be watched, and a floor's ports collapse into one digit.

### Features
- **Telegram bridge (ADR-0090, aa67e5b5 → 704a46f0)** — a Node bot beside DSI bridges Telegram through the existing `/api/dsh/*` routes plus two bearer-guarded additions (`POST …/file`, `GET …/turn`); one edited message per reply, attachments landed under `.telegram-inbox/`; the template ships the `telegram:` section with empty secrets (15ca7589). Fix in-wave: `+server.ts` must export only handlers — helper exports 500'd both routes live (71e26f0a).
- **The bot slot (ADR-0091, 46f2099e → 1e3c237e)** — floor *k*'s bot answers its identity on `4k90`, is started detached by the ONE `floor` command behind the `/dsi-telegram` skill (stamp-derived slot, verified `--off`), never scanned, never remembered; 4190 is a WHATWG-blocked port for `fetch()` (amendment).
- **Declared menu + skill door (ADR-0092, f4ae7b9c → f56d0480)** — `commands.ts` is the one list (menu push at boot, unknown-command hint, README pinned by test); `/skills` lists the host catalog or forwards `/skills <name> [args]` as a prompt; operator-confirmed live.
- **The bot ships alone (ADR-0093, dcd065c7 → 09adfbb6)** — `@deepseek-insight/telegram-bot` is a second npm package: tarball = source tree (Node ≥ 22.19 strips types, no `tsx`, no `dist`), bin `dsi-telegram <status|on|off>`, `floor on` spawns plain `node src/index.ts` (legacy `--import tsx` lines still verified for `--off`); publish gates `npm pack --dry-run` + publint + bin dry run; live DoD: tarball run, slot-1 restart, `getMyCommands` 7 rows, operator `/skills`.
- **`--tg` opens the door from the launcher (ADR-0093 D7, 7b9ba191)** — `dsi dsh --sync --tg` / `web --tg` installs the bot package when missing, checks `~/.dsi/settings.yaml → telegram:` (incomplete → one warning, no bot), starts this floor's bot once the page answers; `--tg` never reaches the host. 14 tests.
- **`DSI_SLOT=k` (ADR-0094, a90da316)** — one digit fills a floor's three ports (`5k74/5k75 · 3k80 · 9515+10000·(k−1)`); explicit `DSI_PORT/DSH_PORT/GLASS_PORT` always win (shared host, VM brain are legal breaks); a bad slot exits 64 before boot. 8 tests.
- **The desk that opens itself (654a6cb2 → 8e70cbe8)** — the page hears terminal births (`/api/browser/events`) and opens the desk itself; headless split (D5) lets a session be minted with a desk intent (`new-tab`/`split-down`); born-only SSE refcount.
- **The glass's third door (ba51493a → 4ccb372a)** — a command route + owner lookup so a glass panel can be born from a prompt (`glass-url` two-call recipe, D5); e2e born-panel 3/3.
- **The glass must be watchable (ADR-0087, 222bf572)** — birth translation + visibility receipt: a born panel is visible where the owner looks, with a receipt.
- **The floor that starves its own sockets (ADR-0088, 8130965b, 330a837e)** — one wire, one glass, honest visibility; resolver negative-cache TTL so a brand-new session is no longer cached as ownerless.
- **Slot ledger (ADR-0089, bdc1ed77, ca35cc94)** — stamp-only glass seam (`DSI_UI`/`GLASS_BRAIN_URL`), driver self-summon; DSI-1 host default 3080 → 3180 across config, launcher, in-process plugin, bounce guard, Port Ledger.

### Bug fixes
- **Launcher forwarded no host slot (968a14ac)** — ADR-0089 D1 moved the UI's dial port but never told the spawned `dsh web` child where to stand ("fetch failed" with the host up, EADDRINUSE with 3080 held); the resolved slot is forwarded unless the operator passed `--port`. RCA: diagnosis regression-first.
- **Cold-wire gate never awaited (fcbf0e5b)** — `whenFloorWireOpen` existed and was imported but not awaited; a gate-less first cold load lost the reply to the wire re-open gap and rendered a live session as reaped (A/B: gated fixes both). Process RCA filed.
- **`defaultSh` dropped the env of `dsi-telegram on` (7b9ba191)** — caught by svelte-check's JSDoc pass on the new `--tg` module, fixed in the same commit.

### Sub-packages
- telegram-bot 0.1.0 — first release (ADR-0093; unpublished until now, so the version absorbs its own post-spec commits). Installed by `--tg`, unpinned; published separately.
- container-base 0.3.4 — unchanged this release (no commits under `packages/container-base/`); the root range `^0.3.4` already covers it.

### Docs & skills
- README rewritten as one document for a newcomer: TL;DR, honest Telegram setup (`--tg` is not zero-config), *Ports & the browser brain* as a four-setup guide (12f81e59, b800b963).
- `dsi-bump-up` releases the three independent packages in one ritual, with the caret-range check for container-base MINORs and the operator-gated publish order (dd910dc5).
- `dsi-telegram` skill names both spellings (`dsi-telegram …` installed, `pnpm floor` in a checkout) and is mirrored to `~/.agents/skills` (45e25d18).

**Operator-gated publishes, in order:** `packages/telegram-bot` → `packages/container-base` (unchanged — skip) → root.

## 0.14.4

Bumped from 0.14.3 — the local-model era closes and the browser lane hardens: the strata-local provider retires from the bootstrap, the `.dsi` preset becomes `dsi-preset` with a `local-chat-preset` sibling, DSH tracks 0.2.3-alpha.3, the GLM-5.4 thinking effort gets a cap, three a11y ink fixes land, and the browser-driver dispatch is written down.

### Features
- **`.dsi` preset → `dsi-preset`, plus `local-chat-preset` (589d1cd1)** — the template preset folder renames to `dsi-preset` and a `local-chat-preset` sibling joins it (cordis patch + package.json); 1369ab67 finishes the rename across comments, ADRs, specs and release notes.
- **DSH 0.2.3-alpha.3 (3d455802)** — runtime dependency update to the current DSH alpha.
- **zai-patch registers the strata-local provider (7a993365, later removed by 2d53768c)** — the keyless local bridge on :3117 (Qwen + Inkling models) shipped mid-wave, then exited when the zai-patch no longer declares or merges it; the removal KB note records the restore path.

### Bug fixes
- **GLM-5.4 thinking effort cap (e7790527)** — the provider patch now sends `reasoning_effort` and demotes the level names, so the model stops ignoring the selector's effort.
- **ModelSelector SC1 refresh dead-pick (2c2132cf)** — a `pointerdown` on the group container re-`load()`ed the directory, flipped loading, and unmounted the open menu option between pointerdown and click, silently swallowing the pick (live-reproduced: pointerdown@Inkling, pointerup@Qwen, zero select-model POSTs). The trigger owns the refresh, background refreshes keep the list mounted with an in-flight wire guard, and a failed background refresh keeps the stale directory quiet. Regression: `tests/unit/model-selector-refresh-scope.test.ts` pins both meanings of selection.
- **SC2 per-session model label (918b2076 / 9dbb405e, merged f869ae76)** — the composer label read the floor-wide catalog instead of its own session's selection; it now composes the floor-wide probe with per-session projections. ADR-0086 Amendments 1-2 (floor-wide probe + operator override), RCA companion.
- **SC1 label refresh on focus / pointerdown (900ad8a1)** — the label follows a selection made outside the panel (window focus / panel pointerdown). ADR-0086 Amendment 3 (7a993365): the D1 refresh trigger moved to the trigger button, refresh goes stale-while-revalidate — the "dead pick" live capture.
- **a11y ink trilogy (2797fe7c / cf64bb48 / e00b788b, operator audit)** — rename-save fill goes emerald-deep → accent-blue; a theme-paired `--color-accent-blue-ink` token stops icon ink being white-on-light-blue in light theme; the EditingTitle save icon inherits the paired ink instead of the global svg purple default. `CanvasCopyButton.svelte` in `packages/container-base` carries the same fix (drives the 0.3.4 sub-package bump below).

### Browser lane
- **Browser-driver dispatch written down (006e27c7)** — `dev/features/browser-driver-dispatch.md` + `browse-url` skill; glass skill updates. The browse-url mint steps reconcile Local State before probing (3808ea34, RCA for the wharsojo/Profile-3 false extension-missing claim — registry trust demoted to a guess, failed `ls` scoped to the folder probed). README browser guidance (75346529).

### Tests / coverage
- **Coverage-suite de-staling (31e9b9f9)** — two assertions pinned stale glyphs/probes (lucide copy glyphs; reload-before-copy-slot element probe).
- **Type-only modules off the per-file gate (405cdbb5)** — four more 0%/0% declaration-only files excluded (`files-edited-diff-types.ts`, `sidebar-open-panel-rows-types.ts`, `workspace-explorer-tree-types.ts`, `prettier-standalone.d.ts`), audit-verified as pure declarations with no executable statements.

### Docs
- ADR-0086 Amendment 3 (7a993365), SSH passwordless to whez EN+ID and the Qwen-vs-Inkling Mac-mini benchmark (7a993365), OpenViking enable/disable KB (3783319a), ModelSelector live-read KB of the OUR FREE MODEL 37-row inventory with per-model specs and HF links (6955016f, this session's live DOM read).

### Sub-package: @deepseek-insight/container-base 0.3.4
- PATCH (a11y fix in `CanvasCopyButton.svelte`, cf64bb48): manifest, `CONTAINER_BASE_VERSION`, RELEASE.md, and the three version pins (`packages/container-base/tests/publish/manifest.test.ts`, `tests/unit/container-base/package-entry.test.ts`, root dep `^0.3.4`) bumped in step. Gates: package tests 402/402 green, `build:package` + `lint:package` clean. The bare-specifier resolution gate stays red until the OPERATOR publishes 0.3.4 to npm (2FA boundary — `node_modules` still links the registry 0.3.3; the runbook's post-publish registry smoke closes it). Tag `container-base-v0.3.4` on this release commit.

## 0.14.3

Bumped from 0.14.2 — five ADRs ship: the floor speaks on every exit and refuses a busy port (The Loud Floor), a born job paints its row on the Terminal Desk (The Job Bridge), every pane gets its own terminal font, the sidebar focused column gets a budget, and Alt+S N births a standalone session left of the focus (The Standalone Newborn).

### Features
- **The Loud Floor (ADR-0082, 0216eb56 / f3adc279 / ff373f0d, merged 46819277)** — one floor per checkout, every exit speaks: the launcher writes `.dsi-floor.lock` at the checkout root for as long as the floor runs (the checkout lock gate), teardown speaks loudly before it kills sibling processes, and a scoped orphan sweep kills by pid while sparing live parents. Renumbered from ADR-0076 once that number went to The Prepare Hook on main (c7dce167). Regression: `tests/unit/floor-lock.test.ts`, `tests/unit/launcher-teardown.test.ts`, `tests/unit/orphan-sweep.test.ts`, `tests/unit/dsi-dev-mode.test.ts`.
- **The Job Bridge (ADR-0081, 1662f2b8 / f4f84c19 / 2ea0ec14 / 57189b2e, merged b9313311)** — a born job paints its row on the Terminal Desk: a `jobs.autoAttach` consent setting (server config + browser app-config), a roster push SSE route (`src/routes/api/dsh/jobs/stream/+server.ts`), an adoption predicate with a roster push client (`src/lib/services/jobs/job-adoption.ts`, `roster-push-client.svelte.ts`), the job row species on the desk, and the `Tn-J` tab species retires — rows ride the desk mirror and the roster click re-points. Final gates (9e00333c, 88c6ed09): the follow stream ends at the job status, the fallback reads the spine session rows, and a dismissal is released only by a job SHOWN SETTLED — never by absence. Live gate on lane 5202: 9 checks passed, 2 inconclusive, pinned by unit + e2e. Regression: `tests/unit/insight-config.test.ts`, `tests/unit/config-route.test.ts`, `tests/unit/jobs-roster-stream-route.test.ts`, `tests/unit/job-adoption.test.ts`, `tests/unit/jobs-roster-push-client.test.ts`, `tests/unit/terminal-desk-job-rows.test.ts`, `tests/unit/terminal-desk-job-row-render.test.ts`, `tests/unit/terminal-desk-job-adopt.test.ts`, `tests/unit/terminal-desk-rebuild-jobs.test.ts`, `tests/e2e/terminal-desk.spec.ts`, `tests/e2e/job-row-live-gate.mjs`.
- **Per-pane terminal font (ADR-0083, de39f124 / c0bfb9da / ce9e8750)** — every terminal row carries its own `fontPx` on the desk mirror, the desk relays `row.fontPx`, and the route global binding retires into a one-shot `legacyTerminalFont` seed (legacy one-shot boot, legacy carry-through in the floor save). E2E gates: independence, reload restore, legacy one-shot boot. Regression: `tests/unit/components/terminal/terminal-desk-per-row-font.test.ts`, `tests/unit/panel-prefs.test.ts`, `tests/unit/terminal-font-slider.test.ts`, `tests/e2e/terminal-font-slider.spec.ts`.
- **The column budget (ADR-0084, 0d5a4fc8 / 7bea464d)** — `--sidebar-focused-cap` 50%/30%, read by the pane: an open shelf drops the Focused cap to 30 percent, Sessions keeps a quarter. Regression: `tests/unit/sidebar-focused-cap.test.ts`, `tests/e2e/panel-floor.spec.ts` (e2e test 25).
- **The Standalone Newborn (ADR-0085, 02d2eefd / 16099c27)** — Alt+S N births a standalone session left of the focus, with no family: the `n` lane drops `afterSessionId` so the Focused Slot lands the newborn left of the focus, and takes the agent from the SESSION record (`agentFor`) instead of sending `agentPreset` null — the host answered 400 bad-preset and the birth died silently whenever the focused panel carried a null preset (every ghost-adopted sub-agent, control-bar, a2a and scheduler panel). Regression: `tests/unit/chord-verbs.test.ts` (SC#1 through the real registry), the mounted-route pin that replays the operator scenario (`tests/unit/page-coverage-wp2.test.ts`, `tests/unit/root-page-branches-coverage.test.ts`), `tests/e2e/panel-floor.spec.ts` (e2e spec 32 asserts order).

### Bug fixes
- **A floor start refuses a busy port instead of taking it over (7bcf1887, ADR-0082 amendment)** — the merged `killOrphans` ended with a port takeover on 3080/5174/5175: the sweep spared a live foreign floor, then the takeover SIGTERMed whatever listened, so a manual `dsi dsh --sync` from any checkout whose preflight found a busy port took down the live production floor, where the ADR promises exit 64 naming the pid. Startup now sweeps without takeover and refuses with exit 64 naming the holder pid; the explicit kill verb (`--sync-kills`) keeps clearing leftover floors. Regression: launcher-contract pins in `tests/unit/orphan-sweep.test.ts`.
- **The lock carries its boot time on macOS (9cb14507, ADR-0082 D2)** — `hostBootTime()` demanded `sec=` with no spaces, but macOS prints `{ sec = 1795529396, usec = 558632 }`, so every lock was written with `boottime: null` and the reboot / pid-reuse arm of the stale-break never fired. New pure `parseBootTime()`; JSDoc types on the three floor modules bring `pnpm check` back to the pre-merge baseline (112 errors / 3 files). Regression: +3 tests in `tests/unit/floor-lock.test.ts` (both sysctl shapes, the real probe, a stale read under a different boot time).
- **The spill-write leak (65263b63)** — `trimTail` fired a void `spillAppend()`; a pending append could re-open the spill handle after `dispose()` nulled it, and GC later closed the orphan (an unhandled `ERR_INVALID_STATE` in the coverage run). Terminal-session spill writes now run on a serialized chain, `dispose()` awaits it, and a write after dispose is a no-op (`src/lib/server/terminal/session.ts`).

### Tests / coverage
- **Branch-mop of the four lowest files (26bffca9, tests only)** — `packages/container-base/tests/components/playground-page-coverage.test.ts`, `tests/unit/components/common/viewers/markdown-content-branch-arms.test.ts`, `tests/unit/deliverables-popup-open-default-arm.test.ts`, `tests/unit/components/message/relative-time.test.ts`.
- **Roster push route clears the 80% branch floor (df63e121)** — gate debt paid inside the Job Bridge (`tests/unit/jobs-roster-stream-route.test.ts`).

### Chores
- **glm-5.4 image input (5b7cc6a5)** — the ZAI provider patch template declares `input: ['text', 'image']` for glm-5.4 (`bin/lib/zai-patch.mjs`); the same commit adds the panel-listbox migration note (`dev/troubleshot/migrate-panel-listbox.md`), a `rt-compile.cjs` compile scratch at the repo root, and a wait for the tray filter in the survival-matrix e2e.
- **Prompt store template refreshed (6d64dce4, plus the working-tree refresh committed with this release)** — `template/dsi-preset/prompts.sqlite`. The part committed here changes three rows only, use counts and last-used stamps: `commit-all & push` 247 → 249, `code coverage` 157 → 158, `DSI` 421 → 422; 56 prompts, no prompt text touched.
- **The floor lock is ignored (e4cbd0a5)** — `.dsi-floor.lock` listed in `git status` on every live checkout; one `.gitignore` line, no behavior change.

### Docs
- ADR-0081 The Job Bridge: ADR + spec (245ee3d7, 74b1133a); closeout — Accepted with 7 dated amendments, live-gate script + evidence (7b3d29ea).
- ADR-0082 The Loud Floor: spec folder + completion notes (97b36d03), Accepted with execution evidence + first amendment (19350ed2), post-merge verification and three findings (30fde32b), the two open findings closed (049816f8).
- ADR-0083 per-pane font: Accepted — fix sha ce9e8750, amendments 1-3, RCA sha note, executor completion notes (d2707c71).
- ADR-0084 column-split: Proposed + spec pack (56cb8d64); Accepted — fix sha 0d5a4fc8, Am.1 evidence (feff1644).
- ADR-0085 The Standalone Newborn: Proposed + spec pack (429b2c61), measured lane baseline (fe2fd970), Accepted on the lane 5201 live gate (b5db379e), WITHDRAWn when that gate proved it had never covered a focused sub-agent (b3714a8a), RCA The Rule That Was Never Pressed and re-Accepted on the operator-floor run (97b00e15), closeout (208f4831).

## 0.14.2

Bumped from 0.14.1 - the terminal desk learns to be driven: the baton facet ships, readiness rides the wire, and wire-born sessions open as visible desk tabs (The Headless Split).

### Features
- **The Baton Facet (ADR-0079, 3483ac01)** - every terminal session carries a baton (operator / automation / unassigned) read token-free from the list; writes are refused with 403 FOREIGN_SESSION when another driver holds it; the desk shows an "agent holds this terminal" badge and the drive skill takes/releases labelled. Amendment accepted on live proof (0c3cc97c). Regression: terminal facet registry tests + desk badge tests.
- **Readiness on the wire + focus follows the baton (ADR-0080, d47dde70)** - the list carries readiness {settled, settledSince, reason} so an agent never types into a busy shell; taking the baton focuses the tab. Live-verified on lane 5202 (0b816bca). Regression: readiness wire + focus tests.
- **The Headless Split (waves 1-4, 51bbec57..c638fc1e)** - sessions born over the wire with desk intent ("new-tab", "split-down") now render on the desk the moment they are born: session-born event on the multiplexed hub (6c7ccc14), desk adopts wire-born rows display-first with born listeners on the row hub (e61a7c36), and the drive skill opens with desk:'new-tab' (4c520b2a, 39dba3d8). Live-verified on lane 5201. Regression: session-born fan-out, adoption and route-seam onSessionBorn spy tests.
- **One-call drive script (c8187e9c)** - drive.mjs take/peek/type/release with the readiness gate and port discovery ladder, replacing hand-rolled curl loops.

## 0.14.1

Bumped from 0.14.0 - the sub-agent parent badge ships with its amendment, the scheduled pill goes icon-only, the provider speaks glm-5.4, and a DSH jump audit pays the release-KB debt and republishes container-base 0.3.3 with its version constant actually bumped.

### Features
- **Readable Command (9aff41d4, ADR-0077)** - CodeCard speaks bash on the display copy while the wire stays verbatim; the structured dispatch view for edit/write sub-calls lands as Amendment 3 (15c50636). Regression: code-card-capture tests + dispatch view tests.
- **Sub-Agent Parent Badge (46d28d2d, ADR-0078)** - spawner rows show a Bot+count pill; children stay quiet under the Bot/BotOff filter. Amendment 1 threads the count over the FULL ready list and proves the 5 pre-existing sidebar.spec failures on a clean-stash baseline (f7946426, 3a04645e). Regression: workspace-row-item-sub-badge + sidebar-open-panel-rows-sub-badge unit pins, e2e subagent-parent-badge.spec.
- **glm-5.4 in the ZAI provider (481d5caf, c9432fcf)** - the --zai bootstrap template and the default model move to glm-5.4; the unit test now derives the default from the constant so it cannot stale again.

### Bug fixes
- **Scheduled pill goes icon-only (96069c61)** - the SCH text left the sidebar row (space back to the label), meaning carried by aria-label/title; the pill background leaves surface-elevated white for a theme-aware cyan tint (contrast light 4.2:1, dark 8.3:1). Four text assertions moved to aria-label.
- **container-base 0.3.3 republished with its version constant actually bumped (f4486037)** - the 0.3.2 tarball shipped CONTAINER_BASE_VERSION = 0.3.0; DSI moves to ^0.3.3, the constant reads 0.3.3, and the version-pin test does its job again. Full suite 8,938 green.
- **DSH 0.2.3-alpha.2 jump audit (b1c68daa, release KB)** - wire, rejection codes and ledger verified unchanged at the tags; the audit caught and paid the uncommitted dsh.webVersion bump and the two stale pins.

## 0.14.0

Bumped from 0.13.2 — the capture stage opens and the gates tighten: CodeCard's capture button learns a prepare hook (ADR-0076), the anchor popups finish their press-time gesture contract, and the floor's coverage gate goes fully green (every file ≥80%) with the type-check wave paid off.

### Features
- **CodeCard capture prepare hook (9253fc56, ADR-0076)** — CanvasCopyButton gains an optional `prepare?: () => void | Promise<void> | (() => void)`: awaited after the guard, a returned restore callback runs in `finally` (its own throw swallowed with a loud warn), no-prop path stays free of even one microtask hop. CodeCard's capture uses it to open every fold so the PNG carries all lines, the footer and the raw panes. Package-side matrix: 6 new cases in `packages/container-base/tests/components/canvas-copy-button.test.ts` (+130 lines).
- **Docs for humans** — `packages/container-base/README.md` gains a plain-words paragraph (what the package is, the never-ships-words / never-ships-colors laws, per-app per-desk memory with pre-paint application); shipped as the container-base 0.3.2 docs-only republish (b6da5d89).

### Bug fixes
- **Anchor popups finish the press-time gesture contract (be2f9c17, 2026-11-21)** — popups toggle on pointerdown (press owns the gesture; poll invalidations can no longer split mousedown/mouseup across re-rendered nodes) and close on a TRUSTED outside pointerdown; click stays keyboard-only (detail 0). Four stale "outside click closes" tests updated to the trusted-pointerdown dispatch — 25/25 across the plan/deliverables/plan-popup suites.
- **CodeCard eslint-disable scope (d5cbfbc2)** — the multi-line `eslint-disable-next-line svelte/no-at-html-tags` comment only suppressed its own second line, so the svelte-quality gate failed every push that touched the file; single-line comment restores the suppression (the identical pattern in FileContentViewer was already single-line).
- **Stick-to-bottom wheel release (ec551088, 2026-11-21)** — upward wheel intent releases the pin so scrolling up is no longer fighting the auto-scroll race.

### Tests / coverage
- **Coverage gate fully green (311cd980, five sub-agent wave)** — the four sub-80% anchor components (DeliverablesButton, InjectedShelfButton, PlanButton, UserMessagesButton) now carry dedicated branch suites: `tests/unit/deliverables-button-branches.test.ts` (5), `tests/unit/components/conversation/injected-shelf-button-branches.test.ts` (8), `tests/unit/plan-button-branches.test.ts` (5), `tests/unit/components/anchor/user-messages-button-{branches,detail-guards}.test.ts` (5+7). All files ≥80%; totals: branch 92.49%, line 98.43%.

### Chores
- **Type-check wave (e7c5e0f1)** — 22 pnpm-check errors fixed across app and container-base (CodeCard sync prepare, window casts, snippet generics, deskEntries journey generic, container-base tsconfig extends the generated config + vite/client + DOM libs; root `svelte.config.js` pins `runes: true` — svelte2tsx auto-detection was nondeterministic).
- **Generated package output untracked (72a4d7b0)** — `packages/container-base/.svelte-kit/` gitignored, 82 build artifacts removed from git (the RCA 2026-11-20 gitignore-as-toolchain-contract close-out); README/RELEASE/version shipped as container-base 0.3.1 → 0.3.2 (0497afe6, c71a192f, b6da5d89).
- **Fresh-publish pin (11b475e7)** — `minimumReleaseAgeExclude` tracks container-base@0.3.2; prompts.sqlite template refreshed (69557986).
- **KB: the coverage gate that phantom-failed (71a61cde)** — v8 coverage-merge flake diagnosed (multi-project instrument-and-merge is order-dependent under forks); rule pinned: a threshold ERROR is only real if it reproduces on an immediate re-run.

## 0.13.2

Patch fix: the registry install that never worked — every published release since the container-base split carried `"@deepseek-insight/container-base": "workspace:*"`, a monorepo-only pointer that can never resolve from the npm registry. npm fails silently (spinner swallows the message, debug log ends mid-idealTree), pnpm says it out loud: "Cannot resolve package from workspace because workspace packages were not loaded into the resolver". Battle-tested live on the steady_johnson debian container 2026-11-19: `npx @deepseek-insight/dsi` → instant silent exit 1 on both 0.12.1 and 0.13.1; the dsh --sync --zai flow only completes with a pnpm override pinning ^0.3.0.

### Bug fixes
- **The publish that shipped an unresolvable dependency** — `@deepseek-insight/container-base` pinned to its real registry version ^0.3.0 (matching `npm view @deepseek-insight/container-base` 0.3.0) instead of `workspace:*`; npm-publishing had leaked the monorepo pointer into every tarball. Going forward `pnpm publish` (which rewrites the `workspace:` protocol at pack time) is the sanctioned publish path.
- **dsh webVersion tracking** — `dsh.webVersion` 0.2.2-rc.3 → rc.5.

## 0.13.1

Bumped from 0.13.0 — the sidebar header corner becomes a package organ twice over: R10 brings the ControlBar tray home and R11 promotes the SidebarHeaderActions cluster (every sidebar speaks copy from one mount), the playground gains copy-image and grows into the greenfield template, and the dev error page heals itself.

### Features
- **ControlBar tray base migration (ADR-0073, R10, 940e8bae)** — the floor's hover-tray machine (gear trigger, 250ms hide grace, focus guards, Escape, portal, viewport clamp) ships as `ControlBar`/`ControlBarTray` package organs with a fixed anatomy (capture row → width slider → zoom slider → extras); DSI becomes a thin consumer and `TrayButtons` retires grep-zero (2c139b8e, 2d5e7d3c). 15 new suites.
- **SidebarHeaderActions corner organ (ADR-0074, R11, 4da8d7ac)** — one base mount gives any sidebar app copy camera → collapse chevron → extras, labels via props, whole-surface capture target consumer-owned; DSI's hand-rolled corner retires into a thin consumer (c4213daf) and the playground mounts it — copy-image for the first time (234ad8b1). Corner skin lives in base scoped CSS via the new `--color-surface-hover` token; organ order and DSI anchors pinned by 8 cluster tests + `tests/unit/app-sidebar-header-action.test.ts`.
- **Playground copy gesture gate (234ad8b1)** — `tests/e2e/playground-corner.spec.ts`: an actual click on the playground camera writes `image/png` to the clipboard (the capture-clipboard pattern, D5 proof of ADR-0074).
- **Greenfield template polish (03d5c270)** — the playground ships its own global reset (DSI leans on Tailwind preflight; a fresh consumer had none, so base organs showed UA button chrome), resolves the package from `/src` for live HMR (vite alias — source edits to base components no longer need `build:package`), and gained DSI-parity EmptyFloor messaging (`pg-floor-empty`).
- **Self-healing dev error page (ADR-0075, d5f893ee)** — in dev, a 500 error page reloads itself once after 1.5s: agent file edits invalidate the SSR graph for ~5s and every request in the window 500s (reproduced live: 26 consecutive 500s). Gate: `src/lib/utils/error-self-heal.ts`, pinned by `tests/unit/error-page-self-heal.test.ts` (4 tests); prod byte-identical.

### Bug fixes
- **The capture button that loaded nothing (RCA 2026-11-19, b3dab037)** — CanvasCopyButton's variable-specifier `html-to-image` import could never resolve in the browser; every capture click silently no-op'd since R6. Literal import + visible degraded state + loud failure log; the owed gesture gate `tests/e2e/capture-clipboard.spec.ts` proves a real click ends in `image/png` on the clipboard.
- **Playground floor kept resting panes (e7c5873c, 49f79542, R10 operator fixes)** — the floor slot rendered `demoPanes` instead of the upstairs set, so resting panes never left the floor; gear joins the header action cluster and the bottom sliders retire (the tray owns width/zoom).
- **Selection refresh-reverts (b7ec17fd, R10)** — `deskEntries` is the write-side counterpart of `revivePanels`; focus changes persist; `ssr=false` kills the first-paint default flash.
- **Corner skin UA chrome (4dde30e8, R11 visual pass)** — the base corner skin now kills UA button borders/padding itself (a fresh consumer has no global reset); playground HMR alias landed in the same fix window.
## 0.13.0

Bumped from 0.12.1 — the listbox grammar becomes package organs twice over: R8 promotes the PanelListbox family and migrates the sidebar, R9 adds the filter organ and migrates the scheduler shelf, and the playground's two-tray sidebar proves both.

### Features
- **PanelListbox family (ADR-0070, R8)** — four presentational organs (`PanelListbox`, `PanelListboxHeader`, `PanelListboxList`, `PanelListboxListItem`) land in container-base with one `linked` selection contract riding the `selectedPanelId` knob; DSI's open-panels group and recency spine re-point onto them same-release, retired box/header grammar deleted in the same commits (37f01ec8, 1343457f); lineage stays DSI. Specs: `dev/specs/2026-11/2026-11-18 - Container Base R8 PanelListbox Family/`.
- **Playground two-tray sidebar (R8 W2, b200fb0d)** — lower unlinked tray + upper linked tray; the promote verb opens the pane in PanelsZoom and lights the upper-tray row; close drops the item back; the tray journey persists through the `pg-panels` revive path and the survival matrix gained its journey row (tests/e2e/survival-matrix.spec.ts).
- **PanelListboxFilter organ (ADR-0071, R9)** — the search input ships once: value + oninput + placeholder/testid props, match logic stays consumer-side; the shelf's and spine's hand-drawn filter inputs retire same-commit (651b0fa9).
- **Item href mode (R9)** — `PanelListboxListItem` renders anchor / button / inert (ADR-0071 D2); anchor clicks still report `onselect` with the MouseEvent forwarded so consumers can `preventDefault` — the scheduler shelf's click-through gate keeps working.
- **Scheduler shelf migration (R9 W2)** — the last hand-rolled listbox joins the family: triplet-bloom gradient as `--panel-listbox-*` consumer vars, zero-task shelf keeps its header via the emptysnippet (em-dash), 10-row cap stays consumer-side. Specs: `dev/specs/2026-11/2026-11-18 - Container Base R9 PanelListboxFilter Scheduler Migration/`.
- **Playground tray filters (R9 W3, 42972579)** — two independent persisted filters (`pg-tray-filters` blob, junk-revive fallback), case-insensitive (084e754d), each narrowing only its own tray; tray-filter e2e added to the survival matrix (d3e3d2df).
- **Header search slot (operator UX amendment, 44ac105c)** — the filter sits inside the header's title container, trailing stays icons/pills; the five `--panel-listbox-filter-*` tokens are voiced in DSI `app.css` (light + dark).

### Bug fixes
- **Tray-filter e2e hydration gate** — fills gate on hydrated row content after fresh dev-server dep re-optimization full-reloads mid-test (fe5e216d, d3e3d2df); the journey-row promote click retries across hydration (fe5e216d).
- **Parity pins migrated to the organ contract** — chevron glyph and `Focused -` title pins read the organs' testid + text + glyph swap (a43bab9d), and R8's W5 parity fixes kept the floor trio at baseline.

## 0.12.1

Bumped from 0.12.0 — the sidebar collapse button becomes a package organ (ADR-0069), the playground chrome reaches DSI parity, and the workspace-file reload valve learns to respect edit mode.

### Features
- **Sidebar Collapse Button promotion (ADR-0069, R7)** — one collapse/restore button organ for every sidebar: `SidebarCollapseButton` lands in container-base (R7 W1, commit `05ab491c`), four call sites re-point onto the package component with the ADR renumbered 0067 → 0069 (0067/0068 were taken by parallel sessions; `58ebc025`); R7 completion notes + tracker recorded with gates green (f97197de); spec + ADR docs (53630109, c1f3e033).
- **Playground header chrome parity (R6 polish)** — the playground dresses the header organs consumer-side so its chips match DSI exactly (22px box, 14px camera icon; commits 91291bec, 96db1aa2), and R6 closes out with the static compare page cleanup noted (8558cbca, b809d903).

### Bug fixes
- **Reload valve clobbers edit mode** — clicking FileEdit (verb flips to Cancel) left the reload chip clickable with a clean buffer; a refetch would replace the mounted raw editor under the cursor. Fix: the valve now gates on `dirty || editing` (chip greys + handler refuses the turn). Proof: two new tests in `tests/unit/components/workspace-file/reload-dirty-gate.test.ts` (chip-disabled observable + guard belt); full workspace-file suites 96/96 green. Commit `0564b285`.
- **Playground phantom scrollbar** — body margin 0 kills the phantom 16px vertical page scrollbar (bd36d36c).
- **Restore button CSS trap** — the restore-btn dressing moves to :global so it reaches the organ root, same lesson as the R6 icon-btn (29d51398).

### Docs
- ReloadButton Dirty Gate follow-through: locale `workspaceFileReloadDirty` keys (en/es/id/zh), Single Edit ADR D7 note, e2e dirty-gate spec, the 2026-11-17 Dirty Gate spec folder + completion notes, migrate-panel-listbox troubleshot note (ef44bca3).

## 0.12.0

Bumped from 0.11.10 — the capture buttons move into container-base (ADR-0066), and the desk remembers before paint: saved panel widths render on the FIRST post-reload frame, no default→saved flash (ADR-0067).

### Features
- **Panels boot restore (ADR-0067, KISS form)** — a generated inline boot block publishes the raw panel-prefs blob on `window.__BOOT_PREFS` before first paint; the app's prefs module stays the single parser and consumes it as its first read — reload shows the SAVED widths on the first frame, no loading gate. One source for every consumer: `panelsBootScript(baseKey)` in `packages/container-base/src/storage/boot-script.ts`; DSI's `scripts/sync-theme-applier.mjs` and the playground's `scripts/sync-boot-blocks.mjs` emit it (generated markers, byte-stable). Read path: `src/lib/utils/panel-prefs.ts` `loadPanelPrefs` (consume-once, junk/SSR falls back to localStorage unchanged). Proof: `tests/e2e/panels-boot-restore.spec.ts` (first post-reload frame = saved width, zero default-width frames; profile desk from the suffixed key), `tests/unit/panels-boot-emitter.test.ts` (idempotence, suffix key, no-parse-in-block), `tests/unit/panel-prefs-boot-global.test.ts` (read-order branches). Commit `a97833dd`.
- **Capture Button promotion (ADR-0066)** — CanvasCopyButton + PanelClose promoted into `@deepseek-insight/container-base` and the playground demo floor re-homed onto the package components with a PanelHeaderSkeleton header (nine-site cutover); DSI consumes only the package entry. Commits `0b4018cf`…`2e6d8606`, spec `dev/specs/` R6 folder, ADR-0066.
- **Playground panels + sidebar chrome** — WidthBadge rides the demo gutter drag, sidebar badge via SidebarContainer's badge snippet, reactive paneBodies + html-to-image dependency (ADR-0062 D10 / R6 W4). Commits `541fe914`, `c796f726`, `5e223e17`.
- **Profile resolution in the base (ADR-0065 R4 amendment)** — an omitted profile auto-resolves from `?profile=` inside container-base; playground blobs are panel entries with suffixed keys initialized on mount. Commit `dc7855bb`.

### Bug fixes
- **Playground ignored the profile URL** — the suffix contract now holds in both apps (`pg-panels_wh` aligned); RCA recorded with the full failure chain. Commits `21057f14`…`3c67a51c`.
- **Coverage gate back above 80%** — ~100 branch-arm tests across 9 under-threshold files (CanvasCopyButton, PanelClose, gutter-resize, panel-kinds, floor-math, panel-debug-global, …), 2 load flakes fixed. Commit `dddf74fc`.
- **Src-level suites realigned to the package component** — selector/lazy-import/fake-timer hygiene after the R6 cutover. Commit `65844bdf`.

### Docs & process
- ADR-0066, ADR-0067, ADR-0062 D10 amendment, ADR-0064 D4 amendment, ADR-0065 amendment; companion RCA for the width flash; AGENTS.md gains the **Live-Verify Gate** (the No-FAFO rule) earned by the 13M token-spend autopsy (`dev/token-spent/`).

## 0.11.10

Bumped from 0.11.9 — the workspace explorer keeps its rows under a refresh (the two-click tree is dead), and the Explorer Freshness and Image Links wave ships: a file pulse that keeps the tree fresh, and chat markdown that shows workspace images inline.

### Features
- **Inline workspace images in chat** — markdown image references that resolve inside the session workspace render inline (W1): the markdown pipeline decorates `img src` through a workspace route; pinned by the W1 markdown tests. Commit `c708db7f`.
- **File-events SSE route** — `GET /api/workspace/file-events` streams shallow workspace-root change generations for the explorer's freshness ring (W2). Commit `c083e64f`.
- **File Pulse + focus freshness** — the explorer opens ONE file-events stream at mount (baseline-first ring handling, sticky refusal, onDestroy close) and refetches the root on focus/pointerdown past a 2s floor (W3, The Silent Root ADR). Commit `2fba0d10`.
- **Wave-5 chat images** — the session workspace root threads into chat markdown so relative image paths resolve. Commit `30527747`.

### Changes
- **Coverage-gate hardening** — ~100 branch-arm tests added, 2 load flakes fixed. Commit `ecdb081c`.

### Bug fixes
- **The two-click file tree (The Reconciling Root)** — the freshness floor deleted the root listing at pointerdown and the loading render erased the pressed row, so the first click died and a second was needed. Fixed by keep-while-fetching + diff-on-arrival (equal listings write nothing, failed refreshes keep old rows, freshness triggers preserve instead of erase) plus the D6 press gate (removal diffs under an active press park until pointerup). One source file: `WorkspaceExplorerPanel.svelte`; pinned by the new stale-click real-mouse e2e in `tests/e2e/workspace-explorer.spec.ts`, the park/flush and DOM-identity unit tests in `workspace-explorer-panel.test.ts`, and the file-pulse suite (which caught the swallowed mid-flight ring — racers now queue a refetch). ADR `4d869710` + `84b497b2`, RCA `d4f00def`, fix `352b6c94`.

### Docs
- **@opencode/browse onboard + setup skill** — the browse bridge (cordis wire patch, extension pairing, live two-brain verification) documented in `dev/onboard/`, with the `dsi-browse-setup` skill carrying the playwright-mcp conflict gate. Commits `5c64a77b`, `2dc9197e`, `bbf3fb10`.
- **RCA + ADR set for the reconciling root** — failure-chain RCA (the click that died mid-press) and the D1–D6 decision record. Commits `d4f00def`, `4d869710`, `84b497b2`.

## 0.11.9

Bumped from 0.11.8 — the glass browser learns the wire clipboard and wire selection (ADR-0061), and the scheduler shelf header slims down.

### Features
- **The wire clipboard** — paste crosses the wire, never the OS (ADR-0061): clipboard writes/reads ride the DSH wire into the glass browser panel. New `src/lib/utils/browser-paste.ts` and `paste-chunks.ts`, panel wiring in `BrowserPanel.svelte` + `browser/registry.ts`, pinned by `tests/unit/browser-panel-paste.test.ts`, `paste-chunks.test.ts`, `browser-header-paste.test.ts` and the e2e `tests/e2e/browser-panel-paste.spec.ts`. Commit `85db02e5`.
- **Selection on the wire** — drag, double-click, Cmd+A and Cmd+C work inside the glass panel via the same wire surface (ADR-0061 D6–D8). Commit `008fdbe7`.

### Changes
- **Scheduler shelf header** — the fold toggle drops the Clock icon (chevron only), and the pending/delivered pills merge into one `(pending/delivered)` pill under testid `scheduler-counts`; header row gap tightened. Tests updated in `scheduler-shelf-header.test.ts`, `scheduler-shelf.test.ts`, `scheduler-shelf.spec.ts`. Commit `404af9d8`.

### Docs
- **README** — sidebar layman blurb, surfaces section rename, Plugin/Config singular grammar, "DSI makes" grammar note, image sweep. Commits `65397455`, `6dcab3b0`, `a7217a02`, `3794fdbb`, `0a532e4a`.
## 0.11.8

Bumped from 0.11.7 — the CLI gains DSH_VERSION so a stalled npm publish can be downgraded past, plus the DSH_WEB_VERSION clobber fix it uncovered.

### Features
- **DSH_VERSION npm downgrade** — `DSH_VERSION=0.2.2-rc.1 pnpm dsi dsh --sync --dev --playwright-mcp` runs a specific npm `@deepseek-ai/dsh` version instead of the package.json pin, dodging publish lag without needing a source checkout. Maps onto the ambient `DSH_WEB_VERSION` the sync script and plugin launcher already honor; precedence `DSH_WEB_CMD` > `DSH_PATH` > `DSH_VERSION` (DSH_PATH prints an ignored-notice when both are set); no `npm view` preflight — a typo fails with npx's own notarget error. Commit `4ea93d5d`.

### Bug fixes
- **DSH_WEB_VERSION clobber in runSyncedPair** — the spawn env re-pinned `DSH_WEB_VERSION` from package.json unconditionally, so any ambient override (old or new) never reached the sync script; now `process.env.DSH_WEB_VERSION ?? dshWebVersion()`. Plain `DSH_WEB_VERSION=x` users benefit too. Found while wiring DSH_VERSION; pinned by the precedence/resolution smokes. Commit `4ea93d5d`.

### Docs
- **README** — two-line operator sweep. Commit `5a55ced4`.

## 0.11.7

Bumped from 0.11.6 — the scheduler shelf gets its filter row, delivery receipts, and a recurrence column; the CLI learns DSH_PATH to dodge npm publish lag; and two sidebar refactors move the rows components home to their sidebar domains.

### Features
- **DSH_PATH source-checkout launcher** — `DSH_PATH=~/agentic-ai/deepseek-harness pnpm dsi dsh --sync --dev --playwright-mcp` runs the host from a DSH source tree instead of the npm pin, so publish lag (`notarget No matching version found for @deepseek-ai/dsh@0.2.2-rc.2`) stops blocking the floor. Synthesizes the `DSH_WEB_CMD` launcher the sync script already honors (`pnpm --dir <path> dsh`); fails loud (exit 66) on a missing checkout or `node_modules`; explicit `DSH_WEB_CMD` wins. Commit `e0bfbc9c`.
- **Scheduler Filter Cluster** — the shelf learns the filter row (ADR D1–D7). Commit `461e40d0`.
- **Scheduler delivery states read at a glance** — Clock/CheckCheck toggle icons; row receipt becomes CheckCheck + relativeTime with the exact date in the title; the kind chip dropped (every row reads rrule). Commit `b90c133e`.
- **Recurrence column returns as [icon]{label}** — fixed-width left-aligned kind cell (CalendarRange/Timer/Repeat/… by wire kind) and fixed-width right-aligned meta so both trailing columns lock to the edge. Commit `6a1ba880`.
- **Scheduler Shelf + Scheduled Mark ledger join, Born-Late Panel** — ADR-0056..0059 waves (GFM alert blocks, dead-card Try again, ledger-birth self-heal). Commits `fed92815`, `14d76de5`, `1fad8c35`.

### Refactors
- **Sidebar consolidation, two moves** — `RowSessionItem` + row-private `RowJobBadge` moved to `sidebar/session-list`; `SidebarOpenPanelRows` + its row-private entourage (`RowButton*`, `sidebar-open-panel-rows-types`) moved to `sidebar/session-open`; `WorkspaceRowItem` stays shared in `sessions/`. The `sessions/` domain empties of sidebar-owned rows. Commits `5602ee31`, `288b2e5f`, `a61b52c4`, `56af32a6`.
- **SidebarSessionSchedulerList extracted** — the scheduler rows block (markup, rowBody snippet, delivery helpers, row styles) moves to a pure-projection child; rows cap past 10 with scroll; `filterShelfTasks` genericized fixing type erasure. Commit `d61ee1b5`.

### Bug fixes
- **The Healed Gates** — the scheduler cluster pays its copy and its crossings (ADR-0060). Commit `58565249`.

### Tests & docs
- **Coverage gate raised** — rpc-relay branch slices A/B + dsh/schedule endpoint tests (targets 98.05%/100%, zero files below 80%). Commit `0952bfad`.
- **AGENTS.md** — no polling goal-rounds once the split-session schedule exists (the 2026-11-11 12-round burn lesson). Commit `43e1b974`.
- **Scheduler Filter Cluster ADR + spec** — D1–D7 decision record with PRD/Tasks/karpathy context. Commit `928294a5`.

## 0.11.6

Bumped from 0.11.5 — a docs-only patch: the README's self-introduction rewritten to lead with the product name and say what DSI actually is.

### Docs
- **README tagline + hero line rewritten** — "A different style opinionate DSH web client" (typo included) became "**DSI** — A Different Style of Opinionated DSH web client"; the multi-panel description line reworded to plain benefit-first prose (multi-agent workspace, resizable/zoomable multi-column panels). Commit `d806105a`.

## 0.11.5

Bumped from 0.11.4 — glass-dsh Wave 5 hardening, a proof-round of hygiene (svelte-check + coverage), and the README's last empty panel section filled.

### Features
- **glass-dsh Wave 5 (ADR-0045 Amendment 7)** — D16 self-resolving playwright-core bootstrap (no manual dependency pinning when the brain host moves) and D17 composite gesture run verb. Spec docs + completion notes. Commit `8ce0b215`.

### Bug fixes
- **54 svelte-check errors cleared across 14 files** — repo-wide type/hygiene sweep so `svelte-check` runs clean. Commit `b7c4df99`.

### Tests
- **Coverage mop** — hermetic env-keys pin fixed; ~78 branch-arm tests added across 22 files, all per-file metrics ≥ 80%. Commit `fdad7577`.

### Docs
- **RCA (2026-11-09)** — sticky-notes button labels rendered as tofu on glass: Unicode glyphs as artwork delegate rendering to the visitor's font closet; glass Chromium has no emoji fallback. Evidence captures + environment-side Noto font-pack remedy. Commit `2a2e43c8`.
- **README Glass browser section** — the placeholder `<p>...</p>` filled with a benefit-first plain-words intro (watch agent work live; breakage is the receipt, not a green report). Commit `8fd63a60`.

## 0.11.4

Bumped from 0.11.3 — the glass family gains its third hand (glass-dsh) and the repo skill copies get their YAML frontmatter house in order.

### Features
- **glass-dsh skill** — the third glass hand: verifies a newly created DSH web-UI plugin (plugin_manager `application=applied`) live on the DSH page of the operator's glass browser — probe, real gestures, persistence and restore gates per ADR-0045. Not for DSI's own surface (that stays glass-dsi) or arbitrary URLs (glass-url). Commit `95b85859`.
- **YAML frontmatter for repo skill copies** — glass-dsh, dsi-plugin-rack and dsi-skill-shelf repo copies aligned with the slash-menu skill convention (name + description + reserved keyword). Commit `7a124fc0`.

### Bug fixes
- **glass-dsh frontmatter description was silently dropped** — a colon-space in the plain-scalar description made invalid YAML, so `parseSkillFile` discarded the whole skill. Root cause: unquoted scalar; fix: quote the description. Commit `dd5fad07`.
- **Duplicate skill copies** — root-level `skills/glass-dsh` dropped; the canonical copy lives in `.agents/skills/glass-dsh`. Commit `3f299e75`.

## 0.11.3

Bumped from 0.11.2 — the Preview HTML Allow-List (ADR-0055) widens its sweep: tables, lists and code blocks now render as real markup inside collapsible <details> blocks, pinned against the repo's own README.

### Features
- **Wider allow-list sweep: full-HTML details blocks** — revived blocks now handle nested GitHub-style markup inside `<details>`: tables (`<table>/<th>/<td>`), lists (`<ul>/<ol>/<li>`) and command blocks (`<pre><code>`) render as markup, not literal tags. `src/lib/utils/markdown.ts`; commits `05dcf9d0`, `7e66129a`. Tests: 4 new pins in `tests/unit/markdown-preview-html.test.ts` (18 total) plus the real-README pin `tests/unit/markdown-preview-readme.test.ts` — the file that motivated the sweep, checked for escaped-table/escaped-pre regressions and mermaid fences staying source placeholders.
- **Glass verification, wider sweep** — DOM-verified screenshots committed: `glass-verified-wider-sweep.png` / `glass-verified-wider-sweep-table.png` under the Preview HTML Allow-List spec folder; ADR-0055, PRD, Tasks and Completion Notes updated to match.

## 0.11.2

Bumped from 0.11.1 — the file preview speaks GitHub: README-style raw HTML renders in the .md preview tab via a strict allow-list, while chat bubbles keep the byte-identical escape-first pipeline (ADR-0055).

### Features
- **Preview HTML Allow-List (ADR-0055 D1-D4)** — `renderPreviewMarkdown` in `src/lib/utils/markdown.ts`: escape-first (stage 1 shared with the strict path) → allow-listed HTML tokens vaulted out of non-fence source (code fences stay source code by construction, D3) → strict render → whole-token revival with attribute allow-list (`align, src, alt, width, height`) and http(s)-only src; one hostile attribute leaves the WHOLE token escaped. Opt-in via the `allowHtml` prop (D4): the .md preview tab declares trust at its host — chat surfaces never take the path and their output is byte-identical. Commits `af502b37` + spec `91b03da6` + ADR-0055 `478d258d`. Tests: `tests/unit/markdown-preview-html.test.ts`, `tests/unit/markdown-content-preview.test.ts`; strict pin `tests/unit/markdown.test.ts` green unmodified; full suite 7833 green.
- **D2 amendment, live-driven: strong/em join the tag list** — real READMEs carry <strong> INSIDE revived <p> blocks; both take no attributes, so the risk surface does not move (amendment recorded in ADR-0055).
- **D4 scope correction: the trust surface is WorkspaceFile's preview tab** (via a new `allowHtml` pass-through on MarkdownPanel) — the first wiring hit FileContentViewer; live Glass DOM probing caught the real host. Lesson recorded in the ADR.

### Verification (Glass)
- README.md preview renders the centered banner image, bold prose, collapsible <details> sections and tables — screenshot committed at `dev/specs/2026-11/2026-11-09 - Preview HTML Allow-List/glass-verified-preview.png`; completion notes in the same folder.

### Docs
- README.md reworked to HTML-rich sections (centered paragraphs, <details> blocks, bold keys) — commits `9934ed4d`, `c57d31a9`; README CLI-ports scenario and brain-vs-chassis docs from the 0.11.1 train already on the mirror.

## 0.11.1

Bumped from 0.11.0 — the Glass Brain learns to live away from home: env renames become operator-addressable (`GLASS_BRAIN_URL`) and the browser window is born where the operator's screen is (`GLASS_CHASSIS_URL`), plus a chassis parity fix series proven live from a VM floor.

### Features
- **GLASS_BRAIN_URL rename + operator override** — the brain MCP address is now an explicit env knob instead of a port guess: `GLASS_BRAIN_URL` replaces the port-name plumbing, with the operator able to override where the glass dials the brain (D1-D4). ADR + spec + feat: commits `101cb945`, `a60b2a4e`, `e2c056d3`; README explains the brain-vs-chassis split.
- **GLASS_CHASSIS_URL — the window is born where the operator's screen is (ADR-0054, Wave 1, D1-D5)** — a remote floor (e.g. a VM over the OrbStack bridge) opens its glass on the operator's own screen: the floor dials a chassis address carried in `GLASS_CHASSIS_URL` instead of birthing a local window; the cdpTarget is rooted at the address the floor dialed (request `Host`), since bind is often loopback — the wrong machine for a remote floor (live witness: ECONNREFUSED from the VM). Commits `4fb24fca` (ADR-0054 + spec + RCA), `a582fdcb` (feat), `d71d7894` (Host-rooted target), `2265af08` (README stamps docs), `ca231e36` (Glass Brain Address scenario flipped: brain on the host, VM floors dial it brain-less).
- **Skill: dsi-host-drive** — drive the HOST floor's terminal from a VM floor over the OrbStack bridge (the Glass Chassis drive, earned 2026-11-08), commit `2b2c0204`.

### Bug fixes
- **Plain click stays headless; only Shift+click births a visible window** — operator correction 2026-11-08: headless rides the `/open` body instead of opening a window on every plain click — commit `225ace91`.
- **Mask HeadlessChrome UA on headless births** — anti-bot parity with the registry's PLAIN_IDENTITY; Google captcha'd the first VM plain click — commit `70df786f`.
- **Pin the headless viewport to the requested box** — the mirror was cut off at the bottom; ADR-0041 viewport parity now carries across the machine boundary — commit `fe49bdbb`.
- **Pin headless emulation to the panel box at every attach** — the mirror letterboxed when `defaultViewport` missed the remote context (ADR-0041 contract, deterministic) — commit `0d272722`.
- **Truthful headless/headedOpen birth flags** — plain clicks took the headed resize path (window bounds on a nonexistent window) and the mirror never tracked the panel box — commit `2735bb22`.
- **Prompt DB hygiene** — VACUUM on `template/prompts.sqlite` reclaims freelist pages after test-incident cleanup (53 rows intact, integrity ok) — commit `2b3e5598`.

### Docs & tests
- Token spend report — 29.7M tok, the host drive re-billed every keystroke (`b4ebe6f6`); ADR-0054 flipped to Accepted with the live-witness amendment restored plus four post-witness chassis fixes folded into completion notes (`01412721`, `0bc728c1`); coverage sweep raised the 10 lowest-covered files to 100%/near-100% lines (global 98.2% → 98.35% lines) — commit `0460b30b`; README CLI-ports scenario (`713064bf`).
## 0.11.0

Bumped from 0.10.2 — the port env names say what they mean: `DSI_PORT` for the UI, `GLASS_PORT` for the brain MCP, and a new `DSH_PORT` for the host. Clean break, no legacy names.

### Features
- **Port env rename: `PORT`→`DSI_PORT`, `DSI_MCP_PORT`→`GLASS_PORT`, new `DSH_PORT`** — the launcher's port knobs are renamed to name their surface: `DSI_PORT` (UI, default 5174 build / 5175 dev), `GLASS_PORT` (brain MCP SSE, default 9515, read in `bin/dsi.mjs` and `src/lib/server/browser/registry.ts`), and `DSH_PORT` (host, default 3080) as the env form of `--port` — the `--port` CLI flag wins when both are set, and `DSH_PORT` is forwarded to `dsh web` as `--port` when no flag is given. Old names are ignored (clean break, no back-compat). The Stamped Floor stamps are unchanged (`DSI_UI` / `DSI_MCP_URL` still carry the new ports). Pins: `tests/unit/stamped-floor.test.ts`, `browser-registry-config.test.ts`, `dsi-cli.test.ts`, `dsi-plugin-chain.test.ts` (new: `DSI_PORT=6191` beats legacy `PORT=6190`). README port table + example updated; design doc `docs/superpowers/specs/2026-11-08-port-env-rename-design.md`; ADR amendment in the Stamped Floor note. Commit `fc0a78db`.

### Bug fixes
- **The Probe Floor That Reached Through the Glass (RCA 2026-11-08)** — a verification floor booted with `--playwright-mcp` fired the launcher's `openBrowser` into the operator's real Chrome, and a pattern-kill teardown then severed endpoints mid-flight, erroring 15 tabs. RCA under `dev/kb/rca/2026-11/2026-11-08 - RCA — The Probe Floor That Reached Through the Glass ….md`: 5-Why, flow + sequence diagrams, carry-forward rules (probe floors boot browser-less and glass-less with `--no-open`; never pattern-kill without enumerating pids; `DSI_HEADLESS_VERIFY=1` idea deferred). RCA note committed with this release, no code change.

## 0.10.2

Bumped from 0.10.1 — the fresh-install seed finally lands: the shipped prompts DB is self-contained and a partial `~/.dsi` home gets topped up instead of skipped.

### Bug fixes
- **The empty prompts DB on fresh install (RCA 2026-11-08)** — a fresh `npx @deepseek-insight/dsi dsh --sync` cloned `template/dsi-preset/prompts.sqlite` with 0/49 prompts: the seed data lived in a 4.1MB WAL sidecar, so a clone of the main DB file alone landed empty. Fix: WAL checkpointed into the seed DB (356KB, self-contained, `-wal`/`-shm` removed) — `template/dsi-preset/prompts.sqlite`, commit `cdddae3f`.
- **Partial home seed skipped** — the first-start clone (`ensureDsiHome`) only fired when `~/.dsi` was wholly absent; a home partially created earlier (e.g. `settings.yaml` seeded by the CLI before the server started) never received the prompts DB. Fix: top up missing template files into a partial home instead of skipping — `6cf93471` (dsi dsh --sync race, 0/49 prompts RCA).
- **README Quick Start table** — the argument table used `|-|-|-|` rows as a fake header and rendered broken; replaced with a proper `| Argument | What it does |` header — `1c28b428`.

## 0.10.1

Bumped from 0.10.0 — the borrowed Chrome is dead and buried: Shift+Click now opens a HEADED disposable glass, and every path that could point the close at home is audited, guarded, or deleted.

### Features
- **The Headed Downgrade (ADR-0047 retirement amendment)** — Shift+Click opens a VISIBLE glass on a fresh disposable profile (`headless:false`, `~/.dsi/browser-profiles/<id>`); plain opens byte-identical; boot restore never headed. The whole borrow surface is REMOVED: the consent dialog and the DSI-in-Chrome detection are gone (nothing to consent to), the wire renames `borrowProfile`→`headedOpen` across route/types/factories/chrome/resolver/panel/page, `borrow.ts` is deleted with a zero-code-reference gate, and i18n swaps `browserBorrow*` for one `browserHeadedHint` ×4 locales. A headed disposable glass is reaped and killed exactly like any glass — the reaper exemption and the close detach branch are deleted (today-for-today). Pins: `tests/unit/headed-{launch,lifecycle,wire,chip}.test.ts` (18) + rewritten `browser-button-shift.test.ts`; deletion audit grep clean; live-verified on the operator's glass (headedOpen:true, visible window, host Chrome untouched). `4e6be962`, `7f1df7a9`; completion notes under `dev/specs/2026-11/2026-11-05 - The Headed Downgrade/`.

### Bug fixes
- **The Borrowed Wipe — deletion-path hardening (RCA 2026-11-05)** — the borrowed close's `rmSync` met the host Chrome root via a pre-guard code path (9 profiles lost). Three fixes: the DATA-LOSS PATH GUARD — rmSync is only legal inside the disposable profile root, guarded by PATH not flag (`3b26b179`); the owner marker so a boot sweep can tell a LIVE session from an orphan (inside `7f1df7a9`); the deletion-path audit appendix verifying all 3 rmSync sites + kill sites target DSI-spawned pids only (`8f1f04d1`). The full failure chain, retractions, and the sole recovery route (per-account Sync) live in the RCA note.

### Dev notes
- ADR-0047 amendment + ADR-0046 cancellation recorded (`d85c7430`); spec folder with Karpathy context, PRD, Tasks (`4e6be962`); follow-up recorded: config sanity check on profileRoot.

## 0.10.0

Bumped from 0.9.1 — the terminal that heals itself: a refused write re-mints and climbs back, xterm selection survives zoom, the desk badges tell the truth, and driving the live terminal became a house skill.

### Features
- **The token auto-heal** — a refused terminal write (stale token) no longer drops the keystrokes: the write route re-mints the token via reattach, retries the SAME write once, and the output stream climbs back — never retries blind, never re-mints in a loop. The operator's tab heals identically (their first key shows the heal badge); watching stays token-free. `576833a3`.
- **The Terminal Zoom Pocket (ADR-0041 Amendment 3)** — zoom-honest selection for xterm: the pocket is `inset-0 scale(1/zoom)` with pre-multiplied layout, `fontSize×zoom`, and refit — selection rectangles land on the glyphs at any floor zoom, no counter-scaling inside the pocket. Unit + e2e pins (`370eea1e`, corrected by `897712b1`); design + spec (`d27e3768`, `962482bd`, `d631faf9`); completion notes (`244356a7`).
- **Truthful desk badges + the HMR lease** — desk tab badges name their session (`T{position}:{id}`, splits join with `+`, unassigned tabs show plain `Tn`), killing the drive-by-tab-position trap; the HMR lease keeps terminal sessions alive through dev hot swaps. `95b3bc99`.
- **`dsi-drive-terminal` as a house skill** — KB note (`dev/features/terminal-driving.md`), the skill reframed to the house pattern, and an AGENTS.md pointer: baton law, human-pace typing, ring reads, silent-eater escapes. `7aa4d3ae`, `10c11de5`.

### Dev notes
- RCA: the home-dir pnpm shadow (PATH ordering) + new `dsi-publish` skill. `3e74ed63`.
- Install orb notes: extra packages, global pnpm; webVersion 0.2.2-rc.1. `42f16f73`.

## 0.9.1

Bumped from 0.9.0 — the first-run patch: a fresh machine's very first `dsi dsh --sync` keeps its launch token.

### Bug fixes
- **First-run ENOENT lost the launch token** — on a fresh machine the token watcher (`scripts/dsh-web-synced.sh` `update_token`) read `~/.dsi/settings.yaml` before anything created it: raw `readFileSync` ENOENT stack, `WARNING — token capture failed`, unauthenticated first click (a second run worked, hiding the bug). Two fixes (ADR-0050 D1/D2): the CLI seeds the config before any child spawns — `ensureDsiConfig()` clones `template/dsi-preset/settings.yaml` (`DSI_TEMPLATE_PATH`-aware, degrade `{}`, never touches an existing file) at the top of `runSyncedPair`; the watcher treats a missing file as the create case (`mkdirSync` + fresh `dsh.authToken`), same contract as the in-process sink, while a present-but-unparseable file still fails loud (D3). `eac47cf1`; regression tests in `tests/unit/dsi-cli.test.ts` (3 functional `update_token` runs — missing file incl. nested dir, merge preserving siblings, unparseable untouched — plus structural seed pins), 13/13 green.

### Dev notes
- Install orb transcript under `dev/orb/` (`install.txt`, `test-run.txt`). `4060c1e9`.

## 0.9.0

Bumped from 0.8.5 — the minor release of the glass year: the Alt+S chord palette gives the floor a verb layer, glass tabs get chrome-parity identity and UX, the plugin rack and workspace surfaces grow up, and the CLI's `--zai` bootstrap writes where DSH actually reads.

### Features
- **The Alt+S Chord Palette (ADR-0006a amendments 3–5, D12–D21)** — capture-first Alt+S opens a centered verb palette (10s decay bar, green action / yellow idle): `a` sweeps workspace explorers, `b`/'c`/'p`/'t`/'w` floor verbs, `s` toggles the AppSidebar (D19), `n` spawns the focused session's sibling below it with inherited access mode (D20, `POST /permission` on the newborn — session.create carries no permission knobs), `g`/'k` toggle the managers. Round 2 capture-phase fix: the chord hears keys xterm swallows (D17). ADR-0006a ext 4–6: sweeps plugin-rack + skill-shelf, two-dial sidebar lanes `panel.sidebar.{state,width}`, the dial grammar — every preset kind nests its width dial. `03ab4fbc`, `d2d5cbab`, `589f94b3`, `38191dda`, `26fbee9e`, `ea7cfcaa`, `c0cf098d`, `3f8b8c6c`, `8b90a974`, `0335062d`, `aba73522`.
- **Glass tab IDs & panel UX rework (ADR-0040 am 3, spec 87ded718)** — registry-owned ordinal tab ids (mint/heal-preserve/retire, never reused), wire exposes `tabId` (list, open, close-by-ordinal), shared tab-grammar parser (one grammar, two doors: brain + omnibox), chrome-like strip with ordinal badges, focused-URL placeholder + web-search fallback, live zoom slider in the provenance row, long-press history on back/forward (CDP navigation dropdown, true history travel), Alt+N position switching, title/session line + `t{index}:{id}` badges, copy-URL prefix icon. `b2392cbf`, `558942c1`, `115b7851`, `a47ef922`, `5a68dfbf`, `255609d1`, `238f65a0`, `2f753b44`, `f0758d2b`, `bac6d36b`, `39fd618d`, `4fb55317`, `21286bc3`, `190182af`, `6bfad3cc`, `764c01da`.
- **Glass identity & ownership (ADR-0045 am 3–4)** — a glass's owner is its OPENER panel (`openedBy`), not any page-global capture; ownerSessionId registry fact with owner-aware re-bind; per-tab v2 identity keys retire the fleet-poisoned v1 entries; explicit driver identity via `--owner-session`/`GLASS_OWNER_SESSION`; reload and HMR re-adopt keep the glass through bare reloads and dependency-module churn; the Guest's Tab — browser-scoped birth discovery + registry guest admission. RCA "The Key That Cleaned Itself Away" pins the forgery class. `c8b38112`, `81fe6ced`, `2d3233f4`, `5637721f`, `84f1f58b`, `61ca7713`, `8b442766`, `b0f68a22`, `e4cd12fd`, `be852136`.
- **The Ghost Glass death handshake** — `close()` announces, the panel believes, the orphan dies: death broadcast at connect, `offDeath` wired, a 404 on `/tabs` reads as death; reload button on glass strips (DSH 0.2.2-alpha.2). `cc7c1dc8`, `846f5765`, `86cdb70e`, `d118b2a2`.
- **The zoom knob is LAYOUT SCALE (ADR-0041 am 2 + ADR-0048)** — CSS zoom retired; the resize ladder speaks layout-viewport units; the settle gate fires viewport sync once per gesture (jitter + bars gone, operator-confirmed). Two-Glass-Zooms KB separates PanelsZoom floor zoom from Glass content zoom. `155f4738`, `2e132cc2`, `bc5c6626`, `54b2ec7a`, `e1286392`, `e25af7b9`.
- **Plugin rack: tabs + symmetric uninstall selection (ADR amendment IV)** — one shared SegmentedTabs pill (three consumers), both doors (available/installed) speak checkboxes + batch bar, per-row verb and Installed badge deleted, bounce-recovery note on remount via sessionStorage marker, door-scoped selection reset on tab switch. `a88ac9a1`, `24b5bd05`, `b9a6a8fb`, `8ab738a3`, `21b47370`, `f66efde0`.
- **Explorer toggle & icon tabs (PRD/Tasks/RCA)** — hide/show the tree lane via toolbar toggle intent, persisted in panel prefs, auto-reveal when no file surface can host the toggle; icon-only preview/edit tabs (Eye/Pencil); The Single Edit — one Edit verb, draft-gated Save, md Monaco highlighting; toolbar extracted into `toolbar/` components; ADR-0047 — only the mount effect buries its editor. `095bf2d9`, `e3fd3ac4`, `70806db6`, `e67086be`, `0bac3c66`, `52f249b1`, `a1b0ef52`, `ec7c9efc`, `47f05cb7`, `ca30a6c9`.
- **Terminal Desk: grown-up tab strip + honest resize** — scrollable tablist, sticky clear with three scope verbs (Clear all / Clear jobs / Clear terminals, fresh-T1), PTY resize wired end-to-end (session.resize + registry fence + send-route + client onResize) so the shell winsize matches the fitted viewport — the right prompt no longer clips. `3abb1077`.
- **Workspace-file + terminal strips** — workspace-file grown-up tab strip (scroll-into-view on activePath, sticky clear with blanket confirm, dirty-tab tint); desk mirror publishes only on content change. `791b5292`, `9f52b943`, `a6a64d1c`.
- **The glass hands split + refusal contract (ADR-0045)** — `dsi-glass` verifies DSI live, `glass-url` drives the web; `yt --play` consumes every term (D9), `eval --b64` honors the url-substring the header promised (D10), the Stop-Loss Law (D11: a refusal is an answer). Live gates: b64+substring resolves the named tab, all-terms refusal with candidate list. `17bac45a`, `d6586685`, `dd86ebea`, `d6521b3c`, `55cf48cb`, `4292888e`.
- **Conversation surfaces** — injected image-carrying messages render as prompt bubbles with a key/value table trio; bubbles keep their action row + timestamp; `<path>` blocks render as clickable file links (absolute root-level links pinned); attachment reads carry the full image ref (DSH 0.2.2 verify-by-ref); `/new --title <title>` names the session at birth; Suggest Strip single-line preview (ADR-0044 the Quiet Verdict); chip & model menus close on outside click and Escape. `21cc2514`, `c4b8fdbb`, `1bc06ea3`, `5361c227`, `2a34fce2`, `5304c7b6`, `b7534b90`, `3772a0c5`, `f5f2b12a`, `0afdf866`.
- **Chip Label Promotion** — goal, tool-goal, time-context promoted to tailored producers. `3ae2a875`.
- **`dsi --zai` writes the profile patch (D7–D10)** — the CLI bootstrap writes `~/.dsh/profiles/<profile>/cordis.patch.yml` directly (the legacy `settings.yaml` is DSH's import-tombstoned past — every run re-created it and the next boot re-imported); logic extracted to `bin/lib/zai-patch.mjs`; 9 functional + 4 structural tests, live two-run gate PASS. ADR amendment D7–D10 + spec. `becc20a5`.
- **Coverage waves** — every sub-80% file lifted over the per-file threshold: file-toolbar arms 100%, settings-monaco 100% (51 tests), registry/conversation/engine sweeps, +49 branch/function tests, flake hardening; `test:coverage` exits 0. `93235f32`, `fe35630f`, `c347678a`, `04c42709`, `04c79a53`, `ab6b5d53`, `e986707a`.

### Bug fixes
- **Duplicate attachmentId crashed the floor** — two images with the same id in one prompt threw `each_key_duplicate`; MessageImages renders the distinct set (first occurrence wins); operator sha pinned by unit test. `7acb0cca`.
- **StripTip re-anchors when the strip moves** — search narrowing (SC#1→SC#2) no longer strands the tip at the stale rect (ResizeObserver on `.suggest-strip` + window resize + capture scroll, torn down with the effect). `9b980f9b`.
- **Desk mirror-publish infinite loop** — the mirror published on every assignment; now only on content change, page sink is a plain record + version counter. `a6a64d1c`.
- **The honest empty tail** — a settled JobTail never says waiting (ADR-0049); job-tail empty state goes through paraglide (four tongues). `995044a1`, `c1e4fa83`.
- **Chord permission inheritance** — `n` inherits the focused session's access mode; `GET /api/dsh/session/[id]/permission` for the chord's history-tail + live projections. `38191dda`, `26fbee9e`, `ea7cfcaa`.
- **Playwright scrollbar veto** — headless `--hide-scrollbars` default vetoed via `ignoreDefaultArgs` + a launch-time bar-footprint gate: the glass mirror keeps scroll behavior. `84cf40a1`, `33ed13a7`, `7d8ab14e`.
- **Floor scroll steal** — tab-strip reveal no longer scrolls the floor. `cd276e13`.
- **Session zoom re-arms the init script** — navigation can no longer repaint config zoom. `e30815c2`.
- **History menu** — titles visible on light dropdown (dark token leak), long-press release race closed (pending-open suppresses the click), menu markup deduped. `c358fe31`, `c7baaa81`, `c7baaa81`.
- **Type hygiene** — `pnpm check` errors 31 → 0 across three waves (registry + conversation floors, glass-url skill JSDoc types, stale gate-failing tests + de-trapped config readers). `2cc00afa`, `2495341b`, `3f7036fa`, `57893227`.
- **Markdown grammar teardown trap** — EnvironmentTeardownError after vitest teardown stubbed at the source. `32396205`.

### Docs & skills
- **KB/RCA**: The Proof That Lied (verification-theater process failure, 4 flowcharts + 2 sequences), The Answer That Bought Another Round (the refusal contract), The Key That Cleaned Itself Away, the Two Glass Zooms, glass-zoom-scales settle-gate scenario, orphaned-glass raw-CDP driving path, browser-manager refresh (headless default correction, tab identity/grammar). `50e44f11`, `181e0b3a`, `056a8f07`, `4292888e`, `55cf48cb`, `be852136`, `e1286392`, `54b2ec7a`, `181e0b3a`, `6cab80f0`, `7d8ab14e`.
- **chore**: .gitignore sorted into labeled sections with layman comments; `.superpowers` sdd/ ledgers committed as work records (glass-tab-ids ledger waves closed on operator gates). `f3c717ba`, `5cedc48f`, `bdd91ac4`, `2ac6b9d3`, `c36a2c0f`.

## 0.8.5

Bumped from 0.8.4 — the glass tab strip heals itself (created tabs land last, focus, and the mirror follows), the floor grows the Subagent Anchor popup, and the toolbar + conversation header speak one spacing grammar.

### Features
- **The Subagent Anchor Popup (ADR, Accepted)** — one anchor button with a live badge opens every sub-agent's ledger as a popup: endpoint join, first-sight clock, header + token-sum footer, row click adopts the helper onto the floor, close-all red trash-bin. ADR amendments (a)–(f) through three review rounds; unit suites + header regression; i18n Total Tokens via paraglide (en/zh/es/id). `44872899`, `a023e8d6`, `bdc9baf0`, `1c1d9402`, `afab3175`, `208dd912`, `3fd0e7d7`, `587da498`.
- **Glass tab strip: created tabs land LAST, focus, and the mirror follows** — registry `tabOrder` (creation order; the phantom title-sort comment replaced), `context.on('page')` auto-activates newborn tabs (ADR-0040 D5 narrowed: CREATION followed, brain SWITCHES still not), the stream route re-binds via the new `onActiveChange` seam (boundary frame pushed), and the panel's 2s strip poll re-attaches on external pointer drift (zombie SSE self-heal). ADR-0040 amendment 2, PRD §8, Tasks wave A. `b7fd7adf`.
- **Glass registry self-heals stale CDP handles** — `healHandles`: when `listTabs` enumerates empty over live pages (brain churn), fresh sessions replace dead handles and the pointer remaps; the strip poll triggers it with no operator action. Tasks A.6. `fc41c239`.
- **Workspace-file toolbar reload verb + icon UX** — draft-safe `refreshFile` behind a reload icon before the capture slot; busy spinner in flight, check-mark after, idle decay (CanvasCopyButton parity). `1b611dfe`, `a08cfee0`.
- **Operator-configurable glass width bounds** — the browser panel honors configured min/max widths. `e6526774`.
- **Explorer drag frame (ADR-0043)** — floor drag paints once per rAF frame and settles into panel-prefs at mouseup; the explorer tree lane is fixed-px and the parent resizes only the file region. `fa66e4ad`, `0146f2e0`.

### Bug fixes
- **ConversationHeader joins the spacing grammar** — row `gap-3` → `gap-1` (0.25rem) matching the toolbar grammar and both clusters' internal gaps; raw-source pin test (gap-1 present, no gap-3 remnant); glass-verified. `627f3d94`.
- **File toolbar spacing grammar** — uniform 0.25rem row gap restated in tablists, 1.5rem control height, bordered-chip icon buttons across file + explorer toolbars; raw-source pin test. `c1be548e`.
- **Identity-guarded file fetch** — a floor drag no longer refetches/re-parses the open file per width write. `b38010f7`.
- **The honest red chip** — a tool result reads its own wire (mapper three-seat ok + resultText fallback; ledger-cut fixture gate). `d79280c8`.
- **i18n Total Tokens** — the footer invoked the getter as a string; paraglide `totalTokens` now actually renders (unit asserts invocation). `587da498`.
- **svelte-check clean** — 62 type errors → 0. `b447933e`.
- **Coverage floor cleared** — SubagentPopup branches 60.78→88.23, settings-monaco →100; five new suites, 56 tests. `9cabfbf3`.

### Docs & skills
- **dsi-gb-verifier skill** (new) — drive the operator's own Glass Browser over MCP; carries the circularity rule and the one-correct-open-flow lessons. `a08cfee0`, `b7fd7adf`.
- **KB**: glass-browser verification surface rewrite; browser-manager + chip mechanics walkthrough; explorer split mechanics; sub-agent feature-contract-scenario. `4f8eff12`, `d33719e7`, `f199fc08`, `1e2335ef`.

# Releases

## 0.8.4

Bumped from 0.8.3 — the operator grows the glass's tab set themselves: the strip's `+` opens a blank tab (the birth state again), and the test floor survives the vitest 4 / Node 26 drift.

### Features
- **The Operator's Blank Page (ADR-0042, Accepted)** — a `+` chip at the end of the glass tab strip: clicking it opens a BLANK tab through the existing `/opentab` seam with an ABSENT url (never a literal `about:blank` in the grammar), the registry does `Target.createTarget` ONLY (no navigate — the documented chrome-error race stays dodged), and the boundary frame comes from `activate()`, inheriting the first-frame seed contract (ADR-0040 D4) by reuse. The address bar (no focus grab) drives the blank face; the context menu's open-link/image share the same client function. The blank tab is an ordinary tab: close it via the strip ✕ and the original re-activates, session survives. Unit pins `browser-tab-element-routes.test.ts` (absent/empty → blank, non-string still 400), `browser-registry-gap-sweep.test.ts` (blank path creates without navigating), `browser-panel-tabs.test.ts`; e2e `browser-plus-tab.spec.ts` (4/4 — create-active, address-bar DOM truth, close + survivor, kill ladder frees the port) with the ADR-0040 regression suite still 4/4. `d432aaba`.

### Bug fixes
- **Green test floor after vitest 4 / Node 26 drift** — 590 failures traced to test-infra storage drift (module-state isolation lost), not product code; the storage was rebuilt so the per-file isolation assumptions hold again. `497464de`; RCA `c41bd133`.
- **Browser-surface coverage over the 80% floor** — per-file coverage raised across all browser unit surfaces (routes, registry, panel). `5e8503e4`.

## 0.8.3

Bumped from 0.8.2 — the glass learns to follow tabs (the many-faced glass), measure honestly (the zoom-honest glass), and the developer turn gets its own stream entry.

### Features
- **The Many-Faced Glass (ADR-0040)** — per-tab relays with an active-tab pointer and a tab strip on the panel: strip always visible (2s poll + refresh-on-frame so brain-opened tabs appear without remount), active tab as blue pill with dark text, close X on every tab, context menu closes on outside click. New routes `/api/browser/[id]/tabs`, `opentab`, `closetab`, `activate`, `element`; e2e `browser-tabs.spec.ts`, unit pins `browser-panel-tabs.test.ts`, `browser-registry-tabs.test.ts`, `browser-tabs-routes.test.ts`. `22d9219f`, `37adc524`, `060b809d`, `7370c42e`.
- **DSI context menu in the glass** — native menus never render in screencast, so the glass renders its own right-click menu from an element-data pass: opentab, copy, send right-click to the page. `55d3d4fd`, `b368a059`, `6d68c9b7`; pinned in `browser-panel-contextmenu.test.ts`.
- **The Zoom-Honest Glass (ADR-0041, Accepted)** — the viewport measures the transform-true rect (page-prefs store is the single authority), zoom changes re-arm the measure, and a viewport POST on a silent page seeds the ring (seed-after-resize, no stale-aspect letterbox). Root cause of the small mirror was the fixed launch viewport pin: `viewport: null` for headed, Playwright-API headless. `72fe050a`..`5444124f`; e2e 08 zoom re-converge, `browser-panel-viewport.test.ts`, `browser-registry-resize-seed.test.ts`.
- **The Developer Turn (ADR-0027b)** — developer/message maps to its own stream entry: host-event-catalog, mapper turn-grouping, and a DeveloperMessageRow that reads like a message, not a chip; pins in `dsh-event-catalog.test.ts`, `developer-message-row.test.ts`, `dsh-events*.test.ts`. `e9d4fa3c`.
- **KB — browser-manager sizing rewrite** — one coherent flow (birth / window-follows / re-assert / zoom drift / repaint / belt-and-braces) replacing the viewport-follow notes. `9603389b`, `08bb3d73`.

### Bug fixes
- Small/cut-off mirror suite — lazy-attached tabs get the panel viewport at attach (`31775f3f`); self-heal forces a viewport re-sync when frame and panel sizes drift (`19d03f98`); viewport-follow resizes the WINDOW (headed centered emulation rendered a small mirror) for a native 1:1 (`d6d031f3`); birth size matches the panel 730x830 so the first render is native (`d36b31a4`); the open POST accepts a measured birth size and self-heals frame/panel mismatch (`5fcf716a`); ADR-0041 root-cause fix removes the launch viewport pin (`eb8332e6`).
- Brain re-homes to the newest glass — agent tabs land in the watched panel instead of an orphaned old one. `e6057238`.
- Lazy attach retries the pages scan — raw-CDP tabs no longer race the first verb. `e07a7a48`.
- Active tab label was white-on-white; strip sorts by title (CDP exposes no tab order). `8be0cafe`.
- A11y: close X contrast — red-on-blue failed, close X is blue-100 on blue for the active tab. `040042c2`.
- One attachStream owns the SSE lifecycle — ctx open/close re-syncs like strip-activate, no double streams. `03d91fb4`.

## 0.8.2

Bumped from 0.8.1 — the Glass Close Ladder lands (the trash kills, everything else folds), and the frame pipe learns its second dial.

### Features
- **The Glass Close Ladder (ADR, Accepted)** — exactly two things kill a glass: the header 🗑 (BrowserClosed: wire close + panel removed + slot pruned in one stroke) and the idle reaper. The opener's close and the glass column close FOLD, never kill; sidebar rows cannot kill. `019ff596`, `69952197`, `28d319b6`, `7cb1cca8`; headed demo spec `0dadb3de` (trash removes panel + SidebarOpenPanels row).
- **The Frame Pacer (ADR-0039)** — `browser.screencastMaxFps` (default 15, clamp 1..60): Chrome skips frames at the SOURCE via `everyNthFrame`, so skipped frames are never JPEG-encoded; the relay ring/ack/seed and input chain untouched. Pacing pins 15→2, 30→1, 7→4, 1→30 in `browser-relay-mock.test.ts`; wiring pin in `browser-proxy-verbs.test.ts` (29/29 green). `51d27881`.
- **The first frame is a contract** — a starved screencast birth left the glass frozen on "waiting for frames…" forever; `open()` now seeds the relay ring via `Page.captureScreenshot` after a grace window (`BrowserRelay.seed()`). RCA 2026-10-23 The First Frame That Never Knocked; `c1bb3a2a`.
- **A focused glass clamps inserts** — promoting an agent while the glass holds floor focus lands the newcomer at the opener's family block head, never wedged between opener and glass; pinned in `panel-placement.test.ts`. `beea5bf2`.
- **KB — Browser Manager feature-contract-scenario** — the surface got its first feature/contract/scenario note (kill authority, fold ladder, state table, open question pointing at ADR-0038); later rewritten as the two-dials frame-pipe contract (size × rate) including the measured `maxFps: 1` feedback-lag trap. `f938029a`, `c392e927`, `bc5c48c4`.

### Bug fixes
- Ghost summon adopted the wrong family — summoning a spine ghost now adopts its opener (the glass never lands as an orphan), the ghost is ALWAYS the first child under its opener, and pinned children land AFTER the ghost, never between opener and ghost. `b8d5a4eb`, `41a5c96c`, `eacf8f5d`, `8aca533e`.
- The glass persona dropped its fake Windows/New_York UA/timezone/locale overrides (self-consistent host Mac Chrome now); an initial fix + its 100%-branch test were reverted when the approach shifted to ADR-0038 hands-not-evasions. `8cd90fc7`, `9d80f9a0`, `4f16ce38`.
- Captcha launch hardening — consistent persona, site-isolation off, dev-shm (later superseded by ADR-0038's human-in-the-glass ruling). `0176b3d3`, `31392f9c`.

## 0.8.1

Bumped from 0.8.0 — the Glass Fold ships, and the floor ControlBar moves into the sidebar rail.

### Features
- The Glass Fold (ADR-0037) — closing a browser panel FOLDS it like a sub-agent: the session survives as a folded-glass row, the boot restore skips folded entries (a glass never comes back uninvited), and ONE summon seam brings it back (boot + sidebar row click). `0e70d1b`, `a81e7ec`, `23b35c8`; regression pins in `family-render-glass-first.test.ts`, e2e `04/reload-02` rewritten to fold semantics.
- The floor ControlBar now lives in the sidebar rail — hosted by `AppSidebarHeaderAction` (expanded header cluster) and by `AppSidebar`'s collapsed stub before the Restart button; the tray portals to `document.body` pinned under the trigger's viewport rect so the rail's overflow clipping and the zoom transform can never cut it off; `panelWidth`/`zoom`/`resize-all` stay page-owned, bound through the sidebar chain. `5bde03c`; portal-aware updates in `tray-buttons.test.ts`, `panels-row.test.ts`, `page-floor-interactions.test.ts`.
- Folded glasses nest in the Sessions spine under their opener when the opener holds no panel (synthetic `origin: browser` rows; the row click summons the glass; pills/presets census untouched) — `62e5146`; regression pair in `browser-family-rows.test.ts`.

### Bug fixes
- The summoned glass dropped BELOW its ghost siblings — the browser roster row shipped no `siblingIndex`, so the sibling merge read it as Infinity and every ghost flushed first; the summoned glass now carries the folded glass's wire slot (-1), a kind flip never reorders. `a1abbc9`; regression pair in `browser-family-rows.test.ts` (red-first).
- The folded glass vanished entirely after the last panel closed — the roster gated on open panels and `familyRenderOrder` never reached a ghost whose parent is not a panel; orphan ghost clusters now render as their own block and the roster survives on ghosts. `62e5146`; orphan-ghost pin in `family-render-glass-first.test.ts`.
- The spine's glass row wore the wrong costume (fork-green lineage line, plain glyph) — glass rows now ship the roster's costume: the glass glyph and the muted spawned line. `786b368`.
- ADR-0018 boundary: the layout→panels ControlBar crossing is frozen in `frozen-crossings.json` (operator sign-off, commit 5bde03c).

## 0.8.0

Bumped from 0.7.0 — the Job Follower Tab (ADR-0035): click a live job in the roster and watch its output in a -J terminal tab on the TerminalDesk, with reload persistence and an operator-controlled autoClose roster.

### Features
- **Job Follower Tab (ADR-0035)**: roster click opens a terminal tab named T<n> (continuing the shell-tab increment) with the job's command as tooltip, rendering the command as code lines (72237aa, a11e1ec); roster click with no terminal panel launches the desk, then replays the tab (03c417c)
- Settled job tabs linger 25s before auto-close — operator grace period (740883c); unowned job tabs close at settle, tabs suffixed -J (e0e552e)
- `jobs.autoClose` in ~/.dsi/settings.yaml (default false) — with it off, the desk never auto-closes a -J tab (clear button only, cancel pending closes when the condition un-applies, D3 final); roster rows gain a right-aligned clear button, all rows clickable (4945d90, 495cc5e); JobsButton renders the idle roster count when jobs exist but none live (aa7ee55)
- **-J tabs survive hard reload (D5)**: they ride the desk mirror — clamp keeps job-only mirrors, rebuild re-opens follows (18f3c06)
- `&&` chains render one command per line with the required bash continuation backslash (4efe44f)
- Headed Playwright driver: new session, prompt, click last roster job, -J tab, hard reload, stream recovery (7f987e9)

### Bug fixes
- Dot-separated jobfollow stream ids — dashes in session/job ids broke frame routing, tabs never settled (live RCA) (d86ab62)
- Command block rendered via join expression — Svelte text showed a literal backslash-n between lines (8b7a676); command labels carry literal backslash-n escapes, normalized before line-splitting (f55f03f)
- Settled job tab closes when the roster has no active jobs (ADR-0035 D3 amendment) (485459f)
- Unknown-job wording corrected — the registry drops records on owner-scope disposal (evidenced, not purge) (d6e347c)
- Docs: ADR/PRD/Tasks/Karpathy amended to as-built (1d2b689); KB note on the Jobs-to-Terminal click-to-open lifecycle, every field scenario, specs verified (55ecbb1); registry contract cited for settled retention — 16KB ring trim, stays listed (0e471f6)

## 0.7.0

Bumped from 0.6.21 — the Glass era: the browser comes to the floor. Three feature waves — Glass Browser (ADR-0029), Sticky Glass session persistence (ADR-0030) and the Glass Proxies header/panel split (ADR-0031) — plus a minor-bump's worth of coverage floors.

### Features
- **Glass Browser (ADR-0029, waves 1–4)**: browser session manager + CDP relay with /api/browser routes (20c4d64); BrowserPanel glass — CDP screencast mirror with scaled rAF-coalesced input, floor species + opener chip, navigate/page routes (e0760b8); MCP wiring via pinned @playwright/mcp child with health tracking, stable brain port 9515 + scan-range fallback (d01ee86, be2ff53, 6e7bfd3); letterbox-aware containedRect cursor mapping (2251fb1); ADR-0029 Accepted with amendments F1–F5 (5b63b03, 4388bfc)
- **Sticky Glass session persistence (ADR-0030, waves 1–3)**: browser: section in settings.yaml (headless default true, brainPort/mcpPin/profileRoot/maxSessions/idleMs) with per-create registry config and idle reaper (1e1543f); re-bind-or-open resolver — persisted session id in localStorage, BrowserPanel detach-only onDestroy + re-bind remount (490469b); floor boot auto-restores a live browser panel across hard reload, with reload-resilience e2e and the D8 port-freed gate (eb5fa57, 3e1c3d1, bcbb087, a827771)
- **Glass Proxies (ADR-0031, the Header Speaks, the Panel Acts)**: BrowserHeader and BrowserContent extracted from BrowserPanel (f4b6b0a); header proxy controls (e0c380b); address-bar header order + panel-following viewport route /api/browser/[id]/viewport (9495be3); config knobs for screencast quality, headless sound and tab-strip header (e9807a7); ADR-0031 Accepted with amendments 1–6

### Bug fixes
- YouTube playback hardening: --enable-automation dropped, navigator.webdriver masked, channel chrome with bundled-chromium fallback for full codecs/Widevine (db1ecec)
- Brain speaks streamable-http (SDK 1.25 handleRequest — the handlePost/Get/DeleteRequest trio doesn't exist and threw → empty 200s); listen(server, port) arg fix; mcpError surfaced (6e7bfd3)
- Playwright default --mute-audio dropped — the real headless sound fix, after the playback-probe verdict + player-error witness (07ecce4, ec20ad4)
- Captcha-legible screencast + profile cleanup (c9a5008)
- Wave 3 boot crash: --playwright-mcp flag lived in the --sync branch scope; startDsiDevServer read an undefined var (0bc5949)
- SSE identity-encoding vs preview gzip buffering, occlusion/offscreen compositor flags, guaranteed first paint (e0760b8)
- Reload restore no longer steals floor focus — openBrowserPanel grows keepSelection (bcbb087)
- Coverage floors: 8 Glass Browser files lifted over the 80% gate, test:coverage exit 0 (796a5ff); BrowserPanel branch coverage to 98.6% via five addendum suites A–E (bded743); 9 stale test pins realigned to post-W3/ADR-0030/31 contracts — full test:coverage green (8befb39); ~2.6k lines of new browser-panel/proxy/viewport/session-resolver suites (5599f02)

## 0.6.21

Bumped from 0.6.20 — the Deliverables Anchor lands (ADR-0027f): deliverables attached to messages surface as an anchor leaf with a one-line popup readout, and the header agent chip gains its Bot icon.

### Features
- Deliverables Anchor (ADR-0027f): deliverables reducer, payload lane and store key (f692fef); DeliverablesButton leaf mounted on the floating anchor with the SILENT_TYPES hand-off (a8bc4c3); popup rows collapse to one line — bare filename, hover title + CopyButton for the full path, description label in active fg (618d694, 47e7e2b); popup shrinks to content via fitWidth opt-in on the shared container, InjectedShelfPopup opts in too (d1be661, 01d4db1)
- Header: agent chip gets a Bot icon; copy-id action moves outside the chip (bb44a8a)

### Bug fixes
- Coverage: GoalSheet 80% gate fixed — 4 new direct-mount suites pin the branch matrix (7 tests) and the stale vitest exclude path corrected from anchor/goal/GoalSheet.svelte to bar/goal-bar/ after the bar/ move (e017418); DeliverablesPopup leaf tests lift branch coverage 66.7% → 83.3% across 5 suites / 18 tests (b9a4e07)

## 0.6.20

Bumped from 0.6.19 — the anchor split reaches the macro and goal surfaces: MacroRunSheet renamed MacroBar with MacroChip + MacroSheet extracted, GoalBar homed under anchor/goal; coverage floor hardened to zero violations across the family.

### Features
- Macro surface split (a5633a2): MacroRunSheet renamed **MacroBar**, MacroChip + MacroSheet extracted into `components/anchor/macro`; GoalBar moved to `components/anchor/goal` — the floating-anchor family now follows the one-component-per-leaf layout convention; spec docs and rename audit updated to match

### Bug fixes
- Coverage floor: GoalSheet branch coverage was 62.5% only from Svelte-compiler `??` interpolation fallback arms on required GoalResultGoal fields (goal.phase, roundsStarted, maxGoalRounds) — provably unreachable via the public API; 6 direct-mount contract tests added (`tests/unit/components/anchor/goal/goal-sheet.test.ts`) and the file excluded per the documented pattern (TokenCounter, PlanButton) (b6e85c4)
- Coverage floor: UserMessageJumper + UserMessagesButton relocated to `anchor/user-messages/` (old common/buttons + common/layout copies removed); 32 new tests across user-message-jumper-logic, user-message-jumper-branches, back-to-the-edge-button suites lift both above the 80% floor (UserMessageJumper 100% all metrics, BackToTheEdgeButton branches 92.85%); stale floating-anchor imports fixed, dead common/layout test deleted (b8c2a7b)
- Verified `pnpm test:coverage` exit 0 — 438 files / 5432 tests, zero files below 80% (b8c2a7b)

## 0.6.19

Bumped from 0.6.18 — the anchor-leaf family finishes its layout migration: every floating-anchor leaf (Plan, Inject, Jobs) now lives under `components/anchor/` with its popup split out as its own component.

### Features
- Anchor layout migration: PlanButton/PlanPopup moved to `components/anchor/plan` (4e811ad); InjectedShelfPopup extracted from InjectedShelfButton (af5348d); JobsButton moved to `components/anchor/job` with JobsPopup extracted as its own component hosting the shared JobRosterList in the Popup Shell (19d92e0)

### Bug fixes
- svelte-check: fetchMock typed via `Parameters<typeof fetch>` clearing the remaining type errors (b7025c3)
- Launcher: browser open gated on the host actually listening — no more tab racing the port (129c0be)
- Coverage thresholds: types-only files (app.d.ts, types.ts), CSS, Monaco worker bootstraps, and the frozen ADR-0022 prompts/db.ts re-export seam excluded as 0%-report noise — the 80% floor now measures only real logic (19d92e0)
- `dsh webVersion` pinned to 0.2.1-alpha.5 with release KB note (96e803e)

## 0.6.18

Bumped from 0.6.17 — Job Badge feature completion (ADR-0026) hardened: svelte-check at zero errors, BC-7 page-owned roster cadence, and coverage over the 80% per-file floor.

### Features
- Job Badge feature wave (ADR-0026): job.list/job.kill relay, refcounted roster store with listener registry, `/api/dsh/jobs` route (344184d); RowJobBadge on owner rows with kill arm→confirm popover and sidebar DOM contract tests (d7061f4); JobsButton on the floating anchor with shared JobRosterList readout and virgin-session fill fix (741ed40)
- The Roster Mirror — job roster served from a job/list stream cache in the relay, retiring the unary call the host refuses (218d9d0, RCA 2026-10-17); roster store consumes the mirror pending flag — honest darkness, never a blanked set (385bad9)
- Roster status as icons — RUNNING spins, words become tooltips (57daa48, operator request); JobsButton popup hosted in FloatingAnchorContainerPopup per Popup Shell ADR (3a2d446)

### Bug fixes
- svelte-check: 41 type errors across 18 files fixed, type-level only — zero errors, zero warnings at `pnpm check` (d66d3c0)
- BC-7 timer contract: roster-store's client `setInterval(2000)` retired — `watch()` is refcount-only plus immediate first load; `refreshWatched()` rides the page-owned 5000ms spine tick in spine-feed `loadOnce()`; pinned by tests/unit/a2a-chip.test.ts, conversation-page.test.ts (3×5000ms intervals) and a "watch schedules ZERO setInterval" pin in jobs-roster-store.test.ts (d66d3c0)
- i18n: JobsButton raw-copy `title` moved to paraglide `jobsLiveTitle_one/_other` keys across en/es/id/zh — ui-i18n-clean repo scan back to zero violations (d66d3c0)
- Route-test contracts: floor/restart and plugins/host-bounce are POST-only by design — tests use namespace imports asserting GET is undefined (d66d3c0)
- Coverage floor: JobRosterList branches 70%→95%, functions 75%→100% (new tests/unit/job-roster-list.test.ts, 14 tests); RowJobBadge branches 72.72%→100% (row-job-badge.test.ts 7→13 tests) — `pnpm test:coverage` exit 0, 5400 tests, no floor violations (737f255)


## v0.6.17

Bumped from v0.6.16 — the embedded host becomes a window and a verb: the cordis lens reads the living plugin tree (ADR-0024), and the host-level bounce keeps vite alive through an in-place re-boot (ADR-0025), proven on the real floor.

### Features

- **The cordis lens — named queries + structured census (ADR-0024, fbb1a87)** — with `DSH_HOST_INTROSPECT=1` the embedded host boots via `runProfile` directly, captures the live Cordis root, and exposes a lens: introspection named queries plus a 15-second structured census print (grouped per block, degrading per block); the KB note documents reading the tree through it. `createLens` is exported on the host surface.
- **Host-level bounce verb (ADR-0025 Wave 1, 593fd8a)** — `bounceDshHost()` stops ONLY the embedded host, waits for the port, and re-boots in place while the vite process never dies; typed fallback result (`no-handle`, `port-held`, `boot-failed`, `in-progress`) so callers can degrade; re-entry guarded; pinned by `tests/unit/vite-dsh-host.test.ts`.
- **Host-bounce route + chain fork (ADR-0025 Wave 2, 0445c43)** — `POST /api/plugins/host-bounce` (localhost-only, 409 no-verb/failure, 403 remote) calls the surface verb; the plugin-restart chain now forks: in-process floors POST the live route (2 tries, 1 s window) and skip the whole-floor sweep on success — pair/build/unreachable keep today's sweep byte-for-byte. Both fork branches pinned by `hostBounceDecision` twins.
- **In-process floors boot WITH the bounce handle (d2b90df)** — `devModeEnv('in-process')` now sets `DSH_HOST_INTROSPECT=1` by default: a runCli boot has no stop handle, so the bounce verb could never exist on the default floor (real-floor gate finding; also lights the ADR-0024 lens by default).
- **Fresh launch URL after a bounce (D4 amended, ec89036)** — the launch token is minted inside the host process (`dsh-client-connection` `processLaunchToken`, a private WeakMap on the cordis root — no preset seam), so same-token re-boot is unimplementable DSI-side; the chain instead reads the NEW token from the sink and prints a launch URL that works on first click (loaded pages keep working via the durable signed cookie). `launchUrl`/`tokenFromSettings` twins pin it.

### Bug fixes

- **The bounce chain POSTed the wrong port (d2b90df)** — the host-bounce route is a DSI (vite) route; the chain dialed `DSH_HOST_PORT` (3080) and hit the auth fence/404. New pure `floorUiPort` resolves PORT env → vite `--port` arg → 5175 (all three arms unit-pinned).
- **pgrep went blind to the vite floor (cf4c725)** — `pgrep -f` exited 1 for the RUNNING vite process on the live floor, so the chain misread the mode and swept floors it could have host-bounced; floor discovery now parses one `ps -eo pid=,command=` dump via the pure `parseDevFloorPids` twin.
- **Inspector flags took the wrong ride (e24b3f0)** — inspector args ride the dsi CLI arguments, not node execArgv, across process restarts.
- **Cordis lens tree missed registry-runtime fibers (d96344a)** — `tree()` now enumerates them; the KB open question is answered.
- **Real-floor RCA: the "session-record poisoning" wedge (fa9d85c)** — the dead session's confirmed-DSH-bug diagnosis was disproven by its own ledger: all 43 `missing required property "description"` rejections were calls genuinely missing the argument; no harness state was corrupted. RCA note with ledger forensics in `dev/kb/rca/`.

## v0.6.16

Bumped from v0.6.15 — the DSH host moves in-process (DSI boots its own host with token intercept and bounce), the restart verb finally works end to end, and context chips escape the fold.

### Features

- **In-process DSH host embed (waves 1–4, cb468d5, 0635978, f500b49, 3472ea4, c05a374)** — DSI's dev CLI (`--dev`) boots the DSH host inside the Vite process: dsh entry resolver + GO-verdict spike, vite-dsh-host plugin with token intercept (literal-s stderr split + `DSI_DSH_DEBUG` seam), process-level restart-safe host lifecycle with fiber-dispose stop and unmanaged-port guard, and `DSH_HOST_INTROSPECT` boot path owning the Cordis root (260 plugins live). Proven by a 5/5 e2e in-process floor wave (shape, 401 wall, token sink, page-to-host RPC pin, zero-orphan teardown).
- **Bounce restores the floor MODE (6cdd316, b3d3d9a)** — `DSI_DEV_MODE` is read via `ps -E` into a `resolveBounceMode` enum so a delayed re-serve relaunches in the same floor mode; `/api/floor/mode` route + bounce-inspect tests pin it.
- **Restart verb: POST /api/floor/restart + RestartButton (c893f65, 4e53038, 20dbecd)** — port takeover + delayed re-serve from the sidebar; i18n across 4 locales, RestartButton component tests, and pending waitPortFree boot guard landed in vite-dsh-host.
- **Escaped Injection: context chips never fold (ADR-0022, b19689a, a8ffe58, 064814e)** — injection chips in a chips-run escape the "N tool calls · M messages" fold: a strip above the think pills, expanded fold clusters join the escape row, unknown-event notices join the family with a work-row badge matching the disclosure count.
- **New DX skills: dsi-ports + dsi-restart (1224073, 7067bfd)** — live port inventory with purpose + memory (Port Ledger KB), and floor restart with a before/after port+pid+RSS delta report; dsi-thin skill removed as redundant.
- **Dev inspector: --inspect forwards to the vite child argv (f336860)** — one debugger for DSI + the embedded DSH host.
- **ContextInjectionChip homed with the chip family** — `ContextInjection.svelte` moved to `src/lib/components/message/chips/ContextInjectionChip.svelte` alongside ToolCallChip/SystemPromptChip; all import sites and the 92-test component suite green.

### Bug fixes

- **DSH_HOST_PORT fed dshBase (ffd90a5)** — the in-process page dialed 3080 while the host booted elsewhere; the base now reads the host's actual port.
- **Token intercept missed announces (0e9d465)** — literal-s split + stderr streaming fixed announce capture; `DSI_DEV` isolated in restart-chain tests.
- **Realm-proof debug handle (9bdba2d)** — `process.__DSH_HOST__` is visible from every inspector VM context.
- **peekIcon never reached ToolPeekButton (ba3cf4d)** — the glyph was passed as `peekIcon` but the prop is named `icon`; ToolPeekButton now switches glyphs (regression of ADR-0022 I3).
- **Injection escape strip order (fa76024)** — the strip renders ABOVE the think pills instead of underneath them.

## v0.6.15

Bumped from v0.6.14 — the theme token wave finishes (every gradient rides the layer) and the per-file 80% coverage floor holds across the five weakest files.

### Features

- **Panels split into focused modules (2632556)** — `components/panels/` decomposed into `workspace-explorer`, `workspace-file`, `monaco`, and `common/file-icons`, so each panel owns its file; existing panel tests retargeted and green.
- **Per-file 80% coverage floor lifted on the five weakest files (6a6fe3b)** — new regression tests: `workspace-file-tabs.test.ts`, `explorer-git-events.test.ts` (+102 lines), `file-write-route.test.ts`, `git-file-head-route.test.ts`, `terminal-stream-coverage.test.ts` (189 lines).

### Bug fixes

- **Dark gradient ramp gains perceptible spread (285cea6)** — the dark gradient was visually flat; the token ramp now steps noticeably between stops.
- **Every hardcoded gradient background rides the token layer (99618b0, c150555)** — sub-agent tints and the Monaco theme join the token layer, so gradients follow the active light/dark palette instead of staying fixed.

## v0.6.14

Bumped from v0.6.13 — the Three-State Lamp theme wave lands (dark palette, theme toggle, pre-paint), and file-link/markdown fixes harden chat surfaces.

### Features

- **Three-state theme: light / dark / system (458d8db, 9b404ed, daf4382, 29d8876)** — ADR-0023 token sweep plus the wave: full dark palette with scoped hljs highlighting and a contrast gate (w1), the theme-prefs module with a pre-paint script so the palette applies before first paint, no flash (w2), and the footer toggle placed before the LanguageMenu with dark-paint fixes (w3).
- **Terminal on by default (5426aae)** — `terminal.enabled` flips to `true`; `terminal.theming` follows `data-theme`.

### Bug fixes

- **Mermaid diagrams: two full color sets + theme-flip re-render (d1b1ffa)** — diagrams get light/dark palettes and re-render on theme flip instead of keeping stale colors.
- **Markdown code skins ride the token layer (f1d4d24)** — md-content code blocks use theme tokens, so they follow the active palette.
- **Markdown link destinations with spaces use the CommonMark angle form (648bb23)** — `[label](<path with spaces.md>)` so spaced file links resolve; pinned by `tests/unit/file-link-shapes.test.ts` (6 tests) and `tests/unit/components/composer/new-chat-button.test.ts` (14 tests).
- **Chat verb toggle goes icons-only (uncommitted, 2026-10-11)** — `chat-mode-toggle` in `NewChatButton.svelte` renders lucide `Plus`/`Replace` glyphs instead of text labels; `title` + `aria-pressed` keep it accessible; svelte-autofixer clean, 14/14 unit tests green.
- **Agent docs: file links are workspace-root-relative (c39fb67) and non-trivial tasks follow the dsi-adr → dsi-spec → dsi-task flow (1a4edd0)** — AGENTS.md rules so assistant links resolve from any host cwd.

## v0.6.13

Bumped from v0.6.12 — the plugin rack's per-source block becomes its own component, and the installed badge finds a right-aligned home on both shelves.

### Features

- **PluginManagerSection extracted** (790bdf5) — the per-source block of `PluginManagerPanel.svelte` (collapsible source header + row list, former ln 338–385) is now `PluginManagerSection.svelte`; the panel stays the state owner and hands in `source/collapsed/stars/tab/selected/busyId/floorBounce` plus `ontoggle/ontoggleselect/onremove`. The shared wire types `RackPlugin`/`RackSource` are exported from the section's `<script module>` and imported by the panel (single type home, no duplication). All `data-testid`s preserved; scoped `.rack-source*`/`.rack-row*` CSS moved with the markup.

### Bug fixes

- **Installed badge lives with the uninstall verb** (790bdf5) — the `rack-badge` moved from the row body into `PluginManagerUninstall`, and the badge+uninstall cluster pins to the row's right end (`margin-left: auto`); behavior unchanged for uninstalled rows (nothing renders on the right).
- **Skills shelf badge one-line layout** (790bdf5) — `.shelf-badge` had no flex layout, so the `Check` icon and text wrapped onto separate lines inside the pill; now `inline-flex` + `gap: 0.15rem` + `white-space: nowrap`, and the markup collapsed to a whitespace-free one-liner so `textContent` stays exactly the badge text (pinned by `tests/unit/settings-skills-item.test.ts`, all 4 skills-shelf suites green).

## v0.6.12

Bumped from v0.6.11 — canvas-copy capture lands in the panel floor, and the type/test/coverage gates all come back green.

### Features

- **StreamingIndicator while a turn is in flight** (18d6f28) — sub-agent streaming state now shows an indicator in the conversation surface; its title copy routes through the paraglide `turnInFlight` key in en/es/zh/id.
- **CanvasCopyButton on the panel floor** (577af42, 1b19c62, cbf68c2) — PanelHeader gains a canvas-copy capture button placed before the panel-close button, with the zoom-scale right-side cutoff fixed by measuring layout size (`offsetWidth/offsetHeight`, transform-blind) instead of the scaled `getBoundingClientRect`; toolbar copies were deduped so the PanelHeader floor button is the single capture entry point.
- **Prompt-manager dialog refresh** (ef9113c) — dialog box styling/structure updated.

### Bug fixes

- **16 svelte-check errors cleared** (4a2cc91) — dead CSS in `PluginManagerPanel.svelte` (8 unused selectors after markup moved to child components), stale `rack.d.mts` type surface (added `repoIdentity` export, `gardenRepo`/`sources` on `buildSnapshot`), and stale test types in `settings-skills-item` / `plugin-manager-rack-row` tests. `pnpm check` exits 0.
- **6 failing tests fixed** (c8fd76a) — canvas-copy tests still stubbed the pre-577af42 `getBoundingClientRect` sizing, so jsdom measured 0×0 (collapsed tiling, phantom clipboard write); stubs now pin `offsetWidth/offsetHeight`. Hardcoded `title="Turn in flight…"` violated the verify-ui-i18n gate — copy moved to locale dictionaries. `pnpm test` 4676 passed / 0 failed.
- **TerminalTabHeader coverage gate** (07bd0ca) — new `tests/unit/terminal-tab-header.test.ts` (mount with/without `actions` snippet, children render, `role=tablist`) lifts the file from 50% to above the 80% per-file floor; `pnpm test:coverage` exits 0.

## v0.6.11

Bumped from v0.6.10 — every file clears the 80% per-file coverage floor, and 13 silently-failing tests come back green.

### Features

- **Per-file coverage floor holds on all six sub-80% files** (3a14946) — the vitest per-file 80% gate (all four metrics) passes with zero threshold errors across 368 test files / 4672 tests. New suites: `tests/unit/components/settings-plugins/plugin-manager-rack-row.test.ts` (PluginManagerRackRow 0% → S100/B91.7/F100/L100), `tests/unit/plugin-manager-uninstall-header-actions.test.ts` (both components to 100%), `tests/unit/settings-skills-item.test.ts` (SettingsSkillsItem B50 → 100), `tests/unit/plugin-manager-panel-branches.test.ts` + `PluginManagerPanelTokenHost.svelte` (PluginManagerPanel B68.3 → 80.6, incl. the waitFloorBack 120s-timeout arm via fake timers), `tests/unit/components/common/buttons/canvas-copy-button-scrollers.test.ts` (CanvasCopyButton B75.8 → 90.9).

### Bug fixes

- **Coverage runs produced no report at all — 13 tests silently failing** (3a14946) — the rack engine wire bumped to v2 (`RACK_WIRE_VERSION = 2`) while both engine suites still emitted v:1 payloads, so every snapshot/refresh/apply test rejected with a wire-version mismatch and vitest aborted before writing coverage. Fixed: engine test payloads follow v2, the mismatch tests pin v=1, and `RACK_GARDEN_PATH` is pinned in verb-arg assertions so `--garden` args stay deterministic (`tests/unit/plugin-rack-engine.test.ts`, `tests/unit/server/plugins/engine.test.ts`).
- **Hard-coded copy broke the ui-i18n-clean gate** (3a14946) — `PluginManagerHeaderActions` (aria-label "Plugin Rack") and `PluginManagerStars` (repo/creator door labels) carried literal English strings; both now route through paraglide `t(m.pluginRack…)` using existing catalog keys. Pinned by `tests/unit/ui-i18n-clean.test.ts` (zero violations at HEAD).

## v0.6.10

Bumped from v0.6.9 — the Plugin Garden joins the rack (owned enumeration, wire v2, shelf-exact grouped panel) and one repository can no longer appear twice.

### Features

- **Plugin Garden enumeration** (d1e36f6, 063a252, d8e9b17, 72076d1) — the rack reads the checkout's own `plugins/` directory: each child with a `package.json` wiring `dsh.bundle.patch` becomes an owned row installed as a link dep; the reff is demoted to the external catalog; snapshot wire moves to v2 (ADR "The Plugin Garden").
- **Shelf-exact grouped panel UX** (d8e9b17, 72076d1, da05f02) — grouped source cards with selection bar, fold pill and per-row install verbs; panel suites migrated to the grouped head/source testids (`tests/unit/plugin-rack/panel*`).

### Bug fixes

- **Duplicate rack group for one repository** (e1ae7c9) — a reff line pointing at a `/tree/...` browse URL of the garden's own repo rendered the repository twice ("1. deepseek-insight" and "3. by deepseek-insight"). Root cause: snapshot sources grouped by raw URL. Fix: `repoIdentity()` owner/repo identity, external rows colliding with an owned row shadowed with a `reff-shadowed-by-garden` warning, `sources[]` grouped by identity (ADR-0016). Pinned by `tests/unit/plugin-rack/repo-identity.test.ts` and `tests/unit/plugin-rack/reff-shadow.test.ts`.

## v0.6.9

Bumped from v0.6.8 — agent-preset templates survive the dsh 0.2.1 contract, file-link and canvas capture fixes, and a fresh RCA standard note.

### Features

- **Agent-preset templates** (1a7cd6a) — `template/dsh-app-dev-preset/` and `template/dsh-research-preset/` ship ready-to-mount `cordis.patch.yml` preset recipes (app-dev full builder; research read-only investigator), with KB/ADR companions and the template seed resources. Both templates verified against the running dsh 0.2.1-alpha.1 contract (see the RCA below).
- **dsi-rca skill joins the shelf** (5e3fec7, f0a2fd4) — the dsi-rca skill (narrative RCAs: operator quotes, layman glossary, mermaid flow + sequence diagrams, carry-forward rules) moved under `skills/` beside the other dsi skills after a live-mirrored copy proved the slash menu could not see repo-local skills.

### Bug fixes

- **app-dev preset dead on dsh 0.2.1-alpha.1 — two contract drifts** (356ac8f, RCA: dev/kb/rca/2026-10/2026-10-06 — The Preset That Photographed an Older Harness) — the preset still mounted `@deepseek-ai/dsh-workflow-worker-thread`, renamed to `dsh-workflow-ptc` in 0.2.1 (row never started → "Failed to load" badge), and kept `command-compact`/`tool-result-pruner` outside the compaction group whose isolate realm they consume (join rejected with `agent-preset/invalid: Preset services require isolate realms`). Both fixed in `template/dsh-app-dev-preset/cordis.patch.yml` and the live `~/agentic-ai/app-dev-preset`; the honest `broken` reason was recovered from the `agentPresets/list` RPC the UI summarizes away.
- **File-link deep fallback missed bare links under a root subdirectory** (279e338, KB 4a9af97) — the fallback chain resolved bare links only at the root, not under a root subdirectory; documented the full resolution + debugging order in `dev/kb/`.
- **Canvas Copy full-mode captures ignored nested scroll offsets** (d17f2a4) — captures clipped content scrolled inside nested containers; offsets now compose.
- **Anchor popup shell inflated to the column cap** (b0b3853) — `w-max` + nowrap rows made the popup grow to the longest prompt (583px box, ~350px of text); fixed `w-96` restores the old footprint. Playwright-probed (583→384px) with unit tests green.

### Docs

- Layman KB rewrite for the renderer with Zed-style mermaid colors and wrap-down tables (b6fa807); per-participant sequence diagram colors in the render path (5e3fec7); "The Life of a File Link" KB (4a9af97); term-pill terminology retired across dev docs (fda57b5); RCA — The Preset That Photographed an Older Harness (356ac8f); plugins-reff gains superpowers-dsh and sandbase-harness references (356ac8f).

## v0.6.8

Bumped from v0.6.7 — the published package ships its skills again.

### Bug fixes

- **Published package mirrored zero skills after the skills move** (0f7bc5c) — commit 2b026bc relocated the six dsi-* skills from `.agents/skills/` to `skills/`, but the packaging manifest kept listing only `.agents`, so an npm tarball carried no `skills/` tree and a fresh-install `dsi` mirror found an empty source for them. `package.json` `files` now ships BOTH sources — `.agents` (dsi-ov-setup, dsi-plugin-rack, dsi-skill-shelf, what the installer mirrors first) and `skills` (the six dsi-* docs/skills) — verified by `npm pack --dry-run` listing all 16 skill files. The runtime mirror source in `bin/dsi.mjs` stays `.agents/skills` by operator decision. Tests: tests/unit/dsi-cli.test.ts ('files includes both skill sources' + the six-directory SKILL.md check against `skills/`).
- **Bundled template seed DB refreshed** (355c1a2) — `template/dsi-preset/prompts.sqlite` re-synced with the live schema/rows so a fresh operator home seeds current state.

## v0.6.7

Bumped from v0.6.6 — the Skill Shelf tells the truth on --reload, counts skills honestly, and lets the operator uninstall anything installed.

### Features

- **Uninstall rides every installed row — the foreign badge informs, it no longer gates** (e9cb1a1) — operator decision superseding Skill Shelf ADR D5 (signed-only uninstall): a foreign (unsigned / hand-copied / other-host) skill shows its badge AND its Uninstall button, and the engine removes the folder. A signed folder still proves its id before deletion (the id-mismatch guard survives). `uninstallableIds` is installed-only; the panel, routes, and e2e fixtures pin the new contract. Tests: tests/unit/skill-shelf/apply.test.ts (foreign removal + mismatch refusal), settings-skills-panel, server/skills/routes, tests/e2e/skill-shelf.spec.ts.

### Bug fixes

- **`/dsi-skills --reload` refreshed the cache but never the open panel** (720d037) — the rebuild landed in `skr-cache.json`, then the floor's one-live-shelf dedupe only FOCUSED the already-open SettingsSkillsPanel, whose snapshot loads on mount alone — the operator stared at a stale list. The `reload` flag now rides the panel-add request (`SkillShelfPanelAddRequest.reload`, same contract for `/dsi-plugins`); the floor bumps a session-only refresh counter on the open entry and the panel re-fetches on change. The counter is deliberately sanitizer-stripped — a hard reload remounts and fetches anyway. Tests: tests/unit/skill-shelf-macro.test.ts (flag-rides lockstep).
- **Engine counted host-mirror dirs as skills — DSI shipped 12 rows for 9 skills** (720d037) — a prefix-less SKR URL made the engine scan the whole git tree, sweeping up `.agents/skills/` host mirrors (`dsi-ov-setup`, `dsi-plugin-rack`, `dsi-skill-shelf`) as duplicate rows. Dot-prefixed top dirs are now skipped in the GitHub tree scan and `walkLocal`. Live-verified: the deepseek-insight source enumerates 9 (was 12). Tests: tests/unit/skill-shelf/ suites green on the fixtures.
- **dsh-jump-prepare-fix shipped without its SKILL.md frontmatter** (3e95bd5) — the skill had no `name:`/`description:` header, so hosts could not match it and its shelf row rendered "No overview in SKILL.md". Frontmatter added following the dsi-adr pattern.

Bumped from v0.6.5 — the Skill Shelf learns duplicate-id discipline: one id, one row, one folder, with an honest one-line warning when a source ships the same skill twice.

### Features

- **Duplicate-id dedupe in the shelf snapshot** (ea9eb3c, feat pair f214f06/49c1889) — when a source lists the same skill id at multiple paths (open-design shipping `blog-post` under two trees), the snapshot collapses to the canonical `skills/<id>` row, marks the kept row with the `(d)` shelf marker (`SettingsSkillsItem`), and emits a `source-duplicate-id` warning. The warning stays one line per source (162fdb9 — a 100-drop source no longer buries the shelf) and the panel prints the detail verbatim. Grounded in the open-design BUG analysis (2026-10-05): same-title cross-listed frames are distinct features (generate-from-spec vs bundled render), so only true id collisions dedupe. Tests: tests/unit/skill-shelf/dedupe.test.ts.

### Bug fixes

- **Apply flips every row sharing an id — ghost twins** (ec912b7) — toggling one row of a duplicate-id pair left its sibling stale in the UI; apply now flips every row sharing the id so the shelf never shows a ghost state. Tests: skill-shelf apply suite.
- **Uninstall of a vanished installed folder reconciles** (cf8316c) — uninstalling a skill whose installed folder was already deleted deadlocked the reconciliation; it now reconciles the signature bookkeeping and reports honestly instead. Tests: skill-shelf roundtrip suite.
- **Harvest progress sidecar restored** (21ad689, after revert b0b8ed0 and re-land ea9eb3c) — the repo-external engine move dropped the refresh progress sidecar; restored and pinned by tests/unit/skill-shelf/progress-sidecar.test.ts before the dedupe feature re-landed on top.

### Housekeeping

- Skills reference material moves to the parent folder (2b026bc) with reference paths updated (49606cd).

## v0.6.5

Bumped from v0.6.4 — the composer's shelf finder learns to answer mid-draft and markdown documents keep their cards after an update.

### Features

- **The Line Trigger** (e960f19, ADR-0014) — the composer's `?` shelf finder fires at the start of ANY line, not only line one, so boilerplate can be pulled from the shelf below typed prose (`?adr, spec + task`); the term splitter accepts `,` and `+` alongside `;` and whitespace, client and server in lockstep. Run mode (`!`) stays draft-scoped by design. Tests: tests/unit/prompt-trigger.test.ts (ADR-0014 describe), tests/unit/prompts-db.test.ts (widened parity fixture).
- **The Markdown Cards** (b1bb0b6, ADR-0013) — inside the expanded FilesEditedCard, created markdown renders first as a two-per-row card grid (MD badge, basename, directory, counts) before the flat list; clicking opens the file through the transcript's file-link pipeline. Tests: tests/unit/files-edited-card.test.ts.

### Bug fixes

- **Updated markdown keeps its card — The Updated Markdown Incident** (67fa90b, ADR-0013 v2) — the original `deleted === 0` heuristic dropped a markdown file from the card grid on any turn that edited it after creation, burying the most recently changed document in the flat list. Amended rule: a card is a `.md` path with a real content change (added > 0 OR deleted > 0); the card now shows symmetric +/− count chips. Tests: the "UPDATED markdown rides the grid too" / "pure-deletion markdown" / "metadata-only" block in tests/unit/files-edited-card.test.ts (shown red before the fix).

## v0.6.4

Bumped from v0.6.3 — the turn-usage surface stops under-counting: the provider's exact total becomes the headline and the detail rows always sum to it (The Exact Total, ADR-0012).

### Features

- **Turn usage trusts the provider's exact total** (24ff847, ADR-0012 D1) — the token-usage shape carries the wire totalTokens (safe positive counts, copied verbatim, never synthesized), turnUsage() aggregates it all-or-nothing (D3), and the pill + popup headline show it; the bucket sum stays as the fallback. Fixes a 48% under-count against DSH's own pill on providers that fold cached input into the total without a cache bucket (zai/glm-5.3-flash: 11,507 shown vs 22,259 billed). Tests: tests/unit/dsh-events-usage.test.ts and the turn-grouping "the exact total" block.
- **Implied cached-input row** (24ff847, ADR-0012 D2) — when the provider's cache bucket is absent, the popup derives the unitemized remainder (total minus output minus input minus cache-write) as a marked "~ implied" row, so detail rows sum exactly to the headline; copy localized across en/zh/id/es with the parity gate (messages-parity.test.ts). Tests: tests/unit/turn-usage-panel.test.ts (three display shapes).

### Bug fixes

- **Usage pill double-count corrected** (24ff847) — a turn whose cache buckets overlapped the prompt total previously showed the bucket sum (10,479 for a 5,479-token turn); the pinned expectation in chat-components.test.ts was updated with the fix.

### Housekeeping

- dsh pin moves to 0.2.1-alpha.1 (package.json webVersion, 827add2); the DSH jump impact analysis lives in ADR-0012 section 2 fact 8: no host-side usage-accounting change in the jump.
- Spec discipline note: ADR-0012 shipped with its full spec set (PRD, Tasks.md, Tasks.json twin, karpathy-context) under dev/specs/2026-10/.

## v0.6.3

Bumped from v0.6.2 — the synced pair survives a busy 3080, first-run npx downloads are no longer silent, and the dsh pin moves to 0.2.0-rc.1.

### Features

- **`dsi dsh --port <n>` forwards to the host half** (a5d5b5b) — when 3080 is held by a `dsh web` this CLI does not own (another live conversation floor), the preflight no longer kills it; the forwarded flag goes to `dsh web` untouched and DSI follows via `DSH_BASE_URL`, so the page dials the host wherever it landed (`bin/dsi.mjs` `hostPortFromArgs`, `runSyncedPair`).
- **First-run npx download heads-up** (a5d5b5b) — a new pinned dsh installs for minutes with zero output when piped through the token watcher; the CLI now probes the `_npx` cache (`dshPackageCached`) and prints a heads-up before spawning the host.
- **dsh pin 0.1.7-rc.2 → 0.2.0-rc.1** (a5d5b5b, `package.json`) — the Model Gate release; impact analysis in `dev/kb/releases/2026-09-29`.

### Bug fixes

- **Orphan detection covers the npx-published launch** (a5d5b5b) — the real argv shape is `node …/_npx/<hash>/node_modules/.bin/dsh web`, matched by neither `lib/bin.js` nor the npx shims pattern; a new orphan pattern stops the preflight from restarting over it.
- **Prompt textarea refocus after a tag-chip toggle** (a5c3f04) — toggling a tag chip stole focus from the prompt; the strip refocuses the textarea.

### Housekeeping

- File editor host scaled down to zoom 0.85 (ee4d7e1); Model Gate release notes added under `dev/kb/releases/`.

## v0.6.2

Bumped from v0.6.1 — the plugin rack survives duplicate catalog ids and the resource shelves are refreshed.

### Bug fixes

- **Duplicate catalog ids no longer crash the rack** (eff3e4f) — the catalog can list two distinct plugins under one id (e.g. `dsh-deepresearch` by omdsh-dev and havingautism), and keying rows by `plugin.id` threw `each_key_duplicate`; rows now key by the engine row number `plugin.n`, pinned by the duplicate-id regression test in `tests/unit/plugin-rack-panel.test.ts`.
- **Tighter rack rows** — rack-row vertical padding trimmed (0.3rem → 0.12rem) so the numbered list scans cleanly.

### Housekeeping

- `plugins-reff.md` and `skills-reff.md` refreshed: sequential numbering, a new `open-design` skill entry, and the plugins shelf trimmed to the installed pick (`dsh-agent-teams`).

## v0.6.1

Bumped from v0.6.0 — the Plugin Rack bounce is fixed for real and the rack reads like a list.

### Features

- **Busy verbs spin, the panel rides the bounce by itself** (dc69965) — a running plugin verb shows a spinner on its rack row and the panel auto-follows a restart bounce instead of needing a manual refresh; stale i18n keys dropped from all four catalogs (en/es/id/zh), pinned by `plugin-rack-panel.test.ts`, `restart-chain.test.ts` and `plugin-i18n-parity.test.ts`.
- **Rack rows number like a list** (161ee8d) — rows render as `1.` `2.` `3.` with a snug gap, so the rack scans like an ordered list (`PluginManagerRackRow.svelte`).

### Bug fixes

- **The bounce comes back** (9501315) — the post-install restart had gone silent: pkill's pattern match missed the real listener, so the bounce now sweeps the port listener itself, restores dev-mode fidelity (the dev server restarts as dev, not prod), and writes a chain journal of every restart step; `restart-chain.test.ts` grew 57 lines of regression pins.
- **Bounce detects the dev floor in the process table, not the env** (26fe77d) — dev detection read an env var the relaunched process never had; `bin/dsi.mjs` + `bin/lib/plugin-chain.mjs` now find the dev floor by inspecting the process table, pinned in `dsi-plugin-chain.test.ts`.
- **Reload verb rebuilds the snapshot** (8958275) — reload re-read a stale cache, showing pre-reload rows; the verb now rebuilds the snapshot from disk and `plugin-rack-panel.test.ts` pins it. `plugins-reff.md` updated to match.

### Housekeeping

- Stray `tmp/commit-msg.txt` scratch file dropped (642b396).

## v0.6.0

Bumped from v0.5.38 — The Plugin Rack wave: plugins install through dsh and restart through dsi, `/dsi-plugins` joins the slash menu, and markdown grows real external links.

### Features

- **The Plugin Rack (W1–W4)** (0381eb0, 4ccc5ad, 9e03af1, e22eaa3, 50ebc7d; ADR 2026-09-27) — plugins become a managed shelf: a rack engine (`rack.mjs` + `src/lib/server/plugins/engine.ts`) owns install/uninstall with the manifest as the uninstall authority (D4); `/api/plugins/{apply,reload,snapshot}` wire it to the wire; `/dsi-plugins` joins the slash menu and command help (abbf5b4); the PluginManagerPanel gives the rack a two-tab chrome — install vs uninstall — with per-row state, snapshot/search/capture toolbar (92a4e2f), rows opening the repo and creator profile (885330d), and a hard-reload-surviving active tab (1c723cc). Proven by `plugin-rack-engine.test.ts`, `plugin-rack-macro.test.ts`, `plugin-rack-panel.test.ts`, `plugin-rack-panel-edges.test.ts`, `api-plugins-*.test.ts`, `dsi-plugin-chain.test.ts`, `plugin-i18n-parity.test.ts`.
- **Skill shelf reorganization** (6da530a, 58dbed5, 92f4b12) — the skills panel splits into Header/Actions/Tabs components on the shelf-chrome pattern, renamed to the SettingsSkills* family.
- **Bare-URL autolink + external host icons** (416f7e4) — a bare http(s) URL in any transcript renders as a hardened anchor: display text is origin+path, the href keeps the full query/hash, and every external link gains its host favicon (Google s2 service); pinned by six new cases in `markdown.test.ts`.
- **Whole-URL code spans render as links** (2251847) — a code span that is entirely one http(s) URL upgrades to the icon'd external link; code that merely contains a URL stays literal (tool-payload rule holds).
- **README filled out** (e7e1321) — plain-language paragraphs for autocomplete (`?`), macros (`!`), the prompt/plugin/skill managers, the multi-tab terminal, and the workspace explorer.

### Bug fixes

- **Slash-menu tests stale after the 9th gesture** (e93b519) — `pluginrack` (`/dsi-plugins `) joined `MENU_GESTURES` at index 5 without the tests following; the ladder, counts (8→9), `@mention` index and highlight offsets re-synced to the ADR D1 contract — 25/25 + 26/26 green, full suite 4,536.
- **Markdown angle-bracket destinations** (152aecb) — `[label](<path>)` destinations sanitize to bare paths instead of leaking the wrapper.
- **Favicon service reliability** (2251847) — DuckDuckGo's ip3 icon service (TLS failures, wrong marks) replaced with Google s2 favicons, verified returning the true GitLab mark.

### Housekeeping

- Coverage lifted to the 80% per-file floor across 8 files (fdee648); `api-plugins-reload-route` and `restart-chain` unit tests added (e5dfd90); committed tmp scratch files dropped (9e73db4, 401e1b1, 8a8f9c3, e4d74cf); intentional `state_referenced_locally` warnings silenced (f621a05).

## v0.5.38

Bumped from v0.5.37 — the Fullpath Bow file-link wave lands, the editor moves to monaco 0.57, and the workspace image preview is re-rooted on the local filesystem.

### Features

- **Fullpath Bow — file-link intents** (6895fdb, 5ee7c9a, aa4dbfb, d9238cd) — transcript file links resolve against the workspace root before the existence gate (tilde/unexpanded roots included), gain inline extension icons, and open intents reveal the deep explorer tree row (ADR 2026-09-26 D1–D3); proven by headed Playwright runs and operator regression tests.
- **monaco-editor 0.55.1 → 0.57.0** (554ed34) — dependency and pnpm override bumped; `monaco-worker-decls.d.ts` restores the esm worker entry typing 0.57 dropped; svelte-check identical to baseline, vitest and build green.

### Bug fixes

- **Workspace image previews broken** (4f22323) — the host's `readBytes` wire contract changed under the untouched route (range → options + multipart receipts, 0.1.7-rc.2), starving the `<img>`. The route now reads the workspace filesystem directly, contained to the root (.. walk → 403) — a read-only local GET never needed the RPC hop; regression-pinned by the rewritten `workspace-file-bytes-route.test.ts` (8 cases).
- **Git-watch double ring** (a765260) — stability confirmation collapses the FSEvents two-window double ring; one bump per git op.
- **35 svelte-check type errors** (29d113e) — all in test files (FakeES interface, self-referential mock editor, `it.each` typing, mount props); fixed with no test-intent change, verified error-list-identical on unrelated files.
- **Yaml worker console noise / crash** (9309afc, 1ff604b, 51a886f, 3bda4c2, 4cb94fd, 8f07f01) — the monaco-yaml worker boot race silences its `Missing requestHandler` noise, no-op base-feature providers stop doomed worker calls at the source, monaco 0.56's uncaught worker throws disable yaml validation, the 0.55.1 override restores full language services, and `.yaml/.yml` finally serves as plaintext editors (monaco-yaml protocol incompatible with installed monaco).
- **Unrenderable mermaid blocks** (6ac2685) — fence styles, a reserved Box alias, and lexer-hostile message text fixed; full parse sweep added.

## v0.5.37

Bumped from v0.5.36 — the chat → composer reorganization lands whole: source tree, tests, and dev-docs now agree on one component map.

### Features

- **File link raw-href seam** (addd926) — transcript file links open with the `#L` anchor line jump, user-bubble parity with assistant bubbles, and explorer highlight on open; manual-verify artifacts kept out of the repo (0f57020 keeps only the verify script).
- **dsi-bump-up skill** (9edadd8) — the vrelease ritual (version bump, releases.md section, commit+push, dsi-sync mirror) is now a repeatable skill instead of tribal memory.

### Bug fixes

- **File link dot-dot traversal probe** (f83adf6) — the dot-dot fast-fail now runs inside the existence gate, so direct traversal paths no longer fire a probe fetch.
- **Stale coverage excludes after the component moves** (5d37eef) — `vitest.config.ts` still excluded `composer/TokenCounter.svelte` and `composer/StripTagChips.svelte` at their pre-move paths, so the 80% per-file coverage floor silently re-measured files it was decided not to measure. Excludes now point at `composer/sibling/` and `composer/menu/suggest-strip/`.

### Refactoring

- **components/chat → components/composer** (3299ec3, 42311f3, e069d8e, ca25bff, de1c2e3) — the flat `chat/` namespace is gone: attachment components into `composer/attachment/`, SlashMenu + suggest-strip into `composer/menu/`, six sibling components into `composer/sibling/`, PromptInput renamed Composer; every importer updated.
