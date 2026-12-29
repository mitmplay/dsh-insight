# @deepseek-insight/chat-bridge

The platform-neutral half of the floor's chat bots (ADR-0098 D1): a typed `/api/dsh/*` client, the
chat map, the turn loop, slot arithmetic, the status listener and the floor planners. It knows how to
talk to a DSI floor; it knows no messenger. Telegram lives in `@deepseek-insight/telegram-bot`,
WhatsApp in `@deepseek-insight/whatsapp-bot` — both are thin faces over this bridge.

## Two spellings, two readers (ADR-0102 D1/D5)

| Export | Resolves to | Who imports it | Why |
|---|---|---|---|
| `@deepseek-insight/chat-bridge/<module>.ts` | `src/<module>.ts` | the bots, at build time | `scripts/bundle-bridge.mjs` compiles the bridge from source and stows it inside each bot's `dist/` — the bot tarball never depends on this package |
| `@deepseek-insight/chat-bridge/<module>.js` | `dist/<module>.js` | the plain-Node launcher (`bin/lib/telegram-door.mjs` in the `dsi` package) | Node refuses to strip types under `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, ADR-0093 D8) — the launcher needs real JavaScript |

The one contract both readers share is `parseBots(doc, 'telegram')` in `bots-config` — the function
that answers "which bots are declared?" from `~/.dsi/settings.yaml`. Import it; never copy its key
names (RCA 2026-12-07, *The Door That Kept the Old Names*).

`crid.ts` is the CRID base (ADR-0154 D1–D3): `cleanCrid` (the one cleaner — `chat-map.ts` re-exports it), `cridTag`,
`cridTagFor({ id, channel })` (the tag a prompt's line and the bot's log line both carry — a Telegram id verbatim, never cleaned), `cridLine({ id, channel, botName, scope })`, `withCridLine` and `telegramCridId(chatId, messageId)` — the first line of
every prompt on both doors. Pure: it imports nothing.

`voice-note.ts` is the heard voice note (ADR-0126 D1–D6; ADR-0156 D5 names the flag): `transcribeVoice`, `resolveVoiceSettings`, `voiceStatus`, `findWhisperBin`, `resetVoiceProbeCache`, `voiceNoteLine`, `voiceReplyText(st)` (the `/voice` reply — takes the STATUS a door's seam produced, never the settings), and the constants `VOICE_ENABLE_HINT`, `VOICE_INSTALL_CMD` (the one spelling of `dsi dsh --voice`), `VOICE_MAX_S`, `VOICE_BUDGET_MS`, `DEFAULT_MODEL`, `WHISPER_BINS`, `VOICE_TMP_PREFIX`, `VOICE_TMP_STALE_MS`. The only module that names the engine binaries; the doors import it through `@deepseek-insight/chat-bridge/voice-note.ts` and the launcher through `@deepseek-insight/chat-bridge/voice-note.js`.

```js
import { parseBots, BotsConfigError } from '@deepseek-insight/chat-bridge/bots-config.js';
const bots = parseBots(yaml.parse(text), 'telegram'); // BotSpec[] or throws BotsConfigError
```

## Build, test, publish

- `pnpm run build` — `tsc -p tsconfig.build.json` → `dist/*.js` (nine modules). `dist/` is gitignored;
  `prepack` rebuilds it.
- `pnpm test` — builds, then vitest. `tests/publish/manifest.test.ts` is the pack gate (`npm pack --dry-run`:
  every `dist/*.js` + `src/*.ts` + both docs, nothing from `tests/`), the `publint` gate, and the
  release gate (`RELEASE.md`'s first heading == `version`).
- Publish is **operator-gated** (ADR-0093 D5): `prepublishOnly` = typecheck → test → publint.
  `RELEASE.md` records each version; the first `##` heading is the version.
