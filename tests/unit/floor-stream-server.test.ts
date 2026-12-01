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
	it('exposes exactly the five ADR channels', () => {
		expect(FLOOR_CHANNELS).toEqual(['glass-born', 'terminal', 'jobs-roster', 'jobs-follow', 'cold-reply']);
		expect(isFloorChannel('glass-born')).toBe(true);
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