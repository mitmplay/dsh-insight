/**
 * JobRosterMirror — the roster mirror machine as a plain module (ADR-0096
 * lane A W1, ADR 2026-10-17 The Roster Mirror D1–D3). Constructed directly,
 * no RpcRelay, no downlinks: the behaviors the relay suites pin through the
 * front door are asserted here from the inside.
 */
import { describe, expect, it, vi } from 'vitest';
import { JobRosterMirror } from '$lib/server/connection/job-roster-mirror';
import type { DshConnection } from '$lib/server/dsh-connection';

function makeMirror() {
	const logs: unknown[][] = [];
	const opened: string[] = [];
	const closed: string[] = [];
	// A { log }-only stub: the machine must construct and run without conn.rpc/downlinks.
	const mirror = new JobRosterMirror({ log: (...a: unknown[]) => logs.push(a) } as unknown as DshConnection);
	mirror.wireJobRosterTransport({ open: (s) => opened.push(s), close: (s) => closed.push(s) });
	return { mirror, logs, opened, closed };
}

describe('JobRosterMirror — frames', () => {
	it('a whole-set item replaces the session set and fans out to every listener', () => {
		const { mirror } = makeMirror();
		const a = vi.fn();
		const b = vi.fn();
		mirror.onJobRoster(a);
		mirror.onJobRoster(b);
		const jobs = [{ id: 'bash-1', status: 'running' }];
		mirror.onJobRosterItem('s1', { jobs });
		mirror.onJobRosterItem('s1', { jobs: [{ id: 'bash-2', status: 'done' }] });
		expect(a).toHaveBeenCalledTimes(2);
		expect(b).toHaveBeenLastCalledWith('s1', [{ id: 'bash-2', status: 'done' }]);
		expect(mirror.jobRosterSnapshot('s1')).toEqual({ jobs: [{ id: 'bash-2', status: 'done' }], pending: false });
	});

	it('accepts a bare-array frame as the set', () => {
		const { mirror } = makeMirror();
		mirror.onJobRosterItem('s1', [{ id: 'j', status: 'running' }]);
		expect(mirror.jobRosterSnapshot('s1')).toEqual({ jobs: [{ id: 'j', status: 'running' }], pending: false });
	});

	it('ignores malformed items and the empty session — nothing cached, nothing fanned out', () => {
		const { mirror } = makeMirror();
		const listener = vi.fn();
		mirror.onJobRoster(listener);
		mirror.onJobRosterItem('s1', { jobs: 'nope' });
		mirror.onJobRosterItem('s1', null);
		mirror.onJobRosterItem('', { jobs: [] });
		expect(listener).not.toHaveBeenCalled();
		expect(mirror.jobRosterSnapshot('s1')).toEqual({ jobs: [], pending: true });
		expect(mirror.jobRosterSnapshot('')).toEqual({ jobs: [], pending: true });
	});

	it('the unsubscribe releases exactly its own listener', () => {
		const { mirror } = makeMirror();
		const a = vi.fn();
		const b = vi.fn();
		const off = mirror.onJobRoster(a);
		mirror.onJobRoster(b);
		off();
		off();
		mirror.dispatchJobRoster('s1', []);
		expect(a).not.toHaveBeenCalled();
		expect(b).toHaveBeenCalledTimes(1);
	});
});

describe('JobRosterMirror — the HTTP-native watch (D2)', () => {
	it('opens the stream on first touch and not again while watched', () => {
		const { mirror, opened } = makeMirror();
		mirror.touchJobRoster('s1');
		mirror.touchJobRoster('s1');
		mirror.touchJobRoster('s2');
		expect(opened).toEqual(['s1', 's2']);
	});

	it('reaps a session not polled within the grace: stream closed, cache and memo dropped', () => {
		const { mirror, closed } = makeMirror();
		mirror.jobRosterGraceMs = 1_000;
		mirror.touchJobRoster('s1');
		mirror.onJobRosterItem('s1', { jobs: [{ id: 'j', status: 'running' }] });
		mirror.reapJobRosters(Date.now() + 5_000);
		expect(closed).toEqual(['s1']);
		expect(mirror.jobRosterSnapshot('s1')).toEqual({ jobs: [], pending: true });
	});

	it('keeps a session alive while its polls continue', () => {
		const { mirror, closed } = makeMirror();
		mirror.jobRosterGraceMs = 1_000;
		mirror.touchJobRoster('s1');
		const later = Date.now() + 900;
		mirror.touchJobRoster('s1');
		mirror.reapJobRosters(later);
		expect(closed).toEqual([]);
	});
});

describe('JobRosterMirror — failure loudness (D3)', () => {
	it('logs the first stream failure once per session and reopens on the next touch', () => {
		const { mirror, logs, opened } = makeMirror();
		mirror.touchJobRoster('s1');
		mirror.onJobRosterStreamError('s1', 'gateway/x', 'boom');
		mirror.onJobRosterStreamError('s1', 'gateway/x', 'boom again');
		expect(logs).toEqual([['dsh-connection: job/list stream failed', 's1', 'gateway/x', 'boom']]);
		// Self-heal: the open latch was dropped, so the next poll reopens the stream.
		mirror.touchJobRoster('s1');
		expect(opened).toEqual(['s1', 's1']);
	});

	it('an empty-session stream error logs nothing but still clears the latch', () => {
		const { mirror, logs } = makeMirror();
		mirror.onJobRosterStreamError('', 'gateway/x', 'boom');
		expect(logs).toEqual([]);
	});
});

describe('JobRosterMirror — the reaper interval', () => {
	it('reapJobRosters disarms its interval once no session is watched', () => {
		vi.useFakeTimers();
		try {
			const { mirror, closed } = makeMirror();
			mirror.jobRosterGraceMs = 1_000;
			mirror.touchJobRoster('s1');
			expect(vi.getTimerCount()).toBe(1);
			mirror.reapJobRosters(Date.now() + 5_000);
			expect(vi.getTimerCount()).toBe(0);
			expect(closed).toEqual(['s1']);
		} finally {
			vi.useRealTimers();
		}
	});
});
