/**
 * floor/stream-hub.server — branch mop (coverage-raise 2026-12-03).
 * floor-stream-server.test.ts pins the ADR-0088 wire; floor-stream-cold-
 * reply.test.ts pins the D2 reply shape. THIS file drives the arms neither
 * reaches, over the SAME hoisted-holder mock seams:
 *  - parseFloorSubs: null / array items, a missing / non-string / empty
 *    channel, a null payload key;
 *  - isFloorChannel on a non-string;
 *  - attachTerminal: ids not an array, non-string / empty ids filtered,
 *    resume as an array + junk values dropped, the settled / baton / exit /
 *    closed live arms, closed detaching ONLY its listener, events()
 *    undefined -> NO_SESSION, a non-refusal peek error rethrown, the
 *    vanished-between-peek-and-subscribe error frame (+ its two false arms);
 *  - openFloorSubscriptions: jobs-follow with a non-string owner, a
 *    terminal sub without any payload;
 *  - answerColdRequest: a throwing sink never breaks the fan-out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const holder = vi.hoisted(() => {
	class TerminalRegistryRefusal extends Error {
		code: string;
		constructor(code: string) {
			super(code);
			this.code = code;
		}
	}
	return {
		birthListeners: new Set<(birth: unknown) => void>(),
		terminal: null as unknown,
		relay: null as unknown,
		coldTail: null as unknown as {
			buildColdTail: (...a: unknown[]) => Promise<unknown>;
			probeColdHasMore: (...a: unknown[]) => Promise<unknown>;
		},
		TerminalRegistryRefusal
	};
});

vi.mock('$lib/server/browser/registry.js', () => ({
	browserRegistry: {
		onBirth: (cb: (birth: unknown) => void) => {
			holder.birthListeners.add(cb);
			return () => holder.birthListeners.delete(cb);
		}
	}
}));

vi.mock('$lib/server/terminal/registry.js', () => ({
	TerminalRegistryRefusal: holder.TerminalRegistryRefusal,
	// call-time delegation — beforeEach swaps holder.terminal per test
	terminalRegistry: new Proxy({}, {
		get: (_t, prop: string) => (...args: unknown[]) => (holder.terminal as Record<string, (...a: unknown[]) => unknown>)[prop](...args)
	})
}));

vi.mock('$lib/server/dsh-connection.js', () => ({
	getDshConnection: () => ({ relay: holder.relay })
}));

vi.mock('$lib/server/dsh-cold-tail.js', () => ({
	buildColdTail: (...args: unknown[]) => holder.coldTail.buildColdTail(...args),
	probeColdHasMore: (...args: unknown[]) => holder.coldTail.probeColdHasMore(...args)
}));

import {
	answerColdRequest,
	openFloorSubscriptions,
	parseFloorSubs,
	isFloorChannel
} from '../../src/lib/services/floor/stream-hub.server.js';
import { DshRpcError } from '../../src/lib/server/dsh-rpc.js';

type Frame = { channel: string; data: unknown };
type LiveCb = (ev: unknown) => void;
interface FakeSession {
	on: (_: string, cb: LiveCb) => void;
	off: (_: string, cb: LiveCb) => void;
	isExited: () => boolean;
}

function makeRelay() {
	const followCbs = new Map<string, (ev: unknown) => void>();
	return {
		followCbs,
		onJobRoster: () => () => undefined,
		subscribeJobFollow(_owner: string, jobId: string, send: (ev: unknown) => void) {
			followCbs.set(jobId, send);
			return () => followCbs.delete(jobId);
		}
	};
}

/** Scriptable terminal registry: per-id session listeners; tests override
 *  peek / events / exitOutcome / list on the instance per case. readFrom
 *  records every tail read so the resume map is observable. */
function makeTerminal() {
	const liveCbs = new Map<string, Set<LiveCb>>();
	const reads: Array<{ id: string; text: string }> = [];
	const t = {
		liveCbs,
		reads,
		peek: (_id: string) => ({ id: 'x', exited: false }),
		events: (id: string): FakeSession => {
			const set = liveCbs.get(id) ?? new Set<LiveCb>();
			liveCbs.set(id, set);
			return {
				on: (_: string, cb: LiveCb) => set.add(cb),
				off: (_: string, cb: LiveCb) => set.delete(cb),
				isExited: () => false
			};
		},
		readFrom: (id: string, fromByte: number) => {
			reads.push({ id, text: 'tail:' + id + '@' + fromByte });
			return { text: 'tail:' + id + '@' + fromByte, nextOffset: fromByte + 4, lossy: false, spillPath: null };
		},
		onSessionBorn: () => () => undefined,
		exitOutcome: () => null,
		list: () => [] as Array<{ id: string }>
	};
	return t;
}

type Terminal = ReturnType<typeof makeTerminal>;

let relay: ReturnType<typeof makeRelay>;
let term: Terminal;

beforeEach(() => {
	holder.birthListeners.clear();
	relay = makeRelay();
	holder.relay = relay;
	term = makeTerminal();
	holder.terminal = term;
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** Open the subs, collect every frame synchronously, tear down. */
function run(subs: readonly { channel: string; payload?: unknown }[]): Frame[] {
	const frames: Frame[] = [];
	const off = openFloorSubscriptions(subs, (f) => frames.push(f));
	off();
	return frames;
}

/** Open ONE terminal sub and leave it OPEN so live events can be fired. */
function openTerminal(payload: unknown) {
	const frames: Frame[] = [];
	const off = openFloorSubscriptions([{ channel: 'terminal', payload }], (f) => frames.push(f));
	return { frames, off };
}

const ev = (f: Frame) => (f.data as { event?: string }).event;
const errs = (frames: Frame[]) => frames.filter((f) => ev(f) === 'error');

describe('parseFloorSubs — item-shape arms', () => {
	it('drops null items and nested arrays, keeps the well-formed object', () => {
		const subs = parseFloorSubs(JSON.stringify([null, ['glass-born'], { channel: 'jobs-roster' }]));
		expect(subs).toEqual([{ channel: 'jobs-roster', payload: undefined }]);
	});

	it('drops items whose channel is missing, non-string or empty', () => {
		const subs = parseFloorSubs(
			JSON.stringify([{ payload: 1 }, { channel: 42 }, { channel: '' }, { channel: 'glass-born' }])
		);
		expect(subs.map((s) => s.channel)).toEqual(['glass-born']);
	});

	it('a null payload and an absent payload collapse as exact duplicates', () => {
		const subs = parseFloorSubs(JSON.stringify([{ channel: 'glass-born', payload: null }, { channel: 'glass-born' }]));
		expect(subs).toHaveLength(1);
		expect(subs[0].payload).toBeNull();
	});
});

describe('isFloorChannel — non-string guard', () => {
	it('a non-string value is never a channel', () => {
		expect(isFloorChannel(42)).toBe(false);
		expect(isFloorChannel(undefined)).toBe(false);
		expect(isFloorChannel(['glass-born'])).toBe(false);
	});
});

describe('attachTerminal — parse arms', () => {
	it('ids that are not an array attach nothing (no tail, no listener)', () => {
		const { frames, off } = openTerminal({ ids: 't1' });
		off();
		expect(frames).toEqual([{ channel: 'terminal', data: { ack: true } }]);
		expect(term.reads).toEqual([]);
	});

	it('ids: non-string and empty entries are filtered, duplicates deduped to ONE tail', () => {
		const { frames, off } = openTerminal({ ids: [1, '', 't1', 't1', null] });
		off();
		const tails = frames.filter((f) => ev(f) === 'output');
		expect(tails.map((f) => (f.data as { sessionId: string }).sessionId)).toEqual(['t1']);
		expect(term.reads.map((r) => r.id)).toEqual(['t1']);
	});

	it('resume as an ARRAY is ignored — the tail reads from 0', () => {
		const { off } = openTerminal({ ids: ['t1'], resume: [{ t1: 9 }] });
		off();
		expect(term.reads.map((r) => r.text)).toEqual(['tail:t1@0']);
	});

	it('resume junk values (NaN / Infinity / string / negative) are dropped, the finite one kept', () => {
		const { off } = openTerminal({
			ids: ['a', 'b', 'c', 'd', 'e'],
			resume: { a: NaN, b: Infinity, c: 'x', d: -1, e: 12 }
		});
		off();
		expect(term.reads.map((r) => r.text)).toEqual(['tail:a@0', 'tail:b@0', 'tail:c@0', 'tail:d@0', 'tail:e@12']);
	});

	it('a terminal sub WITHOUT a payload is a legal (if empty) attach', () => {
		const frames: Frame[] = [];
		const off = openFloorSubscriptions([{ channel: 'terminal' }], (f) => frames.push(f));
		off();
		expect(frames).toEqual([{ channel: 'terminal', data: { ack: true } }]);
		expect(term.reads).toEqual([]);
	});
});

describe('attachTerminal — live event arms + per-id resilience', () => {
	it('settled / baton / exit events are forwarded tagged with their sessionId', () => {
		const { frames, off } = openTerminal({ ids: ['t1'] });
		const live = [...term.liveCbs.get('t1')!][0];
		live({ type: 'settled', reason: 'stdin_read' });
		live({ type: 'baton', holder: 'automation', holderId: 'lead', since: 3 });
		live({ type: 'exit', outcome: 'crashed' });
		off();
		expect(frames.slice(1)).toEqual([
			{ channel: 'terminal', data: { event: 'output', sessionId: 't1', text: 'tail:t1@0', nextOffset: 4, lossy: false, spillPath: null } },
			{ channel: 'terminal', data: { event: 'settled', sessionId: 't1', reason: 'stdin_read' } },
			{ channel: 'terminal', data: { event: 'baton', sessionId: 't1', holder: 'automation', holderId: 'lead', since: 3 } },
			{ channel: 'terminal', data: { event: 'exit', sessionId: 't1', outcome: 'crashed' } }
		]);
	});

	it('a closed event detaches ONLY its own id; the sibling keeps its listener until teardown', () => {
		const { frames, off } = openTerminal({ ids: ['t1', 't2'] });
		const l1 = [...term.liveCbs.get('t1')!][0];
		l1({ type: 'closed', quiescent: true, lingeringPids: [7] });
		expect(term.liveCbs.get('t1')?.size).toBe(0);
		expect(term.liveCbs.get('t2')?.size).toBe(1);
		expect(frames.at(-1)).toEqual({
			channel: 'terminal',
			data: { event: 'closed', sessionId: 't1', quiescent: true, lingeringPids: [7] }
		});
		// teardown after a self-detach is a no-op for t1 (no double-off) and still drops t2
		expect(() => off()).not.toThrow();
		expect(term.liveCbs.get('t2')?.size).toBe(0);
	});

	it('peek OK but events() undefined -> one NO_SESSION frame for that id, sibling still tails', () => {
		const base = term.events;
		// the fake's declared return is FakeSession; the arm under test feeds `undefined`
		term.events = ((id: string) => (id === 'ghost' ? undefined : base(id))) as typeof base;
		const frames = run([{ channel: 'terminal', payload: { ids: ['ghost', 'live'] } }]);
		expect(frames[1]).toEqual({ channel: 'terminal', data: { event: 'error', sessionId: 'ghost', error: 'NO_SESSION' } });
		expect(frames[2]).toMatchObject({ channel: 'terminal', data: { event: 'output', sessionId: 'live' } });
	});

	it('a peek error that is NOT a registry refusal propagates (real bug, not a dead id)', () => {
		term.peek = () => {
			throw new TypeError('registry blew up');
		};
		expect(() => run([{ channel: 'terminal', payload: { ids: ['t1'] } }])).toThrow(TypeError);
	});

	it('exited AND unlisted between peek and subscribe -> tail, then ONE NO_SESSION, listener released', () => {
		const base = term.events;
		term.events = (id: string) => ({ ...base(id), isExited: () => true });
		term.exitOutcome = (() => 'normal') as unknown as () => null;
		term.list = () => [{ id: 'other' }];
		const frames = run([{ channel: 'terminal', payload: { ids: ['gone'] } }]);
		expect(ev(frames[1])).toBe('output'); // the tail was still read honestly
		expect(frames[2]).toEqual({ channel: 'terminal', data: { event: 'error', sessionId: 'gone', error: 'NO_SESSION' } });
		expect(frames).toHaveLength(3);
	});

	it('exited but STILL LISTED is kept — no error frame (the list().some false arm)', () => {
		const base = term.events;
		term.events = (id: string) => ({ ...base(id), isExited: () => true });
		term.exitOutcome = (() => 'normal') as unknown as () => null;
		term.list = () => [{ id: 't1' }];
		expect(errs(run([{ channel: 'terminal', payload: { ids: ['t1'] } }]))).toEqual([]);
	});

	it('exited with a NULL exitOutcome is kept — no error frame (the !== null false arm)', () => {
		const base = term.events;
		term.events = (id: string) => ({ ...base(id), isExited: () => true });
		term.list = () => [];
		expect(errs(run([{ channel: 'terminal', payload: { ids: ['t1'] } }]))).toEqual([]);
	});
});

describe('openFloorSubscriptions — jobs-follow owner arm', () => {
	it('a non-string owner is normalised to the empty string; the follow still attaches', () => {
		const seen: string[] = [];
		holder.relay = {
			...relay,
			subscribeJobFollow: (owner: string, jobId: string, send: (ev: unknown) => void) => {
				seen.push(owner + '|' + jobId);
				relay.followCbs.set(jobId, send);
				return () => relay.followCbs.delete(jobId);
			}
		};
		const frames = run([{ channel: 'jobs-follow', payload: { jobId: 'j9', owner: 42 } }]);
		expect(seen).toEqual(['|j9']);
		expect(frames.map((f) => f.channel)).toEqual(['jobs-follow']); // ack only, no bad-follow
		expect(relay.followCbs.size).toBe(0); // torn down
	});
});

describe('answerColdRequest — fan-out resilience', () => {
	it('a sink that throws never breaks the reply — the other sink still gets the frame', async () => {
		holder.coldTail = {
			buildColdTail: async () => ({
				entries: [{ seq: 1 }],
				lastSeq: 1,
				running: false,
				pendingAnswers: [],
				settledAnswers: [],
				permission: null,
				imageLimits: null,
				knobEvents: [],
				deliverables: []
			}),
			probeColdHasMore: async () => false
		};
		const good: Frame[] = [];
		// the ack push is deliberately unguarded — this sink dies only on the REPLY frame
		const offBad = openFloorSubscriptions([{ channel: 'cold-reply' }], (f) => {
			if ((f.data as { ack?: boolean }).ack !== true) throw new Error('dying sink');
		});
		const offGood = openFloorSubscriptions([{ channel: 'cold-reply' }], (f) => good.push(f));
		try {
			await expect(answerColdRequest('req-x', 'sess-x')).resolves.toBeUndefined();
			expect(good).toHaveLength(2); // ack + reply
			expect(good[1]).toMatchObject({
				channel: 'cold-reply',
				data: { requestId: 'req-x', sessionId: 'sess-x', load: { lastSeq: 1, hasMore: false } }
			});
		} finally {
			offBad();
			offGood();
		}
	});
});

/** Subscribe one cold-reply sink, run ONE request, return the reply
 *  frame's data (the ack frame skipped) — the 1.2-T typed-catch harness
 *  over the holder.coldTail seam. */
async function coldReplyFor(requestId: string, sessionId: string) {
	const frames: Frame[] = [];
	const off = openFloorSubscriptions([{ channel: 'cold-reply' }], (f) => frames.push(f));
	await answerColdRequest(requestId, sessionId);
	off();
	expect(frames.length).toBeGreaterThanOrEqual(2);
	return frames[1].data as {
		requestId: string;
		sessionId: string;
		load: unknown;
		failure: { kind: string; code?: string; message: string } | null;
	};
}

describe('answerColdRequest — the typed catch, one case per kind (ADR-0145 D3, 1.2-T)', () => {
	it('DshRpcError session/not-found → session-unknown, load null (the ONLY reaped kind)', async () => {
		holder.coldTail = {
			buildColdTail: async () => {
				throw new DshRpcError('session/not-found', 'no such session');
			},
			probeColdHasMore: async () => false
		};
		const reply = await coldReplyFor('req-k1', 'ghost');
		expect(reply.load).toBeNull();
		expect(reply.failure).toEqual({
			kind: 'session-unknown',
			message: 'DSH RPC session/not-found: no such session'
		});
	});

	it('DshRpcError session/migration-required → migration-required', async () => {
		holder.coldTail = {
			buildColdTail: async () => {
				throw new DshRpcError('session/migration-required', 'old wire');
			},
			probeColdHasMore: async () => false
		};
		const reply = await coldReplyFor('req-k2', 'oldwire');
		expect(reply.load).toBeNull();
		expect(reply.failure).toEqual({
			kind: 'migration-required',
			message: 'DSH RPC session/migration-required: old wire'
		});
	});

	it('DshRpcError with any other code → host-refused carrying the code', async () => {
		holder.coldTail = {
			buildColdTail: async () => {
				throw new DshRpcError('session/frozen', 'frostbitten');
			},
			probeColdHasMore: async () => false
		};
		const reply = await coldReplyFor('req-k3', 'frosty');
		expect(reply.load).toBeNull();
		expect(reply.failure).toEqual({
			kind: 'host-refused',
			code: 'session/frozen',
			message: 'DSH RPC session/frozen: frostbitten'
		});
	});

	it('a transport throw (the dsh-connection prefix) → wire-lost — never a bare load:null', async () => {
		holder.coldTail = {
			buildColdTail: async () => {
				throw new Error('dsh-connection: transport failure for session/history: HTTP 503');
			},
			probeColdHasMore: async () => false
		};
		const reply = await coldReplyFor('req-k4', 'anyone');
		// the lying-card scenario: load null WITHOUT a failure is exactly
		// the old bug — the failure leg must ride along, named wire-lost.
		expect(reply.load).toBeNull();
		expect(reply.failure).toEqual({
			kind: 'wire-lost',
			message: 'dsh-connection: transport failure for session/history: HTTP 503'
		});
	});

	it('a DEAD PORT (undici TypeError fetch failed, cause ECONNREFUSED) → wire-lost — the gate (a) shape', async () => {
		const refused = new TypeError('fetch failed');
		refused.cause = new Error('connect ECONNREFUSED 127.0.0.1:3999');
		holder.coldTail = {
			buildColdTail: async () => {
				throw refused;
			},
			probeColdHasMore: async () => false
		};
		const reply = await coldReplyFor('req-k8', 'anyone');
		expect(reply.load).toBeNull();
		expect(reply.failure?.kind).toBe('wire-lost');
		expect(reply.failure?.message).toContain('ECONNREFUSED');
	});

	it('any other throw → tail-failed with the message; non-Error still classifies', async () => {
		holder.coldTail = {
			buildColdTail: async () => {
				throw new Error('relay hiccup');
			},
			probeColdHasMore: async () => false
		};
		const reply = await coldReplyFor('req-k5', 'sess-x');
		expect(reply.load).toBeNull();
		expect(reply.failure).toEqual({ kind: 'tail-failed', message: 'relay hiccup' });

		holder.coldTail = {
			buildColdTail: async () => {
				throw 'a string, not an Error';
			},
			probeColdHasMore: async () => false
		};
		const reply2 = await coldReplyFor('req-k6', 'sess-x');
		expect(reply2.failure).toEqual({ kind: 'tail-failed', message: 'a string, not an Error' });
	});

	it('exactly-one invariant: a SUCCESS answers load non-null AND failure null', async () => {
		holder.coldTail = {
			buildColdTail: async () => ({
				entries: [{ seq: 1 }],
				lastSeq: 1,
				running: false,
				pendingAnswers: [],
				settledAnswers: [],
				permission: null,
				imageLimits: null,
				knobEvents: [],
				deliverables: []
			}),
			probeColdHasMore: async () => false
		};
		const reply = await coldReplyFor('req-k7', 'sess-x');
		expect(reply.load).not.toBeNull();
		expect(reply.failure).toBeNull();
	});
});
