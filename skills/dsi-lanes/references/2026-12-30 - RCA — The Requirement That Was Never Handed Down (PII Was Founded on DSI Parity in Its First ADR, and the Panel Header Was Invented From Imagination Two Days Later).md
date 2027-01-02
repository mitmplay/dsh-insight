# RCA — The Requirement That Was Never Handed Down (PII Was Founded on DSI Parity in Its First ADR, and the Panel Header Was Invented From Imagination Two Days Later)

> RCA note, 2026-12-30. PII's founding decision (ADR-0001 D1, 2026-12-28) says the desk *is* DSI's shape — "the DSI parity that is the requirement." Two days later S4a built the panel title bar from imagination: a model tag, a live chip and a `...` menu, while DSI's bar — chevrons since August, a camera since November — sat one directory away unopened. Four symptoms share one root: the parity requirement lived in ADR-0001's prose and in the operator's head, and nothing carried it into S4a's planning artefact; the S4a Epic row, PRD and ADR-0002 each inherited the previous one's description of the header instead of DSI's file. The 2026-12-30 parity wave (ADR-0007 through ADR-0012) fixed composer, footer and rail with a census gate; the header escaped because the gate was built from the ADRs' transcripts of DSI, and no ADR had ever transcribed DSI's panel header. No fix commit yet — this note is the pre-work for the design that ports DSI's strip and camera into PII.

## The shared root, in one paragraph

**The parity requirement was on record from the first ADR and was never handed to the story that first drew a screen.** ADR-0001 D1 (2026-12-28, line 43): *"PII stays what DSI is … the point of PII is the DSI shape — N agents side by side, the Telegram/WhatsApp doors, floors — owned by this repo and evolving with DSI, in Svelte, on DSI's packages. That is the operator's stated intent."* Its rejection names the stake: *"Loses the DSI parity that is the requirement"* (line 45). That sentence governs the whole desk, not the wire. But ADR-0001's own §8 file map lists S4a–c as `PanelFloor.svelte, ToolChip.svelte, Explorer.svelte, Scheduler.svelte` — PII filenames, with no reference to DSI's — and the Epic row for S4a (line 41) described the header in the same spirit: *"panel header (model tag, more menu)"*, an invention. The S4a PRD §5 copied the row; ADR-0002's left-behind table copied the PRD (*"S4a's header is PII's own (model tag + more menu)"*, line 60) and used it as the *reason* to keep DSI's `PanelHeaderSkeleton` and `CanvasCopyButton` out of the fork. Each artefact treated the one above it as the authority; none went back to the artefact that actually held the requirement. Three facts made this invisible to every later gate: DSI's header had had chevrons since `8fa6cbfa9` (2026-08-24) and the camera since `0b4018cf0` (2026-11-16), both before S4a on 2026-12-28; the fork README's left-behind row repeated *"the panel header is PII's — it carries Pi's model tag"* (line 17), so a reader of the README found the invention confirmed; and the census gate built on 2026-12-30 was fed from the ADRs' transcripts of DSI, and no ADR had transcribed the header. When the planner read the README today and proposed an app-layer port, and then began this RCA from the README's row, that was the same root producing its fourth and fifth symptoms: the README is the last link in a chain of inheritance that never once consulted DSI.

## Bug 1 — The requirement stopped at ADR-0001 and each later artefact inherited the one above it instead of DSI

### The failure chain

```mermaid
flowchart TD
    A["2026-12-28: ADR-0001 D1 founds PII on DSI parity — 'the DSI parity that is the requirement'"]
    A --> B["ADR-0001 §8 file map lists S4a-c as PII filenames: PanelFloor, ToolChip, Explorer, Scheduler — no DSI file cited"]
    B --> C["Epic row S4a describes the header from imagination: 'panel header (model tag, more menu)'"]
    C --> D["S4a PRD §5 copies the row as the requirement; DSI's PanelHeader.svelte is never opened"]
    D --> E["ADR-0002 copies the PRD: left-behind table keeps PanelHeaderSkeleton and CanvasCopyButton OUT because 'S4a's header is PII's own'"]
    E --> F["Commit a57d902 builds the invented header; the fork README repeats 'the panel header is PII's'"]
    F --> G["2026-12-30: the operator screenshots both strips — model tag, idle chip, a ... menu, no camera"]
```

Box A is not a mistake — it is the correct decision, stated once, in prose. The defect enters at box B: ADR-0001 was written about the seam (the bridge, the token, the wire) because that was what was UNVERIFIED on 2026-12-28, and its file map for S4a-c was a sketch of PII filenames, not a citation of DSI's. The requirement to *port* DSI's desk was in the TL;DR and in D1's rejection; the *mechanism* — "open DSI's file, copy it" — was written nowhere a planner would meet it when planning S4a. So the S4a planner met the Epic row (an invention), treated it as the spec, and every artefact after inherited the invention. The ADR-0002 left-behind table is where this became load-bearing: it is normally the place a divergence is *recorded with a reason*, and here the reason was the divergence (*"S4a's header is PII's own"*) rather than anything arguable. Compare the same table's row for `ChordPaletteOverlay` — "the command palette is S4c" — which names a story that pays for it. The header row names no story; *"revisit at S4b"* was written, but S4b is the explorer (Epic line 45) and never touched the header.

### The fix, and the trap inside it

The fix is the design this RCA precedes: rebuild PII's `PanelHeader.svelte` on DSI's anatomy (copy-id, label, chevrons, camera, X) and port `CanvasCopyButton` + `theme/capture-colors` into the fork with `html-to-image` as an optional peer, exactly as DSI's package declares it (`deepseek-insight/packages/container-base/package.json:19-29`).

**The trap** is the one the planner fell into while proposing that fix: porting the camera into PII's *app* layer (`src/lib/components/common/buttons/`) because the fork's boundary tests refuse `CanvasCopyButton` (`pi-insight/packages/container-base/tests/boundary.test.ts:117,249`; `tests/publish/build.test.ts:70,111`). Those regexes are not a law — they are ADR-0004 D3's rejection turned into a test, and ADR-0004 D3 rejected the camera because *"a feature with no story"* (ADR-0004 line 66). The story exists now: this one. The right move is to amend ADR-0004 D3 and ADR-0002's table with a dated entry and update the three regexes — not to route around them, which would put PII's camera in a different home from DSI's and make the next DSI camera fix a redesign instead of a re-port. The catcher was the operator's one word, *"then A"* — a human who knew where DSI keeps it. A mechanical catcher belongs in the census: the panel strip's census diff must include `CanvasCopyButton`'s testid on both sides, which fails the moment the camera lives anywhere but where the census looks.

## Who handed the blueprint to whom

```mermaid
sequenceDiagram
    autonumber
    participant Op as Operator
    participant A1 as ADR-0001 (founds PII on DSI parity)
    participant Ep as Epic E1 author
    participant Sp as S4a planner
    participant Ad as ADR-0002 author
    participant Ex as Executor (a57d902)
    participant Rd as Fork README
    participant Cn as Census gate (2026-12-30)
    Op->>A1: PII is DSI's shape — parity is the requirement
    A1-->>Ep: D1 prose + a file map of PII filenames for S4a-c
    Note over A1,Ep: no mechanism named: 'open DSI's file and copy it' is written nowhere S4a will look
    Ep->>Sp: S4a row: "panel header (model tag, more menu)" — an invention
    Sp->>Ad: PRD §5 header spec (from the row, not from DSI)
    Ad->>Ex: left-behind: PanelHeaderSkeleton, CanvasCopyButton — "header is PII's own"
    Ex->>Rd: README row 17: "the panel header is PII's"
    Op->>Cn: same parity, same component hierarchy
    Cn->>Ad: census built from the ADRs' transcripts of DSI
    Note over Cn: no ADR transcribed DSI's panel header — the strip has no census row
    Cn-->>Op: composer, footer, rail PASS
    Op->>Cn: and the panel title? (screenshot pair)
```

## What does NOT change

- **The wire.** `/api/pi/*`, the bridge routes and `pii-bridge/plugin.json` are untouched by every finding here; the header fix is DOM and fork only.
- **ADR-0001 D1 and D4.** D1 — PII is DSI's shape — is the requirement this RCA enforces, not one it amends. D4, the route-twin rule, is correct for the wire and every story after S1 used it well. The amendment this RCA owes is to D1's *file map* (§8): S4a–c's rows should cite DSI's files, not sketch PII filenames.
- **The left-behind rows that name a paying story.** `ChordPaletteOverlay` → S4c, the explorer → S4b. Only the header row (`PanelHeaderSkeleton`, `CanvasCopyButton`, `theme/capture-colors`) is amended, and by a dated entry, never in place (ADR-0002's own law).
- **The fork's other gates.** The vocabulary, no-skin, `$lib` and deep-import sweeps stay exactly as they are. Only the three `CanvasCopyButton`/`html-to-image` assertions flip from "absent" to "present and exported."
- **The 2026-12-30 census method.** ADR-0012's method is the right tool; this RCA says it must be fed from DSI's live DOM, not from the ADRs' memory of DSI — which the same-day RCA *The Mirror Checked Against Its Own Blueprint* already found once on the rail.
- **PII's label truncation.** DSI's strip renders a 44-character session id in full; PII's is a conversation title and keeps its ellipsis. That is a data difference the census records, not a divergence.
- **The lower bar.** DSI's conversation header (workspace chip, title, Browser/ptc/idle) and PII's equivalent are out of this note's scope; only the floor strip above it is compared.

## What to carry forward

1. **A founding requirement is not handed down by prose; it is handed down by citation.** Earned here: ADR-0001 D1 said "PII stays what DSI is" and its §8 file map then listed S4a–c as PII filenames. The sentence was true; the map was what the planner met. Every artefact that names a future story — an ADR file map, an Epic row, a PRD — cites the DSI file that story ports. A story whose DoD is a picture and whose row lists features is a story about to be invented.
2. **When an artefact's reason restates its own subject, the chain of inheritance has replaced the source.** Earned here: ADR-0002's *"S4a's header is PII's own (model tag + more menu)"* — the model tag and more menu were what S4a *built*, not why DSI's header did not fit; and the fork README's row 17 then cited ADR-0002. Three artefacts, zero citations of DSI. A left-behind row must name either a Pi fact that makes the organ meaningless (the Scheduler: Pi has none) or the story that will pay for it — and the planner who reads one goes to the DSI file before trusting it.
3. **A census is built from the live DOM, never from an ADR's transcript.** Earned here and in *The Mirror Checked Against Its Own Blueprint*: the 2026-12-30 gates passed the composer, footer and rail and could not see the header, because the header had never been transcribed. Before any parity ADR, run DSI's census and paste it into the ADR as the requirement.
4. **The fork's regexes are a rejection's memory, not a law.** Earned here: `boundary.test.ts:117,249` and `publish/build.test.ts:70,111` refused `CanvasCopyButton` because ADR-0004 D3 rejected it for want of a story. When the story arrives, the regexes change with the ADR — routing around them (an app-layer port) puts PII's organ in a different home from DSI's and defeats the census.
5. **"Where does DSI keep it?" is the first question of every port.** Earned by the planner's own dodge: proposing `src/lib/components/common/buttons/` for the camera because the 2026-12-30 Composer Census spec had listed that path — a spec that was itself written from DSI's *app* tree, when DSI keeps the camera in the *package*. Open DSI's file; the directory is the answer.
6. **A header designed before its neighbours exist will duplicate them once they do.** Earned here: model tag and live chip were the only seats for those facts on 2026-12-28; S4f and the Composer added theirs later and nobody revisited the strip. When a new organ lands, the census diff is what notices the older seat — which is why the census must cover every strip, not only the one the current story touched.