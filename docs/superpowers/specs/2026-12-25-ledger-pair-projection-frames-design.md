# The Ledger Pair That Never Landed — stats-bar `full-ledger` fix

**Date:** 2026-12-25  
**Status:** approved by the operator, 2026-12-25  
**Size:** small change (one server handler + a pinned test + a KB/RCA note)  
**Approach picked by the operator:** A — root fix (not the partial-fold patch)

## Intent and the why

DSI's conversation stats bar shows `Input 141.7K tok` for a session where
DSH's own footer shows `2.1M tok` (later `4.5M`-class). The operator expects
the bar to show the same billed input DSH shows. It does not, and the reason
is not a timing race: the two projections the bar needs never update in DSI.

The chain, verified on the live floor (DSI `:5175`, DSH `:3180`, session
`session-c95b5e41-a940-4c5a-bb70-d0bda6b6d585`):

1. DSH declares `sessionStats` and `tokenUsage` with `wire.summary: false`, so
   they are excluded from the Session summary / follow-snapshot `projections`
   block that DSI seeds from (`src/lib/server/connection/downlinks.ts:373-374`).
   They only ever reach DSI through **control-stream projection frames**.
2. DSH's control controller broadcasts every projection change as
   `{ type: "projection", sessionId, seq, changes: [{ key, val }] }`
   (`dsh-api-session-controller/lib/index.js:1222-1229`; change item shape from
   `dsh-session-projection/lib/index.js:383-386`, `val` not `value`).
3. DSI's handler only fires on a **flat** `{ type, sessionId, key, value, seq }`
   frame (`downlinks.ts:538-543`). That shape is never sent by this host, so the
   branch is dead and the store keeps whatever the control **baseline** carried.
4. Live probe: `GET /api/dsh/session/<id>/events?since=-1` returns
   `ledgerStats = { steps: 0, uncachedInputTokens: 0, cacheReadTokens: 0, … }`
   — all zeros — while the same response's entries fold to 41 steps /
   cacheRead 4,387,008 / uncached 150,429.
5. The zero pair passes `ledgerStatsFromProjections` (0 is a non-negative
   number), then trips the `store.ledgerStats.steps > 0` guard
   (`ConversationPanel.svelte:501-507`). The panel falls to the partial fold
   **permanently**; that fold exposes uncached-only `inputTokens`
   (`session-stats.ts:103-120`), which the bar labels plain `Input`.

Nothing is "approximated wrongly"; the degrade lane works as designed. The
fault is one dead branch upstream that the guard silently masks.

## Goals

- **G1** — `sessionStats` and `tokenUsage` in DSI's downlinks projection store
  track the host per event (control frames land).
- **G2** — the stats bar renders `full-ledger` mode on live sessions: Input =
  uncached + cacheRead + cacheWrite (DSH's number), plus the `LLM` and `tok/s`
  segments the mode already knows how to draw.
- **G3** — the parser tolerates schema drift both ways: the current `changes[]`
  envelope **and** the legacy flat frame, so an older host is unchanged.

## Non-goals

- Not changing the partial fold's semantics or the `steps > 0` guard (both are
  correct once frames land).
- Not touching the per-turn `Usage … tok` pill (different scope by design: one
  turn, provider-reported total).
- Not adding a new projection, stream, or RPC subscription.

## Anti-goals

- Never guess: an unparseable frame must leave the degrade lane exactly as it is
  today (stats bar honesty rule D3). No fallback arithmetic in the bar.
- No regression for the other keys riding the same handler (`todos`, `plan`,
  `goal`, `permissions`, `imageLimits`, …). They go through this branch too, so
  the fix makes them **live** where today they are baseline-only — fresher, never
  wrong; a gate must confirm none of their consumers chokes on an update.

## Constraints

- `src/lib/server/**` edit → worktree lane (ADR-0072), lane tests prefixed
  `env -u DSI_HOME -u DSH_HOME`.
- HARD GATE: `dsi-task` skill loaded in the executing session before any
  product-code write. Flow: `dsi-adr` → `dsi-spec` → `dsi-task` (split-session).
- Every fact in the ADR cites an inspection (this doc's file:line list is the
  seed). The frame shape must be captured verbatim in the test fixture.

## Approaches

**A1 — Fix the parser (recommended).** In `onControlItem`, accept
`changes: Array<{ key: string; val: unknown }>` and fold each item into
`this.projections[sessionId].values[key]`, with `asOfSeq` from the top-level
`seq`. Keep the existing flat `{ key, value }` branch untouched for legacy
  hosts. Roughly 15 lines in `downlinks.ts`, one unit test with a verbatim
  captured frame asserting the store moves and `ledgerStatsFromProjections`
  goes non-zero, one KB note. Trades off: fixes the cause only — a session
  whose every step predates DSI's control-stream open relies on the baseline,
  which is already correct by construction (`getProjections(session)` reads
  all keys) and re-sent on every reconnect.

**A2 — A1 plus an explicit re-baseline via the `session/projections` RPC.**
`session/projections` is a direct RPC (`{ sessionId }` → `{ asOfSeq, values }`,
all keys) and DSI already has a generic face (`conn.rpc(DSH_METHODS.…)`). Calling
  it on `subscribe()` would close a stale-block edge that A1 leaves only in
  theory. ~10 extra lines. Rejected as the default: the reconnect baseline
  already covers the edge; add it later only if a field case shows a stale
  block that no reconnect refreshed.

**A3 — Poll-time RPC read.** Read `session/projections` on every poll tick
instead of caching frames. Rejected: one RPC per tick per open panel for data
the control stream already pushes for free.

**B — Partial-fold `billedInputTokens`.** Make `deriveSessionStats` also expose
uncached + cacheRead + cacheWrite so the *partial* bar shows the full Input.
Rejected as the primary (the operator chose the root fix); also left out as a
belt because it would silently change the documented meaning of partial-mode
`Input`.

## Decided how

- Parse `changes[]` with `val`; legacy flat branch stays; a frame with neither
  shape is ignored (degrade lane unchanged).
- `asOfSeq` comes from the frame's top-level `seq`; the block is created on
  first sight exactly as the legacy branch does today.
- The `steps > 0` guard is untouched — it is the right refusal of a zero
  baseline and becomes a non-issue once frames land.
- Test fixture carries the **verbatim** wire shape from the host (type,
  sessionId, seq, changes[{key,val}]) — not a hand-idealised one — so the test
  pins what the host actually sends.

## Verification (Live-Verify Gate, declared now)

- **H1** — with a session running, DSI's stats bar shows an Input in the same
  class as DSH's footer (`4.5M`-class, not `141.7K`) **and** the `LLM` + `tok/s`
  segments appear.
- **F1** — fingerprint is the probe itself: `curl :5175/api/dsh/session/<id>/events?since=-1`
  → `ledgerStats.steps > 0 && ledgerStats.cacheReadTokens > 0`. If still zero
  after the fix, the tab/server is not running the fixed code — stop, check
  `ps -o command= -p <pid>` → which `build`/`vite` it loads.
- **P1** — (1) F1 curl; (2) screenshot DSI bar; (3) screenshot DSH footer on the
  same session; (4) compare Input / Output / Cache hit; (5) confirm todos / goal
  chips still render after a live update.
- **S1** — two probes with no new information → stop and write the finding.

## What's left to the builder

- Exact TypeScript typing of the `changes` element and where the frame type
  lives (`RawSessionProjections` neighbours).
- Whether `tests/unit/server/downlinks-coverage.test.ts` grows the case or a
  sibling file is cleaner.
- KB note home (`dev/kb/`) and whether the ADR is a fresh one or an amendment
  to the 2026-09-08 Stats Bar ADR — `dsi-adr` decides; the dead-branch-masked-
  by-a-guard story is RCA-shaped (`dsi-rca`).

## Next steps after approval

ASDLC per `AGENTS.md`: `dsi-adr` → `dsi-spec` → `dsi-task` dispatched to a new
session via `schedule_create new_once` inside a worktree lane.

## Post-execution correction (2026-12-25)

Step 4 above ("a zero baseline") was the observed instance, not the rule: main is *frozen at its last re-baseline* (any connection rebuild), and zeros occur only when that baseline predates the session's first step. Proven at the DoD gate — fixed lane advanced 78→80 steps while main stayed byte-identical for 42 s. Shipped as ADR-0149, merged `20c30f2d`.