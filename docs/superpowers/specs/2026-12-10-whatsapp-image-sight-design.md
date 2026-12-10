# WhatsApp Image Sight — design

- Date: 2026-12-10
- Status: DRAFT v2 — awaiting the operator's approval (brainstorming gate; nothing built yet). v2 = after the builder review; see "Builder review" at the end.
- Born from: session `session-d0774134-4508-49f6-a051-5e3415c52154` — a photo sent to the `whatsapp-2` bot reached the agent as `"image-2026-12-10T03-21-16-727Z.bin" could not be downloaded (No message present)`.
- Feeds: ADR-0109 (dsi-adr) → spec (dsi-spec) → execution (dsi-task, split-session).

## TL;DR

Every image sent to a WhatsApp bot fails today, on every model. The bot hands Baileys the message's *content* (`{ imageMessage }`) where Baileys' `downloadMediaMessage` expects the *full message* (`{ key, message }`); Baileys reads one level too deep, finds nothing, and throws `No message present`. The unit tests never saw it because the downloader is mocked at the seam.

On top of that fix, this change gives both chat doors (WhatsApp and Telegram) the behaviour the operator asked for: an image goes to the model as native sight when the model can read it; when the host rejects it because the model cannot, the chat gets a reply that says **the model can't read images**, and the photo is kept — landed as a file the agent can reach by path.

## Glossary (layman)

- **Door** — a chat bridge into DSH: the WhatsApp bot, the Telegram bot, or DSI's own web attach button.
- **WAMessage** — one WhatsApp message as Baileys hands it over: an envelope (`key`: who/which chat/id) plus the `message` content (`{ imageMessage: … }`).
- **Content** — the inside of that envelope. Baileys' downloader wants the envelope; DSI was passing the inside.
- **Native sight** — the model is sent the pixels directly (`prompt.images[]` as base64) and looks at them.
- **Landing** — the bytes are written under `<workspace>/.telegram-inbox/<stamp>/<name>` through DSI's file route, and the prompt names the path instead of the pixels.
- **Host** — DSH itself. It decides at prompt admission whether the current model accepts images.
- **Reason** — the host's machine-readable *why* inside a rejection (`details.reason`), e.g. `MODEL_DOES_NOT_SUPPORT_IMAGES`. The code (`session/attachment-invalid`) is the family; the reason is the member.

## Why

WhatsApp photos never reach the agent. The Telegram door works for vision models because Telegram's API hands back a `file_id`; Baileys needs the full message instead. And when the model is text-only, *both* doors misreport: DSI maps every host rejection to HTTP 502, and both bots' `busyLine` treats any 502 as "agent is busy" — so a photo to a text-only model is answered with *"The agent is busy — try again shortly, or /cancel."* and the photo is dropped.

## Goals

1. A photo sent to a WhatsApp bot reaches a vision model as pixels (the same outcome Telegram has today).
2. When the model cannot read images, the chat reply says at least `the model can't read images` — on both doors.
3. In that case the photo is not lost: it is landed as a file and the agent's prompt carries the path.
4. "Agent is busy" is said only when the host actually said `session/agent-busy`.
5. A failed download leaves a diagnosable trace (the error's status and message, and which keys the message carried).

## Non-goals

- Changing what the DSI **web** attach button does on a text-only model (it already shows the host's own message; approach 3 was declined).
- Changing DSH's admission rules or `inputModalities` — the host stays the single judge of capability.
- Auto-switching to a vision model.
- View-once / disappearing photos (see Open questions).
- Friendlier copy for the host's *other* attachment refusals (too large, unsupported type) beyond not lying about them.

## Anti-goals (a failure even if it "works")

- A photo silently dropped with no note and no reply.
- A retry that re-prompts with pixels after the host already refused them (a loop or a duplicated turn).
- The fallback landing failing in a way that throws out of the router — a landing failure is one note, never a failed turn (the rule `landFiles` already lives by).
- Saying "the model can't read images" when the host refused for another reason (too large, unsupported type) — that is the same class of lie as today's "busy".

## Constraints

- `attachments.ts` is deliberately Baileys-agnostic (its header; the downloader is injected by `index.ts`). That stays.
- AGENTS.md ASDLC: no product code before `dsi-task` is loaded in the execution session.
- Both bots are separate publishable packages (`packages/whatsapp-bot`, `packages/telegram-bot`); shared logic belongs in `packages/chat-bridge`, which they both already depend on. Chat-bridge cannot import from either bot (the arrow points the other way).

## Approaches considered

**1. Honest line only.** Key a reply on `session/attachment-invalid`; narrow the busy match. The photo is dropped. — Rejected by the operator: it loses the photo and is not the "treated as an attachment" behaviour they described.

**2. Line + keep the photo as a file, shared helper in chat-bridge (CHOSEN).** The bytes are still in the bot's memory when the host rejects, so the retry is cheap; both doors get identical behaviour from one helper; no DSI server change. Give-up: the agent gets a path, not pixels — it cannot *see* a text-only-model photo, it can only move/open/upload it.

**3. The rule in DSI's prompt route** (pre-check `session/modelCatalog`, convert or refuse there, so the web attach matches). — Rejected: touches `src/lib/server` (live surface → worktree lane) and pulls the composer into scope for a bot-originated ask.

## Decisions

### D1 — Hand Baileys the full WAMessage, not the content

Today: `index.ts:839` injects `(_media, message) => downloadMediaMessage(message, …)`, and `attachments.ts:124` calls it with `message ?? {}` where `message` is the *content* (`msg.message`). Baileys does `extractMessageContent(message.message)` (`baileys/lib/Utils/messages.js:848`), i.e. it reads `.message` of what it is given — undefined for `{ imageMessage }` → `Boom('No message present', 400)` (`:850`).

**Verified by spike (2026-12-10, baileys 7.0.2 from this repo; offline by construction — every URL is a non-WhatsApp host, which Baileys refuses before opening a socket):**

```
A  content-only {imageMessage}                      <- what DSI passes today
   -> 400 "No message present"
B  full {key, message:{imageMessage}}               <- the fix
   -> 400 "Media URL is not on a WhatsApp media host"   (past the check; refused at the host check)
C  full, viewOnceMessageV2 wrapper                  -> 400 "Media URL is not on a WhatsApp media host"
D  full, ephemeralMessage wrapper                   -> 400 "Media URL is not on a WhatsApp media host"
E  a wrapper with NO key (content-level wrapper)    -> 400 "No message present"
```

A and E reproduce the bug exactly; B, C and D get past the `No message present` check. C and D also show Baileys unwraps view-once and disappearing wrappers itself once it has the full message.

Change: `MediaDownloader` becomes `(media: InboundMedia, fullMessage: TMessage) => Promise<Buffer>`; `ShapeDeps` gains `fullMessage`, passed straight through; `index.ts` injects `(_media, full) => downloadMediaMessage(full, 'buffer', {})`.

- *Rejected: unwrap on DSI's side with `normalizeMessageContent`.* The planner's first theory. It would not help here (the content is already unwrapped) and would turn this loud failure into a silent drop.
- *Rejected: re-wrap as `{ message: content }` without `key`.* Works only while the reupload context is not passed; Baileys' re-upload path logs and re-requests by `message.key` (`messages.js:838-840`). The full message is the honest shape.

### D2 — The downloader seam carries the full message; attachments.ts stays Baileys-free

`WaMessage` (`index.ts:176-181`) is DSI's own narrowed copy of the Baileys message (`{ key, text, mentions?, message? }`), built in the upsert handler (`index.ts:824`). It gains the original Baileys message object (e.g. `full: m`), `routeUpdate` passes it into `shapeInbound` via `deps.fullMessage`, and `shapeInbound(message, deps)` keeps its `message` (content) argument for media detection. Types stay structural (`Record<string, unknown>`), so no Baileys import enters `attachments.ts`.

- *Rejected: `attachments.ts` imports Baileys types.* Breaks the stated design of the file and couples pure shaping to the library.

### D3 — On the model-can't-read-images rejection: reply the line, land the images as files, prompt again with the path

The host's rejection already travels: DSH throws `RemoteError('session/attachment-invalid', 'Model "…" does not support image input.', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })` (`dsh-api-session-controller/lib/types/commands.js:359-365`); DSI passes `code`, `message`, `details` through `mapRpcFailure` (`src/lib/server/dsh-rpc.ts:445-463`) with status 502 (`statusFor`, `:418-420`). The last hop drops the reason: `DsiClientError` carries only `status`, `code`, `message` (`packages/chat-bridge/src/dsi-client.ts:28-38`, raised at `:142-144`) — see D4.

Flow when the model cannot read images:

```mermaid
sequenceDiagram
    participant U as User (WhatsApp/Telegram)
    participant B as Bot
    participant D as DSI route
    participant H as DSH host
    U->>B: photo
    B->>B: download bytes (full message)
    B->>D: prompt(text, images)
    D->>H: session.prompt
    H-->>D: attachment-invalid / MODEL_DOES_NOT_SUPPORT_IMAGES
    D-->>B: 502 {code, details.reason}
    B->>B: classify → model-no-images
    B-->>U: "the model can't read images …"
    B->>D: file(name, mediaType, base64)  (per image)
    D-->>B: {path}
    B->>D: prompt(retry text — no images)
    D->>H: session.prompt
```

The retry prompt is text-only (D7), so the host admits it. The bytes for the landing are `shaped.images` — already base64, already size-checked — mapped one-to-one into landing records.

- *Rejected: retry inside the DSI route.* Approach 3.
- *Rejected: pre-check the catalog and skip the first prompt.* Two sources of truth for capability (DSI's copy vs the host's live `agent.model.current()`); the host is the judge, the rejection is the signal.

### D4 — One classifier in chat-bridge replaces both `busyLine`s; dsi-client carries the reason

`packages/whatsapp-bot/src/index.ts:231-236` and `packages/telegram-bot/src/index.ts:221-226` both read `err.code === 'session/agent-busy' || err.status === 502`. The `status === 502` half is the bug: `statusFor` puts *every* host rejection on 502.

Code alone is not enough: `session/attachment-invalid` is a family with several reasons on this host (`MODEL_DOES_NOT_SUPPORT_IMAGES`, `IMAGE_TOO_LARGE`, `UNSUPPORTED_IMAGE_TYPE`, `FILE_NOT_STAGED`, `QUEUE_EDIT_NON_TEXT`, and a generic `{ reason: error.code }`). Saying "the model can't read images" for an oversized image would be today's lie in new clothes.

Change, in two parts:
1. `DsiClientError` grows an optional `details` (read from the route's error body, which `mapRpcFailure` already sends). One small change in chat-bridge; the DSI server is untouched.
2. New shared export `classifyPromptError(err)`:
   - `{ kind: 'busy' }` iff `code === 'session/agent-busy'`;
   - `{ kind: 'model-no-images' }` iff `code === 'session/attachment-invalid' && details?.reason === 'MODEL_DOES_NOT_SUPPORT_IMAGES'`;
   - `null` for everything else.

Each bot maps a kind to its own copy (the words stay per-door; WhatsApp and Telegram already word things their own way).

**What the other former-502s now get** (`session/not-found`, `subagent/unauthorized`, the other attachment refusals, a dead proxy's 502, 503 `host-unreachable`): the thrown path each bot already has — WhatsApp `Something went wrong: <status> <code>` (`index.ts:843`); Telegram's existing outer handler. Today they are told "busy", which is false; a status-and-code line is more honest. *(My call; the operator may want friendlier words for these — out of scope unless said.)*

- *Rejected: keep per-bot copies.* Two places to forget; this bug exists in both because it was copied.
- *Rejected: match on code only.* Cannot tell the model's limitation from an oversized file (above).
- *Rejected: match on the message text.* Brittle against host wording.

### D5 — The reply line (copy)

Both doors: `The model can't read images, so I've attached <the photo | them> as a file for the agent instead.` The required substring is `the model can't read images`.

- Several images, all landed: `… so I've attached them as files for the agent instead.` and every path is listed in the prompt.
- Several images, some landed: `… so I've attached 2 of 3 as files for the agent instead.`
- None landed (file route failed): `The model can't read images, and saving <the photo|them> as a file failed — it could not be passed on.`

The line must NOT suggest "send it as a document instead": on both doors a document whose mimetype is a whitelisted image type is routed to `images[]`, not to files (`whatsapp attachments.ts:133-135`, `telegram attachments.ts:77-83`), so the user would hit the same refusal. *(Wording is my call; the operator set the minimum, not the words.)*

### D6 — A failed download leaves a trace

`shapeInbound` keeps its user-facing note (unchanged). `index.ts` logs one line when `shaped.notes` is non-empty: the note, the Boom's `status` and `message`, and `Object.keys(err.data?.message ?? msg.message)` (the Boom carries the message in `data`, `messages.js:850`).

- *Rejected: putting the keys in the prompt note.* That text goes to the model; it is a developer diagnostic, not conversation.

### D7 — What the retry prompt contains

Rule: **the retry text is the original prompt text, with the newly landed image paths added and the line appended.** Concretely:

- Start from the `promptText` that was sent (and refused) in the first prompt.
- Add each landed image path to the `Attached files:` list — the existing block if the message also carried a document (its path was landed *before* the first prompt and is already in that text), else a new block. **Documents are never re-landed**, so there is no duplicate file in the inbox and no duplicate block.
- Append the D5 line, so the model knows why it holds a file instead of pixels.

Download notes (`could not be downloaded`, `too large`) are already part of the original text and ride along unchanged. The line is said twice on purpose: to the chat (D5) and to the model (here).

### D8 — An empty retry is not sent

If nothing landed and the message has no caption and no other text, the retry text would be just the D5 line about a failed save — there is nothing for the agent to act on. Then the bot **stops after the chat line**; no second prompt (DSI would otherwise answer `400 empty-text` only if the line were omitted, and a prompt that says only "saving failed" is noise).

### D9 — One shot, by construction

The no-images branch is consulted **only when the refused input carried `images`**. The retry input carries none, so the same rejection cannot happen to it, and there is no flag to forget. The retry is a second `client.prompt` in the same function — not a recursive call into the prompt path.

If the retry itself fails: `busy` → the busy line is said after the D5 line; anything else → the thrown path, as for any prompt.

### D10 — Structure in each bot (no recursion, fall-through to the normal turn)

- **WhatsApp** `promptAndTurn` (`index.ts:282-295`): the catch classifies; on `model-no-images` it lands, replies the line, builds the retry input, **re-reads `since`** (ADR-0106 D1 — the baseline is the ledger position before the prompt that is actually watched), sends the retry, and then falls through to presence + `runTurn` exactly as for a first prompt.
- **Telegram** `promptAndStream` (`index.ts:336-363`): the same inside its inner `try` — ownership is already claimed, the retry goes out, then the same stream runs; `finally` releases as today.

### D11 — Shared types live where the shared code lives

chat-bridge exports a structural `ImageLanding { name; mediaType; data }` and `imagesToLandings(images): ImageLanding[]`. WhatsApp's existing `LandedFile` has the same shape, so no import is needed across the package arrow. Telegram's photos are all named `photo.jpg`; each landing call gets its own stamped inbox directory, so names do not collide.

## What changes where (file map)

| File | Change |
|---|---|
| `packages/whatsapp-bot/src/attachments.ts` | `MediaDownloader` + `ShapeDeps.fullMessage`; pass it through at the download call (`:124`) |
| `packages/whatsapp-bot/src/index.ts` | `WaMessage` carries the original Baileys message; upsert handler + `routeUpdate` pass it; inject the full message (`:839`); classifier replaces `busyLine` (`:231-236`); the fallback + retry in `promptAndTurn` (`:282-295`); the D6 log line |
| `packages/telegram-bot/src/index.ts` | classifier replaces `busyLine` (`:221-226`); the fallback + retry in `promptAndStream` (`:336-363`) |
| `packages/chat-bridge/src/dsi-client.ts` | `DsiClientError.details?` |
| `packages/chat-bridge/src/` (new small module) | `classifyPromptError`, `ImageLanding`, `imagesToLandings` |
| `packages/whatsapp-bot/tests/attachments.test.ts`, `router.test.ts` | downloader receives the full message; the real-Baileys pin (below); fallback paths |
| `packages/telegram-bot/tests/…` | fallback paths |
| `packages/chat-bridge/tests/…` | classifier; `details` carried |

**The pin for this exact bug** (regression test, deterministic offline, no socket): run Baileys' *real* `downloadMediaMessage` on two shapes and assert the exact messages —
- the content-only shape → `'No message present'` (names the bug);
- the full `{ key, message: { imageMessage: { url: 'http://127.0.0.1:9/x', mediaKey: Buffer.alloc(32) } } }` → `'Media URL is not on a WhatsApp media host'` (proves it got past the check).

Do **not** use an `mmg.whatsapp.net` URL in the test: that path leaves the offline route and fails later, for a different reason (`Cannot derive from empty media key`, or a real fetch). And because the Baileys pin cannot see what `index.ts` passes, add a router-level assertion: **the injected downloader receives an object with `.key` and `.message`.**

## Consequences

**Gains** — WhatsApp photos work on vision models for the first time; both doors say the true reason on a text-only model; the photo survives as a file; "busy" means busy; one classifier, two doors; the host's reason reaches the bots for any future use.

**Accepted give-ups** — on a text-only model the agent cannot see the photo, only reach its path; the fallback costs one refused prompt + one landing per image + one more prompt; the other former-502 cases read as a status-and-code line instead of a (false) "busy"; the landed image keeps its generated `image-<ts>.bin` name unless WhatsApp sent a filename.

**Does not change** — the host's admission; DSI's prompt and file routes; the 20 MB cap; the inbox location (`.telegram-inbox/`, R3 in the attachments header, recorded not changed); the DSI web attach.

## Open questions (theirs)

1. **View-once and disappearing photos.** With D1 Baileys would download them (spike C and D), but DSI's `readInboundMedia` reads only top-level keys, so a wrapped photo is not detected and goes down the text path as an empty prompt. Detection is one line (`normalizeMessageContent` in the upsert handler). Proposed: **leave out of this change**, file as a follow-up — a view-once photo carries an expectation of one look.
2. **The live proof for the text-only branch.** H1 below needs a session whose current model has no `image` in `inputModalities`. If none is configured on the floor, the fallback is proven by tests + a mocked host rejection only.

## Left to the builder

- Exact final copy per door within D5's fixed substring and plural rules.
- Test file names.

## Verification (Live-Verify Gate — to be declared before the first live probe)

- **H1 (vision):** a photo sent to the `whatsapp-2` bot on `glm-5.4` produces a session ledger entry with an image part (not a `could not be downloaded` note), and the agent's answer describes the picture.
- **H1 (text-only):** the chat gets the `the model can't read images` line and the session shows a landed file path in the prompt. Depends on open question 2.

## Builder review (2026-12-10)

A fresh reviewer read v1 as the builder. Disposition:
- **Adopted as written:** the spike table was re-run with offline-only inputs and exact messages (v1's B/C rows reached the network and so were not reproducible; the view-once result itself held — the reviewer's failing case was a wrapper without `key`, now row E). `DsiClientError` does not carry `details` (v1 said the reason would be logged) → D4 part 1. The file map missed `WaMessage`/`routeUpdate` → D2 + map. "Send it as a document" was false on both doors → D5. Compose rule, empty retry, multiple images, mixed message, retry failures, structure, type ownership, placement → D7–D11. Log the Boom status/message → D6. Exact-message assertions + router-level assertion → test section.
- **Settled as my call (overturn freely):** other former-502 cases get the status-and-code line (D4); copy for partial/failed saves (D5); no retry when nothing landed and nothing else to say (D8).
- **Still theirs:** the two open questions above.