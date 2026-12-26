/**
 * ADR-0088 D1 — Wave 2 task 2.1-T: the page-side ONE EventSource.
 * Pins: N channels → exactly ONE connection; partial unsubscribe → still
 * one; the last → zero; routing isolation; a throwing handler tolerated;
 * reconnect preserves subscriptions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	subscribeFloorChannel,
	resetFloorStreamHubForTests
} from '$lib/services/floor/stream-hub.svelte';

class MockEventSource {
	static instances: MockEventSource[] = [];
	url: string;
	closed = false;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		MockEventSource.instances.push(this);
	}
	close(): void {
		this.closed = true;
	}
	/** Test helper: fire one floor wire frame (unnamed data line). */
	frame(channel: string, data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel, data }) } as MessageEvent<string>);
	}
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Live (non-closed) EventSource count — the ONE-connection pin. */
function openCount(): number {
	return MockEventSource.instances.filter((i) => !i.closed).length;
}

function lastEs(): MockEventSource {
	return MockEventSource.instances[MockEventSource.instances.length - 1];
}

/** The subs body the CURRENT connection opened with. */
function openedSubs(es: MockEventSource): Array<{ channel: string; payload?: unknown }> {
	const marker = 'subs=';
	const at = es.url.indexOf(marker);
	const raw = at === -1 ? '[]' : es.url.slice(at + marker.length);
	return JSON.parse(decodeURIComponent(raw)) as Array<{ channel: string; payload?: unknown }>;
}

describe('floor stream hub — the page ONE EventSource (2.1-T)', () => {
	beforeEach(() => {
		MockEventSource.instances = [];
		vi.stubGlobal('EventSource', MockEventSource);
		resetFloorStreamHubForTests();
	});
	afterEach(() => {
		resetFloorStreamHubForTests();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('three channels give exactly ONE connection', async () => {
		const offA = subscribeFloorChannel('glass-born', undefined, () => {});
		const offB = subscribeFloorChannel('jobs-roster', undefined, () => {});
		const offC = subscribeFloorChannel('cold-reply', undefined, () => {});
		await tick(); // the burst settles into ONE deferred re-open
		expect(openCount()).toBe(1);
		expect(openedSubs(lastEs()).map((s) => s.channel).sort()).toEqual([
			'cold-reply',
			'glass-born',
			'jobs-roster'
		]);
		offA();
		offB();
		offC();
	});

	it('partial unsubscribe keeps ONE connection; the last closes it', async () => {
		const offA = subscribeFloorChannel('glass-born', undefined, () => {});
		const offB = subscribeFloorChannel('jobs-roster', undefined, () => {});
		await tick();
		offA();
		await tick();
		expect(openCount()).toBe(1); // re-opened, not duplicated
		expect(openedSubs(lastEs()).map((s) => s.channel)).toEqual(['jobs-roster']);
		// closing the last drops THE socket
		offB();
		expect(lastEs().closed).toBe(true);
	});

	it('routing isolation: a frame on one channel never reaches another', () => {
		const born: unknown[] = [];
		const roster: unknown[] = [];
		subscribeFloorChannel('glass-born', undefined, (d) => born.push(d));
		subscribeFloorChannel('jobs-roster', undefined, (d) => roster.push(d));
		lastEs().frame('glass-born', { id: 'g1' });
		lastEs().frame('jobs-roster', { sessionId: 's1', jobs: [] });
		expect(born).toEqual([{ id: 'g1' }]);
		expect(roster).toEqual([{ sessionId: 's1', jobs: [] }]);
	});

	it('a throwing handler is tolerated — neighbours still receive frames', () => {
		const got: unknown[] = [];
		subscribeFloorChannel('glass-born', undefined, () => {
			throw new Error('listener bomb');
		});
		subscribeFloorChannel('glass-born', undefined, (d) => got.push(d));
		lastEs().frame('glass-born', { id: 'g2' });
		expect(got).toEqual([{ id: 'g2' }]);
	});

	it('malformed and unknown-channel frames are dropped silently', () => {
		const got: unknown[] = [];
		subscribeFloorChannel('glass-born', undefined, (d) => got.push(d));
		lastEs().onmessage?.({ data: 'not json' } as MessageEvent<string>);
		lastEs().frame('wtf-channel', { nope: true });
		lastEs().frame('__floor__', { error: 'unknown-channel' });
		expect(got).toEqual([]);
	});

	it('reconnect preserves subscriptions — the ladder re-opens with every live channel', () => {
		vi.useFakeTimers();
		const got: unknown[] = [];
		subscribeFloorChannel('glass-born', undefined, (d) => got.push(d));
		subscribeFloorChannel('jobs-roster', undefined, () => {});
		const first = lastEs();
		first.onerror?.({});
		vi.advanceTimersByTime(1000); // the ladder's first retry
		expect(MockEventSource.instances).toHaveLength(2); // ONE re-open, not per channel
		expect(openedSubs(lastEs()).map((s) => s.channel).sort()).toEqual(['glass-born', 'jobs-roster']);
		lastEs().frame('glass-born', { id: 'post-reconnect' });
		expect(got).toEqual([{ id: 'post-reconnect' }]);
		expect(first.closed).toBe(true);
	});

	it('equal payload shares one attach; foreign jobId frames never reach a follow attach', async () => {
		const mine: unknown[] = [];
		subscribeFloorChannel('jobs-follow', { jobId: 'j1', owner: 's1' }, (d) => mine.push(d));
		subscribeFloorChannel('jobs-follow', { jobId: 'j2', owner: 's1' }, () => {});
		await tick();
		expect(openedSubs(lastEs())).toHaveLength(2);
		lastEs().frame('jobs-follow', { type: 'output', jobId: 'j2' });
		expect(mine).toEqual([]); // a foreign job's frame
		lastEs().frame('jobs-follow', { type: 'output', jobId: 'j1' });
		expect(mine).toEqual([{ type: 'output', jobId: 'j1' }]);
	});
});

// ── ADR-0152 D1 (task 1.1-T): the pulses share the ONE wire ─────────

describe('floor stream hub — git-pulse over the ONE wire (ADR-0152 D1, 1.1-T)', () => {
	const PAYLOAD = { sessionId: 's1', root: '/ws', repos: ['/ws'] };

	beforeEach(() => {
		MockEventSource.instances = [];
		vi.stubGlobal('EventSource', MockEventSource);
		resetFloorStreamHubForTests();
	});
	afterEach(() => {
		resetFloorStreamHubForTests();
		vi.unstubAllGlobals();
	});

	it('two subscribers on one (git-pulse, payload) key share ONE attach; unsubscribe one, the other still receives', async () => {
		const a = vi.fn();
		const b = vi.fn();
		const offA = subscribeFloorChannel('git-pulse', PAYLOAD, a);
		const offB = subscribeFloorChannel('git-pulse', PAYLOAD, b);
		await tick();
		expect(openCount()).toBe(1); // ONE wire for both
		const subs = openedSubs(lastEs());
		expect(subs.filter((s) => s.channel === 'git-pulse')).toEqual([{ channel: 'git-pulse', payload: PAYLOAD }]);
		lastEs().frame('git-pulse', { generation: 1, root: '/ws' });
		expect(a).toHaveBeenCalledTimes(1);
		expect(b).toHaveBeenCalledTimes(1);
		offA();
		await tick();
		expect(openCount()).toBe(1); // still one wire, no re-open — the attach is shared
		expect(MockEventSource.instances).toHaveLength(1);
		lastEs().frame('git-pulse', { generation: 2, root: '/ws' });
		expect(a).toHaveBeenCalledTimes(1); // the gone subscriber hears nothing
		expect(b).toHaveBeenCalledTimes(2);
		offB();
		expect(lastEs().closed).toBe(true); // the last one closes THE socket
	});

	it('a pulse frame reaches only the attach whose payload root agrees (two roots, one wire)', async () => {
		const ws = vi.fn();
		const other = vi.fn();
		const offWs = subscribeFloorChannel('git-pulse', PAYLOAD, ws);
		const offOther = subscribeFloorChannel('git-pulse', { sessionId: 's1', root: '/other', repos: ['/other'] }, other);
		await tick();
		expect(openCount()).toBe(1);
		lastEs().frame('git-pulse', { generation: 7, root: '/other' });
		expect(other).toHaveBeenCalledTimes(1);
		expect(ws).not.toHaveBeenCalled(); // never /ws's attach
		lastEs().frame('git-pulse', { generation: 7, root: '/ws' });
		expect(ws).toHaveBeenCalledTimes(1);
		expect(other).toHaveBeenCalledTimes(1);
		offWs();
		offOther();
	});
});
