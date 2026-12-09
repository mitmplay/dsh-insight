import { describe, expect, it, vi, type Mock } from 'vitest';

import {
ARM_POLL_MS,
ARM_TIMEOUT_MS,
LEDGER_HEAD,
latestAssistantText,
NO_REPLY,
runTurn,
type TurnStrategy
} from '../src/turn-loop.ts';

/** What the modelled agent can do to its session (the wire fake's knobs). */
interface Wire {
start(): void;
/** A durable assistant message in the ledger. */
say(text: string, extra?: { reasoning?: string }): void;
end(): void;
/** The in-flight stream's accumulated text. */
live(text: string): void;
/** The session stops running WITHOUT an `end` line (an end that never lands). */
idle(): void;
}
type Action = (w: Wire) => void;
/** `[atMs, what the agent does]` — fired when the virtual clock reaches `atMs`. */
type Script = Array<[at: number, act: Action]>;

const HEAD = String(LEDGER_HEAD);

/**
 * THE WIRE FAKE — a scripted ledger on a virtual clock, shaped like the three routes it stands
 * for (ADR-0106 D3: the fake shares the wire's TIMING). `events(since)` returns the entries
 * with `seq > since` and `lastSeq` = the ledger's position whatever `since` is. `turn()` answers
 * `{running:false}` at once when idle; while the modelled turn runs it is HELD OPEN, advancing
 * the clock 250 ms at a time (firing the script), until the turn ends or 25 s pass — as
 * `turn/+server.ts` does. `sleep(ms)` advances the clock and fires the script. `gapMs` is the
 * time that passes between a look's `turn()` and its `events()` (two HTTP round trips).
 */
function wire(script: Script, history: string[] = [], opts: { gapMs?: number } = {}) {
const gapMs = opts.gapMs ?? 0;
let now = 0;
let seq = 0;
let running = false;
let live: string | null = null;
const entries: Array<Record<string, unknown>> = [];
const calls: string[] = [];
const sleeps: number[] = [];
const push = (e: object) => {
	entries.push({ seq: ++seq, time: now, ...e });
};
const w: Wire = {
	start: () => {
		running = true;
		push({ kind: 'turn-lifecycle', phase: 'start' });
	},
	say: (text, extra = {}) => push({ kind: 'assistant-message', text, reasoning: extra.reasoning ?? '', streaming: running }),
	end: () => {
		running = false;
		push({ kind: 'turn-lifecycle', phase: 'end' });
	},
	live: (text) => {
		live = text;
	},
	idle: () => {
		running = false;
	}
};
for (const t of history) {
	w.start();
	push({ kind: 'user-message', text: 'an earlier question' });
	w.say(t);
	w.end();
}
const fire = () => {
	while (script.length > 0 && script[0]![0] <= now) {
		script.shift()![1](w);
	}
};
const advance = (ms: number) => {
	now += ms;
	fire();
};
const remaining = () => script.slice();
return {
	calls,
	sleeps,
	/** The actions the run never reached (the clock stopped before them). */
	unfired: remaining,
	client: {
		turn: vi.fn(async () => {
			calls.push(`turn@${now}`);
			fire();
			if (!running) return { ok: true as const, running: false };
			const deadline = now + 25_000;
			while (now < deadline) {
				advance(250);
				if (!running) return { ok: true as const, running: false };
			}
			return { ok: true as const, running: true };
		}),
		events: vi.fn(async (_id: string, since: number) => {
			advance(gapMs);
			calls.push(`events(${since})@${now}`);
			return {
				ok: true as const,
				entries: entries.filter((e) => (e['seq'] as number) > since),
				lastSeq: seq,
				running,
				liveStream: live === null ? null : { id: 'l1', turn: 1, step: 1, seq, time: now, text: live, reasoning: '' },
				pendingAnswers: []
			};
		})
	},
	sleep: async (ms: number) => {
		sleeps.push(ms);
		advance(ms);
	}
};
}

/** Records every strategy callback in order. */
function recorder(): { strategy: TurnStrategy; log: string[] } {
const log: string[] = [];
return {
	log,
	strategy: {
		onStart: async () => {
			log.push('start');
		},
		onText: async (t) => {
			log.push(`text:${t}`);
		},
		onFinal: async (t) => {
			log.push(`final:${t}`);
		}
	}
};
}

/** The since of every events call, in order. */
const sinceOf = (h: { client: { events: Mock } }): Array<number | string> => h.client.events.mock.calls.map((c) => c[1]);

/** A finished turn: start, one answer, end — all at `at`. */
const finished = (text: string, extra?: { reasoning?: string }): Action => (w) => {
w.start();
w.say(text, extra);
w.end();
};

/** Run the doors' sequence: the baseline was read before the prompt and is handed over as `since`. */
const door = (h: ReturnType<typeof wire>, since: number, strategy: TurnStrategy) =>
	runTurn({ client: h.client, sessionId: 's1', strategy, sleep: h.sleep, since });

/** The calls without their timestamps. */
const seq = (h: ReturnType<typeof wire>) => h.calls.map((c) => c.replace(/@\d+$/, ''));

describe('runTurn — one turn, read as the delta above a baseline taken before the long-poll (ADR-0090 D6, ADR-0098 D1, ADR-0106)', () => {
	it('a turn already finished before the first look → one turn + one delta read, onFinal with the text, no onText, outcome answered', async () => {
		const h = wire([[0, finished('**done**')]]);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'answered' });
		expect(r.log).toEqual(['start', 'final:**done**']);
		expect(h.calls).toEqual(['turn@0', 'events(0)@0']);
	});

	it('no `since` given → the baseline is read at entry, BEFORE the first turn() long-poll', async () => {
		// 250 ms pass between any two calls; the turn begins just after the baseline read.
		const h = wire([[251, finished('x')]], [], { gapMs: 250 });
		const r = recorder();
		const out = await runTurn({ client: h.client, sessionId: 's1', strategy: r.strategy, sleep: h.sleep });
		expect(out).toEqual({ outcome: 'answered' });
		expect(h.calls).toEqual([`events(${HEAD})@250`, 'turn@250', 'events(0)@500']);
		expect(h.client.events.mock.calls[0]).toEqual(['s1', LEDGER_HEAD]);
		expect(r.log).toEqual(['start', 'final:x']);
	});

	it('a long turn → every 25 s long-poll timeout re-polls turn → events with the new lastSeq until the server says idle', async () => {
		const h = wire([
			[0, (w) => w.start()],
			[1_000, (w) => w.say('a')],
			[25_100, (w) => w.say('ab')],
			[50_050, (w) => w.say('abc')],
			[50_050, (w) => w.end()]
		]);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'answered' });
		// The long-poll re-checks running every 250 ms: an end at 50 050 is seen at 50 250.
		expect(h.calls).toEqual(['turn@0', 'events(0)@25000', 'turn@25000', 'events(2)@50000', 'turn@50000', 'events(3)@50250']);
		expect(sinceOf(h)).toEqual([0, 2, 3]);
		expect(r.log).toEqual(['start', 'text:a', 'text:ab', 'final:abc']);
	});

	it('onFinal gets the LATEST assistant text and never reasoning; a reasoning-only delta hands onText nothing', async () => {
		const h = wire([
			[0, (w) => w.start()],
			[1_000, (w) => w.say('first', { reasoning: 'thinking hard about it' })],
			[25_100, (w) => w.say('', { reasoning: 'still thinking' })],
			[50_050, (w) => w.say('the answer', { reasoning: 'secret' })],
			[50_050, (w) => w.end()]
		]);
		const r = recorder();
		await door(h, 0, r.strategy);
		expect(r.log).toEqual(['start', 'text:first', 'final:the answer']);
	});

	it('ran and wrote no text → onFinal with an empty string, outcome no-reply (the face decides what NO_REPLY looks like)', async () => {
		const h = wire([[0, (w) => { w.start(); w.end(); }]]);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'no-reply' });
		expect(r.log).toEqual(['start', 'final:']);
		expect(NO_REPLY).toBe('(no reply text)');
	});

	it('onText is optional; the same partial is handed over again on the next poll (the face paces its edits)', async () => {
		const script: Script = [
			[0, (w) => w.start()],
			[1_000, (w) => w.say('ab')],
			[50_050, (w) => w.end()]
		];
		const fresh = (): Script => script.map(([at, act]) => [at, act] as [number, Action]); // fire() consumes a script
		const finals: string[] = [];
		await door(wire(fresh()), 0, {
			onStart: async () => {},
			onFinal: async (t) => {
				finals.push(t);
			}
		});
		expect(finals).toEqual(['ab']);
		const h2 = wire(fresh());
		const r = recorder();
		await door(h2, 0, r.strategy);
		expect(r.log).toEqual(['start', 'text:ab', 'text:ab', 'final:ab']);
	});

	it('while nothing is durable the live stream tail is the text; a durable assistant message wins over it', async () => {
		const h = wire([
			[0, (w) => w.start()],
			[1_000, (w) => w.live('streaming…')],
			[49_000, (w) => w.say('durable')],
			[49_000, (w) => w.end()]
		]);
		const r = recorder();
		await door(h, 0, r.strategy);
		expect(r.log).toEqual(['start', 'text:streaming…', 'final:durable']);
	});

	it('onStart runs before the baseline read and the first poll — a failing send never reaches DSI', async () => {
		const h = wire([[251, finished('x')]], [], { gapMs: 250 });
		await expect(
			runTurn({
				client: h.client,
				sessionId: 's1',
				strategy: {
					onStart: async () => {
						throw new Error('send failed');
					},
					onFinal: async () => {}
				}
			})
		).rejects.toThrow('send failed');
		expect(h.calls).toEqual([]);
	});
});

describe('runTurn — a receipt is not a start: the loop arms before it listens for the end (ADR-0106 D1, D2)', () => {
	it('RCA 1 — a fresh session, the turn starts 600 ms after the receipt: the loop waits, then answers; nothing is final before the start', async () => {
		const h = wire(
			[
				[600, (w) => w.start()],
				[900, (w) => w.say('Allo!', { reasoning: 'not read' })],
				[1_500, (w) => w.end()]
			],
			[],
			{ gapMs: 1 }
		);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'answered' });
		expect(r.log).toEqual(['start', 'final:Allo!']);
		expect(h.sleeps.length).toBeGreaterThanOrEqual(1);
		// The first two looks land in the receipt-to-start gap (nothing above the baseline, so each
		// read is still events(0)); the third's long-poll is held and returns when the turn ends.
		expect(h.calls).toEqual(['turn@0', 'events(0)@1', 'turn@501', 'events(0)@502', 'turn@1002', 'events(0)@1503']);
	});

	it('RCA 2 — the turn is already running when turn() is first called and ends at 1000: the held long-poll brings the whole turn, zero sleeps', async () => {
		const h = wire([
			[0, (w) => w.start()],
			[1_000, (w) => w.say('Allo!')],
			[1_000, (w) => w.end()]
		]);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'answered' });
		expect(r.log).toEqual(['start', 'final:Allo!']);
		expect(h.sleeps).toEqual([]);
		expect(h.calls).toEqual(['turn@0', 'events(0)@1000']);
	});

	it('a session WITH history, the turn starts 600 ms after the receipt: the answer is the NEW text, never the previous turn\'s', async () => {
		const h = wire([[600, finished('NEW')]], ['OLD ANSWER', 'OLDER ANSWER']);
		const r = recorder();
		const out = await door(h, 8, r.strategy); // the ledger's position, read before the prompt
		expect(out).toEqual({ outcome: 'answered' });
		expect(r.log).toEqual(['start', 'final:NEW']);
		// History is seq 1–8 and is never re-read: every delta read starts at 8 or above.
		expect(sinceOf(h).every((s) => (s as number) >= 8)).toBe(true);
		expect(h.sleeps.length).toBeGreaterThanOrEqual(1);
	});

	it('the look said idle but its ledger read shows a start: "not running" is not final — one more look, then answered', async () => {
		// The start lands between the look's turn() and its events() (1 ms of round-trip time).
		const h = wire(
			[
				[1, (w) => w.start()],
				[600, (w) => w.say('Allo!')],
				[700, (w) => w.end()]
			],
			[],
			{ gapMs: 1 }
		);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'answered' });
		expect(r.log).toEqual(['start', 'final:Allo!']);
		expect(h.sleeps).toEqual([]);
		// (the read after a held look lands 1 ms later — the round trip)
		expect(h.calls).toEqual(['turn@0', 'events(0)@1', 'turn@1', 'events(1)@752']);
	});

	it('the open-start guard cannot spin: a start with no end line, then a look that brings nothing new, ends the loop', async () => {
		const h = wire(
			[
				[1, (w) => w.start()],
				[1, (w) => w.idle()]
			],
			[],
			{ gapMs: 1 }
		);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'no-reply' });
		expect(r.log).toEqual(['start', 'final:']);
		expect(h.calls).toEqual(['turn@0', 'events(0)@1', 'turn@1', 'events(1)@2']);
	});

	it('never started → exactly ARM_TIMEOUT_MS / ARM_POLL_MS sleeps, onFinal(\'\') once, no onText, outcome never-started', async () => {
		const h = wire([]);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'never-started' });
		expect(r.log).toEqual(['start', 'final:']);
		expect(ARM_TIMEOUT_MS).toBe(15_000);
		expect(ARM_POLL_MS).toBe(500);
		expect(h.sleeps).toEqual(Array.from({ length: ARM_TIMEOUT_MS / ARM_POLL_MS }, () => ARM_POLL_MS));
	});

	it('a 30 s turn → one running:true look with onText carrying the live tail, then the long-poll returns at the end with the final text', async () => {
		const h = wire([
			[0, (w) => w.start()],
			[1_000, (w) => w.live('partial')],
			[29_500, (w) => w.say('full')],
			[30_000, (w) => w.end()]
		]);
		const r = recorder();
		const out = await door(h, 0, r.strategy);
		expect(out).toEqual({ outcome: 'answered' });
		expect(r.log).toEqual(['start', 'text:partial', 'final:full']);
		expect(h.calls).toEqual(['turn@0', 'events(0)@25000', 'turn@25000', 'events(1)@30000']);
	});

	it('a `since` given by the caller is honoured: the entry-time baseline read does not happen', async () => {
		const h = wire([], ['OLD ANSWER', 'OLDER ANSWER']);
		const r = recorder();
		const out = await door(h, 8, r.strategy);
		expect(out).toEqual({ outcome: 'never-started' });
		expect(h.calls[0]).toBe('turn@0');
		expect(sinceOf(h).length).toBeGreaterThan(1);
		expect(sinceOf(h).every((s) => s === 8)).toBe(true);
	});
});

describe('latestAssistantText', () => {
	it('the last assistant-message entry wins; reasoning is a sibling field and is never read', () => {
		expect(latestAssistantText([{ kind: 'assistant-message', text: 'a', reasoning: 'secret' }, { kind: 'tool-call' }])).toBe('a');
		expect(latestAssistantText([{ kind: 'assistant-message', text: 'old' }, { kind: 'assistant-message', text: 'new' }])).toBe('new');
		expect(latestAssistantText([{ kind: 'tool-call' }])).toBe('');
		expect(latestAssistantText([{ kind: 'assistant-message', text: 5 }])).toBe('');
		expect(latestAssistantText([])).toBe('');
	});
});
