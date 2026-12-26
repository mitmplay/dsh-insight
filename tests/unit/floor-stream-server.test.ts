/**
 * ADR-0088 D1 — Wave 1 task 1.1-T: the floor stream hub's server side.
 * Pins: per-channel isolation; malformed/unknown subs dropped without
 * killing the stream; the subscribe ack; fan-out to N subscribers; the
 * terminal port (tail + live + per-id error); the follow payload gate;
 * teardown releasing every attach.
 *
 * The registries behind the hub are mocked (holder idiom, jobs-roster-
 * stream-route.test.ts) — the hub's own logic is the subject.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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

/** ADR-0152 D1 (1.1-T): git-watch and the git gate are mocked — the
 *  hub's attach logic is the subject, not the watcher's. */
const git = vi.hoisted(() => ({
	listeners: new Set<(generation: number) => void>(),
	leases: [] as Array<{ repo: string; released: boolean }>,
	acquired: [] as Array<{ workspaceKey: string; repo: string; gateCheck: () => Promise<boolean>; onGateClosed?: () => void }>,
	generation: 0,
	gateOpen: true,
	insideRoot: true
}));

vi.mock('$lib/server/git-watch.js', () => ({
	acquireWatch: (opts: { workspaceKey: string; repo: string; gateCheck: () => Promise<boolean>; onGateClosed?: () => void }) => {
		git.acquired.push(opts);
		const lease = { repo: opts.repo, released: false };
		git.leases.push(lease);
		return { release: async () => { lease.released = true; } };
	},
	getGeneration: () => git.generation,
	onGeneration: (_key: string, cb: (generation: number) => void) => {
		git.listeners.add(cb);
		return () => git.listeners.delete(cb);
	}
}));

vi.mock('$lib/server/git-probe.js', () => ({
	gitGateEnabled: async () => git.gateOpen,
	isInsideRoot: async () => git.insideRoot
}));

import {
	openFloorSubscriptions,
	parseFloorSubs,
	isFloorChannel,
	FLOOR_CHANNELS
} from '../../src/lib/services/floor/stream-hub.server.js';

interface RosterRelay {
	onJobRoster(cb: (sessionId: string, jobs: unknown) => void): () => void;
	subscribeJobFollow(owner: string, jobId: string, send: (ev: unknown) => void): () => void;
}

function makeRelay(): RosterRelay & { rosterCbs: Set<(s: string, j: unknown) => void>; followCbs: Map<string, (ev: unknown) => void> } {
	const rosterCbs = new Set<(s: string, j: unknown) => void>();
	const followCbs = new Map<string, (ev: unknown) => void>();
	return {
		rosterCbs,
		followCbs,
		onJobRoster(cb) {
			rosterCbs.add(cb);
			return () => rosterCbs.delete(cb);
		},
		subscribeJobFollow(_owner, jobId, send) {
			followCbs.set(jobId, send);
			return () => followCbs.delete(jobId);
		}
	};
}

function makeTerminal() {
	const liveCbs = new Map<string, Set<(ev: unknown) => void>>();
	const bornCbs = new Set<(ev: unknown) => void>();
	return {
		bornCbs,
		liveCbs,
		peek: (id: string) => {
			if (id === 'ghost') throw new holder.TerminalRegistryRefusal('GONE');
		},
		events: (id: string) => {
			if (id === 'ghost') return null;
			const set = liveCbs.get(id) ?? new Set();
			liveCbs.set(id, set);
			return {
				on: (_: string, cb: (ev: unknown) => void) => set.add(cb),
				off: (_: string, cb: (ev: unknown) => void) => set.delete(cb),
				isExited: () => false
			};
		},
		readFrom: (_id: string, fromByte: number) => ({ text: 'tail@' + fromByte, nextOffset: fromByte + 4, lossy: false, spillPath: null }),
		onSessionBorn: (cb: (ev: unknown) => void) => {
			bornCbs.add(cb);
			return () => bornCbs.delete(cb);
		},
		exitOutcome: () => null,
		list: () => []
	};
}

let relay: ReturnType<typeof makeRelay>;
let terminal: ReturnType<typeof makeTerminal>;

beforeEach(() => {
	holder.birthListeners.clear();
	relay = makeRelay();
	holder.relay = relay;
	terminal = makeTerminal();
	holder.terminal = terminal;
	git.listeners.clear();
	git.leases.length = 0;
	git.acquired.length = 0;
	git.generation = 0;
	git.gateOpen = true;
	git.insideRoot = true;
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** Collect frames until `n` frames arrived, then teardown. */
function collect(subs: readonly { channel: string; payload?: unknown }[], n: number) {
	const frames: Array<{ channel: string; data: unknown }> = [];
	let notify: (() => void) | null = null;
	const done = new Promise<void>((resolve) => {
		notify = resolve;
	});
	const off = openFloorSubscriptions(subs, (frame) => {
		frames.push(frame);
		if (frames.length >= n) notify?.();
	});
	return { frames, off, done };
}

describe('floor stream hub — server side (ADR-0088 D1, 1.1-T)', () => {
	it('exposes the five ADR-0088 channels plus the two ADR-0152 pulses', () => {
		expect(FLOOR_CHANNELS).toEqual(['glass-born', 'terminal', 'jobs-roster', 'jobs-follow', 'cold-reply', 'git-pulse', 'file-pulse']);
		expect(isFloorChannel('glass-born')).toBe(true);
		expect(isFloorChannel('git-pulse')).toBe(true);
		expect(isFloorChannel('file-pulse')).toBe(true);
		expect(isFloorChannel('nope')).toBe(false);
	});

	it('parseFloorSubs: malformed/absent is [], exact duplicates collapse, distinct payloads coexist', () => {
		expect(parseFloorSubs(null)).toEqual([]);
		expect(parseFloorSubs('not json')).toEqual([]);
		expect(parseFloorSubs('"a string"')).toEqual([]);
		expect(parseFloorSubs('["not an object"]')).toEqual([]);
		const subs = parseFloorSubs(
			JSON.stringify([
					{ channel: 'glass-born' },
					{ channel: 'glass-born' },
					{ channel: 'jobs-follow', payload: { jobId: 'a' } },
					{ channel: 'jobs-follow', payload: { jobId: 'b' } }
				])
		);
		expect(subs).toHaveLength(3);
		expect(subs[2].payload).toEqual({ jobId: 'b' });
	});

	it('answers ONE ack frame per accepted sub, on its own channel', async () => {
		const { frames, off, done } = collect(
			[{ channel: 'glass-born' }, { channel: 'jobs-roster' }, { channel: 'terminal', payload: { born: true } }],
			3
		);
		await done;
		off();
		expect(frames.map((f) => f.channel)).toEqual(['glass-born', 'jobs-roster', 'terminal']);
		expect(frames.every((f) => (f.data as { ack: boolean }).ack === true)).toBe(true);
	});

	it('an unknown channel answers one __floor__ error frame and the stream keeps serving', async () => {
		const { frames, off, done } = collect([{ channel: 'wtf' }, { channel: 'glass-born' }], 2);
		await done;
		expect(frames[0]).toEqual({ channel: '__floor__', data: { error: 'unknown-channel', channel: 'wtf' } });
		expect(frames[1].channel).toBe('glass-born'); // ack still served after
		// exactly ONE birth listener — the unknown channel attached nothing
		expect(holder.birthListeners.size).toBe(1);
		off();
		expect(holder.birthListeners.size).toBe(0); // teardown releases
	});

	it('per-channel isolation: a birth never lands on a roster sub and vice versa', async () => {
		const { frames, off, done } = collect([{ channel: 'glass-born' }, { channel: 'jobs-roster' }], 2);
		await done; // the two acks
		for (const cb of [...holder.birthListeners]) cb({ id: 'g1', headless: false });
		for (const cb of [...relay.rosterCbs]) cb('s1', []);
		await new Promise((r) => setTimeout(r, 10));
		off();
		const dataFrames = frames.slice(2);
		expect(dataFrames).toHaveLength(2);
		expect(dataFrames[0]).toEqual({ channel: 'glass-born', data: { id: 'g1', headless: false } });
		expect(dataFrames[1]).toEqual({ channel: 'jobs-roster', data: { sessionId: 's1', jobs: [] } });
	});

	it('fans out to N subscribers on the same channel', async () => {
		const a = collect([{ channel: 'glass-born' }], 1);
		const b = collect([{ channel: 'glass-born' }], 1);
		await Promise.all([a.done, b.done]); // both acks
		expect(holder.birthListeners.size).toBe(2);
		for (const cb of [...holder.birthListeners]) cb({ id: 'g2', headless: true });
		await new Promise((r) => setTimeout(r, 10));
		a.off();
		b.off();
		expect(a.frames[1]).toEqual({ channel: 'glass-born', data: { id: 'g2', headless: true } });
		expect(b.frames[1]).toEqual({ channel: 'glass-born', data: { id: 'g2', headless: true } });
	});

	it('terminal: tail rides first, live output follows, resume offset honored', async () => {
		const { frames, off, done } = collect([{ channel: 'terminal', payload: { ids: ['t1'], resume: { t1: 7 } } }], 2);
		await done; // ack + tail
		off();
		expect(frames[1].data).toMatchObject({ event: 'output', sessionId: 't1', text: 'tail@7', nextOffset: 11 });
	});

	it('terminal: a dead id answers one error frame, the rest survive', async () => {
		const { frames, off, done } = collect([{ channel: 'terminal', payload: { ids: ['ghost', 't2'] } }], 3);
		await done; // ack + ghost error + t2 tail
		off();
		expect(frames[1].data).toMatchObject({ event: 'error', sessionId: 'ghost' });
		expect(frames[2].data).toMatchObject({ event: 'output', sessionId: 't2' });
	});

	it('terminal born=1 hears session births', async () => {
		const { frames, off, done } = collect([{ channel: 'terminal', payload: { born: true } }], 1);
		await done; // ack
		for (const cb of [...terminal.bornCbs]) cb({ sessionId: 't9', deskIntent: 'open', baton: null });
		await new Promise((r) => setTimeout(r, 10));
		off();
		expect(frames[1].data).toMatchObject({ event: 'session-born', sessionId: 't9' });
	});

	it('jobs-follow without a jobId answers bad-follow and attaches nothing', async () => {
		const { frames, off, done } = collect([{ channel: 'jobs-follow' }], 2);
		await done;
		off();
		expect(frames[1]).toEqual({ channel: '__floor__', data: { error: 'bad-follow', channel: 'jobs-follow' } });
		expect(relay.followCbs.size).toBe(0);
	});

	it('jobs-follow with a jobId receives relay events on the channel', async () => {
		const { frames, off, done } = collect([{ channel: 'jobs-follow', payload: { jobId: 'j1', owner: 's1' } }], 1);
		await done; // ack
		expect(relay.followCbs.get('j1')).toBeTypeOf('function');
		relay.followCbs.get('j1')!({ type: 'status', jobId: 'j1', status: 'done' });
		await new Promise((r) => setTimeout(r, 10));
		off();
		expect(frames[1]).toEqual({ channel: 'jobs-follow', data: { type: 'status', jobId: 'j1', status: 'done' } });
	});

	it('teardown releases every attach — registry and relay listener counts return to zero', async () => {
		const { off, done } = collect(
			[
				{ channel: 'glass-born' },
				{ channel: 'jobs-roster' },
				{ channel: 'jobs-follow', payload: { jobId: 'j2' } },
				{ channel: 'terminal', payload: { ids: ['t3'], born: true } },
				{ channel: 'cold-reply' }
			],
			5
		);
		await done;
		off();
		expect(holder.birthListeners.size).toBe(0);
		expect(relay.rosterCbs.size).toBe(0);
		expect(relay.followCbs.size).toBe(0);
		expect(terminal.bornCbs.size).toBe(0);
		expect(terminal.liveCbs.get('t3')?.size ?? 0).toBe(0);
	});
});

// ── ADR-0152 D1 (task 1.1-T): git-pulse and file-pulse ───────────────

const PULSE = { sessionId: 's1', root: '/ws', repos: ['/ws'] };

/** Open one connection; `settled` resolves once the async gate answer landed. */
function openPulse(subs: readonly { channel: string; payload?: unknown }[], until: number) {
	const { frames, off } = collect(subs, Number.POSITIVE_INFINITY);
	const settled = vi.waitFor(() => expect(frames.length).toBeGreaterThanOrEqual(until));
	return { frames, off, settled };
}

describe('floor stream hub — git-pulse / file-pulse (ADR-0152 D1, 1.1-T)', () => {
	it('(b) closed gate: exactly one ack, then { enabled:false } as the first frame — no watch acquired', async () => {
		git.gateOpen = false;
		const { frames, off, settled } = openPulse([{ channel: 'git-pulse', payload: PULSE }], 2);
		await settled;
		expect(frames).toEqual([
			{ channel: 'git-pulse', data: { ack: true } },
			{ channel: 'git-pulse', data: { enabled: false, root: '/ws' } }
		]);
		expect(git.acquired).toHaveLength(0);
		await new Promise((r) => setTimeout(r, 20));
		expect(frames).toHaveLength(2); // nothing else follows
		off();
	});

	it('(b) open gate: one ack, then the generation as of connect as the first frame; one lease per repo', async () => {
		git.generation = 41;
		const { frames, off, settled } = openPulse([{ channel: 'git-pulse', payload: { ...PULSE, repos: ['/ws', '/ws/a'] } }], 2);
		await settled;
		expect(frames[0]).toEqual({ channel: 'git-pulse', data: { ack: true } });
		expect(frames[1]).toEqual({ channel: 'git-pulse', data: { generation: 41, root: '/ws' } });
		expect(git.acquired.map((a) => a.repo)).toEqual(['/ws', '/ws/a']);
		expect(git.acquired.every((a) => a.workspaceKey === '/ws')).toBe(true);
		off();
	});

	it('(c) a generation bump reaches every sub with that payload — and no other payload', async () => {
		const a = openPulse([{ channel: 'git-pulse', payload: PULSE }], 2);
		const b = openPulse([{ channel: 'git-pulse', payload: PULSE }, { channel: 'glass-born' }], 3);
		const other = openPulse([{ channel: 'git-pulse', payload: { ...PULSE, root: '/other', repos: ['/other'] } }], 2);
		await Promise.all([a.settled, b.settled, other.settled]);
		expect(git.listeners.size).toBe(3);
		for (const cb of [...git.listeners]) cb(42);
		const ring = { channel: 'git-pulse', data: { generation: 42, root: '/ws' } };
		expect(a.frames).toContainEqual(ring);
		expect(b.frames).toContainEqual(ring);
		// the other root hears only ITS ring (tagged /other) — never /ws's
		expect(other.frames).toContainEqual({ channel: 'git-pulse', data: { generation: 42, root: '/other' } });
		expect(other.frames).not.toContainEqual(ring);
		expect(holder.birthListeners.size).toBe(1); // the glass-born sub beside the pulse is untouched
		a.off(); b.off(); other.off();
	});

	it('(d) the gate dying mid-stream answers { enabled:false } and releases the watches — the wire keeps serving', async () => {
		const { frames, off, settled } = openPulse([{ channel: 'git-pulse', payload: PULSE }, { channel: 'glass-born' }], 3);
		await settled;
		expect(git.listeners.size).toBe(1);
		git.acquired[0]!.onGateClosed?.();
		await vi.waitFor(() => expect(frames.length).toBe(4));
		expect(frames[3]).toEqual({ channel: 'git-pulse', data: { enabled: false, root: '/ws' } });
		expect(git.listeners.size).toBe(0);
		expect(git.leases.every((l) => l.released)).toBe(true);
		for (const cb of [...holder.birthListeners]) cb({ id: 'g1' }); // the neighbour channel still flows
		await vi.waitFor(() => expect(frames.length).toBe(5));
		expect(frames[4]!.channel).toBe('glass-born');
		off();
	});

	it('(e) teardown calls release() on every acquired watch and drops the generation listener', async () => {
		const { off, settled } = openPulse([{ channel: 'git-pulse', payload: { ...PULSE, repos: ['/ws', '/ws/a', '/ws/b'] } }], 2);
		await settled;
		expect(git.leases).toHaveLength(3);
		off();
		expect(git.leases.every((l) => l.released)).toBe(true);
		expect(git.listeners.size).toBe(0);
	});

	it('(f) a bad payload answers one __floor__ error and the stream stays alive', async () => {
		const { frames, off, settled } = openPulse([
			{ channel: 'git-pulse', payload: { root: '/ws', repos: ['/ws'] } }, // no sessionId
			{ channel: 'git-pulse', payload: PULSE },
			{ channel: 'file-pulse', payload: {} }
		], 5);
		await settled;
		// Synchronous order: each sub acks FIRST (the jobs-follow idiom), a
		// bad one is refused right after its ack and attaches nothing; the
		// good pulse's gate answer is async and lands last.
		expect(frames.slice(0, 5)).toEqual([
			{ channel: 'git-pulse', data: { ack: true } },
			{ channel: '__floor__', data: { error: 'bad-pulse', channel: 'git-pulse' } },
			{ channel: 'git-pulse', data: { ack: true } },
			{ channel: 'file-pulse', data: { ack: true } },
			{ channel: '__floor__', data: { error: 'bad-pulse', channel: 'file-pulse' } }
		]);
		await vi.waitFor(() => expect(frames).toHaveLength(6));
		expect(frames[5]).toEqual({ channel: 'git-pulse', data: { generation: 0, root: '/ws' } }); // the stream stayed alive
		expect(git.acquired).toHaveLength(1);
		off();
	});

	it('a repo outside the root is refused with __floor__ outside-workspace and acquires nothing', async () => {
		git.insideRoot = false;
		const { frames, off, settled } = openPulse([{ channel: 'git-pulse', payload: PULSE }], 2);
		await settled;
		expect(frames[1]).toEqual({ channel: '__floor__', data: { error: 'outside-workspace', channel: 'git-pulse', repo: '/ws' } });
		expect(git.acquired).toHaveLength(0);
		off();
	});

	it('file-pulse: ack, baseline 0, a root write rings { generation } after the debounce, teardown silences it', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'dsi-file-pulse-'));
		try {
			const { frames, off, settled } = openPulse([{ channel: 'file-pulse', payload: { root: dir } }], 2);
			await settled;
			expect(frames).toEqual([
				{ channel: 'file-pulse', data: { ack: true } },
				{ channel: 'file-pulse', data: { generation: 0, root: dir } }
			]);
			writeFileSync(join(dir, 'ring.txt'), 'x');
			await vi.waitFor(() => expect(frames.length).toBe(3), { timeout: 3000 });
			expect(frames[2]).toEqual({ channel: 'file-pulse', data: { generation: 1, root: dir } });
			off();
			writeFileSync(join(dir, 'ring.txt'), 'y');
			await new Promise((r) => setTimeout(r, 500));
			expect(frames).toHaveLength(3); // the watcher is closed — no ring
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 10_000);

	it('file-pulse: a root that is not a directory answers { enabled:false } as the first frame', async () => {
		const { frames, off, settled } = openPulse([{ channel: 'file-pulse', payload: { root: join(tmpdir(), 'nope-dsi-' + Date.now()) } }], 2);
		await settled;
		expect(frames[1]).toEqual({ channel: 'file-pulse', data: { enabled: false, root: expect.any(String) } });
		off();
	});
});
