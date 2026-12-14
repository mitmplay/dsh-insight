---
name: browse-url
description: "Open and drive an ARBITRARY URL in a NEW tab of the operator's REAL Chrome via @opencode/browse (mcp__browse__* tools directly, or through the DSI Face door as mcp__dsi__browse when this session is on another machine): search, click, screenshot, read, with their logins, in a named Chrome profile. Use when the prompt says my Chrome, real browser, logged in as me, a Chrome profile name, asks to add, pair or switch one, or names no browser while mcp__browse__* or mcp__dsi__* tools are held. NOT for a glass panel (glass-url, glass-dsi) or setup (dsi-browse-setup). Reserved keyword /browse-url."
---

# browse-url — drive a URL in the operator's real Chrome

Companion KB: `dev/features/browser-driver-dispatch.md`
(the why, with a source for every rule below). Siblings: `glass-url` (a
disposable browser in a glass panel), `glass-dsi` (verify DSI work),
`dsi-browse-setup` (install, wiring, the first pairing).

## The dispatch rule — one question, asked in two steps

**Before any browser work, decide the driver. Say the choice in one line
when the prompt left it open.**

1. **Which browser tools does this session hold?** Only that makes a driver
   available.
  - `mcp__browse__*` held → browse is available (this skill).
  - `mcp__glass-browser__browser_*` held → glass-by-tools is available.
   - `mcp__dsi__*` held and neither browser driver held → you are on a
     Brain that is not the Face (Setup 4: a VM or a bot floor; the Chrome
     lives on the Mac). Load the Face door: `mcp__dsi__load_tools([browse])`,
     then `mcp__dsi__browse({ tool: "status" })`.
     - Reports a connected/paired browser → say the driver in one line,
       **"browse, via the Face door"**, and make every
       `mcp__browse__X(...)` call in the rest of this skill as
       `mcp__dsi__browse({ tool: "X", args: {...} })` (same tool
       names, same arguments; results come back verbatim, screenshots
       included).
     - Answers `isError` that browse is not installed on the Face → that is
       *not installed*, and only then name `dsi-browse-setup` (run it on
       the Face — the machine running `dsi web` — never on this Brain).
     - `paired-offline` / no browser connected → the Face's Chrome is closed
       or the extension is asleep: hand the operator the one step (open
       Chrome / click the browse toolbar). Do not install anything here.
   - Neither browser driver and no `mcp__dsi__*` → browse is not wired on
     this machine (`dsi-browse-setup`), and glass is reachable only by the
     `glass-url` scripts after the operator opens a panel. Say so; do not
     work around it.
2. **What does the prompt ask for?**

| The prompt says | Skill |
|---|---|
| my Chrome, real browser, logged in as me, my tabs, a Chrome profile name, or a login the page needs | `browse-url` (this skill) |
| a URL and nothing else, in a session that holds only `mcp__browse__*` or only `mcp__dsi__*` | `browse-url`: the only driver there |
| glass, a glass panel, a disposable browser | `glass-url` (needs a panel: the operator's Browser chip) |
| the DSI workspace, "verify it live on the glass" | `glass-dsi` |
| both drivers held and nothing said | ask once which browser; do not guess (KB Q6) |
| no browser connected, or a call fails "not paired" | `dsi-browse-setup` |

## Rule 1 — this is the operator, not a sandbox

The tab carries their logins, their sessions, their name. Sort the task
before the first tab:

- **Free:** open, search, read, scroll, screenshot.
- **Hand back to the operator:** anything that needs them: login, 2FA,
  captcha, payment, a bot challenge. `handoff(...)` inside `execute`, or
  stop and ask. Never solve or retry-loop a challenge.
- **Ask first, in the conversation:** anything that cannot be taken back or
  is done in their name: send, post, submit, buy, delete, change an account
  or a setting. One sentence on what will happen, then wait for the OK.

## Rule 2 — name the browser on every tab

Browse's default browser is "the first connected one". It is not a setting,
and with two profiles paired it was the older pairing (KB C8). So:

- **Always pass `browser` on `tabs new`.**
- **Which one:** read `~/.dsi/resources/browse-profiles.json`. Use the
  profile the prompt names (match `chromeName`, then `alias`, then
  `chromeDir`); names that differ only by case must match exactly, and if
  two profiles fit, ask.
- **No profile named → the operator's CURRENT Chrome.** Not a registry
  default. Find the active profile in `Local State`
  (`profile.last_active_profiles`) and use the connected browser id for it.
  One browser connected and the operator is using it → that one, no
  questions. Do not offer other profiles, do not ask which to use, do not
  mention profiles the operator never named (2026-12-07: twice offered
  "whezagl" on a bare request; the operator never asked for it).
  Ask only when two or more browsers are connected and `Local State` does
  not settle which is in front.
- **The registry is a name map, not the truth about pairing.** Check the id
  against `mcp__browse__status` before using it.
- **A different profile is a different human identity.** If the wanted
  profile is missing there, or its entry has `browser: null`, do not fall
  back to another one on your own: say which profile is missing and go to
  "Add or switch a Chrome profile" below.
- **A stale id is not a missing profile — diagnose it before reporting.**
  A re-pairing gives the profile a NEW browser id; the registry keeps the
  old one. Then `status` shows a connected browser, `tabs new` with the
  registry id fails `No connected browser is called "<old id>"`, and
  reporting "profile not connected, open Chrome" is wrong and wastes the
  operator's round (2026-12-07: mitmplay was recorded as `chrome-192`; the
  live id was `chrome-widis-mac-mini-549`, which X showed logged in as
  `@mitm_play`). When the named profile's id is refused, walk the steps in
  "A stale browser id" below. Only after those fail is the profile truly
  unreachable.

## A stale browser id (registry id refused, some browser connected)

Run these in one pass; stop at the first that settles it.

1. **Confirm the refusal, not the absence.** `mcp__browse__status`: a
   browser IS connected, and its id is not the registry's. List the ids.
2. **Let Chrome say which profile is live.** Read
   `~/Library/Application Support/Google/Chrome/Local State`:
   `profile.last_active_profiles` and `profile.info_cache` (`name`,
   `user_name` per folder). If the operator says the wanted profile is the
   one they are using now, and Chrome names that folder active, the
   connected browser is that profile under a new id.
3. **Try the connected id once.** `tabs new` with it. Refused again, or
   `status` now lists nothing → the profile is closed or asleep: ask.
4. **Prove the identity in the tab.** Open the task URL and read who is
   logged in (X: the handle in the sidebar; other sites: the account menu
   or a profile page). It matches the wanted profile → continue the task
   on this id. It is a different identity → close the tab and ask.
5. **Fix the registry, say so.** Point that profile's entry at the live
   `browser` id, and note any other entry that claimed the same id (one
   id cannot be two profiles; the other entry is the stale one).

Never stop at "not connected" while `status` lists a connected browser.

## Site search (X, Hacker News, LinkedIn)

"search X / Hacker News / LinkedIn for …": open the search URL directly
with the query in the URL — never type into the box first, never work
the URL out by hand. The URL per site, the fallback input, the readiness
wait and the output rules are in `references/site-search.md`.

The result is consumed in WhatsApp or Telegram, so the output is a
Markdown list of linked subjects only: cap 10, topic matches, no ads,
replies, reposts, scores or commentary.

A follow-up asking **price, features or pros vs cons** about a thing
already identified goes to DeepSeek chat (`https://chat.deepseek.com/`),
not to memory: web search on for price, country only if the user named
one. Same reference file, section "DeepSeek chat".

## The flow — inspect, act, verify

**Between calls, re-check `tabs list`.** A tab is yours only while you
are the one using it. If its URL is not one you navigated to, or a new tab
appeared with yours as its `opener`, the operator has taken it: stop
driving it, do not close it, keep it, and ask what they want done with
it. Keep it by opening the same `id` again with `keepOpen: true`: the
reply says `existed: true` and nothing is navigated (2026-11-26, 18:02).
Without that, browse closes the tab once no call has used it for a
while, and that clock counts agent calls, not the operator's reading.
(2026-11-26, 17:57: four seconds after one call, a tab this skill opened
was on a blog article; the next call navigated it away.)

1. **Status first.** `mcp__browse__status`. No browser connected → hand off
   (`dsi-browse-setup` Gate 4: one code). Stop.
2. **Open one tab, named.** `mcp__browse__tabs` with `action: "new"`, an
   `id` of your own (lowercase, digits, dashes), the `browser`, the `url`.
   The reply echoes `browser`: if it is not the id you passed, stop and
   report.
3. **Fingerprint.** The first read is the liveness check: the title and the
   first line of body text. A page can keep its title and still refuse
   you: Hacker News answered "Sorry, we're not able to serve your requests
   this quickly." under the title "Hacker News" (2026-11-26, 17:57). A
   failed site is not a failed browser: if a site fails to load or answers
   with a refusal, try once on a second site; two failures → stop and
   report. Never click the page's own reload to get past a refusal.
4. **Inspect before choosing.** In `mcp__browse__execute` with `tab`:
   pass the NUMERIC tab id from the open reply (e.g. `967310536`), never
   the named `id` (`x-ai-news`). The name is only a `tabs new` handle.
   A named id reached the harness as `{"tab":x-ai-news,` — unquoted, so
   the whole call died `INVALID_TOOL_ARGUMENTS` before browse ran it,
   and the failed turn vanished from the agent's context (2026-12-04,
   three times). A number cannot lose its quotes; proven on the live
   path the same night.
   `snapshot()` gives refs (`ref("e12")`), then `getByRole(...)`, then CSS.
5. **Act, then verify with a fresh read**: `page.url()`, `page.title()`, a
   new snapshot. A click that returned is not proof.
6. **Close what you opened.** `mcp__browse__tabs` with `action: "close"`.
   Never drive or close a tab marked `lent`, one the operator took, or one
   you did not open, unless asked.

```js
// read (tolerant of pages without a <main>)
return { url: page.url(), title: await page.title(), text: await page.evaluate(() => document.body.innerText.slice(0, 2000)) };
// see what is on the page: comes back as an outline with refs
return await snapshot();
// act on a ref, then verify with a fresh read
await ref('e12').click(); return { url: page.url(), title: await page.title() };
// screenshot
return await page.screenshot();
```

## Add or switch a Chrome profile

Browse cannot tell you which Chrome profile a browser is: it refuses
`chrome://` pages (KB C12). A profile is known only from the pairing handoff,
and it is written down in the registry.

**Add ("mint") — one code per run, typed in by the operator:**

1. **Find the folder from Local State, not from the registry.** The
   registry's `chromeDir` is a guess written down once from what the
   operator said; Chrome's own `Local State` is the truth about which
   folder a profile name lives in. Read
   `~/Library/Application Support/Google/Chrome/Local State`, key
   `profile.info_cache`, and match the wanted profile name there first.
   If it disagrees with the registry's `chromeDir`, fix the registry entry
   and say so — before probing anything.
2. **The profile must have the browse extension — probe the folder Local
   State named.** Check
   `~/Library/Application Support/Google/Chrome/<chromeDir>/Extensions/mfnicocicmmlkpjnaffgihfjhdgjkdjg`.
   A failed check on a guessed path diagnoses the guess, not the thing:
   `ls` failing means *that folder* has no extension, never *the named
   profile* has none. Before reporting "not installed", `find` the
   extension id across all profile folders (`find
   "~/Library/Application Support/Google/Chrome" -maxdepth 3 -name
   mfnicocicmmlkpjnaffgihfjhdgjkdjg`) and name which folder you probed and
   which profile it actually belongs to (2026-11-26: the registry said
   `wharsojo → Profile 3`; Local State said `Profile 2 = wharsojo`,
   `Profile 3 = wharsojo.dev` — one `ls` on the wrong folder produced a
   firm "not installed"). Missing for real → `browse extension` says
   where to get it; the operator installs it in that profile.
3. **Mint once, in the background:** `browse pair --wait-seconds 600`.
4. **Hand the code over** with the steps: Extensions menu → browse →
   Options → "Pair with a code" → the code → Connect. Ask the operator to
   name the profile they used.
5. **Collect the job.** Exit 0 and `✓ Paired Chrome on <name>` → continue.
   Exit 1 and `! Pairing not confirmed` → the ten minutes ran out: stop
   and report. A new code is a new run.
6. **Verify.** `browse pair --list` shows a new row; `mcp__browse__status`
   lists it as connected.
7. **Record it.** Fill or add the registry entry: `alias`, `chromeName`,
   `chromeDir`, `browser`, `paired`. This is the only place the name is
   written down.
8. **Prove it.** Open one tab with that `browser` and ask the operator
   which window it appeared in.

**Switch:**

- **For one request:** use that profile's `browser` id (Rule 2).
- **For good:** nothing to set — an unnamed request follows the current
  Chrome. To revoke a profile, say the cost first (a new pairing); never
  revoke unasked.

**Remove:** `browse pair --revoke <id>`, then set `browser` to `null` in the
entry. Say the cost first, and never revoke unasked.

## Traps (each cost a round on 2026-11-26)

- A named tab id in `execute` fails as malformed JSON; use the numeric
  `tab` (2026-12-04, flow step 4).
- `browse pair --help` is not help: it starts a real pairing wait. Only
  `<tool> --help` is.
- `chrome://` pages are refused.
- Browse's default is "first connected" (Rule 2).
- A failed site is not a failed browser, and a refusal can keep its title
  (flow step 3).
- The operator can take your tab between two calls: re-check `tabs list`
  before the next one.
- The registry says paired and `status` says not connected: FIRST rule out
  a stale id ("A stale browser id") when any browser is connected; only
  then is that profile's Chrome closed or asleep (2026-12-07).
- A registry note from an earlier session that agrees with your fresh wrong
  probe is the same mistake written down, not corroboration (2026-11-26: the
  "no browse extension" note and the failed `ls` were one error twice).
- A failed check on a guessed path diagnoses the guess: report which folder
  you probed and which profile it actually is, never "not installed in
  <profile>" from one `ls` (mint step 1-2).

## Stop-loss

- **A refusal is an answer:** handoff, refused navigation, expired code, a
  browser that is not connected. Report and stop.
- **One pairing attempt per run. One second site after a failed load.**
- **The goal met is done:** report in words; no extra tab "to be sure".
- **Tabs:** close what you opened.

## Report

Which profile and tab ids you opened, what you read (verbatim), what you
clicked, what you closed, and any tab you left open and why. Say anything
you did not verify.
