---
name: dsi-release
description: Use when a DSH release/tag jump needs analyzing for DeepSeek Insight impact — deciding whether DSI owes an update, fix, or feature, and writing the KB release note that records the verdict. Covers fetching the tag range, diffing the three touchpoints (wire, rejection codes, session ledger), probing DSI's matchers, and the report template with self-audit.
---

# DSH Release → DSI KB Comparison Standard

Every DSH alpha/tag jump must be *checked, not trusted*: pre-release, the
harness renames freely and owes guests no translation layer. This skill runs
that check mechanically and records the verdict as a KB note in
`dev/kb/releases/`, so each jump has a written baseline the next one diffs
from. It exists because the failure mode is a quiet break — the alpha.2
rejection-code rename kept everything working until a user opened a missing
session and got a wrong-flavored error card.

Exemplars, in authority order (paths relative to the DSI repo root):

1. `dev/kb/releases/2026-09-01 - The Alpha Jump — DSH 0.1.2-alpha.1 to alpha.3, What Changed and What DSI Must Adapt.md` — the deep case: a wholesale rename found, five files patched, live probe, dead-code discovery.
2. `dev/kb/releases/2026-09-03 - The Quiet Jump — DSH 0.1.2-alpha.3 to alpha.5, What Changed and What DSI Owes.md` — the quiet case: 302 commits, nothing owed, one polish item, every "unchanged" diff-verified at the tags.

Read the exemplar matching your jump's size before drafting.

## 1. Establish the range

The previous release KB names the edition DSI was last verified against —
that tag, not "whatever we remember", is the range start. The new tag is the
one the host now runs (confirm: `git log -1` on the tag, the running `dsh web`
process, or the compare URL the operator supplies). If the previous KB stops
more than one edition back, analyze every missing gap — an untouched middle
edition is a finding, not a reason to skip it.

```sh
cd ~/agentic-ai/deepseek-harness
git remote -v                        # origin may be a fork without dsh-* tags
git fetch --tags https://github.com/deepseek-ai/deepseek-harness.git
git tag -l 'dsh-v*'
git log --oneline <old>..<new> | wc -l
git log --oneline <old>..<new> | grep -oE '^[a-f0-9]+ [a-z]+\([^)]*\)' \
  | sed 's/^[a-f0-9]* //' | sort | uniq -c | sort -rn   # theme census
```

## 2. Diff the three touchpoints (the whole compatibility question)

DSI touches the host in exactly three places. Diff each **at the tags**, in
the DSH checkout — commit messages and Agent Notes are claims until grepped.

**a. The wire** (method names, argument/result fields, paging semantics):

```sh
git diff <old>..<new> -- packages/api/session-controller/src/client/contract \
  packages/api/session-controller/src/history.ts \
  packages/api/session-controller/src/list.ts \
  packages/api/session-controller/src/commands.ts
```
Filter out internal type-branding noise (`SessionSeq`, `SessionLogOffset`,
`Branded`) — it is compile-time; the notes must say whether numeric wires
change, and you verify the wire adapter anyway (e.g. `wireHeader()`).

**b. The rejection codes** DSI matches (`grep -rn "err.code\|=== '"` in
DSI's `src/lib/server/`, then):

```sh
git diff <old>..<new> -- packages/api | grep -E "^[+-].*RemoteError\("
git grep -n '<code-spelling>' <new> -- packages/api
```

**c. The ledger** DSI reads (JSONL contract):

```sh
for t in <old> <new>; do git grep -h 'SESSION_FORMAT_VERSION =' $t -- packages; done
# Event-type vocabulary has NO single home: SessionEventMap members are declared
# across capability packages (tool events live in packages/core/tools/src/types.ts),
# so set-diff the known-type LIST at both tags. Never trust a single file diff -
# the 2026-09-09 Missed Rename: events.ts diffed empty while the ptc-dispatch
# rename landed in tools/types.ts. Set-diff the union of declaring files:
for t in <old> <new>; do
  git grep -h "dispatch\|tool/\|turn/\|step/\|assistant/" $t -- \
    packages/core/session/src/known-event-types.ts \
    "packages/*/[^/]*/src/types.ts" 2>/dev/null | sort -u > /tmp/evt-$t.txt
done
diff /tmp/evt-<old>.txt /tmp/evt-<new>.txt   # every moved spelling shows here
```

Also check `SESSION_FORMAT_VERSION`, the `SessionEventMap` members (a new
model-visible event type is a DSI rendering opportunity), and the
`ignorable: true` rule (unknown events required-on-read unless marked).

**d. The deprecations DSI is still dialing** (added 2026-12-25, RCA "The
Reaped Session That Was Alive"): a rename moves a spelling and the greps
above catch it; a *deprecation* moves nothing — both names answer, every
"unchanged" check passes honestly, and the clock runs out one edition later.
DSH kept `session/page` alive and flagged for 61 days (documented
2026-10-25, `7c7b0217664`), five release KBs verified it "unchanged", and
`a0a5d0b15a5` deleted it on 2026-12-16. So, at the OLD tag, read the READMEs
for the word and cross every hit against DSI's registry:

```sh
git grep -n -i "deprecated" <old> -- 'packages/api/*/README.md' | grep -oE "[a-zA-Z]+/[a-zA-Z-]+"
# then: is any flagged name in DSI's DSH_METHODS (src/lib/server/dsh-rpc.ts)?
git grep -c "<flagged-name>" <new> -- packages   # 0 = already deleted in this range
```

The greps above are the explanation; the command that does the crossing is the
audit script (ADR-0147 D3). Run it from the DSI repo root — it needs the host
clone (default `~/agentic-ai/deepseek-harness`) with both tags present locally,
and never fetches:

```sh
node scripts/audit-dsh-deprecations.mjs <old> <new>
```

Paste its `verdict:` line and its rows into the KB: a **BREAK** is a finding
(DSI dials a name the range deleted — exit 1), a **DEBT** is a dated debt row,
an **ABSENT** is a finding too (exit 1) — a registered name the host's code no
longer contains and no lens promised away: a silent retirement, or a registry
misbucket (a DSI-only name filed under the host). Read it against
`src/lib/server/dsh-surface.ts` before filing.
Beyond the wire it covers the `DSH_*` env vars, the dsh CLI flags and the config
keys DSI registers in `src/lib/server/dsh-surface.ts` — the upgrade-guide lens
reads the old tag's `docs/upgrade-guide/<version>/<feature>/guide.md` for those,
and presence is counted in code scope only (`packages bin apps lib scripts`).
Granularity is per lens (ADR-0148 D1, D2): the wire lens is verb-adjacent — a
README name is flagged only when a retirement verb sits beside it — so a
sentence that lists live siblings around one deprecated method yields one row;
the guide lens stays line-level, so a line that retires two names under one
verb yields two. Read each DEBT row against its quoted line before filing a debt.

Every flagged name DSI dials is a dated **debt row** in the KB ("owed by the
edition that deletes it — verify present at `<new>` before relying on it"),
and a name that reads 0 at `<new>` is a break, not a debt. The stub must
agree with the host: diff `tests/e2e/dsh-stub.ts`'s `case '<method>'` list
against the registry walk in step 3 — a stub that still answers a removed
name keeps the e2e suite green against a host that no longer exists.

## 3. Check DSI's matchers against the diff

For every wire string, code spelling, or validation message that moved,
grep DSI for who matches it (`src/lib/server/dsh-rpc.ts`,
`dsh-connection.ts`, route `+page.server.ts`/`+server.ts`, command
parser/executor prose). Classify each hit: **live matcher** (code compares
`err.code`), **prose** (docstring/JSDoc naming a code), or **local mirror**
(DSI re-validates what the host also validates — flag divergence in either
strictness direction).

## 4. Probe and verify before writing the verdict

- If matchers changed: patch them, then run the loop:
  `npx vitest run` → `npm run check` → `DSH_LIVE=1 npm run test:live`
  (live tests need a valid cookie against the running host; a dev server
  minted before a restart still works — signed cookies survive host
  restarts, launch tokens do not).
- If nothing changed: say so with tag-diff evidence, and confirm the
  existing live suite still applies unedited.
- A matcher that *cannot fire* is a fact worth probing, not keeping (the
  Alpha Jump's `not-pending` and dead-404 discoveries). When in doubt,
  probe through DSI's own stack (the dev server proxying a real call).

## 4b. PII's desk census (ADR-0018 D6 — applies when the host is PII)

A DSI release jump can add, rename or drop desk organs, and PII's parity
record is a census-born inventory: `dev/kb/2026-12-31-desk-organ-inventory.md`
in the PII repo. At every jump, **re-run the DSI census** (every
`[data-testid]` under DSI's page with its parent chain, the page state
declared — one conversation + one explorer mounted is the 2026-12-31
baseline; raw dumps live under `dev/kb/census/`) and diff the testid
families against the inventory's §2:

- a testid in the new dump and absent from §2 → append it as a
  `not-yet-asked` row citing the new §1 line (never classify it here);
- a testid gone from the dump → a dated note on its row, never a silent delete;
- then `node --test tests/unit/desk-organ-inventory.test.mjs` in the PII
  lane (it refuses a row with no §1 line and a family with no row).

The diff's new testids are the next parity backlog; write them into the
release KB note under "What DSI owes the new edition".
## 5. The KB note template

Filename: `dev/kb/releases/YYYY-MM-DD - <The Name> — DSH <old> to <new>, <What Changed and What DSI Owes/Must Adapt>.md` — date is when the analysis ran.

```markdown
# <The Name> — DSH <old> to <new>, …

> KB note, YYYY-MM-DD. Written <the trigger: what jumped, when, what DSI's
> live-verified claims still described>. Sources: <git ranges with commit
> counts>, the range's Agent Notes, and tag-vs-tag greps — every claim
> confirmed in both trees. Successor to <previous release KB>.

## The question, restated in plain terms
<Operator-story framing; the switchboard mental model; the one-sentence
verdict up front — "nothing owed" or "N spellings across M files".>

## The journey, edition by edition
<mermaid flowchart: one node per edition, child nodes per notable change;
count the PRs/commits per hop; color the DSI-breaking node(s).>

## What changed, by DSI touchpoint
### The wire (what DSI speaks) — <verdict>
### The rejection codes (what DSI matches) — <verdict>
### The ledger (what DSI reads) — <verdict>
### What the host bought itself (gratitude, not action)
<Host-internal upside DSI need not copy — recorded so the next jump's
reader knows it was considered, not missed.>

## What DSI owes the new edition
<Table: item | where (file:line) | why it matters | cost. Old→new spelling
pairs each verified in both trees. If nothing: the one polish item, or an
explicit zero with the verification loop restated for the next jump.>

## Takeaway
<The debt paid or the quiet jump confirmed; the operating rule restated.>

**Open question:** <a KB ends by naming its open question — the next
decision this note surfaces but does not answer.>
```

## 6. The self-audit (before claiming done)

Answer each aloud, yes or no:

1. Did the range start at the edition the previous KB actually verified, and cover every gap since?
   And did step 2d run — the old tag's READMEs grepped for "deprecated", every
   hit crossed against `DSH_METHODS`, each one a debt row or a proved deletion?
   And did `scripts/audit-dsh-deprecations.mjs` run over the range, its rows pasted —
   and is `tests/unit/dsh-surface-contract.test.ts` green — and was every ABSENT
   row explained (retirement or misbucket)?
2. Were all three touchpoints diffed at the tags — not read from commit messages or notes alone?
   For the ledger: was the known-event-type SET set-diffed across declaring files (step 2c),
   not one file diff? A per-file diff can pass while the vocabulary moves — the 2026-09-09 Missed Rename.
3. Does every "unchanged" claim name the files the diff covered?
4. Was every DSI matcher greped and classified (live / prose / mirrored-validation)?
5. If matchers moved: did the verification loop run green (unit, check, live)?
6. Does the note state the verdict in its first screen (a reader in a hurry must not excavate it)?
7. Does "What the host bought itself" show considered-and-skipped work, not silently-missed work?
8. Does the note end with a real open question (not a restated takeaway)?

Any "no" is an unfinished report. Fix it — never declare done with a
standing "no".

## 7. Mirror discipline

The repo-local copy (`skills/dsi-release/SKILL.md`, DSI repo) is
the versioned source of truth; the mirror at `~/.agents/skills/dsi-release/`
makes it visible to every harness host's `skills/list`. After editing the
repo copy, re-copy it to the mirror — a skill the slash menu never sees is
a skill nobody invokes (RCA 2026-09-03 — The Skill the Slash Menu Never Saw).
Verify with `cmp skills/dsi-release/SKILL.md ~/.agents/skills/dsi-release/SKILL.md`.
