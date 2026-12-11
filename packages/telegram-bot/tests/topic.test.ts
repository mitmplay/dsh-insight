import { describe, expect, it, vi } from 'vitest';

import { cleanTopicName, createTopicNamer, topicClause, topicOf } from '../src/topic.ts';
import { createTopicMemory } from '../src/topic.ts';

describe('topicOf — the clause appears only for a message Telegram says is in a topic (ADR-0100 D5-T1)', () => {
	it('flag true + a numeric thread id → { threadId }', () => {
		expect(topicOf({ is_topic_message: true, message_thread_id: 77 })).toEqual({ threadId: 77 });
		expect(topicOf({ is_topic_message: true, message_thread_id: 1 })).toEqual({ threadId: 1 });
		expect(topicOf({ is_topic_message: true, message_thread_id: 0 })).toEqual({ threadId: 0 });
	});

	it('flag false or absent → undefined, whatever the thread id says (General, a reply thread in a non-forum group)', () => {
		expect(topicOf({ is_topic_message: false, message_thread_id: 77 })).toBeUndefined();
		expect(topicOf({ message_thread_id: 77 })).toBeUndefined();
		expect(topicOf({ message_thread_id: 1 })).toBeUndefined();
		expect(topicOf({})).toBeUndefined();
	});

	it('flag true without a numeric thread id → undefined (A3 broken degrades to no clause)', () => {
		expect(topicOf({ is_topic_message: true })).toBeUndefined();
		expect(topicOf({ is_topic_message: true, message_thread_id: '77' as unknown as number })).toBeUndefined();
	});

	it('a truthy-but-not-true flag is not a topic', () => {
		expect(topicOf({ is_topic_message: 1 as unknown as boolean, message_thread_id: 77 })).toBeUndefined();
	});
});

describe('topicClause — the name is an addition, the thread number is always there (ADR-0100 D5-T2)', () => {
	const T = { threadId: 77 };

	it('with a name → `, topic "<name>" (thread N)`; without → `, topic thread N`', () => {
		expect(topicClause(T, 'Bugs')).toBe(', topic "Bugs" (thread 77)');
		expect(topicClause(T)).toBe(', topic thread 77');
		expect(topicClause(T, undefined)).toBe(', topic thread 77');
	});

	it('AC8 — a quote inside the name never ends the quoted name: `"` becomes `\'`', () => {
		expect(topicClause(T, 'My "Bug" List')).toBe(`, topic "My 'Bug' List" (thread 77)`);
	});

	it('a whitespace-only or empty name means no name; a padded name is trimmed', () => {
		expect(topicClause(T, '   ')).toBe(', topic thread 77');
		expect(topicClause(T, '')).toBe(', topic thread 77');
		expect(topicClause(T, '  Bugs\t')).toBe(', topic "Bugs" (thread 77)');
	});

	it('cleanTopicName — only a non-empty string survives', () => {
		expect(cleanTopicName('Bugs')).toBe('Bugs');
		expect(cleanTopicName(42)).toBeUndefined();
		expect(cleanTopicName(undefined)).toBeUndefined();
		expect(cleanTopicName({ name: 'Bugs' })).toBeUndefined();
	});
});

describe('createTopicNamer — best-effort, remembered per process (ADR-0100 D5-T3)', () => {
	function clock(start = 1_000_000) {
		let t = start;
		return { now: () => t, advance: (ms: number) => { t += ms; } };
	}

	it('asks once and remembers the name (AC6 — two messages, same chat and thread)', async () => {
		const fetchName = vi.fn(async () => 'Bugs');
		const name = createTopicNamer(fetchName, { now: clock().now });
		expect(await name(-100, 77)).toBe('Bugs');
		expect(await name(-100, 77)).toBe('Bugs');
		expect(fetchName).toHaveBeenCalledTimes(1);
		expect(fetchName).toHaveBeenCalledWith(-100, 77);
	});

	it('AC7 — a failed lookup is remembered for 60 s, then tried again', async () => {
		const fetchName = vi.fn(async (): Promise<string | undefined> => undefined);
		const c = clock();
		const name = createTopicNamer(fetchName, { now: c.now });
		expect(await name(-100, 77)).toBeUndefined();
		c.advance(59_999);
		expect(await name(-100, 77)).toBeUndefined();
		expect(fetchName).toHaveBeenCalledTimes(1); // no second call inside 60 s
		c.advance(1);
		expect(await name(-100, 77)).toBeUndefined();
		expect(fetchName).toHaveBeenCalledTimes(2); // a second call after 60 s
	});

	it('the failure TTL is an option', async () => {
		const fetchName = vi.fn(async (): Promise<string | undefined> => undefined);
		const c = clock();
		const name = createTopicNamer(fetchName, { now: c.now, failureTtlMs: 500 });
		await name(-100, 77);
		c.advance(499);
		await name(-100, 77);
		expect(fetchName).toHaveBeenCalledTimes(1);
		c.advance(1);
		await name(-100, 77);
		expect(fetchName).toHaveBeenCalledTimes(2);
	});

	it('a throw becomes undefined, and is remembered like any failure', async () => {
		const fetchName = vi.fn(async (): Promise<string> => { throw new Error('429 Too Many Requests'); });
		const c = clock();
		const name = createTopicNamer(fetchName, { now: c.now });
		expect(await name(-100, 77)).toBeUndefined();
		expect(await name(-100, 77)).toBeUndefined();
		expect(fetchName).toHaveBeenCalledTimes(1);
	});

	it('AC5/AC7 — a failure that later succeeds is remembered as a name from then on', async () => {
		let answer: string | undefined;
		const fetchName = vi.fn(async () => answer);
		const c = clock();
		const name = createTopicNamer(fetchName, { now: c.now });
		expect(await name(-100, 77)).toBeUndefined();
		c.advance(60_000);
		answer = 'Bugs';
		expect(await name(-100, 77)).toBe('Bugs');
		expect(await name(-100, 77)).toBe('Bugs');
		expect(fetchName).toHaveBeenCalledTimes(2);
	});

	it('a non-string or empty name → undefined', async () => {
		const name = createTopicNamer(async () => ({ name: 'Bugs' }), { now: clock().now });
		expect(await name(-100, 77)).toBeUndefined();
		const empty = createTopicNamer(async () => '   ', { now: clock().now });
		expect(await empty(-100, 77)).toBeUndefined();
	});

	it('names of two threads in two chats never mix', async () => {
		const fetchName = vi.fn(async (chatId: number, threadId: number) => `t${chatId}x${threadId}`);
		const name = createTopicNamer(fetchName, { now: clock().now });
		expect(await name(-100, 77)).toBe('t-100x77');
		expect(await name(-100, 78)).toBe('t-100x78');
		expect(await name(-200, 77)).toBe('t-200x77');
		expect(await name(-100, 77)).toBe('t-100x77');
		expect(fetchName).toHaveBeenCalledTimes(3);
	});

	it('two asks in flight for one topic share one call', async () => {
		let release!: (v: string) => void;
		const fetchName = vi.fn(() => new Promise<string>((r) => { release = r; }));
		const name = createTopicNamer(fetchName, { now: clock().now });
		const a = name(-100, 77);
		const b = name(-100, 77);
		release('Bugs');
		expect(await Promise.all([a, b])).toEqual(['Bugs', 'Bugs']);
		expect(fetchName).toHaveBeenCalledTimes(1);
	});
});
describe('createTopicMemory — one remembered topic per chat, read fresh (ADR-0100 D5-R3/R4, amendment 2026-12-11)', () => {
	it('AC11 — two chats do not mix; forget clears one and leaves the other; an unknown chat is undefined', () => {
		const memory = createTopicMemory();
		memory.set(-1001, { threadId: 46 });
		memory.set(-1002, { threadId: 77 });
		expect(memory.reader(-1001)()).toEqual({ threadId: 46 });
		expect(memory.reader(-1002)()).toEqual({ threadId: 77 });
		memory.forget(-1001);
		expect(memory.reader(-1001)()).toBeUndefined();
		expect(memory.reader(-1002)()).toEqual({ threadId: 77 }); // the other chat's note survives
		expect(memory.reader(-9999)()).toBeUndefined();
	});

	it('a later set replaces the topic; a reader taken earlier sees it (read at every call, not when built)', () => {
		const memory = createTopicMemory();
		const current = memory.reader(-1001);
		expect(current()).toBeUndefined(); // nothing remembered yet
		memory.set(-1001, { threadId: 46 });
		expect(current()).toEqual({ threadId: 46 });
		memory.set(-1001, { threadId: 90 });
		expect(current()).toEqual({ threadId: 90 });
	});

	it('the note holds the thread id only — a name on the update is not kept', () => {
		const memory = createTopicMemory();
		memory.set(-1001, { threadId: 46, name: 'Bugs' } as { threadId: number; name: string });
		expect(memory.reader(-1001)()).toEqual({ threadId: 46 });
	});

	it('forgetting a chat that never wrote is harmless', () => {
		const memory = createTopicMemory();
		expect(() => memory.forget(-1001)).not.toThrow();
		expect(memory.reader(-1001)()).toBeUndefined();
	});
});
