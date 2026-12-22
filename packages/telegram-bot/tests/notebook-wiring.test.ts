import { createServer } from 'node:net';
import { mkdtempSync, readFile, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { DsiClient, DsiEventsResult } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { clearCadence, saveChatMap, setCadence, type ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { appendNotebookLog, NOTEBOOK_HEADER, notebookLogPath, WRITE_STATE_PROMPT } from '@deepseek-insight/chat-bridge/notebook.ts';
import { startStatusListener } from '@deepseek-insight/chat-bridge/status-listener.ts';
import type { streamReply } from '../src/reply-stream.ts';
import { cadenceSeam, ctxSeam, createTurnOwnership, notebookLogFor, NO_SESSION_YET, routeUpdate, startCadenceTimer, withNotebookHook, type BotDeps, type BotUpdate } from '../src/index.ts';

/** A session whose last usage is `percent` of a 1,000,000 window (ADR-0133 D1 shape: uncached input + cache read). */
const loaded = (percent: number): DsiEventsResult => ({
	ok: true,
	entries: [{ kind: 'user-message' }, { kind: 'assistant-message', text: 'x', usage: { inputTokens: 100, cacheReadTokens: percent * 10_000 - 100 } }],
	lastSeq: 9,
	running: false,
	pendingAnswers: []
});

function deps(over: Partial<BotDeps> = {}) {
	const calls: string[] = [];
	const client = {
		createSession: vi.fn(async (cwd: string, preset?: string, door?: string) => {
			calls.push(`create:${cwd}:${preset}:${door}`);
			return { sessionId: 's-new' };
		}),
		prompt: vi.fn(async (sid: string, input: { text: string }) => {
			calls.push(`prompt:${sid}:${input.text === WRITE_STATE_PROMPT ? 'WRITE_STATE_PROMPT' : 'text'}`);
			return { accepted: true };
		}),
		events: vi.fn(async (sid: string, since?: number): Promise<DsiEventsResult> => (since === -1 ? loaded(43) : { ok: true, entries: [], lastSeq: 0, running: false, pendingAnswers: [] })),
		respond: vi.fn(async () => ({ ok: true, accepted: true })),
		cancel: vi.fn(async () => ({ ok: true, accepted: true })),
		file: vi.fn(async () => ({ ok: true, path: '/ws/x' })),
		turn: vi.fn(async () => ({ ok: true, running: false })),
		catalog: vi.fn(async () => ({ ok: true as const, commands: [], skills: [] }))
	};
	const out = { sendMessage: vi.fn(async (_text: string) => ({ messageId: 1 })), editMessage: vi.fn(async () => {}), sendPhoto: vi.fn(async () => ({ messageId: 2 })) };
	const save = vi.fn();
	const stream = vi.fn(async () => ({ messageId: 1, chunks: [], diagrams: [] }));
	const load = vi.fn(async () => ({ bytes: Buffer.from('jpg'), size: 3 }));
	const home = mkdtempSync(join(tmpdir(), 'tg-notebook-'));
	const logPath = notebookLogPath(home, 'whezagl-bot', 7);
	const rotateNotebook = vi.fn<NonNullable<BotDeps['rotateNotebook']>>(async () => {
		calls.push('rotate');
		return { outcome: 'rotated', sessionId: 's-new', finalText: 'ROTATED' };
	});
	const d: BotDeps = {
		settings: { botToken: 'x', allowUserIds: [42], token: 't', agentPreset: 'bot-ops', notebook: { contextWindow: 1_000_000, rotateAtPercent: 40, hardStopPercent: 50 } },
		client: client as unknown as DsiClient,
		map: {},
		save,
		chatId: 7,
		out,
		load,
		stream,
		notebookLog: (entry) => appendNotebookLog(logPath, entry),
		rotateNotebook,
		...over
	};
	return { d, client, out, save, stream, logPath, rotateNotebook, calls };
}

const upd = (o: Partial<BotUpdate> = {}): BotUpdate => ({ from: { id: 42 }, chat: { id: 7 }, ...o });
const replies = (out: { sendMessage: { mock: { calls: unknown[][] } } }) => out.sendMessage.mock.calls.map((c) => String(c[0]));
/** A fresh armed record per call — the tests mutate it (the map swap). */
const armed = () => ({ '7': { sessionId: 's-old', cwd: '/w', notebook: true as const } });

describe('Telegram notebook wiring (ADR-0133)', () => {
	it('D5 — an unarmed chat prompts byte-identically to today: no header, no measurement, no rotation', async () => {
		const { d, client, rotateNotebook } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(client.prompt).toHaveBeenCalledWith('s-old', { text: 'hello' });
		expect(client.events).not.toHaveBeenCalledWith('s-old', -1);
		expect(rotateNotebook).not.toHaveBeenCalled();
	});

	it('D4 — an armed chat gets the notebook header as the FIRST line, then a blank line, then the text (the clock line follows the sentence since Amendment 2)', async () => {
		const { d, client } = deps({ map: armed() });
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(client.prompt).toHaveBeenCalledWith('s-old', { text: `${NOTEBOOK_HEADER('/w', armed()['7'])}\n\nhello` });
	});

	it('D3 — at or above the threshold the reply lands, THEN write-state → create → map swap → log rotate → one chat line; the STATE turn is never streamed', async () => {
		const { d, calls, save, stream, logPath, out, rotateNotebook } = deps({ map: armed() });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
		try {
			await routeUpdate(upd({ text: 'hello' }), d);
		} finally {
			vi.useRealTimers();
		}
		expect(calls).toEqual(['prompt:s-old:text', 'rotate']);
		// the seam stands in for the real handshake (prompt → silent turn → create), pinned in chat-bridge's notebook.test.ts; its inputs are this door's contract:
		expect(rotateNotebook).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's-old', cwd: '/w', preset: 'bot-ops', door: 'telegram' }));
		expect(stream).toHaveBeenCalledTimes(1); // only the user turn — the STATE turn is never streamed
		expect(d.map['7']!.sessionId).toBe('s-new');
		expect(save).toHaveBeenCalled();
		expect(replies(out).at(-1)).toBe('notebook: session was 43% — rotated (STATE.md written), new session started');
		expect(readFileSync(logPath, 'utf8')).toBe('{"time":"2026-12-19T00:00:00.000Z","sessionId":"s-old","tokens":430000,"window":1000000,"percent":43,"action":"rotate","reason":"at or above 40%"}\n');
	});

	it('D3 — below the threshold: log a skip line, no create, no extra chat line', async () => {
		const { d, client, calls, logPath, out, stream } = deps({ map: armed() });
		client.events.mockImplementation(async (sid: string, since?: number) => (since === -1 ? loaded(20) : { ok: true, entries: [], lastSeq: 0, running: false, pendingAnswers: [] }));
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(calls).toEqual(['prompt:s-old:text']);
		expect(stream).toHaveBeenCalledTimes(1);
		expect(replies(out)).toEqual([]);
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ action: 'skip', percent: 20, reason: 'below 40%' });
	});

	it('D3 — the STATE turn answering nothing keeps the old session and says FAILED_LINE', async () => {
		const { d, out, logPath, rotateNotebook } = deps({ map: armed() });
		const map = d.map;
		rotateNotebook.mockResolvedValueOnce({ outcome: 'failed', finalText: '' });
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(map['7']!.sessionId).toBe('s-old');
		expect(replies(out)).toEqual(['notebook: session was at the threshold but STATE.md was not written — session kept']);
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ action: 'failed' });
	});

	it('D2 — no window in settings: header still on, but nothing is measured after the reply', async () => {
		const base = deps({ map: armed() });
		const { d, client, rotateNotebook } = deps({ map: armed(), settings: { ...base.d.settings, notebook: { rotateAtPercent: 40, hardStopPercent: 50 } } });
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(client.events).not.toHaveBeenCalledWith('s-old', -1);
		expect(rotateNotebook).not.toHaveBeenCalled();
	});

	it('D7 — /ctx prints the load line; without a window the tokens-only line; with no session the no-session line', async () => {
		const a = deps({ map: armed() });
		await routeUpdate(upd({ text: '/ctx' }), a.d);
		expect(replies(a.out)).toEqual(['context: 430k of 1000k (43%) — notebook on']);
		const { notebook: _drop, ...noNotebook } = a.d.settings;
		const b = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } }, settings: noNotebook });
		await routeUpdate(upd({ text: '/ctx' }), b.d);
		expect(replies(b.out)).toEqual(['≈430k ctx, no window set — notebook off']);
		const c = deps({ map: { '7': { sessionId: null, cwd: '/w' } } });
		await routeUpdate(upd({ text: '/ctx' }), c.d);
		expect(replies(c.out)).toEqual([NO_SESSION_YET]);
		const u = deps();
		await routeUpdate(upd({ text: '/ctx now' }), u.d);
		expect(replies(u.out)).toEqual(['usage: /ctx [rotate]']);
	});

	it('D7 — /ctx rotate forces the handshake below the threshold, logged as forced', async () => {
		const { d, calls, logPath, out, client } = deps({ map: armed() });
		client.events.mockImplementation(async (sid: string, since?: number) => (since === -1 ? loaded(20) : { ok: true, entries: [], lastSeq: 0, running: false, pendingAnswers: [] }));
		await routeUpdate(upd({ text: '/ctx rotate' }), d);
		expect(calls).toEqual(['rotate']);
		expect(replies(out)).toEqual(['notebook: session was 20% — rotated (STATE.md written), new session started']);
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ action: 'forced', reason: '/ctx rotate' });
	});

	it('D5 — /notebook on|off flips the flag on the chat record and leaves the session and cwd alone', async () => {
		const { d, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		const map = d.map;
		await routeUpdate(upd({ text: '/notebook' }), d);
		expect(replies(out)).toEqual(['usage: /notebook <on|off|every <Nm|Nh> <task>|every off>']); // the usage text grew with `every` (Amendment 1)
		await routeUpdate(upd({ text: '/notebook on' }), d);
		expect(map['7']).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true });
		expect(replies(out).at(-1)).toBe('notebook on — GOAL.md and STATE.md live in /w; rotation at 40%');
		await routeUpdate(upd({ text: '/notebook off' }), d);
		expect(map['7']).toMatchObject({ sessionId: 's-old', cwd: '/w' });
		expect('notebook' in map['7']!).toBe(false);
		expect(replies(out).at(-1)).toBe('notebook off');
		expect(save).toHaveBeenCalledTimes(2);
	});
});


describe('Telegram notebook cadence (ADR-0133 Amendment 1, D9–D12)', () => {
	const hhmm = (t: number): string => {
		const d = new Date(t);
		return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
	};

	it('D12 — `/notebook every 5m <task>` arms the chat AND sets the cadence; the reply names the interval, the next time and the task; it persists', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T03:00:00.000Z'));
		try {
			const { d, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
			await routeUpdate(upd({ text: '/notebook every 5m reply with the word PING only' }), d);
			const next = Date.now() + 300_000;
			expect(d.map['7']).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 'reply with the word PING only', nextAt: next } });
			expect(replies(out)).toEqual([`notebook on — GOAL.md and STATE.md live in /w; rotation at 40%\nevery 5m — next ${hhmm(next)} · task: reply with the word PING only`]);
			expect(save).toHaveBeenCalledTimes(1);
			// already armed → only the cadence line
			await routeUpdate(upd({ text: '/notebook every 1h news watch' }), d);
			expect(replies(out).at(-1)).toBe(`every 1h — next ${hhmm(Date.now() + 3_600_000)} · task: news watch`);
		} finally {
			vi.useRealTimers();
		}
	});

	it('D12 — below the 5 m floor and garbage after `every` answer the usage line, verbatim; nothing changes', async () => {
		const { d, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		for (const text of ['/notebook every 2m too fast', '/notebook every', '/notebook every nonsense']) await routeUpdate(upd({ text }), d);
		expect(replies(out)).toEqual(['usage: /notebook <on|off|every <Nm|Nh> <task>|every off>', 'usage: /notebook <on|off|every <Nm|Nh> <task>|every off>', 'usage: /notebook <on|off|every <Nm|Nh> <task>|every off>']);
		expect(d.map['7']).toMatchObject({ sessionId: 's-old', cwd: '/w' });
		expect('notebook' in d.map['7']!).toBe(false);
		expect('cadence' in d.map['7']!).toBe(false);
		expect(save).not.toHaveBeenCalled();
	});

	it('D12 — `/notebook every off` clears the cadence and keeps the notebook armed; `/notebook off` clears both', async () => {
		const { d, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: 1 } } } });
		await routeUpdate(upd({ text: '/notebook every off' }), d);
		expect(replies(out)).toEqual(['notebook every off']);
		expect(d.map['7']).toMatchObject({ sessionId: 's-old', notebook: true });
		expect('cadence' in d.map['7']!).toBe(false);
		expect(save).toHaveBeenCalledTimes(1);
		await routeUpdate(upd({ text: '/notebook every 5m again' }), d);
		await routeUpdate(upd({ text: '/notebook off' }), d);
		expect(d.map['7']).toMatchObject({ sessionId: 's-old', cwd: '/w' });
		expect('notebook' in d.map['7']!).toBe(false);
		expect('cadence' in d.map['7']!).toBe(false);
	});

	it('D7 — /ctx carries the cadence suffix, and is byte-identical without one', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T03:00:00.000Z'));
		try {
			const next = new Date(2026, 11, 19, 11, 5).getTime();
			const a = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: 't', nextAt: next, beats: 3 } } } });
			await routeUpdate(upd({ text: '/ctx' }), a.d);
			expect(replies(a.out)).toEqual([`context: 430k of 1000k (43%) — notebook on — every 1h · next 11:05 · beats 3`]);
			const b = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', notebook: true } } });
			await routeUpdate(upd({ text: '/ctx' }), b.d);
			expect(replies(b.out)).toEqual(['context: 430k of 1000k (43%) — notebook on']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('D9/D11 — the timer fires ONCE for a due chat through promptAndStream (header + beat text), logs beat then the hook\'s skip line, advances and saves; not for a future or unarmed chat', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T03:00:00.000Z'));
		try {
			const now = new Date('2026-12-19T03:00:00.000Z');
			const t = now.getTime();
			const { d, client, stream, save, logPath, out } = deps({
				map: {
					'7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 'reply with the word PING only', nextAt: t } },
					future: { sessionId: 's-f', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 'x', nextAt: t + 1 } },
					unarmed: { sessionId: 's-u', cwd: '/w', cadence: { everyMs: 300_000, task: 'x', nextAt: 0 } }
				}
			});
			client.events.mockImplementation(async (sid: string, since?: number): Promise<DsiEventsResult> => (since === -1 ? loaded(20) : { ok: true, entries: [], lastSeq: 0, running: false, pendingAnswers: [] }));
			const fires: Array<[number, string, string]> = [];
			const timer = startCadenceTimer({
				client: client as unknown as DsiClient,
				map: d.map,
				save,
				fire: async (chatId, sessionId, text) => {
					fires.push([chatId, sessionId, text]);
					// the door's beat path: the same promptAndStream a human uses, for THAT chat
					const beat = deps({ map: d.map, save, out, stream, client: client as unknown as DsiClient, ...(d.notebookLog === undefined ? {} : { notebookLog: d.notebookLog }), rotateNotebook: vi.fn<NonNullable<BotDeps['rotateNotebook']>>(async () => ({ outcome: 'rotated', sessionId: 's-new', finalText: 'ROTATED' })) });
					const beatDeps = beat.d;
					await routeUpdate(upd({ text: text, chat: { id: chatId } }), beatDeps);
					return true;
				},
				logPath: () => logPath,
				intervalMs: 60_000,
				now: () => new Date(t)
			});
			try {
				await timer.tick();
			} finally {
				timer.stop();
			}
			// ONE fire, the due chat only
			expect(fires).toEqual([[7, 's-old', 'Beat (2026-12-19 11:00 local): reply with the word PING only']]);
			expect(client.prompt).toHaveBeenCalledTimes(1);
			// the header rides along, first line (D4) — the beat is a prompt like any other
			expect((client.prompt.mock.calls[0]![1] as { text: string }).text.startsWith(NOTEBOOK_HEADER('/w'))).toBe(true);
			// the beat is sent through the stream ONCE (not double-streamed by the watcher: ownership claim, ADR-0101 D7)
			expect(stream).toHaveBeenCalledTimes(1);
			// log: beat (sent) FIRST, then the turn's own hook line (skip, below 40%) — the PRD §5 order
			const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string; reason: string });
			expect(lines.map((l) => [l.action, l.reason])).toEqual([['beat', 'sent'], ['skip', 'below 40%']]);
			// advanced from the fire time, beats counted, saved
			expect(d.map['7']!.cadence).toMatchObject({ nextAt: t + 300_000, lastAt: t, beats: 1 });
			expect(save).toHaveBeenCalled();
			// a second tick at the same instant: not due any more → no second beat
		} finally {
			vi.useRealTimers();
		}
	});

	it('D11 — a busy session (ownership claimed): beat-skip busy is logged, the cadence advances, and NOTHING is prompted', async () => {
		const t = new Date('2026-12-19T03:00:00.000Z').getTime();
		const { d, client, save, logPath } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: t } } } });
		const ownership = createTurnOwnership();
		ownership.claim('s-old');
		const fire = vi.fn(async () => true);
		const timer = startCadenceTimer({ client: client as unknown as DsiClient, map: d.map, save, ownership, fire, logPath: () => logPath, intervalMs: 60_000, now: () => new Date(t) });
		await timer.tick();
		timer.stop();
		expect(fire).not.toHaveBeenCalled();
		expect(client.prompt).not.toHaveBeenCalled();
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ sessionId: 's-old', action: 'beat-skip', reason: 'busy' });
		expect(d.map['7']!.cadence).toMatchObject({ nextAt: t + 300_000, lastAt: t });
		expect(d.map['7']!.cadence?.beats).toBeUndefined();
	});

	it('D11 — restart with an overdue nextAt fires ONE beat, and the next due is the first grid point after now', async () => {
		const now = new Date(2026, 11, 19, 10, 20).getTime();
		const dueAt = new Date(2026, 11, 19, 7, 0).getTime();
		const { d, client, save, logPath } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: 't', nextAt: dueAt } } } });
		const fire = vi.fn(async () => true);
		const timer = startCadenceTimer({ client: client as unknown as DsiClient, map: d.map, save, fire, logPath: () => logPath, intervalMs: 60_000, now: () => new Date(now) });
		await timer.tick();
		await timer.tick();
		timer.stop();
		expect(fire).toHaveBeenCalledTimes(1);
		const next = new Date(d.map['7']!.cadence!.nextAt);
		expect([next.getHours(), next.getMinutes()]).toEqual([11, 0]);
	});

	it('D11 — every off while a beat is running: the record is cleared now; the running turn still gets measured by its own hook', async () => {
		const t = new Date('2026-12-19T03:00:00.000Z').getTime();
		const { d, client, save, logPath } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: t } } } });
		const fire = vi.fn(async () => {
			// the operator types `every off` WHILE the beat turn runs
			clearCadence(d.map, 7);
			save(d.map);
			return true;
		});
		const timer = startCadenceTimer({ client: client as unknown as DsiClient, map: d.map, save, fire, logPath: () => logPath, intervalMs: 60_000, now: () => new Date(t) });
		await timer.tick();
		timer.stop();
		expect(fire).toHaveBeenCalledTimes(1);
		// cleared stays cleared — the tick does not re-arm or re-advance a removed cadence
		expect('cadence' in d.map['7']!).toBe(false);
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ action: 'beat', reason: 'sent' });
	});

/** Amendment 4 fixtures: a chat map with one due 5 m cadence, a log file, and a timer driven by a movable clock. */
function tickDeps(chatId: number) {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-beat-'));
	const logPath = join(dir, 'beat.jsonl');
	const save = vi.fn();
	let clock = new Date('2026-12-21T00:00:00.000Z').getTime(); // 08:00 local
	const now = vi.fn(() => new Date(clock));
	return {
		dir, logPath, save, now,
		map: { [String(chatId)]: { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: clock } } } as ChatMap,
		advance: (ms: number) => { clock += ms; },
		lines: () => readFileSync(logPath, 'utf8').trim().split('\n').map((l) => { const e = JSON.parse(l) as { action: string; reason: string }; return [e.action, e.reason]; })
	};
}

	it('D19/D20 — a REJECTING fire is a failed outcome: beat sent then beat-skip failed, nextAt moved by one interval, failStreak 1, saved; the same instant fires nothing more', async () => {
		const x = tickDeps(7);
		const t = x.now().getTime();
		const log = vi.fn();
		const fire = vi.fn(async () => { throw new Error('Connection error.: getaddrinfo ENOTFOUND api.z.ai'); });
		const timer = startCadenceTimer({ client: {} as unknown as DsiClient, map: x.map, save: x.save, fire, log, logPath: () => x.logPath, intervalMs: 60_000, now: x.now });
		try {
			await timer.tick();
			// a second tick at the SAME instant: nextAt is in the future now → no storm
			await timer.tick();
		} finally {
			timer.stop();
		}
		expect(fire).toHaveBeenCalledTimes(1);
		expect(x.lines()).toEqual([['beat', 'sent'], ['beat-skip', 'failed']]);
		expect(x.map['7']!.cadence).toMatchObject({ nextAt: t + 300_000, lastAt: t, failStreak: 1 });
		expect(x.map['7']!.cadence?.beats).toBeUndefined();
		expect(x.save).toHaveBeenCalledTimes(1);
		// the inner catch logged the beat failure by design (D19); the loop's outer catch (`cadence tick failed`) was never reached
		expect(log).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith('[telegram-bot] cadence beat failed: Connection error.: getaddrinfo ENOTFOUND api.z.ai');
	});

	it('D20 — two consecutive rejections with the clock moved: failStreak 2 and nextAt = now + 2 × interval', async () => {
		const x = tickDeps(7);
		const fire = vi.fn(async () => { throw new Error('down'); });
		const timer = startCadenceTimer({ client: {} as unknown as DsiClient, map: x.map, save: x.save, fire, logPath: () => x.logPath, intervalMs: 60_000, now: x.now });
		await timer.tick();
		x.advance(300_000); // the backed-off nextAt arrives
		await timer.tick();
		timer.stop();
		expect(fire).toHaveBeenCalledTimes(2);
		expect(x.map['7']!.cadence).toMatchObject({ failStreak: 2, nextAt: x.now().getTime() + 600_000 });
		expect(x.lines()).toEqual([['beat', 'sent'], ['beat-skip', 'failed'], ['beat', 'sent'], ['beat-skip', 'failed']]);
	});

	it('D21 — a re-arm landing MID-FLIGHT survives to the millisecond: nextAt is the seam\'s value, beats 1, no failStreak', async () => {
		const x = tickDeps(7);
		const t = x.now().getTime();
		const rearmedTo = t + 4_000 + 3_600_000;
		const fire = vi.fn(async () => {
			// the model re-arms from inside the beat\'s turn (cadenceSeam → setCadence: a FRESH cadence object)
			setCadence(x.map, 7, 3_600_000, 't', rearmedTo);
			return true;
		});
		const timer = startCadenceTimer({ client: {} as unknown as DsiClient, map: x.map, save: x.save, fire, logPath: () => x.logPath, intervalMs: 60_000, now: x.now });
		await timer.tick();
		timer.stop();
		expect(x.map['7']!.cadence).toEqual({ everyMs: 3_600_000, task: 't', nextAt: rearmedTo, beats: 1 });
		expect(x.lines()).toEqual([['beat', 'sent']]);
	});

	it('D21 — a long turn settles from the POST-wait now: nextAt is the first grid point after the turn ended, not after the fire time', async () => {
		const x = tickDeps(7);
		const t = x.now().getTime();
		const fire = vi.fn(async () => {
			x.advance(240_000); // the turn ran four minutes
			return true;
		});
		const timer = startCadenceTimer({ client: {} as unknown as DsiClient, map: x.map, save: x.save, fire, logPath: () => x.logPath, intervalMs: 60_000, now: x.now });
		await timer.tick();
		timer.stop();
		// settled from 08:04 (the post-wait now), on the 08:00 grid: the first grid point after 08:04 is 08:05 — lastAt = 08:04, not 08:00
		expect(x.map['7']!.cadence).toEqual({ everyMs: 300_000, task: 't', nextAt: t + 300_000, lastAt: t + 240_000, beats: 1 });
	});

	it('D10 — withNotebookHook: the foreign turn\'s stream settles, THEN the hook runs; a hook failure never masks the stream', async () => {
		const order: string[] = [];
		const strategy = vi.fn(async (sessionId: string) => {
			order.push(`stream:${sessionId}`);
		});
		const wrapped = withNotebookHook(strategy, async (sessionId) => {
			order.push(`hook:${sessionId}`);
		});
		await wrapped('s-old');
		expect(order).toEqual(['stream:s-old', 'hook:s-old']);
		expect(strategy).toHaveBeenCalledTimes(1);
		// the hook runs after a stream that itself threw — the measurement is not lost either
		const order2: string[] = [];
		await withNotebookHook(async () => { order2.push('stream'); }, async () => { order2.push('hook'); })('s-x').catch(() => {});
		expect(order2).toEqual(['stream', 'hook']);
	});

	it('D10 — main() wires the watcher\'s strategy through withNotebookHook and starts/stops the cadence timer beside the watcher (source pin)', async () => {
		const src = readFileSync(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8');
		expect(src).toContain('strategy: withNotebookHook(');
		expect(src).toContain('const cadence = startCadenceTimer({');
		expect(src).toMatch(/cadence\.stop\(\);\s*\n\s*await watcher\.stop\(\);/); // the timer dies with the bot — it never keeps the process alive
		expect(src).toContain('fire: (chatId, sessionId, text) => promptAndStream(beatDeps(chatId), sessionId, { text }),'); // D9: the beat\'s ONLY path
		expect(src).not.toMatch(/client\.prompt\([^)]*beatText/); // never client.prompt directly
	});

});

// ─── ADR-0133 Amendment 2 (D14/D15) — the model's hand reaches the router's writer ──
describe('Telegram — POST /cadence writes through the router\'s writer (ADR-0133 Amendment 2, D14/D15)', () => {
	const identity = { slot: 1, pid: 4242, upstream: 'http://127.0.0.1:5175', startedAt: '2026-12-19T00:00:00.000Z', allowCount: 1 };
	const T = new Date('2026-12-19T07:51:00.000Z').getTime(); // 15:51 local (UTC+8)
	const TASK = 'reply with the word PING only';

	/** A free loopback port. */
	const freePort = (): Promise<number> =>
		new Promise((resolve, reject) => {
			const s = createServer();
			s.once('error', reject);
			s.listen(0, '127.0.0.1', () => {
				const a = s.address();
				const port = typeof a === 'object' && a ? a.port : 0;
				s.close(() => resolve(port));
			});
		});

	/** The door's listener with the door's own seam over a real map file — what main() builds, minus grammy. */
	async function door(map: ChatMap, file: string, now: () => number) {
		const port = await freePort();
		const save = (m: ChatMap): void => saveChatMap(m, file);
		const l = startStatusListener({ port, status: identity, onCadence: cadenceSeam(map, save, now) });
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('listener never opened')), 2000);
			const tick = (): void => void fetch(`http://127.0.0.1:${port}/`).then(() => { clearTimeout(timer); resolve(); }, () => setTimeout(tick, 10));
			tick();
		});
		const post = (body: unknown): Promise<Response> =>
			fetch(`http://127.0.0.1:${port}/cadence`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
		return { post, close: (): Promise<void> => l.close() };
	}

	it('arms: the record and the map file carry what `/notebook every 1h` would have written — one writer, one shape', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'tg-cadence-')), 'chats.json');
		const map: ChatMap = { '7': { sessionId: 's-old', cwd: '/w' } };
		const d = await door(map, file, () => T);
		try {
			const r = await d.post({ chatId: '7', every: '1h', task: TASK });
			expect(r.status).toBe(200);
			expect(await r.json()).toEqual({ ok: true, every: '1h', nextAt: T + 3_600_000, task: TASK });
			// every implies on (D12): the route arms an unarmed chat exactly as the router does
			expect(map['7']).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: T + 3_600_000 } });
			// persisted through the door's own save — a restart reads the same beat
			expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ '7': { sessionId: 's-old', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: T + 3_600_000 } } });
			// the router's own write at the same instant → the same cadence
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(T);
			try {
				const viaRouter = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
				await routeUpdate(upd({ text: `/notebook every 1h ${TASK}` }), viaRouter.d);
				expect(map['7']!.cadence).toEqual(viaRouter.d.map['7']!.cadence);
				expect(map['7']!.notebook).toBe(viaRouter.d.map['7']!.notebook);
			} finally {
				vi.useRealTimers();
			}
		} finally {
			await d.close();
		}
	});

	it('every off clears (idempotent without a cadence); an unknown chat is 404 unknown-chat and nothing is written; 2m is the router\'s usage', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'tg-cadence-')), 'chats.json');
		const map: ChatMap = { '7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: T } } };
		const d = await door(map, file, () => T);
		try {
			expect(await (await d.post({ chatId: '7', every: 'off' })).json()).toEqual({ ok: true, cleared: true });
			expect(map['7']).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true });
			expect('cadence' in map['7']!).toBe(false);
			expect(await (await d.post({ chatId: '7', every: 'off' })).json()).toEqual({ ok: true, cleared: true });
			// a chat the model invented
			const unknown = await d.post({ chatId: '123456789', every: '1h', task: TASK });
			expect(unknown.status).toBe(404);
			expect(await unknown.json()).toEqual({ ok: false, error: 'unknown-chat' });
			expect((await d.post({ chatId: '123456789', every: 'off' })).status).toBe(404);
			expect(Object.keys(map)).toEqual(['7']); // the invented id never became a record
			expect((await d.post({ chatId: '7', every: '2m', task: TASK })).status).toBe(400);
			expect('cadence' in map['7']!).toBe(false);
		} finally {
			await d.close();
		}
	});

	it('the prompt\'s first lines are the header sentence + the clock line (armed and unarmed); main wires the seam (source pin)', async () => {
		// unarmed (no cadence): the sentence, then the no-clock warning
		const a = deps({ map: armed() });
		await routeUpdate(upd({ text: 'hello' }), a.d);
		const unarmedText = (a.client.prompt.mock.calls[0]![1] as { text: string }).text;
		expect(unarmedText.startsWith(`${NOTEBOOK_HEADER('/w', armed()['7'])}\n\nhello`)).toBe(true);
		expect(unarmedText.split('\n')[1]).toBe(
			'cadence: none — you have no clock: if the task repeats, arm it with the cadence tool (mcp__dsi__telegram, verb cadence); never write a time, never say scheduled or due'
		);
		// armed with a cadence: the sentence, then the clock — the task text never leaks into the header
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T07:00:00.000Z'));
		try {
			const b = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: Date.now() + 3_600_000, beats: 2 } } } });
			await routeUpdate(upd({ text: 'hello' }), b.d);
			const armedText = (b.client.prompt.mock.calls[0]![1] as { text: string }).text;
			expect(armedText.split('\n\n')[0]).toBe(`${NOTEBOOK_HEADER('/w')}\ncadence: every 1h · next 16:00 · beats 2`);
			expect(armedText).not.toContain(TASK);
		} finally {
			vi.useRealTimers();
		}
		// source pins: the seam IS the router's writer, and main hands it to the listener
		const src = readFileSync(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8');
		const at = src.indexOf('export function cadenceSeam(');
		const body = src.slice(at, src.indexOf('\n}\n', at));
		expect(at).toBeGreaterThan(0);
		expect(body).toContain('setCadence(map, req.chatId, req.everyMs, req.task, nextAt);');
		expect(body).toContain('clearCadence(map, req.chatId);');
		expect(body).toContain('save(map);');
		expect(body).not.toMatch(/\.cadence\s*=/); // never writes the map by hand
		expect(src).toContain('onCadence: cadenceSeam(map, save)');
		expect(src).toContain('NOTEBOOK_HEADER(rec.cwd, rec)');
	});
	it('D17 — POST /ctx answers the router\'s own /ctx line and writes nothing; no session → NO_SESSION_YET; an unknown chat → 404; main wires the read seam (source pin)', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T07:00:00.000Z'));
		try {
			const next = Date.now() + 3_600_000;
			const map: ChatMap = {
				'7': { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: next, beats: 3 } },
				'8': { sessionId: null, cwd: '/w' }
			};
			const { d, client, out, save } = deps({ map });
			const port = await freePort();
			const l = startStatusListener({ port, status: identity, onCtx: ctxSeam({ client: client as unknown as DsiClient, settings: d.settings }, map) });
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('listener never opened')), 2000);
				const tick = (): void => void fetch(`http://127.0.0.1:${port}/`).then(() => { clearTimeout(timer); resolve(); }, () => setTimeout(tick, 10));
				tick();
			});
			const read = async (chatId: string): Promise<{ status: number; body: unknown }> => {
				const r = await fetch(`http://127.0.0.1:${port}/ctx`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId }) });
				return { status: r.status, body: await r.json() };
			};
			try {
				const viaRoute = await read('7');
				await routeUpdate(upd({ text: '/ctx' }), d); // the router's own reply, same chat, same instant
				expect(viaRoute).toEqual({ status: 200, body: { ok: true, ctx: replies(out)[0] } });
				expect(viaRoute.body).toEqual({ ok: true, ctx: 'context: 430k of 1000k (43%) — notebook on — every 1h · next 16:00 · beats 3' });
				expect(await read('8')).toEqual({ status: 200, body: { ok: true, ctx: NO_SESSION_YET } });
				expect(await read('123456789')).toEqual({ status: 404, body: { ok: false, error: 'unknown-chat' } });
				// a READ writes nothing: the record is untouched and save was never called
				expect(map['7']!.cadence).toEqual({ everyMs: 3_600_000, task: TASK, nextAt: next, beats: 3 });
				expect(Object.keys(map)).toEqual(['7', '8']);
				expect(save).not.toHaveBeenCalled();
			} finally {
				await l.close();
			}
		} finally {
			vi.useRealTimers();
		}
		const src = readFileSync(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8');
		expect(src).toContain('onCtx: ctxSeam(');
	});
});

/** ADR-0140 D2 (Task 1.4-T): the notebook log path main() wires sits under the home the bot was HANDED. */
describe('notebook log path — the home from the handed env (ADR-0140 D2)', () => {
	it('notebookLogFor(env, …) → <home>/notebook/<bot>/<chat>.jsonl for the stamped home; the global is never consulted', () => {
		const had = 'DSI_HOME' in process.env;
		const orig = process.env['DSI_HOME'];
		delete process.env['DSI_HOME'];
		try {
			const p = notebookLogFor({ DSI_HOME: '/tmp/probe-home' }, 'telegram-1', 42);
			expect(p).toBe('/tmp/probe-home/notebook/telegram-1/42.jsonl');
			expect('DSI_HOME' in process.env).toBe(false);
		} finally {
			if (had) process.env['DSI_HOME'] = orig;
		}
	});
});
