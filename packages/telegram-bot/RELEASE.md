# RELEASE — @deepseek-insight/telegram-bot

## 0.1.0

First publish, created for ADR-0093 (*The Bot Ships Alone*, 2026-12-03). Publish is **operator-gated** — never run from an agent turn. The agent's gates are `npm pack --dry-run --json`, `publint` (`pnpm lint:package`) and the bin dry run, all pinned by `tests/publish/`.

- D1 — a second package, `@deepseek-insight/telegram-bot`, installed on its own (`npm i -g`); never a dependency of `@deepseek-insight/dsi`, which never learns the bot exists.
- D2 — the tarball is the source tree: `files` = `src`, `bin`, `README.md`; no `dist`, no build step, no `tsx` — Node >= 22.19 strips the types itself.
- D3 — the bin is `dsi-telegram <status|on|off> [--slot k]` (bare = status); `pnpm --dir packages/telegram-bot floor …` is the checkout spelling of the same `floor-cli.ts`.
- D4 — `floor on` spawns `process.execPath <PKG_ROOT>/src/index.ts` with no loader flags, so it works from an npm install as well as a checkout; `--off`'s pid verification is untouched.
- D5 — own semver from 0.1.0, recorded in this file; the first `## ` heading is pinned to `package.json` by test (the container-base 0.3.3 lesson).
- D6 — the `dsi-telegram` skill names both spellings in prose; there is no layout detection in a command line.

