---
name: dsi-session-read
description: Read or analyze ANY DSH session's ledger (past or current) in three curls instead of hand-decompressing the zstd file — use when the operator says "analyze session X", "read session X", "what happened in session X", "what did session X spend", or runs /dsi-session X. Serves DSH's own usage counters (ledgerStats) first, pages the full ledger back to seq 0, and falls back to the on-disk file ONLY when DSI is down. NOT the current session's spend report (that is dsi-token-spent).
---

# dsi-session-read — the ledger through DSI's own door

Companion RCA: `dev/kb/rca/2026-12/2026-12-04 - RCA — The 25-Millisecond Door the
Agent Never Opened (A Session Read Through a Seven-Call Ritual).md` — read
it for WHY this skill exists. Summary: DSI already serves every session's
ledger decoded over HTTP for its browser client; an agent that does not know
that hand-decompresses `session.v4.jsonl.zstd` and reverse-engineers the
schema by trial (seven calls, ~25 minutes). The route answers in 25 ms.

⛔ THE ANTI-PATTERN: `find ~/.dsh/sessions` + `zstd -d` + jq-guessing while
DSI is up. Do that only in the Step 5 fallback.

## Step 0 — Resolve the DSI base URL (never a hard-coded port)

The harness hands every session its floor's DSI page in the environment:

```sh
echo "$DSI_UI"        # e.g. http://127.0.0.1:5174 — floor 1; DSI_SLOT=2 is a different digit
```

Use `$DSI_UI` verbatim. Port `5174` is floor 1's number and is WRONG on any
other floor (RCA trap #1). If `$DSI_UI` is empty, probe the usual suspects
with `curl -s -o /dev/null -w '%{http_code}' $BASE/api/dsh/sessions` and
keep the first that answers 200 (5174 = built page, 5175 = dev page — both
serve the same host). None answers 200 → DSI is down → Step 5.

AGENT HYGIENE (same as dsi-ports): write the shell block to a temp file
(`/tmp/dsi-session.sh`) and run `sh` on it — inlining `$-expansions` inside
a JS template string breaks the tool call.

## Step 1 — Resolve the full session id

The route needs the FULL id (`session-<uuid>`). A short id returns **502**,
not a helpful error (RCA fact, verified). The operator often types eight
hex chars (`2c6994c2`) — resolve it against the sessions list:

```sh
BASE=${DSI_UI:?set DSI_UI}
SHORT=2c6994c2                       # ← replace with the operator's fragment
ID=$(curl -s "$BASE/api/dsh/sessions" | jq -r --arg s "$SHORT" \
  '.sessions[] | select(.sessionId | startswith("session-" + $s)) | .sessionId')
TITLE=$(curl -s "$BASE/api/dsh/sessions" | jq -r --arg s "$SHORT" \
  '.sessions[] | select(.sessionId | startswith("session-" + $s)) | .title')
echo "$ID  ($TITLE)"
```

Row shape: `.sessions[] | {sessionId, title, running, workspace, origin,
parentSessionId}`. Empty result → the fragment matches nothing; say so and
list the nearest titles instead of guessing. Several matches → show them
and ask.

## Step 2 — The tail, and DSH's own counters FIRST

```sh
curl -s "$BASE/api/dsh/session/$ID/events?full=1" > /tmp/dsi-session.tail.json
jq '.ledgerStats' /tmp/dsi-session.tail.json
```

`ledgerStats` is DSH's own ledger (turns, steps, inputTokens, outputTokens,
cacheReadTokens, uncachedInputTokens, llmMs, toolMs, ttftMs, decodeMs). These
OUTRANK every estimate — quote them verbatim, never rescale them (same rule
as dsi-token-spent Step 0.6). One step = one model round-trip; total tokens
INCLUDE cached input.

Then the merged conversation, already shaped for reading:

```sh
jq '{lastSeq, running, n:(.entries|length), kinds:(.entries|group_by(.kind)|map({(.[0].kind):length})|add)}' /tmp/dsi-session.tail.json
jq -r '.entries[] | select(.kind=="user-message") | "\(.seq)  \(.text // .content | tostring | .[0:200])"' /tmp/dsi-session.tail.json
```

Entry kinds: `user-message`, `assistant-message`, `tool-call`, `tool-result`,
`turn-lifecycle`, `files-edited`. The payload also carries `todos`, `goal`,
`permission`, `deliverables`, `knobEvents` — projections of the live
connection (empty/null on an ended session; the raw `goal/change` and
`todo/write` events are only in the file, Step 5).

## Step 3 — Page back to seq 0 (the tail is NOT the whole session)

`?full=1` returns only the LAST page (RCA trap #2: on an 893-seq session it
covered seq 489–893 — the first 489 needed two more calls). One curl is never
enough for a long session. Loop:

```sh
BEFORE=$(jq -r '.entries | map(.seq) | min' /tmp/dsi-session.tail.json)
PAGES=1
while [ -n "$BEFORE" ] && [ "$BEFORE" != "null" ]; do
  OUT=/tmp/dsi-session.p$PAGES.json
  curl -s "$BASE/api/dsh/session/$ID/history?beforeSeq=$BEFORE" > "$OUT"
  N=$(jq '.entries|length' "$OUT"); HM=$(jq -r '.hasMore' "$OUT")
  BEFORE=$(jq -r '.entries | map(.seq) | min // empty' "$OUT")
  echo "page $PAGES: got=$N hasMore=$HM"
  [ "$HM" = "true" ] || break
  PAGES=$((PAGES+1))
done
```

Pages are NEWEST-first; reverse them before narrating. Coverage check:
`min(seq)` of the oldest page should be near the session's first event —
if the pages stop early, say so rather than analysing a prefix.

## Step 4 — Analyze

The ledger is in hand; the analysis is the agent's job, not this skill's.
Useful cuts on the merged entries: user-message seqs are the phase
boundaries; tool-result entries with an `error` are the error ledger; a
run of identical tool-call entries is a degenerate loop (three identical
zero-change calls = a loop, name it). For a spend REPORT on the CURRENT
session, that is `dsi-token-spent`, not this skill.

## Step 5 — Fallback: DSI is down (the only sanctioned ritual)

When no DSI base answers 200, read the on-disk ledger. Shape, so it is not
rediscovered:

```sh
S=$(find ~/.dsh/sessions -maxdepth 2 -type d -name "session-$SHORT*" | head -1)
zstd -d -q -f "$S/session.v4.jsonl.zstd" -o /tmp/dsi-session.jsonl   # ~10 ms
```

Raw JSONL, one event per line, each `{type, seq, time, data}` (first line is
the `{type:"session", id, cwd, agentPreset}` header). Event types:
`user/message` (`.data.content`, `.data.source.kind` = user | agent-message |
subagent-settled | goal | skill-invocation | runtime-context),
`assistant/message` (`.data.message.content[]` of reasoning/text/tool_use;
`.data.usage.{inputTokens,outputTokens,cacheReadTokens}` per step),
`tool/call`, `tool/result` (`.data.error` non-null = failed),
`goal/change` (`.data.operation` create/pause/resume/block/complete,
`.data.goal.phase`), `todo/write`, `turn/start|end`, `step/start|end`,
`job/registered|settled`, `subagent/catalog`. Times are epoch ms (UTC) —
convert with `strftime` before narrating.

## Boundaries

- Read-only: `curl`, `jq`, `zstd -d` to /tmp. Never POST to a session route
  (prompt/fork/rename/respond live beside the ones above).
- `ledgerStats` is quoted, never estimated. If an estimate disagrees with it
  by orders of magnitude, the estimate is wrong.
- Port numbers appear in this skill only as examples; `$DSI_UI` is the rule.
- This skill reads. It does not restart, merge, sync, or report spend —
  those are dsi-restart, dsi-sync, dsi-token-spent.
