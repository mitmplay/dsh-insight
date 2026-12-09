# Bot presets, birth registry and `bot` badge — design

Date: 2026-12-09
Status: drafted from the brainstorming conversation; awaiting operator approval

## Intent

DSI has two side doors, the Telegram bot and the WhatsApp bot. A session born from
either door is indistinguishable today from one started in the DSI UI. The operator
wants three things:

1. One identity for both doors: the `telegram-ops` preset is renamed to `bot-ops`, and a
   second preset `bot-coder` carries the ASDLC and RCA skills.
2. A session created by `/new` in Telegram shows a plain `bot` badge in DSI. The bot
   does not title it; the harness names it after the first message, as for any session.
3. Telegram's `/new` takes an optional `--coder` flag that builds that one session from
   `bot-coder`.

## Why

- The operator works in Telegram away from the desk and needs to see at a glance, in the
  DSI sidebar, which conversations came in through a bot.
- A title prefix written by the bot would pin the title: the harness treats a rename as a
  user rename and stops automatic title generation (`SessionTitleSource.kind: 'user'` in
  `@deepseek-ai/dsh-session-title`). That is why the mark is a badge and not a title.
- Two presets let a chat choose between a general ops assistant and one built for the
  repo's own planning and post-mortem flow.

## Goals

- Rename `telegram-ops` to `bot-ops` with no behaviour change.
- Add `bot-coder`, sealed like `bot-ops`.
- `bot` badge on bot-born sessions in the sidebar row and the open-session header.
- `/new --coder` in Telegram for one session only.

## Non-goals

- No title prefix on any session.
- No harness (DSH) change. The session-create call has no door field and none is added to the harness wire; the DSI route reads `door` from the body.
- No badge text naming the door (`bot-telegram`); the badge says `bot`.
- No way to badge sessions that already exist.

## Anti-goals

- A session started by hand in the DSI UI with `bot-ops` or `bot-coder` selected shows
  NO badge. The preset must never be the badge trigger.
- `/new --coder` must not change the chat's default preset.
- `bot-coder` sessions must not see global skills (`~/.agents/skills`, `~/.dsh/skills`,
  project roots).

## Decisions

| # | Decision | Source |
|---|---|---|
| D1 | `telegram-ops` is renamed `bot-ops`. | operator |
| D2 | New preset `bot-coder`: `dsi-adr`, `dsi-spec`, `dsi-task`, `dsi-rca`, `dsi-spcheck`, plus a marker skill. Sealed. | operator (sealed); skill list is the author's proposal, to be confirmed on approval |
| D3 | The `bot` badge marks sessions born from a side door, and nothing else. | operator |
| D4 | The mark is a DSI-side birth registry, not the preset and not the bots' chat maps. | author's proposal, agreed |
| D5 | The registry records which door (`telegram` or `whatsapp`). | author's proposal, agreed |
| D6 | `/new --coder` builds that one session from `bot-coder`; the chat default is untouched. | operator |
| D7 | WhatsApp gets the same optional `agentPreset` setting as Telegram, and its `bots`/settings bind it to `bot-ops`. | operator |
| D8 | Existing sessions stay unbadged. | author's call, stated |
| D9 | `bot-coder` sessions cannot call `dsi-sync` or `dsi-bump-up`. This is absence of the skill, not enforcement: the session keeps bash and fs and could run the same git push by hand. | operator, agreed; scope is the author's call |
| D10 | The two presets keep the full plugin list of today's `telegram-ops` row (persona, agent-instructions, time-context, bash, fs, fs-search, skill-filesystem, tool-skill, compaction). | author's call, from the builder check |
| D11 | `tool-dispatch` (`@local/dsh-tool-dispatch`, hard-wired to `me: whezagl-bot`) stays in `bot-ops` only and is left out of `bot-coder`. | author's call, operator agreed |
| D12 | `bot-coder` gets its own persona prefix; `bot-ops` keeps today's persona text. | author's call |
| D13 | `brainstorming` is copied into the `bot-coder` folder too, because `dsi-spec` invokes it and a sealed session cannot load it from the global roots. | author's call, from the builder check |
| D14 | Sessions already recorded with `telegram-ops` are not migrated. After the rename the operator sends `/new` in each Telegram chat so the chat moves onto `bot-ops`; the old sessions stay readable in DSI, unbadged. | author's call |

## Approaches considered for the mark

1. **Title prefix written by the bot** — rejected: pins the title, so the first message
   never names the session.
2. **Badge keyed on the preset name** (`bot-*`) — rejected by D3/anti-goal: a UI session
   with the preset selected would be badged too.
3. **DSI reads the bots' chat maps** (`~/.dsi/telegram-chats.<name>.json`) — rejected:
   `/new` overwrites the chat's entry, so every earlier session in the chat loses its mark.
4. **Origin field in the harness** — rejected for now: a DSH change, a release, and an
   upgrade on DSI's side.
5. **DSI birth registry** — chosen.

## How it works

### Presets

- The presets are defined in the linked local bundle
  `~/agentic-ai/strata-poly/telegram-presets` (`cordis.patch.yml`, registered in
  `~/.dsh/profiles/web/package.json` as `@local/dsh-telegram-presets`). That is outside the
  DSI repo and is touched by this work.
- Today's row carries, besides the seal: a persona prefix that says "reached over Telegram",
  and the `tool-dispatch` plugin hard-wired to `me: whezagl-bot` with peer `relaywizard-bot`
  (ADR-0101, "mounted ONLY here"). Per D10-D12 the two presets share the rest of the list.
- `bot-ops`: same definition as `telegram-ops` under the new name; its sealed skill folder
  moves from `~/.dsi/skills/telegram-ops/` to `~/.dsi/skills/bot-ops/`. The `ops-marker`
  skill text names the preset and is updated.
- `bot-coder`: a `skill-filesystem` row with `includeDefaultRoots: false` and
  `customSkillDirs: [~/.dsi/skills/bot-coder]`, holding copies of the skills in D2 and a
  marker skill in the `ops-marker` pattern. Copies, not links: a sealed folder is a
  photocopy under ADR-0089, and a skill edit must be swept into it like any other copy.
- `~/.dsi/settings.yaml`: the `whezagl-bot` entry's `agentPreset: telegram-ops` becomes
  `bot-ops`.

### `/new` and `--coder`

- Telegram `/new` parses its argument: none → the bot's configured preset; `--coder` →
  `bot-coder`; anything else → a one-line usage reply, no session created.
- Only that session is built from `bot-coder`. The chat map's preset is not written.
- A session created by a first message (no `/new`) uses the bot's configured preset, as today.
- The Telegram command menu entry for `/new` gains the flag in its description. `COMMANDS`
  in `packages/telegram-bot/src/commands.ts` stays the one home; the README table follows,
  pinned by its test.

### Birth registry

- `POST /api/dsh/sessions` (`src/routes/api/dsh/sessions/+server.ts`) accepts an optional
  body field `door`, one of `telegram` | `whatsapp`. Any other value is a 400 `bad-door`.
- The UI does not send `door`. On the create route `door` is attributed, not authenticated:
  like every `/api/dsh/*` route except the two guarded ones (`turn`, `file`), this route
  trusts `127.0.0.1` — it has no bridge-token guard (verified 2026-12-09: a POST with `door`
  and no bearer was accepted; see KB `dev/kb/telegram/telegram-bridge.md`, open question).
- On a successful create with `door`, DSI appends `{sessionId, door, createdAt}` to a
  registry file `~/.dsi/session-births.json` under `~/.dsi/`. The file is written atomically (temp file, then rename),
  the pattern `settings-document.ts` already uses.
- If the registry write fails the create still succeeds and the failure is logged on one
  line: a badge must never stop a session from being born.
- Entries are never removed by hand. A session deleted in the harness leaves a harmless
  orphan entry that matches no row.
- The session list and the open-session read join the registry by session ID and expose
  `birthDoor` on the session object the UI receives. The join lives in one server-side home,
  `SessionDirectory.listSessions`, which both the list and the open session read through.

### Badge

- A session with a registry entry (a set `birthDoor`) shows a `bot` badge. The text is `bot` for both doors.
- Placement: the sidebar row (`RowSessionItem.svelte`) and the open-session header
  (`SidebarSessionOpen.svelte`).
- The badge goes through the i18n catalogs (`en`/`zh`/`id`/`es`) like every other UI string.
- `agentPreset` is not read for the badge.

## Consequences

**Gains**
- Bot-born sessions are visible at a glance in the sidebar.
- Titles keep working as normal: the first message names the session.
- One preset vocabulary for both doors, and a second blueprint for repo work over Telegram.

**Accepted give-ups**
- Sessions born before this change are unbadged.
- The registry is a second store next to the session list; it can drift only by orphans.
- A badged session forked from the UI: the child is not registered, so it is unbadged.
- `bot-coder` sessions cannot release, publish or mirror the repo.

**What does not change**
- The harness, its wire, and its session records.
- Titles and title generation.
- `/ws`, `/status`, `/cancel`, `/skills`, `/N`, group mention routing.
- The WhatsApp command set (`/new` there takes no flag).

**Extra give-up from D7**
- A WhatsApp bot on `bot-ops` owns a dispatch tool whose identity and peer are Telegram
  usernames, so dispatch from a WhatsApp session does nothing useful. Re-pointing the dispatch
  tool per door is its own task.

| D15 | The `bot-ops` sealed skill folder also contains a copy of `browse-url`. | operator |
| D16 | A WhatsApp session on `bot-ops` therefore carries the Telegram persona text and the dispatch tool wired to `me: whezagl-bot`. Accepted, not fixed here. | author's call, from D7 + D11 |

## What the builder must verify, not assume

- `browse-url` only works when the session holds the `mcp__browse__*` tools. Whether a preset's
  sessions get the browse MCP connection that `dsi-browse-setup` wires into the DSH profile
  was not determined while designing. Verify it on the live floor with a `bot-ops` session
  before calling D15 done; copying the skill alone may not be enough.


- How the harness treats a session whose recorded preset id (`telegram-ops`) is no longer in
  the roster: whether its seal still holds on the next prompt, or it falls back to the default
  preset. The registry code reads "selections no longer in the roster", but what the seal does
  was not determined while designing. Verify on the live floor right after the rename, before
  any old session is resumed from Telegram. If the seal is lost, D14 is the answer and must be
  stated in the operator's migration note.

## Left to the builder

- Registry file name and exact shape; the atomic-write helper to reuse.
- The server-side module that owns the join and its read path (list and open session).
- Badge styling, matching the existing badges in the same components.
- Whether the chat-bridge `DsiClient.createSession` gains `door` as a third argument or
  an options object. (Decided at implementation: a third argument.)
- Test placement (vitest for packages and server, Playwright for the badge).

## Follow-on, outside this design

Per DSI's AGENTS.md this work is non-trivial and goes `dsi-adr` → `dsi-spec` → `dsi-task`,
with execution handed to a new session. This document is that flow's input.

## Naming amendment (2026-12-09, at spec time)

Rows already carry an `origin` field (`'subagent'` / `'side'`). The request field is therefore `door` and the row field `birthDoor`; the registry file is `~/.dsi/session-births.json`. Where this document says `origin` for the new mark, read `door` / `birthDoor`. Spec: `dev/specs/2026-12/2026-12-09 - The Birth Mark/`.

## Files inspected for this design

- `packages/telegram-bot/src/index.ts` (`newSession`, `/new` handler, lines 232-235, 497-503)
- `packages/telegram-bot/src/commands.ts` (COMMANDS)
- `packages/whatsapp-bot/src/index.ts` (three `createSession` calls)
- `packages/chat-bridge/src/dsi-client.ts` (`createSession`), `bots-config.ts` (`chatMapPathFor`)
- `src/routes/api/dsh/sessions/+server.ts`, `src/routes/api/dsh/session/[sessionId]/rename/+server.ts`
- `src/lib/components/sidebar/session-list/RowSessionItem.svelte` (preset is passed on click, never shown)
- `~/.dsi/settings.yaml` (`telegram.bots[]`, `whatsapp:`)
- `~/.dsi/skills/telegram-ops/ops-marker/SKILL.md`
- `~/.dsh/profiles/web/package.json` (`@local/dsh-telegram-presets` link)
- `dev/kb/telegram/telegram-bridge.md` (*Many bots*)
- `@deepseek-ai/dsh-session-title` types (`SessionTitleSource`), `@deepseek-ai/dsh-api-session-controller` types (`SessionCreateRequest`)
- Session record `session-21d211a9-f481-4e94-bc16-8a086befb8cb`: title `bot-whezagl` (user-pinned), `agentPreset: telegram-ops`
