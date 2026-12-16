---
name: dsi-settings
description: "Read the Face's DSI settings — the declared Telegram and WhatsApp bots (name, agentPreset, privateMessage, allowJids/allowUserIds, allowGroups) and every other ~/.dsi/settings.yaml section — through the Face's own HTTP API GET /api/settings?target=dsi (ADR-0122 The Face MCP Door). Use when the operator asks to check / show / verify DSI settings, 'what is your bot name', 'privateMessage(s) value', 'which bots are declared', or names api/settings. Route: mcp__dsi__load_tools → mcp__dsi__browse → fetch the API from inside a DSI_UI tab in the Face's Chrome. Never curl it from bash (the bash sandbox is the Brain VM, not the Face) and never read a local ~/.dsi/settings.yaml as the answer."
---

# dsi-settings — read DSI settings from the Face's own API

Companion: ADR-0122 (The Face MCP Door — the Face serves its state over HTTP; agents reach it through DSI, never through Brain disk). Siblings: `dsi-whatsapp` (status · on · off · pair · unpair of the WhatsApp bots), `dsi-telegram` (same for Telegram). This skill is the READ path for the settings file itself; the two siblings are the DO paths for the bots.

## Why this skill exists (2026-12-15 — wrong twice before right)

- `curl http://127.0.0.1:<DSI_UI port>/api/settings?target=dsi` from `bash` → **connection refused**. `bash` runs on the Brain VM (or in the session sandbox); its loopback and home are not the Face's. The Face port is simply not there.
- Reading `~/.dsi/settings.yaml` with `read`/`glob` → on a one-machine floor it happens to be the same file; on a split floor it is the wrong machine's file (or none), and it leaks tokens into the transcript for nothing — the local fallback ADR-0122 D4 forbids.
- The one route that works on every setup: **the Face's Chrome**, which already holds the DSI_UI session. Fetch the API from inside a DSI_UI tab through `mcp__dsi__browse`.

## The one recipe

1. **Load the browser tool.** If `mcp__dsi__browse` is not in your tool list (`toolLoading: on-demand`), call `mcp__dsi__load_tools` with `["browse"]`.
2. **Status.** `mcp__dsi__browse` → `tool: "status"`. Confirm `extension.connected` and take the connected browser id (`extension.browsers[0].id`, e.g. `chrome-widis-mac-mini-549`). One browser connected → use it, no questions.
3. **Open one tab on the Face UI.** `tool: "tabs"`, `args: { action: "new", id: "dsi-settings", browser: "<that id>", url: "<DSI_UI>/" }`. Take `DSI_UI` from `mcp__dsi__whatsapp({verb:"status"})`'s last line (`this floor: slot k (DSI_UI http://127.0.0.1:5x74)`), else `http://127.0.0.1:5274` on this floor. The reply gives the **numeric** `tab` id — use that number in every later call, never the name.
4. **Fetch the API from inside the tab.** `tool: "execute"`, `args: { tab: <number>, code }`:

```js
return await page.evaluate(async () => {
  const res = await fetch('/api/settings?target=dsi');
  const j = await res.json();
  // shape: { ok, target, text, missing, defaultText } — `text` is the YAML of ~/.dsi/settings.yaml
  const lines = (j.text || '').split('\n');
  const section = name => {
    const i = lines.findIndex(l => l.startsWith(name + ':'));
    if (i < 0) return [];
    let e = i + 1; while (e < lines.length && !/^[A-Za-z]/.test(lines[e])) e++;
    return lines.slice(i, e);
  };
  const strip = ls => ls.filter(l => !/token|secret|password/i.test(l));
  return { status: res.status, ok: j.ok, target: j.target, missing: j.missing, chars: (j.text||'').length,
           telegram: strip(section('telegram')), whatsapp: strip(section('whatsapp')) };
});
```

   Expect `status: 200, ok: true, target: "dsi", missing: false`. `missing: true` → the Face has no `~/.dsi/settings.yaml` (then `defaultText` is what it would ship with — say so). `400 {"target must be dsi or dsh"}` → the `?target=` param was dropped. `401 unauthorized` → you are NOT inside the Face's browser session (you curled it, or the tab is on the wrong origin) — back to step 3.
5. **Close what you opened.** `tool: "tabs"`, `args: { action: "close", tab: <number> }`.
6. **Report** the sections the operator asked for, verbatim, in a code block. Never echo `botToken`, `authToken`, `dsitoken` or any other secret even though they are in `text`; if asked for one, say where it lives, not its value.

### Reading the result

- Bots are lists: `telegram.bots[]` and `whatsapp.bots[]`, each row `name`, `agentPreset`, then per door: WhatsApp `privateMessage` (`allow` = answers every DM; `mention` = only when @-mentioned; absent/`deny` = never), `allowJids`, `allowGroups`; Telegram `allowUserIds`.
- The key is **`privateMessage`** (singular). Operators say "privateMessages"; answer with the real key.
- `agentPreset` names the sealed blueprint each of the bot's sessions is built from (`bot-ops`, `bot-coder`, `bot-std`) — see `template/bot-presets/cordis.patch.yml`. A bot with none builds from `bot-std` (ADR-0108 D2).
- To say which bot YOU are: the WhatsApp header of the message (`via WhatsApp · whatsapp-2 · private`) or the `this floor` line of `mcp__dsi__whatsapp` status; cross-check the name against the `whatsapp.bots[]` row you just read.

### Other targets

- `?target=dsh` returns the Face's DSH settings block the same way (`{ok, target, text, …}`) — the harness config, not the bots; use only when asked.
- There is no `/api/bots`, `/api/status` or `/api/mcp` GET page (404 → SPA HTML). Bot liveness is `mcp__dsi__whatsapp` / `mcp__dsi__telegram` status, not this API.

## ⛔ Never

- Never `curl` the Face API from `bash` and report "unreachable" — `bash` is not on the Face.
- Never read a local `~/.dsi/settings.yaml` as the answer (ADR-0122 D4): on a split floor it is the wrong machine's file. On a one-machine floor it is identical, but use the API anyway so the habit holds.
- Never paste a token from `text` into the chat.
- Never drive a tab you did not open; never leave the `dsi-settings` tab open after the read.

## What you report

```
GET /api/settings?target=dsi → 200, ok: true, missing: false

whatsapp:
  bots:
    - name: whatsapp-1
      agentPreset: bot-ops
      privateMessage: mention
      allowJids: …
      allowGroups: true
    - name: whatsapp-2
      agentPreset: bot-ops
      privateMessage: allow
      allowJids: …
      allowGroups: true

telegram:
  bots:
    - name: relaywizard-bot
      agentPreset: bot-ops
      allowUserIds: …
```

Then one line: which bot you are and its `privateMessage`, plus anything the operator should know (a declared-but-unpaired bot, a bot with no preset). Nothing else.
