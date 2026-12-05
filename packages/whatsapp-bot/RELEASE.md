# RELEASE — @deepseek-insight/whatsapp-bot

## 0.1.1

Patch (2026-12-05): **README only — the Setup chapter rewritten to the shipped truth and for a first-time reader** (`272965d9`). No code changes; the npm page of 0.1.0 showed the stale setup. Publish is **operator-gated**.

- `allowJids` takes **plain phone numbers** (quoted; `+`, spaces and dashes tolerated; the long `…@s.whatsapp.net` form still accepted) — the 0.1.0 README showed only the JID form. The trap is now written down: an unquoted number is read by YAML as a number and silently ignored (`index.ts` reads `string` entries only).
- **Pairing mode is the normal first path**: an empty list boots, `/id` answers before any check, everything else is `Not authorized.` — the 0.1.0 README claimed the opposite order ("the gate comes first").
- The steps follow what you actually do — settings → install → QR → `/id` → add yourself → **restart** (settings are read once at boot) — with a sample `/id` reply; the checkout spelling moved to its own developer step.
## 0.1.0

2026-12-05 — first version, created for ADR-0098 (*The Second Side Door*, waves 2–4). Publish is **operator-gated** — never run from an agent turn. The agent's gates are `npm pack --dry-run --json`, `publint` (`pnpm lint:package`) and the bin dry run, pinned by `tests/publish/`.

- **D2 — the engine is Baileys 7.0.2** on the operator's own number (a WhatsApp Web session), paired once per floor by QR. Risk R1 closed: `whatsapp-rust-bridge@0.5.4` installs and its wasm computes on darwin-arm64 (pinned by the manifest test). pnpm `allowBuilds` is `false` for `baileys` and `protobufjs` — neither install script is needed.
- **No `browser` override.** Announcing the Desktop sub-platform (`Browsers.macOS('Desktop')`) drew an immediate `428` from the server at registration, 5 of 5 times on 2026-12-05; the stock client identity pairs (QR in ~1 s). Comment in `index.ts` `connect()`.
- **D4 — presence, not edits.** `presence.ts` sends `composing` every 8 s while a turn runs; the reply is one final message (chunks for long answers, the first quoted to the operator's message).
- **D6 as amended (R2) — text-only, escaped markers.** Baileys 7 has no formatting-range payload; `markdown-whatsapp.ts` writes WhatsApp's markers and backslash-escapes `* _ ~` and backticks in every text leaf outside code (BC-6). The splitter is marker-aware: styles and fences close at a chunk edge and re-open at the next, no cut inside an escape or a surrogate pair; 4 000 characters per chunk, markers counted.
- **D3 — identity is the JID**; `whatsapp.allowJids`, `whatsapp.allowGroups` (mention-gated), and the bridge token reused from `telegram.token`.
- **D7 — attachments** follow the Telegram split: images as `prompt.images[]`, documents/audio/video through the file route. **R3 finding:** the route hard-codes `.telegram-inbox` (`src/routes/api/dsh/session/[sessionId]/file/+server.ts:26`), so WhatsApp documents land there too — recorded, not changed (a `src/**` edit is outside this ADR).
- **D8 — floor k owns 4k91**; `bin/dsi-whatsapp.mjs` → `dist/floor-cli.js` over chat-bridge's planners; log `~/.dsi/logs/whatsapp-bot-<k>.log`; credentials `~/.dsi/whatsapp-auth-<k>/` (0700).
- **QR renderer:** `qrcode-terminal@0.12.0` (zero runtime deps; `@types/qrcode-terminal` dev) — the task's build-time decision.
- **E1 — self-contained `dist/`.** `tsc` with `rootDir` lifted to `packages/`, then `scripts/bundle-bridge.mjs` rewrites every `@deepseek-insight/chat-bridge/<m>.ts` specifier to `./chat-bridge/src/<m>.js`; `chat-bridge` is a devDependency, never a published one.
- **Logger:** Baileys' pino is replaced by a pino-shaped object routing lines ≥ `WA_BAILEYS_LOG` (default `warn`) through `[whatsapp-bot] baileys <level>:` — its default would write JSON to stdout.
- Pinned by tests: `auth` (7), `qr` (5), `presence` (5), `commands` (6), `router` (22), `boot` (11), `markdown-whatsapp` (36), `whatsapp-out` (10, incl. the sendMessage source gate), `attachments` (10), `floor-cli` (7), `skill`, `publish/manifest` + `publish/bin`.
