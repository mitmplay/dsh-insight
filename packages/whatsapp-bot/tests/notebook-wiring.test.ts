import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { DsiEventsResult } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { DsiClientError } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { saveChatMap, setCadence, type ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { appendNotebookLog, NOTEBOOK_HEADER, notebookLogPath, WRITE_STATE_PROMPT } from '@deepseek-insight/chat-bridge/notebook.ts';
import { startStatusListener } from '@deepseek-insight/chat-bridge/status-listener.ts';
import { cadenceSeam, ctxSeam, notebookLogFor, promptAndTurnForTest as promptAndTurn, NO_SESSION_YET, routeUpdate, startCadenceTimer, type BotDeps, type WaMessage } from '../src/index.ts';

const OP = '1@s.whatsapp.net';
const settings: BotDeps['settings'] = { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops', privateMessage: 'allow', strangers: 'silent', notebook: { contextWindow: 1_000_000, rotateAtPercent: 40, hardStopPercent: 50 } };

/** A session whose last usage is `percent` of a 1,000,000 window (ADR-0133 D1 shape: uncached input + cache read). */
const loaded = (percent: number): DsiEventsResult => ({
	ok: true,
	entries: [{ kind: 'user-message' }, { kind: 'assistant-message', text: 'x', usage: { inputTokens: 100, cacheReadTokens: percent * 10_000 - 100 } }],
	lastSeq: 9,
	running: false,
	pendingAnswers: []
});
const head = (): DsiEventsResult => ({ ok: true, entries: [], lastSeq: 0, running: false, pendingAnswers: [] });

const KEY = { remoteJid: OP, fromMe: false, id: 'm1' };
const msg = (text: string): WaMessage => ({ key: KEY, text, message: { conversation: text }, full: { key: KEY, message: { conversation: text } } });

function deps(over: Partial<BotDeps> = {}, events: (since: number) => DsiEventsResult = (since) => (since === -1 ? loaded(43) : head())) {
	const calls: string[] = [];
	const client = {
		createSession: vi.fn(async (cwd: string, preset?: string, door?: string) => {
			calls.push(`create:${cwd}:${preset}:${door}`);
			return { sessionId: 's-new' };
		}),
		prompt: vi.fn(async (sid: string, input: { text: string }) => {
			calls.push(`prompt:${sid}:${input.text.includes(WRITE_STATE_PROMPT) ? 'WRITE_STATE_PROMPT' : 'text'}`);
			return { accepted: true };
		}),
		events: vi.fn(async (sid: string, since?: number) => events(since ?? 0)),
		respond: vi.fn(async () => ({ ok: true, accepted: true })),
		cancel: vi.fn(async () => ({ ok: true, accepted: true })),
		catalog: vi.fn(async () => ({ ok: true as const, commands: [], skills: [] })),
		turn: vi.fn(async () => ({ ok: true, running: false })),
		file: vi.fn(async () => ({ ok: true, path: '/ws/x' }))
	};
	const send = vi.fn(async () => {});
	const sendPlain = vi.fn(async () => {});
	const sendPhoto = vi.fn(async () => {});
	const map: NonNullable<BotDeps['map']> = {};
	const save = vi.fn();
	const run = vi.fn(async (opts: { sessionId: string; strategy: { onFinal(t: string): Promise<void> } }) => {
		await opts.strategy.onFinal('done');
		return { outcome: 'answered' as const };
	});
	const rotateNotebook = vi.fn<NonNullable<BotDeps['rotateNotebook']>>(async () => {
		calls.push('rotate');
		return { outcome: 'rotated', sessionId: 's-new', finalText: 'ROTATED' };
	});
	const logPath = notebookLogPath(mkdtempSync(join(tmpdir(), 'wa-notebook-')), 'wa-bot', OP);
	const d: BotDeps = {
		settings,
		client: client as unknown as BotDeps['client'],
		map,
		save,
		chatId: OP,
		out: { send, sendPlain, sendPhoto } as unknown as BotDeps['out'],
		me: 'me@s.whatsapp.net',
		botName: 'wa-bot',
		run: run as never,
		notebookLog: (entry) => appendNotebookLog(logPath, entry),
		rotateNotebook,
		...over
	};
	return { d, client, send, sendPlain, sendPhoto, map, save, run, logPath, rotateNotebook, calls };
}

const armed = () => ({ [OP]: { sessionId: 's-old', cwd: '/w', notebook: true as const } });
const plain = () => ({ [OP]: { sessionId: 's-old', cwd: '/w' } });
const CRID = '[crid:';

describe('WhatsApp notebook wiring (ADR-0133)', () => {
	it('D5 — an unarmed chat prompts exactly as before: crid line, no header, nothing measured', async () => {
		const { d, client, rotateNotebook } = deps({ map: plain() });
		await routeUpdate(msg('hello'), d);
		const text = (client.prompt.mock.calls[0]![1] as { text: string }).text;
		expect(text.startsWith(CRID)).toBe(true);
		expect(text).not.toContain('notebook:');
		expect(client.events).not.toHaveBeenCalledWith('s-old', -1);
		expect(rotateNotebook).not.toHaveBeenCalled();
	});

	it('D4 — an armed chat gets the header as the FIRST line, then the crid line, then the text (the clock line follows the sentence since Amendment 2)', async () => {
		const { d, client } = deps({ map: armed() });
		await routeUpdate(msg('hello'), d);
		const text = (client.prompt.mock.calls[0]![1] as { text: string }).text;
		const lines = text.split('\n\n');
		expect(lines[0]).toBe(NOTEBOOK_HEADER('/w', armed()[OP]));
		expect(lines[1]!.startsWith(CRID)).toBe(true);
		expect(lines.at(-1)).toBe('hello');
	});

	it('D3 — at or above the threshold: reply first, then rotate → map swap → log rotate → one chat line', async () => {
		const { d, calls, sendPlain, logPath, rotateNotebook, run } = deps({ map: armed() });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
		try {
			await routeUpdate(msg('hello'), d);
		} finally {
			vi.useRealTimers();
		}
		expect(run).toHaveBeenCalledTimes(1); // only the user's turn
		expect(calls).toEqual(['prompt:s-old:text', 'rotate']);
		expect(rotateNotebook).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's-old', cwd: '/w', preset: 'bot-ops', door: 'whatsapp' }));
		expect(d.map[OP]!.sessionId).toBe('s-new');
		expect(sendPlain).toHaveBeenCalledWith('notebook: session was 43% — rotated (STATE.md written), new session started', expect.anything());
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ sessionId: 's-old', tokens: 430_000, percent: 43, action: 'rotate', reason: 'at or above 40%' });
	});

	it('D3 — below the threshold: a skip line, no rotate, no extra chat line', async () => {
		const { d, calls, sendPlain, logPath, rotateNotebook } = deps({ map: armed() }, (since) => (since === -1 ? loaded(20) : head()));
		await routeUpdate(msg('hello'), d);
		expect(calls).toEqual(['prompt:s-old:text']);
		expect(rotateNotebook).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ action: 'skip', percent: 20, reason: 'below 40%' });
	});

	it('D3 — the STATE turn answering nothing keeps the old session and says FAILED_LINE', async () => {
		const { d, sendPlain, logPath, rotateNotebook } = deps({ map: armed() });
		const map = d.map;
		rotateNotebook.mockResolvedValueOnce({ outcome: 'failed', finalText: '' });
		await routeUpdate(msg('hello'), d);
		expect(map[OP]!.sessionId).toBe('s-old');
		expect(sendPlain).toHaveBeenCalledWith('notebook: session was at the threshold but STATE.md was not written — session kept', expect.anything());
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ action: 'failed' });
	});

	it('D2 — no window in settings: header still on, nothing measured after the turn', async () => {
		const { d, client, rotateNotebook } = deps({ map: armed(), settings: { ...settings, notebook: { rotateAtPercent: 40, hardStopPercent: 50 } } });
		await routeUpdate(msg('hello'), d);
		expect((client.prompt.mock.calls[0]![1] as { text: string }).text.startsWith(NOTEBOOK_HEADER('/w'))).toBe(true);
		expect(client.events).not.toHaveBeenCalledWith('s-old', -1);
		expect(rotateNotebook).not.toHaveBeenCalled();
	});

	it('D7 — /ctx: the load line; tokens-only without a window; no session; usage', async () => {
		const a = deps({ map: armed() });
		await routeUpdate(msg('/ctx'), a.d);
		expect(a.sendPlain).toHaveBeenCalledWith('context: 430k of 1000k (43%) — notebook on', expect.anything());
		const { notebook: _drop, ...noNotebook } = settings;
		const b = deps({ map: plain(), settings: noNotebook }, (since) => (since === -1 ? loaded(43) : head()));
		await routeUpdate(msg('/ctx'), b.d);
		expect(b.sendPlain).toHaveBeenCalledWith('≈430k ctx, no window set — notebook off', expect.anything());
		const c = deps({ map: { [OP]: { sessionId: null, cwd: '/w' } } });
		await routeUpdate(msg('/ctx'), c.d);
		expect(c.sendPlain).toHaveBeenCalledWith(NO_SESSION_YET, expect.anything());
		const u = deps();
		await routeUpdate(msg('/ctx now'), u.d);
		expect(u.sendPlain).toHaveBeenCalledWith('usage: /ctx [rotate]', expect.anything());
	});

	it('D7 — /ctx rotate forces the handshake below the threshold, logged as forced', async () => {
		const { d, calls, logPath, sendPlain } = deps({ map: armed() }, (since) => (since === -1 ? loaded(20) : head()));
		await routeUpdate(msg('/ctx rotate'), d);
		expect(calls).toEqual(['rotate']);
		expect(sendPlain).toHaveBeenCalledWith('notebook: session was 20% — rotated (STATE.md written), new session started', expect.anything());
		expect(JSON.parse(readFileSync(logPath, 'utf8'))).toMatchObject({ action: 'forced', reason: '/ctx rotate' });
	});

	it('D5 — /notebook on|off flips the flag on the chat record and leaves the session and cwd alone', async () => {
		const { d, sendPlain, save } = deps({ map: plain() });
		const map = d.map;
		await routeUpdate(msg('/notebook'), d);
		expect(sendPlain).toHaveBeenCalledWith('usage: /notebook <on|off|every <Nm|Nh> <task>|every off>', expect.anything()); // the usage text grew with `every` (Amendment 1)
		await routeUpdate(msg('/notebook on'), d);
		expect(map[OP]).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true });
		expect(sendPlain).toHaveBeenLastCalledWith('notebook on — GOAL.md and STATE.md live in /w; rotation at 40%', expect.anything());
		await routeUpdate(msg('/notebook off'), d);
		expect(map[OP]).toMatchObject({ sessionId: 's-old', cwd: '/w' });
		expect('notebook' in map[OP]!).toBe(false);
		expect(sendPlain).toHaveBeenLastCalledWith('notebook off', expect.anything());
		expect(save).toHaveBeenCalledTimes(2);
	});
});


describe('WhatsApp notebook cadence (ADR-0133 Amendment 1, D9–D12) — mirror of the Telegram door', () => {
	const hhmm = (t: number): string => {
		const d = new Date(t);
		return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
	};

	it('D12 — `/notebook every 5m <task>` arms the chat AND sets the cadence; the reply names the interval, the next time and the task; it persists', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T03:00:00.000Z'));
		try {
			const { d, sendPlain, save } = deps({}, (since) => (since === -1 ? loaded(20) : head()));
			d.map[OP] = { sessionId: 's-old', cwd: '/w', dtime: null, crid: null };
			await routeUpdate(msg('/notebook every 5m reply with the word PING only'), d);
			const next = Date.now() + 300_000;
			expect(d.map[OP]).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 'reply with the word PING only', nextAt: next } });
			expect(sendPlain).toHaveBeenLastCalledWith(`notebook on — GOAL.md and STATE.md live in /w; rotation at 40%\nevery 5m — next ${hhmm(next)} · task: reply with the word PING only`, expect.anything());
			expect(save).toHaveBeenCalledTimes(1);
			await routeUpdate(msg('/notebook every 1h news watch'), d);
			expect(sendPlain).toHaveBeenLastCalledWith(`every 1h — next ${hhmm(Date.now() + 3_600_000)} · task: news watch`, expect.anything());
		} finally {
			vi.useRealTimers();
		}
	});

	it('D12 — below the 5 m floor and garbage after `every` answer the usage line, verbatim; nothing changes', async () => {
		const { d, sendPlain, save } = deps();
		d.map[OP] = { sessionId: 's-old', cwd: '/w', dtime: null, crid: null };
		for (const text of ['/notebook every 2m too fast', '/notebook every', '/notebook every nonsense']) await routeUpdate(msg(text), d);
		const usage = 'usage: /notebook <on|off|every <Nm|Nh> <task>|every off>';
		for (const c of sendPlain.mock.calls as unknown as Array<[string]>) expect(c[0]).toBe(usage);
		expect(sendPlain).toHaveBeenCalledTimes(3);
		expect(d.map[OP]).toMatchObject({ sessionId: 's-old', cwd: '/w' });
		expect('notebook' in d.map[OP]!).toBe(false);
		expect('cadence' in d.map[OP]!).toBe(false);
		expect(save).not.toHaveBeenCalled();
	});

	it('D12 — `/notebook every off` clears the cadence and keeps the notebook armed; `/notebook off` clears both', async () => {
		const { d, sendPlain, save } = deps();
		d.map[OP] = { sessionId: 's-old', cwd: '/w', dtime: null, crid: null, notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: 1 } };
		await routeUpdate(msg('/notebook every off'), d);
		expect(sendPlain).toHaveBeenLastCalledWith('notebook every off', expect.anything());
		expect(d.map[OP]).toMatchObject({ sessionId: 's-old', notebook: true });
		expect('cadence' in d.map[OP]!).toBe(false);
		expect(save).toHaveBeenCalledTimes(1);
		await routeUpdate(msg('/notebook every 5m again'), d);
		await routeUpdate(msg('/notebook off'), d);
		expect(d.map[OP]).toMatchObject({ sessionId: 's-old', cwd: '/w' });
		expect('notebook' in d.map[OP]!).toBe(false);
		expect('cadence' in d.map[OP]!).toBe(false);
	});

	it('D7 — /ctx carries the cadence suffix, and is byte-identical without one', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T03:00:00.000Z'));
		try {
			const next = new Date(2026, 11, 19, 11, 5).getTime();
			const a = deps();
			a.d.map[OP] = { sessionId: 's-old', cwd: '/w', dtime: null, crid: null, notebook: true, cadence: { everyMs: 3_600_000, task: 't', nextAt: next, beats: 3 } };
			await routeUpdate(msg('/ctx'), a.d);
			expect(a.sendPlain).toHaveBeenLastCalledWith(`context: 430k of 1000k (43%) — notebook on — every 1h · next 11:05 · beats 3`, expect.anything());
			const b = deps();
			b.d.map[OP] = { sessionId: 's-old', cwd: '/w', dtime: null, crid: null, notebook: true };
			await routeUpdate(msg('/ctx'), b.d);
			expect(b.sendPlain).toHaveBeenLastCalledWith('context: 430k of 1000k (43%) — notebook on', expect.anything());
		} finally {
			vi.useRealTimers();
		}
	});

	it('D9/D11 — the timer fires ONCE for a due chat through promptAndTurn (header + beat text), logs beat then the hook\'s skip line, advances and saves; not for a future or unarmed chat', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T03:00:00.000Z'));
		try {
			const t = Date.now();
			const x = deps({}, (since) => (since === -1 ? loaded(20) : head()));
			x.d.map = {
				[OP]: { sessionId: 's-old', cwd: '/w', dtime: null, crid: null, notebook: true, cadence: { everyMs: 300_000, task: 'reply with the word PING only', nextAt: t } },
				future: { sessionId: 's-f', cwd: '/w', dtime: null, crid: null, notebook: true, cadence: { everyMs: 300_000, task: 'x', nextAt: t + 1 } },
				unarmed: { sessionId: 's-u', cwd: '/w', dtime: null, crid: null, cadence: { everyMs: 300_000, task: 'x', nextAt: 0 } }
			};
			const fires: Array<[string, string, string]> = [];
			const timer = startCadenceTimer({
				map: x.d.map,
				save: x.save,
				logPath: () => x.logPath,
				intervalMs: 60_000,
				now: () => new Date(t),
				// the door's beat path: the same promptAndTurn a human message takes, for THAT chat
				fire: async (chatId, sessionId, text) => {
					fires.push([chatId, sessionId, text]);
					const r = await promptAndTurn(x.d, { key: { remoteJid: chatId, fromMe: false, id: 'beat-1' }, text: '', full: { key: {} } }, sessionId, { text });
					return r.action === 'turn';
				}
			});
			try {
				await timer.tick();
			} finally {
				timer.stop();
			}
			// ONE fire, the due chat only
			expect(fires).toEqual([[OP, 's-old', 'Beat (2026-12-19 11:00 local): reply with the word PING only']]);
			expect(x.client.prompt).toHaveBeenCalledTimes(1);
			// the header rides along, FIRST line (D4), above the crid line — the beat is a prompt like any other
			const sent = (x.client.prompt.mock.calls[0]![1] as { text: string }).text;
			expect(sent.startsWith(NOTEBOOK_HEADER('/w'))).toBe(true);
			expect(sent.endsWith('Beat (2026-12-19 11:00 local): reply with the word PING only')).toBe(true);
			expect(x.run).toHaveBeenCalledTimes(1); // the turn ran once
			// log: beat (sent) FIRST, then the turn's own hook line (skip, below 40%) — the PRD §5 order
			const lines = readFileSync(x.logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string; reason: string });
			expect(lines.map((l) => [l.action, l.reason])).toEqual([['beat', 'sent'], ['skip', 'below 40%']]);
			// advanced from the fire time, beats counted, saved
			expect(x.d.map[OP]!.cadence).toMatchObject({ nextAt: t + 300_000, lastAt: t, beats: 1 });
			expect(x.save).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('D11 — a busy host at fire time: the beat is logged sent then corrected to beat-skip busy, no turn runs, the cadence advances', async () => {
		const t = new Date('2026-12-19T03:00:00.000Z').getTime();
		const { d, client, save, logPath, send } = deps();
		d.map[OP] = { sessionId: 's-old', cwd: '/w', dtime: null, crid: null, notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: t } };
		client.prompt.mockRejectedValueOnce(new DsiClientError(409, 'session/agent-busy', 'busy'));
		const timer = startCadenceTimer({
			map: d.map,
			save,
			logPath: () => logPath,
			intervalMs: 60_000,
			now: () => new Date(t),
			fire: async (chatId, sessionId, text) => (await promptAndTurn(d, { key: { remoteJid: chatId, fromMe: false, id: 'beat-1' }, text: '', full: { key: {} } }, sessionId, { text })).action === 'turn'
		});
		await timer.tick();
		timer.stop();
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(send).not.toHaveBeenCalled(); // no turn text — the host said busy
		const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string; reason: string });
		expect(lines.map((l) => [l.action, l.reason])).toEqual([['beat', 'sent'], ['beat-skip', 'busy']]);
		expect(d.map[OP]!.cadence).toMatchObject({ nextAt: t + 300_000, lastAt: t });
		expect(d.map[OP]!.cadence?.beats).toBeUndefined();
	});

	it('D11 — restart with an overdue nextAt fires ONE beat, and the next due is the first grid point after now', async () => {
		const now = new Date(2026, 11, 19, 10, 20).getTime();
		const dueAt = new Date(2026, 11, 19, 7, 0).getTime();
		const { d, save, logPath } = deps();
		d.map[OP] = { sessionId: 's-old', cwd: '/w', dtime: null, crid: null, notebook: true, cadence: { everyMs: 3_600_000, task: 't', nextAt: dueAt } };
		const fire = vi.fn(async () => true);
		const timer = startCadenceTimer({ map: d.map, save, logPath: () => logPath, intervalMs: 60_000, now: () => new Date(now), fire });
		await timer.tick();
		await timer.tick();
		timer.stop();
		expect(fire).toHaveBeenCalledTimes(1);
		const next = new Date(d.map[OP]!.cadence!.nextAt);
		expect([next.getHours(), next.getMinutes()]).toEqual([11, 0]);
	});

/** Amendment 4 fixtures: a chat map with one due 5 m cadence, a log file, and a timer driven by a movable clock. */
function tickDeps(chatId: string) {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-beat-'));
	const logPath = join(dir, 'beat.jsonl');
	const logPathFn = vi.fn(() => logPath);
	const save = vi.fn();
	let clock = new Date('2026-12-21T00:00:00.000Z').getTime(); // 08:00 local
	const now = vi.fn(() => new Date(clock));
	return {
		dir, logPath, logPathFn, save, now,
		map: { [chatId]: { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: clock } } } as ChatMap,
		advance: (ms: number) => { clock += ms; },
		lines: () => readFileSync(logPath, 'utf8').trim().split('\n').map((l) => { const e = JSON.parse(l) as { action: string; reason: string }; return [e.action, e.reason]; })
	};
}

	it('D19/D20 — a REJECTING fire is a failed outcome: beat sent then beat-skip failed, nextAt moved by one interval, failStreak 1, saved; the same instant fires nothing more', async () => {
		const x = tickDeps(OP);
		const t = x.now().getTime();
		const log = vi.fn();
		const fire = vi.fn(async () => { throw new Error('Connection error.: getaddrinfo ENOTFOUND api.z.ai'); });
		const timer = startCadenceTimer({ map: x.map, save: x.save, log, logPath: x.logPathFn, intervalMs: 60_000, now: x.now, fire });
		try {
			await timer.tick();
			// a second tick at the SAME instant: nextAt is in the future now → no storm
			await timer.tick();
		} finally {
			timer.stop();
		}
		expect(fire).toHaveBeenCalledTimes(1);
		expect(x.lines()).toEqual([['beat', 'sent'], ['beat-skip', 'failed']]);
		expect(x.map[OP]!.cadence).toMatchObject({ nextAt: t + 300_000, lastAt: t, failStreak: 1 });
		expect(x.map[OP]!.cadence?.beats).toBeUndefined();
		expect(x.save).toHaveBeenCalledTimes(1);
		// the inner catch logged the beat failure by design (D19); the loop's outer catch (`cadence tick failed`) was never reached
		expect(log).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith('[whatsapp-bot] cadence beat failed: Connection error.: getaddrinfo ENOTFOUND api.z.ai');
	});

	it('D20 — two consecutive rejections with the clock moved: failStreak 2 and nextAt = now + 2 × interval', async () => {
		const x = tickDeps(OP);
		const fire = vi.fn(async () => { throw new Error('down'); });
		const timer = startCadenceTimer({ map: x.map, save: x.save, logPath: x.logPathFn, intervalMs: 60_000, now: x.now, fire });
		await timer.tick();
		x.advance(300_000); // the backed-off nextAt arrives
		await timer.tick();
		timer.stop();
		expect(fire).toHaveBeenCalledTimes(2);
		expect(x.map[OP]!.cadence).toMatchObject({ failStreak: 2, nextAt: x.now().getTime() + 600_000 });
		expect(x.lines()).toEqual([['beat', 'sent'], ['beat-skip', 'failed'], ['beat', 'sent'], ['beat-skip', 'failed']]);
	});

	it('D21 — a re-arm landing MID-FLIGHT survives to the millisecond: nextAt is the seam\'s value, beats 1, no failStreak', async () => {
		const x = tickDeps(OP);
		const t = x.now().getTime();
		const rearmedTo = t + 4_000 + 3_600_000;
		const fire = vi.fn(async () => {
			// the model re-arms from inside the beat\'s turn (cadenceSeam → setCadence: a FRESH cadence object)
			setCadence(x.map, OP, 3_600_000, 't', rearmedTo);
			return true;
		});
		const timer = startCadenceTimer({ map: x.map, save: x.save, logPath: x.logPathFn, intervalMs: 60_000, now: x.now, fire });
		await timer.tick();
		timer.stop();
		expect(x.map[OP]!.cadence).toEqual({ everyMs: 3_600_000, task: 't', nextAt: rearmedTo, beats: 1 });
		expect(x.lines()).toEqual([['beat', 'sent']]);
	});

	it('D21 — a long turn settles from the POST-wait now: nextAt is the first grid point after the turn ended, lastAt is when it ended', async () => {
		const x = tickDeps(OP);
		const t = x.now().getTime();
		const fire = vi.fn(async () => {
			x.advance(240_000); // the turn ran four minutes
			return true;
		});
		const timer = startCadenceTimer({ map: x.map, save: x.save, logPath: x.logPathFn, intervalMs: 60_000, now: x.now, fire });
		await timer.tick();
		timer.stop();
		// settled from 08:04 (the post-wait now), on the 08:00 grid: the first grid point after 08:04 is 08:05 — lastAt = 08:04, not 08:00
		expect(x.map[OP]!.cadence).toEqual({ everyMs: 300_000, task: 't', nextAt: t + 300_000, lastAt: t + 240_000, beats: 1 });
	});

	it('D10 — main() wires the beat through promptAndTurn (the ONLY path, never client.prompt directly) and the timer stops with the process (source pin)', async () => {
		const src = readFileSync(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8');
		expect(src).toContain('const result = await promptAndTurn(beatDeps, beatMsg(chatId), sessionId, { text });'); // D9: the beat's ONLY path
		expect(src).not.toMatch(/client\.prompt\([^)]*beatText/); // never client.prompt directly
		expect(src).toContain('const cadence = startCadenceTimer({');
		expect(src).toMatch(/timer\.unref\?\.\(\)/); // the timer never keeps the process alive
	});
});

// ─── ADR-0133 Amendment 2 (D14/D15) — the model's hand reaches the router's writer ──
describe('WhatsApp — POST /cadence writes through the router\'s writer (ADR-0133 Amendment 2, D14/D15)', () => {
	const identity = { slot: 1, pid: 4242, upstream: 'http://127.0.0.1:5175', startedAt: '2026-12-19T00:00:00.000Z', allowCount: 1, number: '6281' };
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

	/** The door's listener with the door's own seam over a real map file — what main() builds, minus the socket. */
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
		const file = join(mkdtempSync(join(tmpdir(), 'wa-cadence-')), 'chats.json');
		const map: ChatMap = { [OP]: { sessionId: 's-old', cwd: '/w' } };
		const d = await door(map, file, () => T);
		try {
			// the chat id is a jid on this door — not plain digits
			const r = await d.post({ chatId: OP, every: '1h', task: TASK });
			expect(r.status).toBe(200);
			expect(await r.json()).toEqual({ ok: true, every: '1h', nextAt: T + 3_600_000, task: TASK });
			// every implies on (D12): the route arms an unarmed chat exactly as the router does
			expect(map[OP]).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: T + 3_600_000 } });
			// persisted through the door's own save — a restart reads the same beat
			expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ [OP]: { sessionId: 's-old', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: T + 3_600_000 } } });
			// the router's own write at the same instant → the same cadence
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(T);
			try {
				const viaRouter = deps({ map: { [OP]: { sessionId: 's-old', cwd: '/w' } } });
				await routeUpdate(msg(`/notebook every 1h ${TASK}`), viaRouter.d);
				expect(map[OP]!.cadence).toEqual(viaRouter.d.map[OP]!.cadence);
				expect(map[OP]!.notebook).toBe(viaRouter.d.map[OP]!.notebook);
			} finally {
				vi.useRealTimers();
			}
		} finally {
			await d.close();
		}
	});

	it('every off clears (idempotent without a cadence); an unknown chat is 404 unknown-chat and nothing is written; 2m is the router\'s usage', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'wa-cadence-')), 'chats.json');
		const map: ChatMap = { [OP]: { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 300_000, task: 't', nextAt: T } } };
		const d = await door(map, file, () => T);
		try {
			expect(await (await d.post({ chatId: OP, every: 'off' })).json()).toEqual({ ok: true, cleared: true });
			expect(map[OP]).toMatchObject({ sessionId: 's-old', cwd: '/w', notebook: true });
			expect('cadence' in map[OP]!).toBe(false);
			expect(await (await d.post({ chatId: OP, every: 'off' })).json()).toEqual({ ok: true, cleared: true });
			// a jid the model invented
			const unknown = await d.post({ chatId: '123456789@s.whatsapp.net', every: '1h', task: TASK });
			expect(unknown.status).toBe(404);
			expect(await unknown.json()).toEqual({ ok: false, error: 'unknown-chat' });
			expect((await d.post({ chatId: '123456789@s.whatsapp.net', every: 'off' })).status).toBe(404);
			expect(Object.keys(map)).toEqual([OP]); // the invented jid never became a record
			expect((await d.post({ chatId: OP, every: '2m', task: TASK })).status).toBe(400);
			expect('cadence' in map[OP]!).toBe(false);
		} finally {
			await d.close();
		}
	});

	it('the prompt\'s first lines are the header sentence + the clock line (armed and unarmed); main wires the seam (source pin)', async () => {
		// unarmed (no cadence): the sentence, then the no-clock warning
		const a = deps({ map: armed() });
		await routeUpdate(msg('hello'), a.d);
		const unarmedText = (a.client.prompt.mock.calls[0]![1] as { text: string }).text;
		expect(unarmedText.startsWith(`${NOTEBOOK_HEADER('/w', armed()[OP])}\n\n`)).toBe(true);
		expect(unarmedText.split('\n')[1]).toBe(
			'cadence: none — you have no clock: if the task repeats, arm it with the cadence tool (mcp__dsi__telegram, verb cadence); never write a time, never say scheduled or due'
		);
		// armed with a cadence: the sentence, then the clock — the task text never leaks into the header
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T07:00:00.000Z'));
		try {
			const b = deps({ map: { [OP]: { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: Date.now() + 3_600_000, beats: 2 } } } });
			await routeUpdate(msg('hello'), b.d);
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
		expect(src).toContain('NOTEBOOK_HEADER(headerRec.cwd, headerRec)');
	});
	it('D17 — POST /ctx answers the router\'s own /ctx line and writes nothing; no session → NO_SESSION_YET; an unknown chat → 404; main wires the read seam (source pin)', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-19T07:00:00.000Z'));
		try {
			const next = Date.now() + 3_600_000;
			const map: ChatMap = {};
			map[OP] = { sessionId: 's-old', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: TASK, nextAt: next, beats: 3 } };
			map['2@s.whatsapp.net'] = { sessionId: null, cwd: '/w' };
			const { d, client, sendPlain, save } = deps({ map });
			const port = await freePort();
			const l = startStatusListener({ port, status: identity, onCtx: ctxSeam({ client: client as unknown as BotDeps['client'], settings: d.settings }, map) });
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
				const viaRoute = await read(OP); // the chat id is a jid on this door
				await routeUpdate(msg('/ctx'), d); // the router's own reply, same chat, same instant
				const routerLine = (sendPlain.mock.calls as unknown as Array<[string]>).at(-1)![0];
				expect(viaRoute).toEqual({ status: 200, body: { ok: true, ctx: routerLine } });
				expect(viaRoute.body).toEqual({ ok: true, ctx: 'context: 430k of 1000k (43%) — notebook on — every 1h · next 16:00 · beats 3' });
				expect(await read('2@s.whatsapp.net')).toEqual({ status: 200, body: { ok: true, ctx: NO_SESSION_YET } });
				expect(await read('123456789@s.whatsapp.net')).toEqual({ status: 404, body: { ok: false, error: 'unknown-chat' } });
				// a READ writes nothing
				expect(map[OP]!.cadence).toEqual({ everyMs: 3_600_000, task: TASK, nextAt: next, beats: 3 });
				expect(Object.keys(map)).toEqual([OP, '2@s.whatsapp.net']);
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

/** ADR-0140 D2 (Task 1.2-T): the notebook log path main() wires sits under the home the bot was HANDED. */
describe('notebook log path — the home from the handed env (ADR-0140 D2)', () => {
	it('notebookLogFor(env, …) → <home>/notebook/<bot>/<chat>.jsonl for the stamped home; the global is never consulted', () => {
		const had = 'DSI_HOME' in process.env;
		const orig = process.env['DSI_HOME'];
		delete process.env['DSI_HOME'];
		try {
			const p = notebookLogFor({ DSI_HOME: '/tmp/probe-home' }, 'wa-bot', OP);
			expect(p).toBe(join('/tmp/probe-home', 'notebook', 'wa-bot', OP + '.jsonl'));
			// written where it says — the file lands under the handed home, not under ~
			mkdirSync(dirname(p), { recursive: true });
			appendNotebookLog(p, { at: '2026-12-23T00:00:00.000Z', sessionId: 's', percent: 10, action: 'beat', reason: 'r' } as never);
			expect(existsSync(p)).toBe(true);
			expect('DSI_HOME' in process.env).toBe(false);
		} finally {
			if (had) process.env['DSI_HOME'] = orig;
		}
	});
});
