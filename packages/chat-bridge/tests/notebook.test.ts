import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import type { DsiEventsResult } from '../src/dsi-client.ts';
import {
	DEFAULT_HARD_STOP_PERCENT,
	DEFAULT_ROTATE_AT_PERCENT,
	FAILED_LINE,
	NOTEBOOK_HEADER,
	ROTATED_LINE,
	WRITE_STATE_PROMPT,
	appendNotebookLog,
	contextLoad,
	k,
	loadLine,
	NOTEBOOK_USAGE,
	notebookLogPath,
	parseCtxArg,
	parseNotebookArg,
	parseNotebookSettings,
	rotateNotebook
} from '../src/notebook.ts';
import { LEDGER_HEAD, type runTurn } from '../src/turn-loop.ts';

/** The real ops-bot ledger shape (session-3fc0d2e0…, 2026-12-19 probe): uncached input only in inputTokens, the rest in cacheReadTokens. */
const REAL_STEP = { kind: 'assistant-message', usage: { inputTokens: 134, outputTokens: 682, cacheReadTokens: 67776 } };
const assistant = (usage?: Record<string, unknown>) => ({ kind: 'assistant-message', text: 'x', ...(usage ? { usage } : {}) });

describe('contextLoad (ADR-0133 D1)', () => {
	it('sums uncached input + cache read + cache write of the NEWEST usage-carrying assistant message', () => {
		const entries = [{ kind: 'user-message' }, assistant({ inputTokens: 1000, cacheReadTokens: 2000 }), { kind: 'tool-result' }, REAL_STEP, { kind: 'user-message' }, assistant()];
		expect(contextLoad(entries, 1_000_000)).toEqual({ tokens: 67_910, window: 1_000_000, percent: 6.8 });
	});
	it('no usage anywhere → tokens 0; no window → no percent', () => {
		expect(contextLoad([], 500_000)).toEqual({ tokens: 0, window: 500_000, percent: 0 });
		expect(contextLoad([assistant(), { kind: 'user-message' }])).toEqual({ tokens: 0 });
		expect(contextLoad([REAL_STEP])).toEqual({ tokens: 67_910 });
	});
	it('malformed usage counts as zero, never throws', () => {
		expect(contextLoad([assistant({ inputTokens: 'many', cacheReadTokens: null })], 1000)).toEqual({ tokens: 0, window: 1000, percent: 0 });
	});
});

describe('fixed texts (pinned verbatim)', () => {
	it('header, write prompt, chat lines', () => {
		expect(NOTEBOOK_HEADER('/w')).toBe('notebook: this chat keeps GOAL.md and STATE.md in /w. In a fresh session read both before answering. Before changing the goal, re-read GOAL.md.');
		// Without a record the header is the sentence ALONE — no newline, no clock line (a door that has not read the map yet).
		expect(NOTEBOOK_HEADER('/w')).not.toContain('\n');
		expect(WRITE_STATE_PROMPT).toBe('Notebook rotation: write STATE.md in the workspace now — where we are, decisions made, the next step — then reply with exactly ROTATED.');
		expect(ROTATED_LINE(43)).toBe('notebook: session was 43% — rotated (STATE.md written), new session started');
		expect(FAILED_LINE).toBe('notebook: session was at the threshold but STATE.md was not written — session kept');
	});
	it('k() — 68k above ten thousand, 6.8k below, 0k at zero', () => {
		expect([k(67_910), k(100_000), k(6_810), k(6_800), k(0)]).toEqual(['68k', '100k', '6.8k', '6.8k', '0k']);
	});
	it('loadLine — with window, armed and unarmed, with and without a last rotation; tokens-only without a window', () => {
		expect(loadLine({ tokens: 67_910, window: 1_000_000, percent: 6.8 }, true)).toBe('context: 68k of 1000k (6.8%) — notebook on');
		expect(loadLine({ tokens: 67_910, window: 1_000_000, percent: 6.8 }, false)).toBe('context: 68k of 1000k (6.8%) — notebook off');
		expect(loadLine({ tokens: 67_910, window: 1_000_000, percent: 6.8 }, true, { time: '07:31', percent: 42 })).toBe('context: 68k of 1000k (6.8%) — notebook on, last rotation 07:31 (42%)');
		expect(loadLine({ tokens: 67_910 }, true)).toBe('≈68k ctx, no window set — notebook on');
	});
	it('loadLine with a cadence (ADR-0133 Amendment 1) — the suffix follows the state (and the rotation tail) on both forms', () => {
		const next = new Date(2026, 11, 19, 11, 5);
		const hh = String(next.getHours()).padStart(2, '0');
		const rec = { sessionId: 's', cwd: '/w', notebook: true as const, cadence: { everyMs: 3_600_000, task: 't', nextAt: next.getTime(), beats: 3 } };
		expect(loadLine({ tokens: 67_910, window: 1_000_000, percent: 6.8 }, true, undefined, rec)).toBe(`context: 68k of 1000k (6.8%) — notebook on — every 1h · next ${hh}:05 · beats 3`);
		expect(loadLine({ tokens: 67_910, window: 1_000_000, percent: 6.8 }, true, { time: '07:31', percent: 42 }, rec)).toBe(`context: 68k of 1000k (6.8%) — notebook on, last rotation 07:31 (42%) — every 1h · next ${hh}:05 · beats 3`);
		expect(loadLine({ tokens: 67_910 }, true, undefined, rec)).toBe(`≈68k ctx, no window set — notebook on — every 1h · next ${hh}:05 · beats 3`);
		// Without a cadence the texts are byte-identical to the pre-Amendment forms.
		expect(loadLine({ tokens: 67_910, window: 1_000_000, percent: 6.8 }, true, undefined, { sessionId: 's', cwd: '/w' })).toBe('context: 68k of 1000k (6.8%) — notebook on');
	});
});

describe('NOTEBOOK_HEADER — the clock line (ADR-0133 Amendment 2, D15)', () => {
	const NOW = new Date(2026, 11, 19, 15, 51);
	const armedRec = { sessionId: 's', cwd: '/w', notebook: true as const, cadence: { everyMs: 3_600_000, task: 'Notebook run', nextAt: NOW.getTime() + 3_600_000, beats: 2 } };
	const sentence = NOTEBOOK_HEADER('/w');
	const lines = (text: string): string[] => text.split('\n');
	const NO_CLOCK =
		'cadence: none — you have no clock: if the task repeats, arm it with the cadence tool (mcp__dsi__telegram, verb cadence); never write a time, never say scheduled or due';

	it('unarmed: the sentence, then the no-clock warning verbatim (two lines)', () => {
		for (const rec of [{ sessionId: 's', cwd: '/w' }, { sessionId: 's', cwd: '/w', notebook: true as const }]) {
			expect(NOTEBOOK_HEADER('/w', rec, NOW)).toBe(`${sentence}\n${NO_CLOCK}`);
		}
		expect(lines(NOTEBOOK_HEADER('/w', { sessionId: 's', cwd: '/w' }, NOW))[1]).toBe(NO_CLOCK);
	});
	it('armed: the sentence, then `cadence: every <everyLabel> · next HH:MM · beats N` — the same text as the /ctx suffix', () => {
		const text = NOTEBOOK_HEADER('/w', armedRec, NOW);
		expect(lines(text)).toHaveLength(2);
		expect(lines(text)[1]).toBe('cadence: every 1h · next 16:51 · beats 2');
		// the /ctx suffix carries the same clock: ` — every 1h · next 16:51 · beats 2`
		expect(loadLine({ tokens: 1 }, true, undefined, armedRec)).toBe('≈0k ctx, no window set — notebook on — every 1h · next 16:51 · beats 2');
		// task text is never in the header (D15 — a replaced task shows only its interval)
		expect(text).not.toContain('Notebook run');
		expect(NOTEBOOK_HEADER('/w', { ...armedRec, cadence: { everyMs: 5 * 60_000, task: 'other', nextAt: NOW.getTime() + 300_000 } }, NOW).split('\n')[1]).toBe('cadence: every 5m · next 15:56 · beats 0');
	});
	it('the first line is the unchanged sentence, and the two clock lines never appear together', () => {
		const unarmed = NOTEBOOK_HEADER('/w', { sessionId: 's', cwd: '/w' }, NOW);
		const armed = NOTEBOOK_HEADER('/w', armedRec, NOW);
		expect(lines(unarmed)[0]).toBe(sentence);
		expect(lines(armed)[0]).toBe(sentence);
		expect(unarmed).not.toContain('cadence: every');
		expect(armed).not.toContain('no clock');
		expect(lines(unarmed)).toHaveLength(2);
	});
});

describe('parseNotebookSettings (ADR-0133 D2)', () => {
	it('absent, non-object or array → undefined', () => {
		expect(parseNotebookSettings({})).toBeUndefined();
		expect(parseNotebookSettings({ notebook: 'on' })).toBeUndefined();
		expect(parseNotebookSettings({ notebook: [] })).toBeUndefined();
	});
	it('defaults 40/50; contextWindow only when a positive finite number; percents clamped to 0–100', () => {
		expect(parseNotebookSettings({ notebook: {} })).toEqual({ rotateAtPercent: DEFAULT_ROTATE_AT_PERCENT, hardStopPercent: DEFAULT_HARD_STOP_PERCENT });
		expect(parseNotebookSettings({ notebook: { contextWindow: 1_000_000 } })).toEqual({ contextWindow: 1_000_000, rotateAtPercent: 40, hardStopPercent: 50 });
		expect(parseNotebookSettings({ notebook: { contextWindow: '1M', rotateAtPercent: 140, hardStopPercent: -3 } })).toEqual({ rotateAtPercent: 100, hardStopPercent: 50 });
	});
});

describe('arg parsers', () => {
	it('/ctx: bare, rotate, anything else is usage', () => {
		expect(parseCtxArg('')).toEqual({});
		expect(parseCtxArg('rotate')).toEqual({ rotate: true });
		expect(parseCtxArg('now')).toEqual({ usage: 'usage: /ctx [rotate]' });
	});
	it('/notebook: on, off, every <…> routes as {every}, every off, anything else is usage (verbatim)', () => {
		expect(parseNotebookArg('on')).toEqual({ on: true });
		expect(parseNotebookArg('off')).toEqual({ on: false });
		expect(parseNotebookArg('every 1h news watch')).toEqual({ every: '1h news watch' });
		expect(parseNotebookArg('every 5m reply with the word PING only')).toEqual({ every: '5m reply with the word PING only' });
		expect(parseNotebookArg('every off')).toEqual({ everyOff: true });
		expect(NOTEBOOK_USAGE).toBe('usage: /notebook <on|off|every <Nm|Nh> <task>|every off>');
		for (const garbage of ['', 'onx', 'every', 'every ', 'nonsense']) expect(parseNotebookArg(garbage), garbage).toEqual({ usage: NOTEBOOK_USAGE });
	});
});

describe('appendNotebookLog (ADR-0133 D6)', () => {
	it('creates the directory, appends one JSON line per call, under ~/.dsi/notebook/<bot>/<chatId>.jsonl', () => {
		const home = mkdtempSync(join(tmpdir(), 'dsi-notebook-'));
		const p = notebookLogPath(home, 'whezagl-bot', 4242);
		expect(p.endsWith('/.dsi/notebook/whezagl-bot/4242.jsonl')).toBe(true);
		appendNotebookLog(p, { time: 't1', sessionId: 's-1', tokens: 430_000, window: 1_000_000, percent: 43, action: 'rotate', reason: 'at or above 40%' });
		appendNotebookLog(p, { time: 't2', sessionId: 's-2', tokens: 10_000, action: 'skip', reason: 'below 40%' });
		appendNotebookLog(p, { time: 't3', sessionId: 's-2', tokens: 10_000, action: 'beat', reason: 'sent' });
		appendNotebookLog(p, { time: 't4', sessionId: 's-2', tokens: 10_000, action: 'beat-skip', reason: 'busy' });
		expect(readFileSync(p, 'utf8')).toBe(
			'{"time":"t1","sessionId":"s-1","tokens":430000,"window":1000000,"percent":43,"action":"rotate","reason":"at or above 40%"}\n{"time":"t2","sessionId":"s-2","tokens":10000,"action":"skip","reason":"below 40%"}\n' +
				'{"time":"t3","sessionId":"s-2","tokens":10000,"action":"beat","reason":"sent"}\n{"time":"t4","sessionId":"s-2","tokens":10000,"action":"beat-skip","reason":"busy"}\n'
		);
	});
});

describe('rotateNotebook (ADR-0133 D3)', () => {
	const eventsHead = async (): Promise<DsiEventsResult> => ({ ok: true, entries: [], lastSeq: 12, running: false, pendingAnswers: [] });

	it('prompt → silent turn → createSession in the same cwd/preset/door; rotated with the new id', async () => {
		const order: string[] = [];
		const client = {
			prompt: vi.fn(async (sid: string, input: { text: string }) => {
				order.push(`prompt:${sid}:${input.text === WRITE_STATE_PROMPT ? 'WRITE_STATE_PROMPT' : 'other'}`);
				return { accepted: true };
			}),
			createSession: vi.fn(async (cwd: string, preset?: string, door?: string) => {
				order.push(`create:${cwd}:${preset}:${door}`);
				return { sessionId: 's-new' };
			}),
			turn: vi.fn(async () => ({ ok: true, running: false })),
			events: vi.fn(async (_sid: string, since: number) => {
				order.push(`events:${since === LEDGER_HEAD ? 'head' : since}`);
				return eventsHead();
			})
		};
		const fakeTurn: typeof runTurn = async (opts) => {
			order.push('turn');
			await opts.strategy.onFinal('ROTATED');
			return { outcome: 'answered' };
		};
		const r = await rotateNotebook({ client: client as never, sessionId: 's-old', cwd: '/w', preset: 'bot-ops', door: 'telegram', runTurn: fakeTurn });
		expect(r).toEqual({ outcome: 'rotated', sessionId: 's-new', finalText: 'ROTATED' });
		expect(order).toEqual(['events:head', 'prompt:s-old:WRITE_STATE_PROMPT', 'turn', 'create:/w:bot-ops:telegram']);
	});

	it('the STATE turn answers nothing → failed, no session created', async () => {
		const createSession = vi.fn();
		const client = { prompt: vi.fn(async () => ({ accepted: true })), createSession, turn: vi.fn(async () => ({ ok: true, running: false })), events: eventsHead };
		const r = await rotateNotebook({ client: client as never, sessionId: 's-old', cwd: '/w', door: 'whatsapp', runTurn: async (opts) => {
			await opts.strategy.onFinal('');
			return { outcome: 'no-reply' };
		} });
		expect(r).toEqual({ outcome: 'failed', finalText: '' });
		expect(createSession).not.toHaveBeenCalled();
	});

	it('a rejected prompt (busy) → failed, never throws', async () => {
		const client = { prompt: vi.fn(async () => { throw new Error('busy'); }), createSession: vi.fn(), turn: vi.fn(), events: eventsHead };
		const r = await rotateNotebook({ client: client as never, sessionId: 's-old', cwd: '/w', door: 'telegram' });
		expect(r).toEqual({ outcome: 'failed', finalText: '' });
	});
});

// ─── ADR-0133 Amendment 2 (D16) — the ship gate ─────────────────────────────
describe('ship gate — the bridge\'s verbs are in the model\'s sight (ADR-0133 Amendment 2, D16)', () => {
	const skillPath = fileURLToPath(new URL('../../../.agents/skills/notebook/SKILL.md', import.meta.url));

	it('every verb of NOTEBOOK_USAGE and the word cadence appear in the header or the notebook skill', () => {
		const skill = readFileSync(skillPath, 'utf8');
		const seen = `${NOTEBOOK_HEADER('/w', { sessionId: 's', cwd: '/w' })}\n${skill}`;
		// the verbs come from the usage line itself — a new verb in NOTEBOOK_USAGE is gated without touching this test
		// only whole-word alternatives are verbs (`<Nm|Nh>` inside the grammar is not)
		const verbs = /^usage: \/notebook <([^>]+)>/.exec(NOTEBOOK_USAGE)![1]!.split('|').map((alt) => alt.trim().split(/\s+/)[0]!).filter((word) => /^[a-z]+$/.test(word));
		expect([...new Set(verbs)]).toEqual(['on', 'off', 'every']);
		for (const word of [...new Set(verbs), 'cadence']) {
			expect(seen, word).toMatch(new RegExp(`\\b${word}\\b`));
		}
	});

	it('the skill arms with the cadence verb and forbids an unowned time — template line and tool call verbatim', () => {
		const skill = readFileSync(skillPath, 'utf8');
		expect(skill).toContain('Next step: <the ONE next action> — a clock time only when the header shows a cadence; otherwise write when you say "Notebook run"');
		expect(skill).toContain('mcp__dsi__load_tools({tools:["telegram"]})');
		expect(skill).toContain('mcp__dsi__telegram({verb:"cadence", bot, chat, every, task})');
		expect(skill).toContain('mcp__dsi__telegram({verb:"ctx", bot, chat})'); // D17: the model can read the clock itself
		expect(skill).toContain('verb:"cadence"');
		for (const rule of ['never write a time', 'unknown-chat', '/notebook every', 'history, never a schedule']) expect(skill, rule).toContain(rule);
	});
});
