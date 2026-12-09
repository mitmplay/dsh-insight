---
name: folder-analysis
description: Use when asked to analyze, review, understand, or summarize a code folder or repository — what it is for, how it is structured, how to run it, and what matters — before exploring the first file. Produces a consistent, evidence-backed folder analysis document.
---

# Folder Analysis

Turn a folder into a short, evidence-backed brief: what it is, how it is laid out,
how to run and test it, and what currently matters (uncommitted work, risks, open
questions). Every claim must come from something you read or ran in this session —
no guessing from the folder name.

RULES
- Work in the target folder the user named. If it is empty or ambiguous, stop and ask
  with `ask_user` before reading anything else.
- Read-only by default: never modify, format, or install into the folder. Running the
  existing test suite is allowed; say before you do.
- Never print secrets. Redact values that look like keys or tokens (`sed -E
  "s/[A-Za-z0-9_\-]{16,}/[REDACTED]/g"`).
- **Report location — inside the analyzed project, never in a scratch dir.** The brief
  lives at `<project>/dev/apps/<folder-name>/<folder-name>-summary.md`, where
  `<folder-name>` is the basename of the analyzed folder (e.g. analyzing
  `~/agentic-ai/deepseek-insight` → `~/agentic-ai/deepseek-insight/dev/apps/deepseek-insight/deepseek-insight-summary.md`;
  `~/agentic-ai/openworker` → `~/agentic-ai/openworker/dev/apps/openworker/openworker-summary.md`).
  Create the `dev/apps/<folder-name>/` directory if it is missing. This is the ONLY write
  the skill makes into the analyzed folder; a previous brief at that path is replaced
  (read it first and say what changed). Link the file in the reply.
  If the project's own conventions define a different report location (e.g. an
  `AGENTS.md` rule), that convention wins — say so in the reply.

## Procedure

Start with `todo_write` containing these six steps, and update it as you go — the user
watches the Progress panel.

1. **Inventory** — one shell call:
   `ls -la`, recursive file count excluding `.git`/`node_modules`/`.venv`, counts by
   extension, top-level sizes. Note the kind of project from the manifests present
   (`pyproject.toml`, `package.json`, `Cargo.toml`, `go.mod`, …).
2. **Entry points and manifests** — `read_file` on, in this order: the top-level README,
   the primary manifest, `CONTRIBUTING.md` if present, and the CI config
   (`.github/workflows/*.yml`). Record: declared prerequisites, run commands, test
   commands, licence, version.
3. **Layout and architecture** — list the top-level directories with one line each on
   what lives there (README "Repository layout" section if it exists; otherwise infer
   from the tree and say it is inferred). Identify the main packages/modules and how
   they connect (server ↔ UI, engine ↔ providers, etc.).
4. **State of the working tree** — `git status --short`, `git log --oneline -5`,
   `git diff --stat`. Describe any uncommitted change: which files, what it appears to
   do, and whether it is complete.
5. **Verify it runs** — run the narrowest existing test command the manifests/CI
   define (e.g. `pytest tests/test_<relevant>.py -q`, `npm test`). On macOS there is no
   `timeout`; do not use it. Report pass/fail counts verbatim. Skip only if there is no
   test suite or dependencies are not installed — and say so.
6. **Write the brief** — two passes:
   a. **Re-read before writing.** Re-open your notes from steps 1–5 (the inventory
      output, the manifest, the git diff, the test result) and re-read the README
      sections you cited. Confirm every number, version and file path you are about to
      state; correct anything that drifted.
   b. **Write it as one fluid narrative.** Each section must hand off to the next
      ("What it is" ends with *how it is shaped* → "Layout"; "Layout" ends with *how the
      parts talk* → "Architecture"; "Architecture" ends with *what changed recently* →
      "Working-tree state"). No bullet dump that a reader has to stitch together: open
      each section with a one-sentence thread that picks up the previous section's
   closing thought, then the detail. `write_file` the summary to the report location
   (see RULES), then mark every todo done.

## The brief (`<project>/dev/apps/<folder-name>/<folder-name>-summary.md`)

Keep it to roughly one to two pages. Use exactly these sections, in this order:

0. **TL;DR** — 3–5 bullets max, the whole folder on a postcard: what it is, whether it
   runs, its state, the one thing the reader should care about.
1. **What it is** — one paragraph: purpose, version, licence, origin (upstream repo).
2. **In plain words** — one layman paragraph, no jargon, no file names: explain the
   folder to someone who has never seen it, with an everyday analogy (e.g. "like a
   restaurant: the kitchen is X, the waiting staff is Y, the menu is Z").
3. **How to run it** — prerequisites (with the versions found on this machine), the
   bootstrap command, the run command, the test command. Mark anything not installed.
4. **Layout** — a table: directory → what is in it.
5. **Architecture** — a few bullets, then BOTH diagrams, each with a one-line caption
   and your best verbatim label on every arrow:
   - a **Mermaid flowchart** (`flowchart LR` or `TD`) of the main parts and how data
     or control moves between them;
   - a **Mermaid sequenceDiagram** of one typical run — e.g. "user asks → server →
     model → tool → reply" — with `participant`s for the real components.
   ```mermaid
   flowchart LR
     A[CLI / UI] -->|request| B[Server]
     B -->|calls| C[Engine]
     C -->|tools| D[(Files)]
   ```
   ```mermaid
   sequenceDiagram
     participant U as User, S as Server, E as Engine, M as Model
     U->>S: ask
     S->>E: run
     E->>M: prompt
     M-->>E: tool call
     E-->>S: result
     S-->>U: reply
   ```
6. **Working-tree state** — uncommitted changes and recent commits, if any.
7. **What matters** — 3–6 bullets: notable design choices, risks, and open questions
   worth the user's attention. Each bullet cites the file it came from.
8. **Checks run** — the exact commands you ran and their results.

If the folder is not a code project (notes, documents, data), keep steps 1, 2 (read
the index/README or the first few files), 4 (if versioned), 6 and 7, and shape the
brief around the content instead of the architecture — keep the TL;DR, the plain-words
paragraph and the fluid hand-offs; replace the two Mermaid diagrams with one flowchart
of how the material is organised.

## Self-audit before "Done"

Re-read the written brief once and check, in this order:
- TL;DR present and true to the body; plain-words paragraph has no file names.
- Both Mermaid blocks render (balanced brackets, no stray `|`), every arrow labelled.
- Read the sections back to back: does each one pick up the previous one's closing
  thought? Fix any seam where the reader has to re-orient.
- Every number/version/path traced to a command output or file read in step 6a.
- The brief sits at `<project>/dev/apps/<folder-name>/<folder-name>-summary.md`, and the
  reply links it with a workspace-root-relative path.
