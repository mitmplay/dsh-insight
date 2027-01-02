# 2027-01-01 — ADR-0020 — The Explorer Whole — PII Ports DSI's Explorer and File Panel as They Stand, on Pi's Files and VCS, in Two Lanes That Meet at a Slot

| | |
|---|---|
| **Status** | Proposed — the planner flips to Accepted when the stitch's census gate passes on the merged main |
| **Applies to** | The floor's third panel kind (`pi-explorer`), the bridge's `files` and `vcs` surfaces, the fork's markdown file-link intent, the desk organ inventory's explorer family |
| **Replaces** | The Epic E1 S4b row ("Explorer/Changes over the session's machine and folder … read-only first, before/after diff second") — a feature list, replaced by this ADR's citations |
| **Depends on** | Pi Roam 1.12.0's `pi.files` and `pi.vcs` plugins (both present in `apps/roam/plugins/`); ADR-0014's second-kind pattern |
| **Supplemented by** | Census [2027-01-01-dsi-explorer.txt](../kb/census/2027-01-01-dsi-explorer.txt) (DSI's live DOM, three states + §D); inventory [2026-12-31-desk-organ-inventory.md](../kb/2026-12-31-desk-organ-inventory.md) |
| **Amends** | ADR-0002 (a third panel kind, by dated entry E); ADR-0005 D1 (its left-behind row — the file-link intent and the preview allow-list — is paid, by dated entry F) |

**Companions:** [ADR-0001 The Bridge and the Desk](../2026-12/2026-12-28%20-%20ADR-0001%20—%20The%20Bridge%20and%20the%20Desk%20—%20PII%20Reaches%20Pi%20Roam%20Through%20a%20Plugin%20It%20Owns.md) (D1 parity is the requirement; D4 route twins), [ADR-0002 The Fork and the Floor](../2026-12/2026-12-28%20-%20ADR-0002%20—%20The%20Fork%20and%20the%20Floor%20—%20PII%20Owns%20a%20Trimmed%20Copy%20of%20DSI%27s%20Container%20Furniture%2C%20and%20One%20Panel%20Is%20One%20Conversation.md), [ADR-0005 The Transcript That Streamed Past](../2026-12/2026-12-28%20-%20ADR-0005%20—%20The%20Transcript%20That%20Streamed%20Past%20—%20PII%20Reads%20the%20Live%20Doc%20Pi%20Already%20Pushes%2C%20and%20Learns%20DSI%27s%20Think%20Machine.md), [ADR-0014 The Approval That Took a Pane](../2026-12/<2026-12-30 - ADR-0014 — The Approval That Took a Pane — A Waiting Request Is a Floor Panel Nested Like a Sub-Agent, Answered as the Person, Gone When Settled.md>), [ADR-0018 The Desk's List of Organs](../2026-12/<2026-12-31 - ADR-0018 — The Desk's List of Organs — PII Keeps a Census-Born Inventory of DSI's Desk, and the Rail Header Is Its First Customer.md>), RCA [The Requirement That Was Never Handed Down](../kb/rca/2026-12/2026-12-30%20-%20RCA%20—%20The%20Requirement%20That%20Was%20Never%20Handed%20Down%20(PII%20Was%20Founded%20on%20DSI%20Parity%20in%20Its%20First%20ADR%2C%20and%20the%20Panel%20Header%20Was%20Invented%20From%20Imagination%20Two%20Days%20Later).md)

**Question this answers:** *A file path in a Pi reply is plain text. In DSI it opens a panel with a folder tree, a Changes tab, a tab strip, preview, edit and save. Can PII have all of that on Pi — and where does Pi's surface differ from DSH's?*

---

## TL;DR — for the reader in a hurry

DSI's Explorer is one panel: a toolbar with two tabs (**Explorer** — a folder tree; **Changes** — "Git Eye", the repos' changed files) above a **file panel** (a tab strip, a toolbar with Preview/Edit/Save/Reload, a markdown or source body). It is 21 files and 4,052 lines in DSI's **app tree** (`wc -l`, this session), fed by ten routes under `api/dsh/workspace-*` and `api/workspace/*`.

Pi has a twin for every organ: the `files` plugin reads a home, a folder listing (paginated), a path's identity, and a file's text up to 1 MiB (else its size — DSI's `not-text` → 415 rule, the same); the `vcs` plugin answers a repository's stack, the files a range changed, and one file's unified patch. The one asymmetry is a Pi fact, not a choice: `files` writes only through `upload`, and `upload` overwrites an existing file **only for a person with `use` reach** — "Read never lands over a file" (`files/upload.ts:1-4`). So Edit and Save ship **whole**, gated at runtime by Pi's reach exactly as DSI gates its Save by a fresh write gate.

> **The organ is DSI's; the data is Pi's.** Every component is ported at the path DSI keeps it, with its testid. Every route is a twin of a DSI route, answered by a Pi remote, as the caller. Where Pi differs from DSH the difference is a cited fact that becomes a runtime gate — never an organ left out.

The work runs in **two parallel lanes that share no component file**. Lane 1 ports the panel shell, the tree, the file panel and the path links, and ships the Changes tab's body as a **slot** carrying DSI's "no repository" state. Lane 2 ports the Changes components and the `vcs` routes and stops at the slot. A short **stitch** wires them, runs the census gate against DSI's live DOM ∪ DSI's source, and flips the inventory.

---

## 1. The problem, in plain words

The operator reads a Pi reply that says `see src/lib/transcript/live-store.svelte.ts:141`, and the path is text. In DSI the same path is a link: a file panel opens on the floor, the file is previewed as markdown or shown as source, a tab strip holds every file opened this session, and above it a tree of the workspace can be browsed — or its Changes tab lists what git says moved.

PII's floor has two panel kinds, a conversation and a request pane, and no third thing to put a file in.

The Epic planned S4b as *"Explorer/Changes over the session's machine and folder (Pi's `pi.files` contract), read-only first, before/after diff second"* — a feature list naming one DSI file. The RCA of 2026-12-30 is the record of what happens next: a planner meets the row, treats it as the spec, and invents. Its lesson 1 — *a founding requirement is handed down by citation, not prose* — is why §2 of this ADR is a census and a file list, and why every decision cites DSI's line.

---

## 2. What the codebase and host already give us (the facts)

Every fact was read or run on 2027-01-01; line numbers are the file's at HEAD.

**DSI's explorer, as it stands**

1. **The census (live DOM).** `dev/kb/census/2027-01-01-dsi-explorer.txt`: DSI at `:5175`, F1 `sidebar-title` = `Deepseek Insight`, 451 testids page-wide (= the 2026-12-31 census). The explorer's `panel-column` carries **31 unique testids** at rest (tree collapsed, file panel shown), **+9** with the tree expanded (38 across A+B), **+4** on the Changes tab (42 with C). **§D — 19 testids DSI's source carries that the live DOM never showed**, because they render only with a draft, a diff, a failure or an open popover (`comm -23` of the source's `data-testid` values against the census): `explorer-failed`, `git-changes-failed`, `git-changes-unavailable`, `workspace-file-tabs-empty`, `file-dirty`, `file-stale`, `file-stale-external`, `file-readonly`, `file-failed`, `file-save`, `file-save-failed`, `file-diff-view`, `file-diff-new-file`, `file-html-frame`, `file-image`, `workspace-file-tabstrip-clear-{all,nondirty,other,pop}`.
2. **Where DSI keeps it — 21 files, 4,052 lines, all in the app tree, none in `container-base`.** `src/lib/components/workspace-explorer/`: `WorkspaceExplorerPanel.svelte` (974), `WorkspaceExplorerTree.svelte` (211), `WorkspaceExplorerRepo.svelte` (184), `WorkspaceExplorer.svelte` (149), `WorkspaceExplorerToolbar.svelte` (130), `WorkspaceExplorerButtons.svelte` (74), `WorkspaceExplorerChanges.svelte` (52), `workspace-explorer-tree-types.ts` (14). `src/lib/components/workspace-file/`: `WorkspaceFilePanel.svelte` (688), `WorkspaceFileToolbar.svelte` (304), `WorkspaceFile.svelte` (246), `filetab/WorkspaceFileTabs.svelte` (216), `filetab/WorkspaceFileTabsClear.svelte` (132), `WorkspaceFileTabGroup.svelte` (38), `toolbar/FileSave.svelte` (60), `toolbar/HeadChip.svelte` (52), `toolbar/FileEdit.svelte` (50), `toolbar/EditTab.svelte` (47), `toolbar/PreviewTab.svelte` (47). Plus `src/lib/components/panels/MarkdownPanel.svelte` (35) and `src/lib/utils/file-link.ts` (349). The package keeps only the shells the fork already carries (`PanelHeaderSkeleton.svelte`, `PanelClose.svelte`, the listbox organs — `packages/container-base/src/components/` in both repos).
3. **Two declared kinds, one shown.** `src/lib/types.ts:845` `kind: 'workspace-explorer'`; `:902` `kind: 'workspace-file'`. The factories at `floor-registry/factories.ts:85,97` are **both** `workspace-explorer` (session-bound and settings-home). In the desk the tab strip is mounted **inside** the explorer: `WorkspaceExplorerPanel.svelte:896` `<WorkspaceFileTabs` under `:857` `data-testid="workspace-explorer"`; the census chains read `workspace-file-tabs > workspace-explorer > panel-column`. Widths (`panel-prefs.ts`): explorer 280 (`:60`); file 850, band 520–1436 (`:53-55`). `PanelColumn.svelte:85-87` gives the explorer's header `copyValue={panel.root}`, a copy label and `labelTestId='explorer-title'`; the standalone file kind gets `file-title`.
4. **The tab switcher is a prop; the Changes component is presentation only.** `WorkspaceExplorerPanel.svelte:128` `tab?: 'explorer' | 'changes'`, `:130` `onTabChange`, `:172` `tabOverride`. `WorkspaceExplorerChanges.svelte:12` — "PRESENTATION ONLY … the panel owner keeps the git-status cache and the fetches — this component reads them as props and emits the open-file intent back"; `:39` `onOpenFile: (path: string) => void`.
5. **The toolbar's verbs, in DSI's words.** `toolbar/FileEdit.svelte:3` "the mode verb"; `FileSave.svelte:3` "Save renders ONLY while a draft exists (the owner gates the mount)"; `PreviewTab.svelte:3` / `EditTab.svelte:3` "the preview segment / the source segment of the file toolbar's tab pair"; `HeadChip.svelte:3` "the workspace-explorer hide/show toggle" (the census's `explorer-toggle`).
6. **The write gate is a fresh read, and the panel owes its Save to it.** `api/workspace/write-gate/+server.ts:7`: "The panel still owes its Save verb, its editor lock, and its Edit/View toggle label to the FRESH full-access gate". DSI does not decide at build time whether Save exists.
7. **Path links are pure predicates.** `utils/file-link.ts:3` "No DOM, no I/O … The CONFINEMENT authority is the host … these predicates are a client fast-fail, not a security boundary"; `:13` `hasDotDotSegment`, `:24` `isFileLinkHref` (scheme-free relative paths). `PromptBubble.svelte:67` `onFileLink?: (path: string) => void`, `:108-115` the href renders a link that calls it.
8. **Ten data routes.** `api/dsh/`: `workspace-tree` (a listing; path `.` = root), `workspace-file` (text; `workspace-file/not-text` → 415 "so a file panel never renders blank"), `workspace-file-bytes`. `api/workspace/`: `git-status` (one repo's working-tree changes; `outside-workspace` → 403), `git-map`, `git-file-head`, `file-write`, `file-events`, `git-events`, `write-gate`. The file panel reads `git-file-head` at `WorkspaceFilePanel.svelte:344,432`; dirty/stale/save hang off it. Shapes (`workspace-explorer-tree-types.ts:6,11`): `DirEntry {name, type: 'file'|'directory'|'other'}`; `Level = loading | failed | {ready, entries, truncated}`.

**Pi's twins**

9. **`files` reads** (`apps/roam/plugins/files/contract.ts`). `:231` `Files = filesPlugin.remote("files", …)`: `:238` `home: whileFollowed(HomeRead)` (a followed state, re-read at `refresh`; `HomeRead` `:106` = found `{home, scratch}` or `ReadFailure`), `:266` `info: method({path}, FileEntry)` — "What `path` names, resolved through links", `:280` `read: method({path}, FileContent)` — "its text when it is UTF-8 of at most `FILES_TEXT_MAX` bytes, else only its size" — **no paging arguments**; `:218` `FILES_TEXT_MAX = 1024 * 1024`; `:285` `download: method({path, lasts?}, {url})`; `:306` `attach: method({name}, {url, path})`. `:326` `FolderListing = filesPlugin.remote("folder", …)`: "A folder's entries are a list of their own … read once while followed, read again after an upload landed in it or at `refresh`" (`:8-9`); "folders first, then by name" (`:89`); paged by `more` (`:220`). `:135` `FilesReach = use | read{folders}`; `:144` `FilesAdmitted = {access: 'use'|'read'}`.
10. **`vcs` answers the Changes tab** (`apps/roam/plugins/vcs/contract.ts`). `:251` `Vcs = vcsPlugin.remote("review", …)`, `:253` `params: { session }`. `:262` `stack: method({at: LocationInput}, StackRead)` — `at` is a `LocationInput`, **not a folder**; `:80` `StackRead = none | {repository, stack}`. `:264` `files: method({at, range, folder?}, ChangedFiles)` — **one range per call**. `:269` `patch: method(…)` — "a unified diff (git's form: `diff --git`, `---`, `+++`, hunks)" (`:152-157`), capped (`:148`). `:96` `FileStatus = added|modified|deleted|renamed|copied|typechange`.
11. **Path links — Pi's press rule.** `files/file-links.tsx:1-9`: "A path is placed on the session's start machine (`fullPath`: full, or in the session's location's folder) and links from its form alone … a press asks the machine what it names (`Files.info` …). A path naming no file there is searched for below the folder it was placed in (`endingIn`): the one file ending in it opens, several are offered in a popover at the link, and none is said there."
12. **The one asymmetry — Save.** `files/contract.ts` has **0** text-write verbs (`grep -c 'writeFile\|defineCommand'`). The only write is `upload`: `upload.ts:1-4` — "a file landed whole in a folder; for a person with Read alone only at the address `Files.attach` answered them … 403 anywhere else … Read never lands over a file, and two attachments land as two files"; the landing is a temp file renamed onto the target (`:149` `renameFile(temp, target.path)`). `Files` README: "every use is checked by the machine's ticks at the place."

**PII today**

13. **The floor grows kinds through `definePanelKind`.** `src/lib/floor/pi-conversation.ts:24` `conversationKind = definePanelKind<ConversationPanel>(…)`; `pi-request.ts:34` `requestKind` the same way (ADR-0014 D1). `floor-store.svelte.ts` branches on `PI_REQUEST` at `:41,92,190,207` — the registration points a kind touches.
14. **The bridge holds a remote as the caller — and already knows where it may not.** `request-route.ts:116-118`: `if (personOf(ctx.principal) === null) return forbidden; … ctx.get(deps.Request, {request})`. `server.ts:6`: "every one run AS THE CALLER through the route's own ctx". **`files-route.ts:8`** — "the session's start machine is read as the SERVER (`host.root` — a route's own ctx is refused for reads)"; `:40` "The Pi's Files remote ('params: { workspace, machine }')"; `server.ts:15,113` the `host.root(fn, ctx)` server-principal read. `plugin.json` version `0.6.1`.
15. **The fork's left-behind row names this story.** `packages/container-base/README.md:18`: "`renderPreviewMarkdown`, the file-link intent (`file-link.ts`, `onFileLink`), the whole-content Copy/Raw pair, `RawPreviewToggle` | ADR-0005 D1: the transcript needs the chat render path only — the preview allow-list is the file-preview story, and the fork carries no … file-link intent and no raw toggle (BC17)". `src/markdown/render.ts:33`: "copied from DSI markdown.ts minus the preview path and the <path> rewrite". Fork version `0.8.0`.

---

## 3. The principle, unfolded

> **The organ is DSI's; the data is Pi's.**

- **Organ = DSI's.** ADR-0001 D1 founded PII on "the DSI parity that is the requirement". The RCA showed the requirement dying when an artefact described a feature instead of citing a file. So every component here is DSI's file, copied to the same relative path in PII's app tree, keeping its hierarchy, its class names and its `data-testid`; a DSI fix is a re-port, and the census gate (`rail-header-census.test.ts`, `transcript-census.test.ts`) extends to this family.
- **Data = Pi's.** Every DSI route has a Pi remote behind it (facts 9–10). Where Pi's answer differs in shape — one range per call, no paging on `read`, `at` not a folder — **the bridge** reshapes it into DSI's route shape, so the ported component reads what it reads in DSI. The route keeps DSI's name, query and error codes (ADR-0001 D4).
- **A divergence is a cited Pi fact that becomes a runtime gate.** The one place Pi's surface is narrower than DSH's is Save (fact 12). DSI itself answers "may I save?" with a fresh gate per open (fact 6); PII's gate is Pi's reach. The toolbar is not trimmed; the gate decides per session, at runtime, with Pi's own words.

Everything below falls out of these three lines.

---

## 4. Decisions

### D1 — One new panel kind, `pi-explorer`, declared through `definePanelKind` as ADR-0014 D1 declared `pi-request`; it owns the tab strip and the file panel inside it, as DSI's does

`src/lib/floor/pi-explorer.ts` exports `explorerKind` — `kind: 'pi-explorer'`, id `explorer:<session>`, carrying `session`, `machine`, `root`, `tab: 'explorer' | 'changes'`; DSI's width 280, `persisted: true`, `resizableByPreset: true`, the band set by the fork's `clampKindWidth` at revive. Opened files are the kind's own state (`tabs: string[]`, `active: string | null`), persisted with the entry, deduped by path. `PanelFloor`'s page snippet renders `ExplorerPanel.svelte` for the kind beside the existing `RequestPanel` branch; `floor-store.svelte.ts` gains the kind at its four `PI_REQUEST` registration points (fact 13). With several explorers open, a path opens in the focused one, else the first.

DSI declares a second kind, `workspace-file` (`types.ts:902`), for a file shown alone (the settings-home file). In the desk the strip lives **inside** the explorer (fact 3), so PII ports the one kind the desk shows and owes the standalone-file kind nothing — it is not in the census.

*Rejected: two kinds, `pi-explorer` and `pi-file`, one panel per file.* The first draft said so; the builder check caught it against fact 3 — N file panels contradict the census's parent chains and the picture of a strip holding every file. *Rejected: one kind with a "mode".* DSI has two widths (fact 3); one kind makes the file panel a resize of the tree and every header branch on a mode. *Rejected: a file shown inside the conversation panel.* The RCA's lesson 1 — inventing.

### D2 — Every organ is ported at DSI's path, whole, with its testid; the census gate's fixture is the live DOM ∪ DSI's source

The 21 files of fact 2 are copied into PII's app tree at the same relative paths. Every testid of census A+B+C and every state organ of §D is kept verbatim. `tests/unit/explorer-census.test.ts` reads `tests/unit/fixtures/dsi-explorer-census.json` — the census's families plus §D — and asserts PII's set equals it family for family, as the rail-header and transcript gates do. Words go through `t(m.*)` (`verify-client-ui-i18n`); DSI's component hierarchy and class names stay, so a DSI fix is a re-port. DSI's own tests for these files are ported beside them (`workspace-explorer-panel*.test.ts`, `workspace-file-panel*.test.ts`, `explorer-toolbar.test.ts`, `file-link.test.ts`).

*Rejected: a PII-designed file viewer with Pi's viewers as the spec.* Pi's `file-view.tsx`/`text-viewer.tsx` are React over Elanor; porting them puts PII's organ in a different home from DSI's and defeats the census (RCA lesson 5). Pi's **data** is the twin; DSI's **organ** is the port. *Rejected: port into the fork.* DSI keeps none of these in `container-base` (fact 2); the fork mirrors DSI's package and nothing more (ADR-0002). *Rejected: a fixture from the live census alone.* 19 organs never render at rest (fact 1 §D); a port that ships them would fail an equality test built from the DOM only — the first draft's gate.

### D3 — Lane 1 ships the Explorer tab's switcher whole with the Changes body as a slot; Lane 2 fills it; the stitch is one edit

`WorkspaceExplorerPanel.svelte` is Lane 1's. It keeps DSI's `tab`/`onTabChange` props (fact 4) and renders, for `tab === 'changes'`, `<ChangesSlot />` — a component carrying `git-changes` and `git-changes-unavailable` with DSI's "no repository" words, the state DSI shows outside a repo (§D). Lane 2 ports `WorkspaceExplorerChanges.svelte` + `WorkspaceExplorerRepo.svelte` and the `vcs` routes, **never touching the panel**, and proves its components against the slot's props — `changesRepos`, `changesStatuses`, `collapsedRepos`, `onToggleRepo`, `onOpenFile` (fact 4's signatures) — with a unit host. The stitch replaces `<ChangesSlot />` with `<WorkspaceExplorerChanges …/>` and points `onOpenFile` at Lane 1's opener, the intent DSI's owner already dedupes and slots.

*Rejected: Lane 1 builds a stand-in Changes tab.* Two implementations of one organ, one wrong. *Rejected: Lane 2 edits the panel.* Then the lanes share a 974-line file and "parallel" means a merge with a loser. *Rejected: sequential lanes.* The shared surface is the four wire files every bridge story touches (`pii-rpc.ts`, `server.ts`, `plugin.json`, `pi/types.ts`), each with a one-hunk history (S4g, the Transcript Action Row); waiting a lane's length buys nothing the slot does not.

### D4 — The bridge grows ten routes in DSI's shape, answered by Pi's remotes; the bridge reshapes where Pi's answer differs

| Bridge route | DSI twin | Pi remote | Lane |
|---|---|---|---|
| `GET /_pii/v1/files/home?session=` → `{home, access}` | the tree's root | `Files.home` (`whileFollowed`) + `FilesAdmitted` | 1 |
| `GET /_pii/v1/files/list?session=&path=&more=` → `{items, more}` | `workspace-tree` | `FolderListing` | 1 |
| `GET /_pii/v1/files/info?session=&path=` → `{entry}` \| `404` | the path press | `Files.info` | 1 |
| `GET /_pii/v1/files/read?session=&path=&offset=&limit=` → `{text, truncated}` \| `415 {size}` | `workspace-file` + `not-text` 415 | `Files.read` ({path} only) — **the bridge slices** the ≤1 MiB text | 1 |
| `GET /_pii/v1/files/bytes?session=&path=` → `302 {url}` | `workspace-file-bytes` | `Files.download` | 1 |
| `PUT /_pii/v1/files/save?session=&path=` → `201` \| `403` | `file-write` | `upload` onto an existing path — not `attach` (D5) | 1 |
| `GET /_pii/v1/files/reach?session=` → `{access}` | `write-gate` | `FilesAdmitted`, read fresh per open | 1 |
| `GET /_pii/v1/vcs/stack?session=&at=` → `{kind, stack?}` | `git-map` | `Vcs.stack({at})` | 2 |
| `GET /_pii/v1/vcs/status?session=&at=&range=` → `{root, repos, files}` | `git-status` | `Vcs.files({at, range, folder?})` — the bridge groups one range by repo into DSI's map | 2 |
| `GET /_pii/v1/vcs/patch?session=&at=&path=&range=` → `{patch}` | the diff view | `Vcs.patch` | 2 |

The `vcs/head` twin of `git-file-head` is read from `Vcs.stack`'s head (fact 8's dependency at `WorkspaceFilePanel.svelte:344,432`) and carried on the `status` answer. Each route runs as the caller after `personOf(ctx.principal)` (fact 14); a non-person is 403 before any get. **Where a read may not run as the caller, it runs as the server through `host.root`** — the pattern `files-route.ts:8` already records for the machine read, and the Live-Verify F1 for each lane is which of its remotes Pi admits per principal. `plugin.json` → 0.7.0 by both lanes in parallel (the stitch keeps one line); a story may add a route, never rename one.

*Rejected: one `/files` route returning everything.* DSI's panel fetches per concern and caches per concern (`Level` per folder, the status map per repo); one route re-fetches the tree on every open. *Rejected: the browser calls Pi directly.* ADR-0001 D4 and every story since — the bridge is the only door. *Rejected: reshape in the component.* Then the ported component is no longer DSI's; the reshape belongs where the wire already translates.

### D5 — Edit and Save ship whole; the write gate is Pi's reach, read fresh per open

The toolbar mounts `tab-edit`, `file-edit` and `file-save` as DSI does (fact 5). `GET /_pii/v1/files/reach` is what the panel owes its Save verb, editor lock and Edit/View label to — DSI's own sentence (fact 6). `access === 'use'` → Save is `PUT /files/save` of the buffer's bytes onto the open path (fact 12's rename-onto-target); `'read'` → the Edit tab shows DSI's locked words with Pi's reason ("Read never lands over a file") and Save never mounts. The ADR does not trim the toolbar; Pi's fact decides at runtime, per session.

*Rejected: ship Preview-only and add Edit later.* An organ left out because its gate was mistaken for a scope — the dressed rejection the RCA forbids. *Rejected: a bridge-side `writeFile`.* No plugin verb exists (fact 12); the only honest write is the one Pi admits.

### D6 — Path links use DSI's predicates for the href test and Pi's `info` + `endingIn` for the press; the fork's markdown regains the file-link intent and the preview path

The fork's `markdown/render.ts` takes back DSI's `<path>` rewrite and `onFileLink`, and `MarkdownContent` regains the file-link intent — fact 15's row is paid (ADR-0005 amendment F; fork 0.9.0). `isFileLinkHref` is DSI's (fact 7). A press resolves through `files/info` (full or session-relative) and a miss searches by suffix as Pi's `endingIn` does (fact 11) — the popover's words are Pi's. Lane 1 owns the wiring from PII's transcript (`MessageBubble.svelte` passes `onFileLink` as DSI's `PromptBubble.svelte:100` does) to the strip (D1).

*Rejected: port Pi's `file-links.tsx`.* React/Elanor (D2). *Rejected: regex a path out of assistant text.* DSI's sanitizer marks hrefs in markdown and Pi's agents write markdown links; a second detector disagrees with both.

### D7 — The inventory is the parity DoD's second clause; every explorer row flips at the stitch; the Epic row is replaced by this ADR

ADR-0018 D2: a port is done when its row says `ported` and cites the file. The inventory's `not-yet-asked` rows for this family flip to `ported` citing D2's paths; `tab-edit`, `file-edit` and `file-save` are `ported` **with** D5's gate noted. The Epic S4b row is rewritten to cite this ADR and the census (RCA lesson 1).

*Rejected: flip rows per lane.* A row that says `ported` while the Changes tab is a slot is a false record; the inventory moves once, at the stitch, when the census passes whole.

---

## 5. A path in a reply to a file on the floor — sequence

```mermaid
sequenceDiagram
    autonumber
    actor U as Operator
    participant Tr as Transcript (fork MarkdownContent)
    participant Fl as floor-store
    participant Ex as Explorer panel (pi-explorer)
    participant S as PII server /api/pi/files
    participant B as pii-bridge
    participant P as Pi (files plugin)

    U->>Tr: press a path link
    Tr->>S: GET /api/pi/files/info?path
    S->>B: GET /_pii/v1/files/info (Bearer)
    B->>P: ctx.get(Files) as the person (or host.root, per F1)
    P-->>B: {entry} | none
    B-->>S: 200 | 404
    S-->>Tr: the resolved path
    Tr->>Fl: open as a tab in the focused explorer (D1, D6)
    Fl->>Ex: add tab, set active, focus the panel
    Ex->>S: GET reach, GET read?offset=0
    S->>B: as the caller
    B->>P: FilesAdmitted, Files.read (then sliced)
    P-->>B: {text} | {size} over 1 MiB
    B-->>S: 200 {text, access} | 415 {size, access}
    S-->>Ex: body
    Ex->>Ex: markdown-panel or source, Edit armed only when access is use (D5)
```

## 6. Which principal reads what — flowchart for the bridge's F1

```mermaid
flowchart TD
    A["Bridge route receives a Bearer ctx"] --> B{"personOf(ctx.principal)?"}
    B -- "not a person" --> C["403 before any get"]
    B -- "a person" --> D{"Which remote?"}
    D -- "Files.home / list / read / info" --> E{"Does Pi admit a route ctx<br/>holding Files for this person?<br/>(F1, Lane 1)"}
    E -- "yes" --> F["ctx.get(Files) as the caller<br/>Pi confines the path at the place"]
    E -- "no" --> G["host.root read as the server<br/>the pattern files-route.ts:8 records"]
    D -- "Files.upload (Save)" --> H{"access is use?<br/>(files/reach)"}
    H -- "use" --> I["PUT lands, temp renamed onto the path"]
    H -- "read" --> J["403 - Read never lands over a file"]
    D -- "Vcs.stack / files / patch" --> K{"Does Pi admit a read person?<br/>(F1, Lane 2)"}
    K -- "yes" --> L["ctx.get(Vcs) as the caller"]
    K -- "no" --> M["host.root read as the server"]
```

## 7. A file's three homes — state

```mermaid
stateDiagram-v2
    [*] --> Closed: a path is named in a reply
    state "Tab (in the strip)" as Tab
    state "Active (its body shown)" as Active
    state "Draft (editing, unsaved)" as Draft
    state "Locked (read reach, Edit shown locked)" as Locked

    Closed --> Active: open - dedupe by path, focus the panel (D1)
    Active --> Tab: another tab becomes active
    Tab --> Active: click the tab
    Active --> Draft: Edit (only when access is use, D5)
    Draft --> Active: Save PUT 201, or Cancel
    Draft --> Draft: Save 403 or failure - draft kept, file-failed shown
    Active --> Locked: reach read fresh says read
    Locked --> Active: reach says use
    Active --> Closed: tabclose (workspace-file-tabclose-path)
    Tab --> Closed: tabclose or strip clear
```

**A path's homes — where the fact lives**

| Fact | Home | Authority |
|---|---|---|
| The workspace root | the kind's entry (`root`) | Pi's `Files.home`, read at open and at `explorer-refresh` |
| A folder's listing | the tree's `Level` per path (never persisted) | Pi's `FolderListing`, re-read on refresh |
| Open tabs and the active path | the kind's entry, persisted | the panel (DSI's persistence, fact 3) |
| A file's text | the panel's cache per path | Pi's `Files.read`, re-read on `file-reload` |
| Whether Save exists | **nowhere persisted** — read per open | Pi's `FilesAdmitted` (D5) |
| A repo's changed files | the owner's status map per repo rel | Pi's `Vcs.files`, re-read on refresh |

## 8. The control matrix — what the Bearer person may do

| Caller | read home/list/info/read/bytes | save (upload onto a path) | vcs stack/status/patch |
|---|---|---|---|
| `use` on the machine | yes | yes | yes (F1: admitted — Lane 2 verifies) |
| `read` (the place's folders only) | yes, within the folders — Pi refuses outside with a `ReadFailure` | **403** — "Read never lands over a file" | UNVERIFIED — Lane 2's F1 |
| not a person | 403 before any get | 403 | 403 |

---

## 9. Consequences

**Gains**
- The explorer family — 42 census testids plus 19 state organs, the inventory's largest `not-yet-asked` block — becomes DSI's on Pi's data: tree, Changes, tabs, preview, source, edit, save, reload, path links.
- A DSI fix to any of the 21 files is a re-port at the same path; the census gate catches a divergence at the testid.
- The bridge gains its first `vcs` surface, which later diff views reuse.
- Two lanes run at once without a shared component file.

**Accepted give-ups**
- Save exists only where Pi's reach says `use`; a `read` person sees the Edit tab locked with Pi's words — a Pi fact (fact 12), recorded, not hidden.
- A file over 1 MiB is downloaded, not shown, in both desks.
- The Changes tab lists one range at a time (Pi's `Vcs.files` takes a `range`); DSI's repo grouping is kept, its history walk is not owed here.
- **No live file/git event stream.** DSI's `file-events`/`git-events` have no twin on the `Files`/`Vcs` remotes; Pi's folder listings re-read on `refresh` and after an upload (fact 9), so PII's tree and Changes refresh through `explorer-refresh` and on tab focus, never by push.

**What does NOT change**
- The wire's existing routes and `plugin.json`'s earlier versions.
- The conversation and request kinds, the rail, the composer, the transcript's turn grouping (ADR-0005 D3–D7).
- The fork's boundary, no-skin, `$lib` and deep-import sweeps — nothing enters the package that DSI's package does not hold (fact 2).
- DSI, its package, its capture chrome. The Epic's cut rule and the ASDLC flow.

---

## 10. File map (planned footprint)

| Layer | File | Change |
|---|---|---|
| Floor kind | `src/lib/floor/pi-explorer.ts`, `ExplorerPanel.svelte`; edits to `PanelFloor.svelte`, `floor-store.svelte.ts`, `src/routes/+page.svelte` | D1: the kind, its persistence, the page snippet |
| Explorer organs | `src/lib/components/workspace-explorer/*.svelte` ×7 + `workspace-explorer-tree-types.ts`; `src/lib/components/workspace-file/*.svelte` ×4, `filetab/*.svelte` ×2, `toolbar/*.svelte` ×5; `src/lib/components/panels/MarkdownPanel.svelte`; `src/lib/utils/file-link.ts` | D2: ported whole at DSI's paths |
| Fork markdown | `packages/container-base/src/markdown/render.ts`, `components/MarkdownContent.svelte` (0.9.0) | D6: the `<path>` rewrite, `onFileLink`, the preview path |
| Server RPC | `src/lib/server/pii-rpc.ts` (+ `filesHome/List/Info/Read/Bytes/Save/Reach`, `vcsStack/Status/Patch`); `src/lib/pi/types.ts` (+ `PiFolderListing`, `PiFileEntry`, `PiFileContent`, `PiStackRead`, `PiChangedFiles`, `PiFilePatch`) | D4 |
| API routes | `src/routes/api/pi/files/{home,list,info,read,bytes,save,reach}/+server.ts`, `src/routes/api/pi/vcs/{stack,status,patch}/+server.ts` | D4 |
| Bridge | `bridge/pii-bridge/files-read-route.ts`, `files-save-route.ts`, `vcs-route.ts`; `server.ts` (register); `plugin.json` 0.6.1 → 0.7.0 | D4, D5 |
| Census + inventory | `dev/kb/census/2027-01-01-dsi-explorer.txt` (this session), `dev/kb/census/2027-01-01-pii-explorer.txt` (at the stitch), `dev/kb/2026-12-31-desk-organ-inventory.md` | D2, D7 |
| Specs | `dev/specs/2027-01/2027-01-01 - S4b-1 The Explorer Whole`, `… - S4b-2 The Changes Tab`, `… - S4b-3 The Stitch` | §11 |
| Docs | this ADR; ADR-0002 amendment E; ADR-0005 amendment F; fork `README.md` + `RELEASE.md` (0.9.0); Epic E1 S4b row; README "What exists today" | D7 |

**Tests that pin it**

| Pinned by | What it proves |
|---|---|
| `tests/unit/explorer-census.test.ts` + `fixtures/dsi-explorer-census.json` (Lane 1: A, B, §D) and `fixtures/dsi-explorer-census-changes.json` (Lane 2: C) | I1 — PII's explorer testid set equals DSI's live DOM ∪ source, family for family |
| `tests/unit/pi-explorer-kind.test.ts`; `tests/unit/floor-store.test.ts` extended | I2 — the kind revives with its tabs and active path, clamps to its band, opens a path in the focused explorer |
| DSI's tests ported beside the organs (`workspace-explorer-panel*.test.ts`, `workspace-file-panel*.test.ts`, `explorer-toolbar.test.ts`, `file-link.test.ts`) | I3 — each organ behaves as it does in DSI |
| `tests/bridge/files-read.test.mjs`, `files-save.test.mjs`, `vcs.test.mjs` | I4 — each route runs as the caller (or `host.root` per F1); the 403/404/415 shapes are DSI's |
| `packages/container-base/tests/components/markdown-content*.test.ts` extended | I5 — a `<path>` href renders and `onFileLink` fires |
| `tests/unit/desk-organ-inventory.test.mjs` | the rows flip only at the stitch; the ADR sweeps are present as dated entries |

**Invariants (the contract in one block)**
- **I1 — Census equality:** every explorer testid DSI shows or carries, PII renders, at the same parent chain; nothing else.
- **I2 — One kind, one strip:** a path opens as a tab in the focused explorer; a second explorer never splits the strip.
- **I3 — Organ parity:** each ported organ keeps DSI's behaviour, pinned by DSI's own test.
- **I4 — The wire is DSI's shape:** the ported components read the same routes, codes and bodies as in DSI; the bridge reshapes Pi's answer.
- **I5 — Save is gated, never trimmed:** the toolbar always mounts Edit and Save; only the reach read decides whether they act.

---

## 11. The two lanes and the stitch — who owns which file

The lanes share no **component** file. Both append to the four wire files (`pii-rpc.ts`, `server.ts`, `plugin.json`, `pi/types.ts`) in disjoint regions, and the stitch resolves those regions.

| File | Lane 1 — The Explorer Whole | Lane 2 — The Changes Tab | Stitch |
|---|---|---|---|
| `workspace-explorer/WorkspaceExplorerPanel.svelte` | **owns**; ships `<ChangesSlot />` | never | swaps the slot |
| `WorkspaceExplorer{,Tree,Toolbar,Buttons}.svelte`, `workspace-explorer-tree-types.ts` | **owns** | — | — |
| `WorkspaceExplorer{Changes,Repo}.svelte` | — | **owns** | — |
| `workspace-file/**`, `panels/MarkdownPanel.svelte`, `utils/file-link.ts` | **owns** | — | — |
| `floor/pi-explorer.ts`, `ExplorerPanel.svelte`, `PanelFloor.svelte`, `floor-store.svelte.ts`, `+page.svelte` | **owns** | — | — |
| `src/lib/transcript/**` — the `onFileLink` wiring | **owns** | — | — |
| `pii-rpc.ts`, `server.ts`, `plugin.json`, `pi/types.ts` | `files*`; 0.7.0 | `vcs*`; 0.7.0 | resolves the four regions |
| `/api/pi/files/**` | **owns** | — | — |
| `/api/pi/vcs/**` | — | **owns** | — |
| fork `markdown/render.ts`, `MarkdownContent.svelte` | **owns** | — | — |
| `src/lib/i18n/en.ts` (+ `zh`, `id`) | `m.explorer*`, `m.file*` | `m.changes*`, `m.git*` | — |
| `tests/unit/explorer-census.test.ts` + the A/§D fixture | creates | owns the C fixture + its unit host | runs both whole |
| `desk-organ-inventory.md` | — | — | flips every row (D7) |

**The stitch (one short wave, after both lanes merge):** swap the slot; point `onOpenFile` at Lane 1's opener; run the census gate against a fresh PII census; flip the inventory; write ADR-0020's "stitched" amendment and ADR-0002 E / ADR-0005 F; flip the Epic row; merge.

---

## Glossary (for the layman)

- **Explorer** — DSI's file-browser panel: a folder tree on one tab, the git Changes list on the other, and a file viewer underneath.
- **File panel** — The viewer under the tree: one tab per opened file, a toolbar to preview, edit, save and reload.
- **Changes / Git Eye** — The tab that lists what git says changed in the workspace, grouped by repository.
- **Panel kind** — What a floor panel *is*: a conversation, a request, now an explorer. Each kind has its own width, id shape and persistence.
- **Reach** — What Pi lets the signed-in person do on a machine: `use` (everything) or `read` (the session's folders only). Pi checks it on every call.
- **As the caller** — The bridge runs a Pi remote with the Bearer person's own authority, never the server's; what the person may not do, Pi refuses.
- **Slot** — The empty Changes body Lane 1 ships inside the panel so Lane 2's components have a home before they exist; the stitch fills it.
- **Stitch** — The short wave after both lanes merge: wire the Changes tab in, point its file clicks at the strip, run the census, flip the inventory.
- **Census** — Every `data-testid` on DSI's live page, written down; PII's test asserts its own set equals that list plus what DSI's source carries.

---

## 12. Post-implementation amendments

(None yet. Dated entries only; the body is never edited in place.)
