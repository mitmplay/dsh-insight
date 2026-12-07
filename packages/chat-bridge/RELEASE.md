# RELEASE — @deepseek-insight/chat-bridge

## 0.1.0

First publish — ADR-0102 D5 (The Door Learns the Names, 2026-12-07). Exports both spellings
(`./*.ts` → `src/`, `./*.js` → `dist/`); `files` ships `dist` + `src` + this file + `README.md`.
Nothing in `src/` changed: the same nine modules the bots have always bundled (ADR-0098 D1) are now
also installable as compiled JavaScript, so the `dsi` launcher's `--tg` door can import `parseBots`
instead of copying the settings shape. Pinned by `tests/manifest.test.ts` and
`tests/publish/manifest.test.ts`.
