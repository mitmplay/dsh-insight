# Telegram command menu — one list, three jobs

Date: 2026-12-03 · Scope: `packages/telegram-bot` · Size: small change

## Intent

The Telegram client's `/` menu shows stale commands left by an older bot that used the same token. The bot never declares its commands (no `setMyCommands` anywhere), so Telegram keeps serving the old list. Goal: the menu shows exactly the README's **Commands** table, and can never drift from it again.

## Goals / non-goals

- Goals: menu == README table; one source of truth for the command list; no manual BotFather step.
- Non-goals: changing what any command *does*; per-chat or per-language command scopes; a menu button.
- Anti-goal: a fourth hand-maintained copy of the list.

## Approaches considered

| | What | Trade-off |
|---|---|---|
| **A — one list, three jobs (picked)** | `src/commands.ts` exports `COMMANDS`; it feeds the menu push, the unknown-command hint, and a README-pinning test | One new module |
| B — hardcoded push | array inline in `index.ts`, `setMyCommands` at boot | 4th copy, drifts again |
| C — A + `floor commands` re-push | subcommand to re-push without restart | unneeded; boot covers it |

## Decisions

- **D1 — `COMMANDS` is the source.** `src/commands.ts`: `{ command: '/id', description: string }[]`, ordered like the README. A short alias for `/N` is a regex, not a menu entry.
- **D2 — push on every boot.** In `main()`, before `bot.start`: `await bot.api.setMyCommands(COMMANDS)` (default scope = every chat, replaces the stale list). Failure is logged as one line and does **not** stop the bot — the menu is cosmetic, bridging is not. Rejected: make it fatal (a Telegram hiccup would take the bridge down).
- **D3 — `/N` as one row.** Menu lists `/1` with description `answer the pending question with option 1 (/2, /3 …)`. Rejected: nine rows (menu spam) or none (undiscoverable).
- **D4 — hint generated.** The `unknown command — …` reply is built from `COMMANDS` + `/N`, so adding a command updates the hint automatically.
- **D5 — README pinned by test.** `tests/commands.test.ts` parses the README **Commands** table and asserts it equals `COMMANDS` (names + descriptions). README stays hand-written prose elsewhere; only the table is pinned.
- **D6 — router stays a `switch`.** A test asserts every entry in `COMMANDS` gets routed (its name never yields the unknown-command reply). Keeps the pure router untouched.

- **D7 — `/skills` is the 7th row.** Added by the sibling design `2026-12-03-telegram-skills-command-design.md`; the two ship together.

## What does NOT change

Router behaviour, allow-list gate, attachments, status listener, floor CLI, the `/N` regex, ADR-0090/0091 contracts.

## Left to the builder

- Exact wording of descriptions (≤256 chars, Telegram's limit) — mirror README's *What it does* column.
- Whether `setMyCommands` sits inline in `main()` or behind a tiny `pushCommandMenu(bot)` seam for a test; either is fine, prefer the seam so the push is unit-tested with a fake `api`.

## File map

- add `packages/telegram-bot/src/commands.ts`
- edit `packages/telegram-bot/src/index.ts` (import, hint string, boot push)
- edit `packages/telegram-bot/tests/commands.test.ts` (README pin, router coverage, push seam)
- edit `packages/telegram-bot/README.md` (Commands table wording; one line noting the menu is pushed at boot)
