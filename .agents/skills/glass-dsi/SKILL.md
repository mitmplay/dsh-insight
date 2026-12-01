---
name: glass-dsi
description: Use when asked to test/verify work "live", "on the glass", "headed", or on the real DSI surface — drive the operator's own Glass Browser over its MCP tools (mcp__glass-browser__browser_*), opening a glass panel if none exists or adding a focused tab when one does. NOT for the operator's real Chrome, their logins or a named Chrome profile; that is browse-url. Reserved keyword /glass-dsi (legacy alias /dsi-glass still matches).
---

# glass-dsi — verify work on the operator's own Glass Browser

**Dispatch rule (2026-10-30, the Tab-Juggling RCA):** before any glass work,
ask — is the surface I must drive the DSI workspace, or some other URL?
DSI workspace → this skill (the driver hard-requires the DSI tab — the
stamped floor's own origin, from `DSI_UI`).
Any other URL → the `glass-url` skill; it opens a NEW tab and NEVER touches
the DSI tab. Do NOT navigate the DSI tab to an external URL and do NOT
re-run `open` to "recover" — that dance produced a useless DSI tab, a
strike from the driver, and three tabs where one was needed.

**Hands first (2026-11-26):** before that, ask which browser tools the session
holds. If `mcp__glass-browser__browser_*` tools are not in it, "The hands are
the browser" below cannot be followed as tools; that was so on this floor
that day. Use `references/cdp-verification.md` (raw CDP) or the `glass-url`
scripts, and say so. Real Chrome, the operator's logins, or a Chrome
profile → `browse-url`. The three browser skills share this rule; sources:
`dev/feature-contract-scenario/browser-driver-dispatch.md` (C3).

Companion KB: `dev/feature-contract-scenario/glass-browser-verification.md`
(the why and the wire: CDP, the :9515 in-process brain, the three doors).
This skill is the DO-path.
Reference (raw-CDP DO-path when the MCP tools cannot reach the glass —
orphaned glasses, stack-trace instrumentation, no-nesting rule):
`references/cdp-verification.md` in this skill folder. The one rule above all:

**The hands are the browser.** `mcp__glass-browser__browser_*` tools drive
the SAME headed Chromium the operator's floor panel mirrors (CDP via the
in-process brain). Never launch your own Playwright browser — that
verifies a different browser.

## Step 0 — is your floor even stamped? (and the circularity rule)

**The stamp law (ADR-0089 D2 — The Slot Ledger): the floor's address is
its `DSI_UI` stamp, never a guess.** Your floor wrote `DSI_UI=<floor
url>` into this session's env at spawn. Read it; never probe a port:

```sh
echo "$DSI_UI"                     # the floor's own name for itself
lsof -nP -iTCP:9515 -sTCP:LISTEN   # the in-process MCP brain (glass exists)
```

No `DSI_UI` ⇒ this session was not launched through a floor — glass
drivers die LOUD naming the stamp and its fix (launch through the floor,
or `export DSI_UI=<floor url>`). Probing, port scans and fallbacks are
RETIRED — they dialled a stranger's floor on 2026-12-01; never re-add
one. Which floor owns which port is the slot table, ADR-0089 §4 D1 / the
Port Ledger KB.

**The circularity rule (learned 2026-10-27):** the brain on :9515 exists
only while a glass session exists, and the only browser hands you have
are the `mcp__glass-browser__browser_*` tools — which are dead until the
brain exists. `fetch failed` from the MCP tools means "no glass
session", NOT "DSI is down" — do not treat it as a floor outage and do
not go fix ports.

## Step 1 — the Glass Browser exists? (THE definitive procedure)

**Hard architecture facts (learned the hard way, 2026-10-27 — do not
re-litigate them):**

- The glass Chrome is launched `headless: true` and parked at
  `--window-position=-32000,-32000` BY DESIGN (insight-config.ts,
  `browser.headless` default; ADR-0041). The operator's floor PANEL is
  the browser's face — a CDP screencast over SSE. There is no OS window
  to look for; never "fix" this.
- The floor panel mount is CLIENT state only (`openBrowserPanel` →
  in-memory floor store + localStorage blob). There is NO API that mounts
  a panel from outside. Since the Glass That Announces Itself (ADR
  2026-11-30), a WIRE open with `ownerSessionId` is NO LONGER an orphan:
  the floor hears the birth broadcast, opens the keyed panel, and the
  panel attaches its OWN fresh glass on mount — so the wire-born glass
  stays headless-but-drivable BY DESIGN, and the operator-visible glass
  is the NEWEST registry entry shortly after. Never open sessions
  without `ownerSessionId` expecting the floor to show them.

**The one correct open flow (verified end-to-end 2026-10-27):**

1. **No glass, or your tools fail with `fetch failed`? The summon is the
   driver's own job (ADR-0089 D5)** — no operator gesture, no curl ritual.
   The driver reads your `DSI_UI` stamp (Step 0), finds no glass owned by
   you on that floor, births ONE glass with your `ownerSessionId`,
   settles, re-lists once, and adopts it. The floor announces the birth
   and opens the keyed panel; the panel attaches its own glass. **The
   receipt law: `panelAttached:false` or `visibility:"unverified"` on the
   birth receipt or the re-list is a LOUD die naming the stamp — your
   `DSI_UI` names a floor that does not hold this session.** No retry on
   any other floor: one stamp, one birth, one honest death (the
   try-next-floor retry manufactured two orphans on 2026-12-01). Only
   when the wire itself is unreachable (the stamped floor is down) do
   you tell the operator — say so plainly and wait. Tab-addressed wishes
   go through the command route (the grammar's third door — the same
   text the omnibox speaks):

   ```sh
   curl -s -X POST $DSI_UI/api/browser/<id>/command \
     -H 'content-type: application/json' \
     -d '{"input":"reuse tab:2 https://google.com"}'
   ```

   `404 NO_TARGET` is an answer — a retired ordinal never
   nearest-matches; report and stop.
2. **Catch the session**: the driver's re-list (or the click's panel)
   opens the NEWEST entry of the stamped floor's registry; the brain
   re-homes to the newest glass automatically — give it a couple of
   seconds until the new id appears with `mcpHealth: "up"` and :9515
   listens. Then the `browser_*` tools drive exactly that session.
3. **Drive + verify the mirror**: `browser_navigate` to the target, and
   confirm the panel is really painting by probing the SSE:

   ```sh
   curl -s -N --max-time 4 '$DSI_UI/api/browser/<id>/stream' | head -c 60
   # expect: event: frame\ndata: {"seq":N,"jpeg":"/9j/...
   ```

   Rising `seq` = the operator's panel is receiving live frames. Finish
   by asking the operator to confirm they SEE the page — the mirror is
   the surface they judge you by.
- **Glass already open with tabs** — `browser_tabs` with
  `{ "action": "new", "url": <target> }` adds a tab LAST and focuses it,
  then navigate/verify in that tab. Never reuse an operator's existing
  tab state; never close their tabs.

## Step 2 — drive the verification

1. **Reach the surface** — navigate to the target (usually
   the stamped floor's own origin — `$DSI_UI`). Seed state through the page's OWN
   persistence (localStorage blobs like `dsi-panels`) and reload, so
   what mounts is the production restore path, not a fixture.
2. **Instrument BEFORE acting** — `browser_evaluate`: stamp the DOM
   nodes you will judge (`el.__probe = Math.random()`), wrap
   `window.fetch` with a counting shim, arm a MutationObserver. A
   counter armed after the gesture proves nothing.
3. **Reproduce the REAL gesture** — `browser_run_code_unsafe` with
   `page.mouse` (down → stepped moves with waits → up), or
   `browser_click`. Synthetic dispatchEvent is not the operator's
   gesture; prefer real input where input is what's being tested.
4. **Read the evidence** — `browser_evaluate`: node identity (did the
   stamped probe survive?), counter deltas, innerHTML before/after.
   Before/after pairs are the verification; adjectives are not.
5. **Gate every read on a control** — assert the gesture actually moved
   what it should (e.g. the panel WIDTH changed) before interpreting
   other counters. A drag that moved nothing trivially "passes".

## Failure branches (all observed 2026-10-27 — this is the baseline)

- **Geometry lies.** `boundingBox` center can land above the viewport
  fold; the drag moves nothing and every counter reads clean. Fix the
  coordinates (use `g.y + 200` inside a tall gutter) and re-run.
- **The wrong twin.** In-panel and floor gutters share
  `data-testid=panel-gutter-0`. Scope selectors
  (`[data-testid=panels-row] > [data-testid=panel-gutter-0]` = floor)
  or you verify the wrong machine.
- **Dev-server HMR reloads mid-test** — the page navigates under you,
  stamps and shims vanish, counters reset. Detect it (readyState /
  element gone) and re-arm; never report numbers from a destroyed
  context.
- **Blob drift** — the app saves panel-prefs on settle; your seeded
  state can be overwritten by an earlier interaction. Re-seed + reload
  when the surface looks wrong.
- **The in-memory registry** — the browser-session registry lives in the
  dev server's RAM. A vite restart (crash, HMR of server modules, config
  edit) silently empties `GET /api/browser` and kills every Chrome;
  "down"/vanished sessions you did not close mean this happened. Re-run
  Step 1 (operator clicks the chip again).
- **`DELETE /api/browser/<id>` is unreliable** — observed 500 twice
  (2026-10-27) while the session stayed registered. If you must clean a
  dead entry, verify with `GET /api/browser` afterwards; do not assume
  the DELETE succeeded.

## Report

Numbers before/after, the gesture that produced them, and the gates that
passed. Label anything you seeded as seeded. If a step could not run,
say so — a partial verification is a claim about what RAN, not about
the feature.
## Tab-ID grammar (2026-10-28 — glass-tab-ids wave)

Glass prompts and the panel omnibox share ONE parser: src/lib/browser/tab-grammar.ts (`parseTabCommand`, discriminated union) — the both-doors rule; they can never disagree about what a command means. Grammar:

| Input | Meaning |
|---|---|
| `glass <url>` | open a new tab to url |
| `glass <text>` | open a new tab to a web search of text |
| `reuse tab:N [url]` | focus tab N, optionally navigate |
| `change [to] tab:N` / `tab:N` | focus tab N |
| `close tab:N` / `close active` | close that tab / the active tab |
| `active` | report the focused tab (id + URL) |
| anything else | chrome fallback — navigate or web search on the active tab |

`Alt+N` on the panel (not a grammar input) focuses the Nth tab by STRIP POSITION before the CDP relay — Alt+0 is the last tab; empty slot is a no-op and the combo never reaches the glass page.

`tab:N` is the registry-owned ordinal rendered on the strip badge (data-testid=browser-tab-ordinal) — the badge IS the prompt ID. Focus polish 2026-10-28: the badge now READS `t{index}:{id}` (the 1-based strip position, the same index Alt+N dispatches on), while PROMPTS still use the `tab:{id}` grammar — the registry is unchanged. Ordinals are never reused after close: a retired/unknown tab:N is an explicit error (404 NO_TARGET), never a silent nearest-match. When verifying live, read the number off the badge and address the tab by it.


## Fast path — the driver script (2026-10-29)

The whole discovery dance above is codified in ONE script. Run it FIRST;
fall back to the manual steps only when it fails:

```sh
# from the DSI repo root (playwright-core resolves there)
node .agents/skills/dsi-glass/scripts/glass.mjs open          # resolve port, connect, reuse-or-create the DSI tab
node .agents/skills/dsi-glass/scripts/glass.mjs type '?adr'   # real keystrokes into the composer
node .agents/skills/dsi-glass/scripts/glass.mjs strip         # rows / activeIdx / ariaSel / tipCount verdict
node .agents/skills/dsi-glass/scripts/glass.mjs shot tmp/glass.png
node .agents/skills/dsi-glass/scripts/glass.mjs eval '1+1'    # arbitrary page.evaluate
node .agents/skills/dsi-glass/scripts/glass.mjs pages
```

It caches NOTHING: every run re-resolves the session from
`GET /api/browser` (rule 3 — a hardcoded port verifies a ghost). On
failure it prints the manual fallback (operator clicks the Browser chip).
Complex gestures (mouse drags, multi-step keyboards, instrumentation
shims) still go through playwright-core by hand per §2–§4 — the script
covers the connect + common verbs, not every probe.
