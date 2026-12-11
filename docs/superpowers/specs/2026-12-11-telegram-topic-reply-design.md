# Design — Telegram replies return to the topic they came from

Short design, 2026-12-11. Companion RCA:
`dev/kb/rca/2026-12/2026-12-11 - RCA — The Reply That Went to General (The Bot Was Told the Topic, and Dropped It on the Way Out).md`.

## Intent and why

Wharsojo writes to a bot inside forum topic 46; the prompt line tells the agent `topic thread 46`, and the
reply lands under General. The topic is read on the way in and never reaches the sender. This change makes the
topic a return address. It amends ADR-0100's amendment of 2026-12-11, which scoped the topic as
"information only".

## Goals, non-goals, anti-goals

- **Goal:** a reply, picture, or unprompted turn for a forum group goes to the topic the operator last wrote in.
- **Non-goal:** one session per topic. Topics still share the bot's one session.
- **Non-goal:** a reply that quotes the message it answers (`reply_to_message_id`).
- **Anti-goal:** a reply lost because a topic was deleted. A send that names a dead topic must still deliver.
- **Anti-goal:** any change to what the agent receives. The prompt line stays byte-identical.

## Constraints

- Telegram's send and photo calls accept `message_thread_id`; the edit call does not (Bot API reference,
  fetched 2026-12-11: `sendMessage` yes, `sendPhoto` yes, `editMessageText` no). A streamed reply is
  send-then-edit, so the first send decides the topic and the edit must send nothing extra.
- The field is for forum supergroups only (same source). A private chat's `message_thread_id` is a reply
  thread, not a topic, which is why `topicOf` requires `is_topic_message` (`src/topic.ts:25-28`).
- `tests/boot.test.ts` gates which module may name Telegram call options: only `src/telegram-out.ts`.

## Approaches

All three let the sender carry an optional thread id. They differ in where an unprompted turn goes.

1. **Remember the last topic per chat (chosen by Wharsojo, 2026-12-11).** Replies use the message's topic;
   unprompted turns use the last topic a message came from in that chat, else General. Small; an unprompted
   turn can land in a topic the operator has left.
2. **Reply topic only.** Unprompted turns always go to General. Rejected: a turn started on the web about
   topic 46 work would surface where nobody is looking.
3. **One session per topic.** Rejected: changes the session model ADR-0100 deliberately kept, for a
   delivery bug.

## The how, as decided

- **The sender.** `createTelegramOut(api, chatId, current)` gains a third argument: a function returning the
  topic to use right now, or undefined. `sendMessage` and `sendPhoto` add `message_thread_id` when it returns
  one. `editMessage` is unchanged. The `TelegramOut` interface that reply-stream and the router call does
  not change.
- **The memory.** One remembered topic per chat, held in the bot process. Set by the router each time a
  message gets the topic clause; read by the sender on every send. The watcher's `makeOut(chatId)` reads the
  same memory, which is what makes approach 1 work.
- **What counts.** Only a message Telegram flags as a topic message in a group is remembered. A private
  chat never sets it.
- **A dead topic.** When a send carried a thread id and Telegram rejects it, the sender forgets the topic,
  retries once with no thread id, and logs one line — the same shape as the existing plain-text fallback.
  Any other error propagates as today.
- **Pictures** go to the same topic as the text they belong to.

## Calls I made without asking (check these)

1. The memory lives in the process, not in the saved chat map. After a bot restart the first unprompted turn
   goes to General. Persisting it is possible later if that bothers you.
2. A rejection counts as a dead topic only when a thread id was actually sent; the retry never fires for
   other failures such as rate limits.

## Left to the builder

- The exact wording of Telegram's rejection for a missing topic: match it without swallowing unrelated
  errors.
- Whether the memory is a small module or part of the existing chat map helpers.

## Tests that pin it

- Sender: with a topic, send and photo carry `message_thread_id`; edit never does; without a topic nothing
  is added.
- Sender: a rejection after sending a thread id retries once without it and logs one line.
- Router: a group message in topic 46, then a foreign turn, sends with thread id 46.
- Router: a private chat flagged as a topic message sends with no thread id (extends AC4).
- Unchanged: every prompt-line test in `tests/commands.test.ts` and `tests/topic.test.ts`.
