/**
 * Forum topics (ADR-0100 D5, amendment 2026-12-11) — the who-and-where line of a
 * GROUP message also names the topic the message was written in. Information only:
 * one session per bot is unchanged.
 *
 *   D5-T1 — the clause appears only when Telegram sets `is_topic_message` to true.
 *   D5-T2 — `, topic "<name>" (thread N)`; without a usable name `, topic thread N`.
 *   D5-T3 — the name comes from a seam handed in by main(); this module only
 *           remembers answers and turns every failure into "no name".
 *
 * Pure: no grammY, no network. The one Telegram call lives in main() (index.ts).
 */

/** Which forum topic a message belongs to. */
export type TopicRef = { threadId: number };

/**
 * The per-process note of which topic each chat last wrote in (ADR-0100 D5-R3):
 * one topic per chat, read fresh at every send, empty after a restart. Only a message
 * that gets the topic clause is written here (D5-R4) — the router decides, through
 * `BotDeps.rememberTopic`; this module only holds the note.
 */
export interface TopicMemory {
	set(chatId: number, topic: TopicRef): void;
	forget(chatId: number): void;
	/** The sender's reader for one chat: the chat's remembered topic, or undefined. */
	reader(chatId: number): () => TopicRef | undefined;
}

/** D5-R3/R4 — the topic memory. Pure: no grammY, no network, nothing persisted. */
export function createTopicMemory(): TopicMemory {
	const last = new Map<number, TopicRef>();
	return {
		set: (chatId, topic) => {
			last.set(chatId, { threadId: topic.threadId });
		},
		forget: (chatId) => {
			last.delete(chatId);
		},
		reader: (chatId) => () => last.get(chatId)
	};
}

/** The Telegram fields that say "this message is in a topic". */
export type TopicFields = { is_topic_message?: boolean; message_thread_id?: number };

/**
 * D5-T1 — the topic of a message, or undefined. Present iff `is_topic_message === true`
 * and the thread id is a number. A bare `message_thread_id` is NOT a topic: Telegram
 * also sets it for ordinary reply threads and private chats.
 */
export function topicOf(msg: TopicFields): TopicRef | undefined {
	if (msg.is_topic_message !== true || typeof msg.message_thread_id !== 'number') return undefined;
	return { threadId: msg.message_thread_id };
}

/** A usable topic name: trimmed, `"` → `'` (the clause quotes the name); anything else is "no name". */
export function cleanTopicName(name: unknown): string | undefined {
	if (typeof name !== 'string') return undefined;
	const trimmed = name.trim().replaceAll('"', "'");
	return trimmed.length === 0 ? undefined : trimmed;
}

/** D5-T2 — the words inserted after the group clause of the who-and-where line. */
export function topicClause(topic: TopicRef, name?: string): string {
	const usable = cleanTopicName(name);
	return usable === undefined ? `, topic thread ${topic.threadId}` : `, topic "${usable}" (thread ${topic.threadId})`;
}

export interface TopicNamerOptions {
	/** How long a failed (or empty) lookup is remembered before it is tried again. Default 60 s. */
	failureTtlMs?: number;
	/** The clock seam (ms since the epoch); defaults to Date.now. */
	now?: () => number;
}

/**
 * D5-T3 — the per-process namer behind `deps.topicName`. A name is remembered for the
 * life of the process per `chat:thread`; a failed or empty lookup, and a throw, are
 * remembered for `failureTtlMs` so a topic Telegram will not name costs at most one
 * call per minute — never a failed or duplicated prompt.
 */
export function createTopicNamer(
	fetchName: (chatId: number, threadId: number) => Promise<unknown>,
	opts: TopicNamerOptions = {}
): (chatId: number, threadId: number) => Promise<string | undefined> {
	const failureTtlMs = opts.failureTtlMs ?? 60_000;
	const now = opts.now ?? Date.now;
	const names = new Map<string, string>();
	const failures = new Map<string, number>();
	const inflight = new Map<string, Promise<string | undefined>>();

	return async (chatId, threadId) => {
		const key = `${chatId}:${threadId}`;
		const known = names.get(key);
		if (known !== undefined) return known;
		const failedAt = failures.get(key);
		if (failedAt !== undefined && now() - failedAt < failureTtlMs) return undefined;
		const running = inflight.get(key);
		if (running !== undefined) return running;

		const settled = (async () => {
			let name: string | undefined;
			try {
				name = cleanTopicName(await fetchName(chatId, threadId));
			} catch {
				name = undefined; // best-effort: a throwing seam is "no name", never a failed prompt
			}
			if (name === undefined) failures.set(key, now());
			else names.set(key, name);
			return name;
		})();
		inflight.set(key, settled);
		settled.finally(() => {
			inflight.delete(key);
		});
		return settled;
	};
}
