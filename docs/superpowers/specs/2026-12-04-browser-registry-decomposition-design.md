# The Browser Registry Decomposed — One Entry, Seven Hands

Date: 2026-12-04 · Status: design, awaiting approval · Author: planner session (lead) ·
Companion census: `dev/sloc/2026-12-04 - SLOC Report - Files Over 500 Raw-Code Lines.md`

## Intent and the why

`src/lib/server/browser/registry.ts` is 1,557 raw-code lines (2,499 physical), the heaviest file in DSI and the only over-threshold file with no split history. It is not big by neglect: twelve glass ADRs (0029, 0030, 0036, 0037, 0039, 0040, 0041, 0048, 0054, 0087, 0088 and their amendments) each added a concern to one `BrowserRegistry` class that owns one shared `RegistryEntry`. The weight is accretion.

The goal is that **no file in `src/lib/server/browser/` is over 500 raw-code lines**, and that the next glass ADR lands in a small file whose subject matches its own. The class is decomposed along its concerns, with every concern module reading and writing the same entry record through free functions. Public surface does not change.

Operator decision (brainstorm, 2026-12-04): "decompose the class around the shared entry"; approach 1 (free functions over the entry, thin class on top); the per-slice ownership question is recorded in the ADR as open, not answered here.

## Goals

- G1 — Every file under `src/lib/server/browser/` measures under 500 raw-code lines with the `sloc` analyzer (same method as the census).
- G2 — The import path `'$lib/server/browser/registry.js'` keeps exporting exactly what it exports today: `browserRegistry`, `BrowserRegistryRefusal`, `resolveTab`, `clampZoom`, the types, the test seed seam. No route, no `stream-hub.server.ts`, no unit test changes its import line.
- G3 — Every existing browser/glass test keeps its assertions: pins that read `registry.ts` as text are retargeted to the module that now owns the string; the three spy seams on private members (`handleOf`, `pageInfo`, `resolveOwnerConversation`) are rewritten as module-function spies. No assertion is deleted or weakened.
- G4 — A dependency direction between the new modules is explicit and pinned by a test, so the concerns cannot re-tangle through each other.
- G5 — Behaviour on the glass surface is unchanged and verified live: open a glass, switch tab, resize the panel, navigate, close.

## Non-goals

- Not splitting `RegistryEntry` into per-concern sub-records. The entry stays one interface; the modules share it.
- Not rewriting, renaming or improving the logic while moving it. Moves are textual; a behaviour change is a deviation the executor reports.
- Not touching `src/lib/server/connection/rpc-relay.ts`. Its forwarders get their own ADR later.
- Not changing the HTTP routes, the BrowserPanel component, or the wire shapes.
- Adding `sloc` as a devDependency is the one `package.json` change this design makes (the census method must run in a fresh lane and by the pin test).

## Anti-goals (a failure even if the tests pass)

- The class shrinks but the modules import each other in cycles, so the concern boundary is cosmetic.
- A module is under 500 only because a chunk was parked in a helper nobody owns.
- A test assertion is deleted, skipped or loosened to make a moved pin pass. Retargeting a pin path is allowed; weakening what it asserts is not.
- Any new public export on `registry.ts` that routes start importing instead of the class methods.

## Constraints

- ADR-0019 (The Floor Registry): the machine moves whole, the shell stays thin. Here whole is per concern: a concern moves with its tests and its ADR lineage intact.
- ADR-0072 (The Worktree Lane): the executor runs in `.worktrees/{spec-name}`, because any `src/lib/server/**` edit closes every terminal session on the live floor. Per ADR-0089 the lane is a floor taking the next free slot: DSI-2, UI dev `http://127.0.0.1:5275` (DSH host 3280).
- AGENTS.md HARD GATE: no product-code write before `dsi-task` is loaded in the executing session; execution goes to a NEW session via `schedule_create new_once`.
- The class uses tabs for indentation and `.js` import suffixes; new modules match.
- ADR numbering continues from 0095 (0094 is the Slot Sugar, 2026-12-03).

## Approaches considered

1. **Free functions over the entry, thin class on top (chosen).** Each concern module exports functions taking `entry: RegistryEntry`; `registry.ts` keeps a class whose public methods are one-line delegations and re-exports the public types/helpers. Chosen because the file already drifted this way (the ordinal helpers are free functions over `Pick<RegistryEntry, …>`), because the import surface stays byte-identical for 18 routes and ~20 tests, and because the dependency direction can be pinned by a test.
1. **Free functions over the entry, thin class on top (chosen).** Each concern module exports functions taking `entry: RegistryEntry`; `registry.ts` keeps a class whose public methods are one-line delegations and re-exports the public types/helpers. Chosen because the file already drifted this way (the ordinal helpers are free functions over `Pick<RegistryEntry, …>`), because the import surface stays byte-identical for the 18 route importers, and because the dependency direction can be pinned by a test. Accepted cost (builder check, 2026-12-04): 13 test files pin strings to `registry.ts` by path and 3 spy private members on the singleton, so a sanctioned test-edit wave retargets those pins and converts those three seams to module spies. Threading the registry instance through every moved function instead was rejected — it is approach 2 under another name.
2. **Compose the class from concern objects (`Object.assign` of bound partials).** Rejected: loses `private`, blurs parameter types under svelte-check, and makes `this` plumbing the new bug source. Trades explicit delegation for implicit coupling.
3. **Split the entry itself, each module the only writer of its slice.** Deferred: cleanest ownership, but `RegistryEntry` is seeded wholesale by the test seam and ~20 tests build entries by hand. Recorded as the ADR open question once the slices are visible in their own modules.

## The cut

Line ranges are from `registry.ts` at `main` `44bead4f`; they are the builder starting map, not a contract.

| New module | Absorbs (today) | ~raw lines | May import |
|---|---|---:|---|
| `entry-state.ts` | `state()` (process-global ledger + tombstones), `birthListeners()`, the `RegistryEntry` / `BrowserSessionInfo` / `OpenOptions` / `TabHandle` / `GlassBirth` types, `BrowserRegistryRefusal`, `list`/`peek`/`findLive`/`isClosed`, `relay`, `onDeath`/`onActiveChange`/`onBirth`/`announceBirth`, the ordinal helpers `mintTabId`/`claimOwnerBirth`/`admitGuestBirth`/`retireTabId`/`healPreserveOrdinal`/`resolveTab` (L80–199, 209–413, 669–820) | ~420 | `./relay.js`, `./conversation-resolver.js` |
| `birth-local.ts` | `open()` with the real-Chrome → bundled-Chromium launch ladder, `findLiveOwnedGlass`, rehome (L1070–1460) | ~420 | entry-state, tabs, brain-lifecycle |
| `birth-chassis.ts` | `openViaChassis`, `rehomedInfo`, `computeGlassReceipt`, `mirrorWitness`, `glassReceipt`, `resolveOwnerConversation`, `foreignLiveOwner`, `sweepOrphanProfiles`, `orphanChromePids`, `killOrphanChrome`, `portFree`/`freePort` (L415–665, 1461–1706) | ~480 | entry-state, `./chassis-shared.js`, `./conversation-resolver.js` |
| `tabs.ts` | `handleOf`, `healHandles`, `listTabs`, `activate`, `openTab`, `closeTab` (L822–1069, 2317–2470) | ~330 | entry-state, viewport |
| `viewport.ts` | `applyPanelViewport`, `setViewport`, `setZoom`, `windowIdOf`, `repairSurfaceAfterResize`, `layoutViewport`, `clampZoom` (L59–78, 1880–2140, 2351–2436) | ~355 | entry-state |
| `page-verbs.ts` | `navigate`, `waitLoad`, `navInfo`, `navEntries`, `historyTravel`, `reload`, `pageHistory`, `evaluateCapped`, `pageInfo`, `elementAt`, `selectionOf`, `selectAll`, `dispatch`, `seedAfterNavigate` (L1841–1879, 2129–2316, 2471–2484) | ~250 | entry-state, viewport |
| `brain-lifecycle.ts` | `attachBrainGuards`, `spawnMcpChild`, `evictBrainPort`, `close` ladder, `ensureReaper`, `reaperEligible`, `noteStreamOpen/Close`, `noteMcpTraffic` (L89–100, 507–656, 713–748, 1707–1840) | ~330 | entry-state, tabs, viewport, page-verbs |
| `registry.ts` (facade) | `class BrowserRegistry` with one-line delegations for every public member, the `browserRegistry` singleton, `__seedRegistryEntryForTests` / `__unseedRegistryEntryForTests`, re-exports of the public types/helpers | ~250 | all of the above |

```mermaid
flowchart TD
  R[registry.ts — facade] --> C[entry-state.ts]
  R --> BL[birth-local.ts]
  R --> BC[birth-chassis.ts]
  R --> T[tabs.ts]
  R --> V[viewport.ts]
  R --> P[page-verbs.ts]
  R --> L[brain-lifecycle.ts]
 BL --> C
  BL --> BC
 BL --> T
  BL --> V
  BL --> P
 BL --> L
 BC --> C
  BC --> V
  BC --> P
 T --> C
 T --> V
  T --> P
  V --> C
  P --> C
  P --> V
  L --> C
  L --> T
  L --> V
  L --> P
```

**Direction rule:** arrows point one way only, as drawn — the builder check (2026-12-04) walked the `this.*` call graph and found six cross-concern edges the first draft missed (`open` → `openViaChassis`/`applyPanelViewport`, `openViaChassis` → `applyPanelViewport`, receipts → `pageInfo`, `activate`/`openTab` → `navigate`/`pageInfo`); they are in the diagram now. `entry-state.ts` imports nothing from its siblings. `birth-*` and `brain-lifecycle` sit at the top and may use the layers below; `tabs`, `viewport` and `page-verbs` never import a birth or lifecycle module. A call that would need an edge not in the diagram is a deviation to report, not a rule to bend.

## Decided how

- **Private methods become module functions.** `handleOf`, `healHandles`, `applyPanelViewport`, `repairSurfaceAfterResize`, `openViaChassis` and peers lose `private` and take `entry` as their first parameter. Public methods stay on the facade class as one-liners.
- **The ledger belongs to the core module.** `state()` and the seed seam move to `entry-state.ts`; the facade re-exports the seam under its existing name. Nothing else gets a second `state()`.
- **Types move with the ledger.** `RegistryEntry` and friends live beside `state()`; every other module imports them from `entry-state.ts`. `registry.ts` re-exports them so route and test imports keep working.
- **No new exports.** The facade re-exports what `registry.ts` exported before and nothing more. New module functions are not re-exported; routes keep calling the class.
- **Pin the direction.** One new unit test reads the `browser/` folder imports and asserts the arrow list above (no cycle, no upward import). It also asserts no file in the folder exceeds 500 raw lines, by the census method (`sloc`, devDependency), so G1 stays true after the next glass amendment.
- **Moves are textual.** Each wave moves one concern, runs the browser unit tests, and commits. No renaming of moved functions, no signature changes beyond `this` → `entry`.

## Left to the builder

- Module file names (the table names are suggestions; the direction rule and the under-500 line are the contract).
- How `this.peek(id)` inside a moved method becomes a `peekEntry` import or an `entry-state` call — any form that keeps it one hop.
- Wave ordering inside `dsi-task`, provided `entry-state.ts` lands first and `brain-lifecycle.ts` last.
- Whether `birth-chassis.ts` at ~480 lines is comfortable, or wants the orphan sweep (`foreignLiveOwner`, `sweepOrphanProfiles`, `killOrphanChrome`) in its own `orphan-sweep.ts`.

## Verification

- Unit, per wave: the test files that import or pin the moved concern run green in the lane (targeted `vitest run <files>`); the full browser/glass suite (83 files, several launch real Chrome with 120 s timeouts) runs once after the last wave and again before merge.
- Unit, test edits: every retargeted pin and converted spy seam lands in the same commit as the move it follows; `git diff` of `tests/` shows path retargets and spy rewrites only.
- Types: `pnpm check` clean.
- Live (Live-Verify Gate, declared before the first probe): in the lane at `http://127.0.0.1:520{N}` — H1: a glass opens, paints, switches tab, resizes with the panel, navigates, and closes through the header, with no new line in the server log. F1: an existing non-glass panel in the same tab (theme applier top-level var) responds. P1: open glass → screenshot; click second tab → active face changes; resize panel → viewport follows after settle; type a URL → navigates; close → 409 on stream.
- Census: re-run `tmp/slocenv/sloc-raw.mjs`; `src/lib/server/browser/**` has no file over 500.

## Downstream (this design feeds, it does not do)

1. `dsi-adr` — ADR-0095, The Browser Registry Decomposed; open question: per-slice entry ownership (approach 3).
2. `dsi-spec` — PRD + Tasks under `dev/specs/`; worktree lane created per ADR-0072 + ADR-0089 (slot DSI-2, UI 5275) before dispatch.
3. `dsi-task` — executed by a new session via `schedule_create new_once`.
