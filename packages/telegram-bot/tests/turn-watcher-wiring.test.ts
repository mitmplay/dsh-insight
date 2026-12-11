import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi, type Mock } from 'vitest';

import type { ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { DsiClientError, type DsiClient } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { createTurnOwnership, foreignTurnStrategy, mappedSessions, routeUpdate, type BotDeps } from '../src/index.ts';
import { createTopicMemory } from '../src/topic.ts';
import { createTelegramOut, type TelegramOutApi } from '../src/telegram-out.ts';
import type { TelegramOut } from '../src/reply-stream.ts';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const GROUP = -1003817121854;
const OTHER = -1009999999999;
const SESSION = 'session-group';

function mapWith(...chats: Array<[number, string]>): ChatMap {
	const out: ChatMap = {};
	for (const [id, sessionId] of chats) out[String(id)] = { sessionId, cwd: '/' };
	return out;
}

/** A router harness with a fake client, a fresh ownership registry, and a capturing out seam. */
function harness(opts: { running?: boolean; text?: string; promptThrows?: unknown; chats?: Array<[number, string]> } = {}) {
	const ownership = createTurnOwnership();
	const sent: string[] = [];
	const out: TelegramOut = {
		sendMessage: vi.fn(async (text: string) => {
			sent.push(text);
			return { messageId: 1 };
		}),
		editMessage: vi.fn(async () => {}),
		sendPhoto: vi.fn(async () => ({ messageId: 2 }))
	};
	const client = {
		prompt: vi.fn(async () => {
			if (opts.promptThrows !== undefined) throw opts.promptThrows;
			return { accepted: true };
		}),
		turn: vi.fn(async () => ({ ok: true, running: opts.running ?? false })),
		events: vi.fn(async () => ({ ok: true as const, entries: [{ kind: 'assistant-message', text: opts.text ?? 'the answer', reasoning: 'never shown' }], lastSeq: 1, running: false, liveStream: null, pendingAnswers: [] }))
	} as unknown as DsiClient;
	const map = mapWith(...(opts.chats ?? [[GROUP, SESSION]]));
	const deps: BotDeps = { settings: { botToken: 't', allowUserIds: [1], token: 'x', agentPreset: 'bot-ops' }, client, map, save: () => {}, chatId: GROUP, out, load: async () => ({ bytes: Buffer.alloc(0), size: 0 }), ownership };
	return { deps, ownership, client, out, sent, map };
}

/** A finished turn as the ledger holds it: `turn-lifecycle start`, the assistant message, `turn-lifecycle end`. */
function ledger(texts: string[], from = 1): Array<Record<string, unknown>> {
	const out: Array<Record<string, unknown>> = [];
	let seq = from - 1;
	const push = (e: object) => out.push({ seq: ++seq, time: 0, ...e });
	push({ kind: 'turn-lifecycle', phase: 'start' });
	for (const text of texts) push({ kind: 'assistant-message', text, reasoning: 'secret', streaming: false });
	push({ kind: 'turn-lifecycle', phase: 'end' });
	return out;
}

/** A DELTA-faithful events fake: entries with `seq > since`, `lastSeq` = the ledger's position. */
function deltaClient(entries: Array<Record<string, unknown>>, turn = async () => ({ ok: true as const, running: false })) {
	return {
		turn: vi.fn(turn),
		events: vi.fn(async (_id: string, since: number) => ({ ok: true as const, entries: entries.filter((e) => (e['seq'] as number) > since), lastSeq: (entries.at(-1)?.['seq'] as number | undefined) ?? 0, running: false, liveStream: null, pendingAnswers: [] }))
	};
}

describe('promptAndStream owns its turn (ADR-0101 D7, R3)', () => {
	it('ownership is claimed BEFORE the prompt and still held while the stream runs, then released', async () => {
		const h = harness();
		const seen: boolean[] = [];
		h.deps.stream = vi.fn(async () => {
			seen.push(h.ownership.isOwned(SESSION));
			return { messageId: 1, chunks: [], diagrams: [] };
		});
		h.client.prompt = vi.fn(async () => {
			seen.push(h.ownership.isOwned(SESSION));
			return { accepted: true };
		});
		await routeUpdate({ from: { id: 1 }, chat: { id: GROUP }, text: 'hello' }, h.deps);
		expect(seen).toEqual([true, true]); // claimed before prompt, held during the stream
		expect(h.ownership.isOwned(SESSION)).toBe(false); // released in finally
	});

	it('a refused (busy) prompt → the busy reply, the stream never runs, ownership released', async () => {
		const h = harness({ promptThrows: new DsiClientError(502, 'session/agent-busy', 'busy') });
		h.deps.stream = vi.fn();
		await routeUpdate({ from: { id: 1 }, chat: { id: GROUP }, text: 'hello' }, h.deps);
		expect(h.sent).toEqual(['The agent is busy — try again shortly, or /cancel.']);
		expect(h.deps.stream).not.toHaveBeenCalled();
		expect(h.ownership.isOwned(SESSION)).toBe(false);
	});

	it('a prompt that throws for another reason propagates, and ownership is STILL released', async () => {
		const h = harness({ promptThrows: new Error('boom') });
		await expect(routeUpdate({ from: { id: 1 }, chat: { id: GROUP }, text: 'hello' }, h.deps)).rejects.toThrow('boom');
		expect(h.ownership.isOwned(SESSION)).toBe(false);
	});

	it('a stream that throws mid-turn releases ownership too', async () => {
		const h = harness();
		h.deps.stream = vi.fn(async () => {
			expect(h.ownership.isOwned(SESSION)).toBe(true);
			throw new Error('telegram down');
		});
		await expect(routeUpdate({ from: { id: 1 }, chat: { id: GROUP }, text: 'hello' }, h.deps)).rejects.toThrow('telegram down');
		expect(h.ownership.isOwned(SESSION)).toBe(false);
	});
});

describe('mappedSessions — what the watcher polls', () => {
	it('every live session once; a chat with no session yet is not a session; owned() reflects the registry live', () => {
		const ownership = createTurnOwnership();
		const map = mapWith([GROUP, SESSION], [OTHER, SESSION], [734, 'session-priv']);
		map['55'] = { sessionId: null, cwd: '/' };
		const s = mappedSessions(map, ownership);
		expect(s.map((x) => x.sessionId).sort()).toEqual([SESSION, 'session-priv']); // default string sort
		const group = s.find((x) => x.sessionId === SESSION)!;
		expect(group.owned()).toBe(false);
		ownership.claim(SESSION);
		expect(group.owned()).toBe(true);
	});
});

describe('foreignTurnStrategy — a foreign turn goes to every chat mapped to its session (ADR-0101 D7)', () => {
	it('one mapped chat → ONE stream, to that chat, through the out seam the strategy was given', async () => {
		const h = harness({ text: '4' });
		const outs = new Map<number, TelegramOut>();
		const stream = vi.fn(async (o: { sessionId: string; out: TelegramOut }) => {
			await o.out.sendMessage(o.sessionId);
			return { messageId: 1, chunks: [], diagrams: [] };
		});
		const strategy = foreignTurnStrategy({ client: h.client, map: h.map, stream, makeOut: (chatId) => (outs.get(chatId) ?? h.out) });
		await strategy(SESSION);
		expect(stream).toHaveBeenCalledTimes(1);
		expect(stream.mock.calls[0]?.[0].sessionId).toBe(SESSION);
		expect(h.sent).toEqual([SESSION]);
	});

	it('a session mapped to TWO chats → posted to both', async () => {
		const h = harness({ chats: [[GROUP, SESSION], [OTHER, SESSION]] });
		const made: number[] = [];
		const stream = vi.fn(async () => ({ messageId: 1, chunks: [], diagrams: [] }));
		const strategy = foreignTurnStrategy({ client: h.client, map: h.map, stream, makeOut: (chatId) => {
			made.push(chatId);
			return h.out;
		} });
		await strategy(SESSION);
		expect(made).toEqual([GROUP, OTHER]);
		expect(stream).toHaveBeenCalledTimes(2);
	});

	it('a session no chat maps to → nothing streamed', async () => {
		const h = harness();
		const stream = vi.fn();
		const strategy = foreignTurnStrategy({ client: h.client, map: h.map, stream, makeOut: () => h.out });
		await strategy('session-unmapped');
		expect(stream).not.toHaveBeenCalled();
	});

	it('a failing chat is logged once and the other chat still gets the turn', async () => {
		const h = harness({ chats: [[GROUP, SESSION], [OTHER, SESSION]] });
		const log = vi.fn();
		let n = 0;
		const stream = vi.fn(async () => {
			if (n++ === 0) throw new Error('chat gone');
			return { messageId: 1, chunks: [], diagrams: [] };
		});
		const strategy = foreignTurnStrategy({ client: h.client, map: h.map, stream, makeOut: () => h.out, log });
		await strategy(SESSION);
		expect(stream).toHaveBeenCalledTimes(2);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]?.[0])).toContain('chat gone');
	});

	it('ADR-0106 for the watcher — the baseline is the line before the LATEST start: an earlier turn\'s answer is never the foreign turn\'s', async () => {
		const { foreignTurnBaseline } = await import('../src/index.ts');
		const entries = [...ledger(['OLD ANSWER']), ...ledger(['the peer answer'], 5)]; // seq 1–4 is history, 5–7 is the foreign turn
		const { events } = deltaClient(entries);
		expect(await foreignTurnBaseline({ events } as unknown as Pick<DsiClient, 'events'>, SESSION)).toBe(4);
		const empty = deltaClient([]);
		expect(await foreignTurnBaseline({ events: empty.events } as unknown as Pick<DsiClient, 'events'>, SESSION)).toBeUndefined(); // runTurn keeps its own fallback
	});

	it('the REAL strategy end to end, TWO chats on the session: the turn has ENDED before the strategy attaches, and BOTH chats still get the answer', async () => {
		const h = harness({ chats: [[GROUP, SESSION], [OTHER, SESSION]] });
		const { events, turn } = deltaClient(ledger(['the peer answer'])); // ended: every look says not running
		h.client.events = events as unknown as DsiClient['events'];
		h.client.turn = turn as unknown as DsiClient['turn'];
		const edits: Array<[number, string]> = [];
		const makeOut = (chatId: number): TelegramOut => ({
			sendMessage: vi.fn(async () => ({ messageId: 1 })),
			editMessage: vi.fn(async (_id: number, text: string) => { edits.push([chatId, String(text)]); }),
			sendPhoto: vi.fn(async () => ({ messageId: 2 }))
		});
		await foreignTurnStrategy({ client: h.client, map: h.map, makeOut })(SESSION); // the real streamReply
		expect(edits).toEqual([[GROUP, 'the peer answer'], [OTHER, 'the peer answer']]); // the second chat attaches after the end and is not told "no reply"
	});

	it('the REAL strategy end to end: the watcher sees a foreign turn → the real streamReply posts the final text to the mapped chat, never reasoning', async () => {
		const h = harness({ running: false, text: 'the peer answer' });
		let poll = 0;
		h.client.turn = vi.fn(async () => ({ ok: true, running: poll++ === 0 })); // the watcher's poll sees it running; runTurn's first poll sees it ended
		h.client.events = deltaClient(ledger(['the peer answer'])).events; // delta-faithful: the turn is already in the ledger, start → answer → end
		const { startTurnWatcher } = await import('../src/index.ts');
		const watcher = startTurnWatcher({ client: h.client, map: h.map, ownership: h.ownership, strategy: foreignTurnStrategy({ client: h.client, map: h.map, makeOut: () => h.out }), intervalMs: 5 });
		watcher.start();
		await vi.waitFor(() => expect((h.out.editMessage as unknown as Mock).mock.calls.length).toBe(1));
		await watcher.stop();
		const edited = (h.out.editMessage as unknown as Mock).mock.calls.map((c) => String(c[1]));
		expect(edited).toEqual(['the peer answer']);
		expect(h.sent).toEqual(['…']); // one placeholder → one post
		for (const t of [...edited, ...h.sent]) expect(t).not.toContain('secret');
	});
});

describe('the return address for a foreign turn (ADR-0100 D5-R, amendment 2026-12-11)', () => {
	/** The Telegram api as a recorder: every call's full argument list. */
	function recordingApi() {
		return {
			sendMessage: vi.fn(async (..._args: unknown[]) => ({ message_id: 1 })),
			editMessageText: vi.fn(async (..._args: unknown[]) => true),
			sendPhoto: vi.fn(async (..._args: unknown[]) => ({ message_id: 2 }))
		};
	}
	/** `makeOut` built the way main() builds it: the sender with THIS chat's reader from the one memory. */
	function makeOutLikeMain(api: TelegramOutApi, memory: ReturnType<typeof createTopicMemory>) {
		return (chatId: number): TelegramOut => createTelegramOut(api, chatId, vi.fn(), memory.reader(chatId), () => memory.forget(chatId));
	}

	it('AC12 — a foreign turn on a session mapped to a chat that last wrote in topic 46: the outgoing send and photo carry message_thread_id: 46', async () => {
		const h = harness({ chats: [[GROUP, SESSION]] });
		const memory = createTopicMemory();
		memory.set(GROUP, { threadId: 46 });
		const api = recordingApi();
		const stream = vi.fn(async (o: { out: TelegramOut }) => {
			const sent = await o.out.sendMessage('the peer answer');
			await o.out.editMessage(sent.messageId, 'the peer answer, final');
			await o.out.sendPhoto(new Uint8Array([1]));
			return { messageId: sent.messageId, chunks: [], diagrams: [] };
		});
		await foreignTurnStrategy({ client: h.client, map: h.map, stream, makeOut: makeOutLikeMain(api, memory) })(SESSION);
		expect(api.sendMessage.mock.calls).toEqual([[GROUP, 'the peer answer', { message_thread_id: 46 }]]);
		expect(api.sendPhoto.mock.calls[0]!.slice(0, 1).concat(api.sendPhoto.mock.calls[0]!.slice(2))).toEqual([GROUP, { message_thread_id: 46 }]);
		expect(api.editMessageText.mock.calls).toEqual([[GROUP, 1, 'the peer answer, final']]); // the edit finds the topic already there
	});

	it('a chat that never wrote in a topic gets the foreign turn with a chat id only (today\'s call)', async () => {
		const h = harness({ chats: [[GROUP, SESSION]] });
		const api = recordingApi();
		const stream = vi.fn(async (o: { out: TelegramOut }) => {
			await o.out.sendMessage('the peer answer');
			return { messageId: 1, chunks: [], diagrams: [] };
		});
		await foreignTurnStrategy({ client: h.client, map: h.map, stream, makeOut: makeOutLikeMain(api, createTopicMemory()) })(SESSION);
		expect(api.sendMessage.mock.calls).toEqual([[GROUP, 'the peer answer']]);
	});

	it('two chats on one session, each with its own remembered topic: each send goes to its own', async () => {
		const h = harness({ chats: [[GROUP, SESSION], [OTHER, SESSION]] });
		const memory = createTopicMemory();
		memory.set(GROUP, { threadId: 46 });
		const api = recordingApi();
		const stream = vi.fn(async (o: { out: TelegramOut }) => {
			await o.out.sendMessage('the peer answer');
			return { messageId: 1, chunks: [], diagrams: [] };
		});
		await foreignTurnStrategy({ client: h.client, map: h.map, stream, makeOut: makeOutLikeMain(api, memory) })(SESSION);
		expect(api.sendMessage.mock.calls.map((c) => [c[0], c[2]])).toEqual([[GROUP, { message_thread_id: 46 }], [OTHER, undefined]]);
	});

	it('a dead topic on a foreign turn: one log line, the turn is resent with no thread, and the chat is forgotten', async () => {
		const h = harness({ chats: [[GROUP, SESSION]] });
		const memory = createTopicMemory();
		memory.set(GROUP, { threadId: 46 });
		const api = recordingApi();
		api.sendMessage.mockRejectedValueOnce(Object.assign(new Error('Bad Request'), { error_code: 400, description: 'Bad Request: message thread not found' }));
		const log = vi.fn();
		const stream = vi.fn(async (o: { out: TelegramOut }) => {
			await o.out.sendMessage('the peer answer');
			return { messageId: 1, chunks: [], diagrams: [] };
		});
		const strategy = foreignTurnStrategy({ client: h.client, map: h.map, stream, log, makeOut: (chatId) => createTelegramOut(api, chatId, log, memory.reader(chatId), () => memory.forget(chatId)) });
		await strategy(SESSION);
		expect(api.sendMessage.mock.calls).toEqual([[GROUP, 'the peer answer', { message_thread_id: 46 }], [GROUP, 'the peer answer']]);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]![0])).toMatch(/^\[telegram-bot\] topic rejected, sent without one \(Bad Request: message thread not found\)$/);
		expect(memory.reader(GROUP)()).toBeUndefined();
	});
});

describe('boot wiring — the watcher starts with the bot and stops with it (ADR-0101 D7)', () => {
	const idx = readFileSync(join(pkgRoot, 'src', 'index.ts'), 'utf8');

	it('source gate — ownership is created once, passed to every update\'s deps, and the watcher starts before bot.start(', () => {
		expect(idx.match(/createTurnOwnership\(\);/g)).toHaveLength(1); // one CALL site (the declaration is not one)
		expect(idx).toContain('const ownership = createTurnOwnership();');
		expect(idx).toContain('chatId, out, load, ownership, ...');
		expect(idx.indexOf('watcher.start();')).toBeLessThan(idx.indexOf('await bot.start('));
		expect(idx.indexOf('startTurnWatcher({')).toBeGreaterThan(idx.indexOf('const bot = new Bot(settings.botToken);'));
	});

	it('source gate — the watcher is stopped after bot.start() resolves, inside a finally (a crash never leaves it polling)', () => {
		const start = idx.indexOf('await bot.start(');
		const stop = idx.indexOf('await watcher.stop();');
		expect(stop).toBeGreaterThan(start);
		const between = idx.slice(start, stop);
		expect(between).toMatch(/\} finally \{/);
		expect(idx.match(/await watcher\.stop\(\);/g)).toHaveLength(1);
	});

	it('grep gate — status-listener.ts is untouched by this wave and nothing in src/ listens on a new port', () => {
		const sl = readFileSync(join(pkgRoot, '..', 'chat-bridge', 'src', 'status-listener.ts'), 'utf8');
		expect(sl).not.toMatch(/turn-watcher|watcher/);
		for (const file of ['index.ts']) {
			const src = readFileSync(join(pkgRoot, 'src', file), 'utf8');
			expect(src).not.toMatch(/\.listen\(/);
			expect(src).not.toMatch(/createServer\(/);
		}
	});
});
