# RELEASE — @deepseek-insight/telegram-bot

## 0.3.0

2026-12-06 — **many bots per floor** (ADR-0100, waves `f6e6d633`, `b3058a56`, `c49c7dae`; merged into main `f57b7bc4`). One Telegram token = one process, found by declaration like the first; a floor runs up to seven. Publish is **operator-gated** — never run from an agent turn.

- **`telegram.bots[]`** (`packages/chat-bridge/src/bots-config.ts`, D1) — `{name, botToken, allowUserIds, agentPreset?, cwd?}` per bot; a settings file with no `bots` key is the one-element `default` alias, parsed exactly as before (numeric-string ids coerced). Dies loud naming the bot on a duplicate name, a duplicate token, a missing token / allow-list, a bad name (`^[a-z][a-z0-9-]{0,31}$`), an empty list. Pinned by `tests/bots-config.test.ts` (14).
- **`--bot <name>` on every verb** (`floor-cli.ts`, `floor-plan.ts`, D2) — `floor on|off|status [--bot name]`. A named bot is spawned as `node dist/index.js --bot <name>`, answers on `4k92`…`4k97` (the default bot keeps `4k90`; WhatsApp's `4k91` is skipped — `slot.ts` `BOT_SLOTS_PER_FLOOR = 7`), keeps its own chat map (`~/.dsi/telegram-chats.<name>.json`) and log (`~/.dsi/logs/telegram-bot-<k>-<name>.log`), and reports `bot` in its status body. Bare `floor on` is byte-identical to 0.2.1's spawn.
- **An unambiguous kill** — `off --bot <name>` requires that name on the pid's command line, and the default bot's `off` requires none; one bot's `--off` can never take the other's process. The one-token rule is per bot: another floor running the *same* bot refuses, a different declared bot does not.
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
