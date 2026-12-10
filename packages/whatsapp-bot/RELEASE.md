# RELEASE — @deepseek-insight/whatsapp-bot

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
