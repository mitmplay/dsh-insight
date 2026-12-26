/**
 * tab-beacon — the open-DSI-tab count (ADR-0152 D3, task 2.3-T).
 * Pins: one tab → 1; a peer's hello → 2; silence past 15 s → back to 1;
 * no BroadcastChannel → 1 (and nothing thrown); stop() closes the channel
 * and the hellos end. Two fake channels stand in for two tabs: a fake
 * `BroadcastChannel` global whose postMessage reaches every OTHER channel
 * of the same name (the platform's own rule).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTabBeacon } from '$lib/services/floor/tab-beacon.svelte';

interface FakeChannel {
	name: string;
	onmessage: ((ev: MessageEvent) => void) | null;
	closed: boolean;
	postMessage(data: unknown): void;
	close(): void;
}

const buses = new Map<string, Set<FakeChannel>>();
let clock = 0;

class FakeBroadcastChannel implements FakeChannel {
	name: string;
	onmessage: ((ev: MessageEvent) => void) | null = null;
	closed = false;
	constructor(name: string) {
		this.name = name;
		(buses.get(name) ?? buses.set(name, new Set()).get(name)!).add(this);
	}
	postMessage(data: unknown): void {
		for (const other of buses.get(this.name) ?? []) {
			if (other !== this && !other.closed) other.onmessage?.({ data } as MessageEvent);
		}
	}
	close(): void {
		this.closed = true;
		buses.get(this.name)?.delete(this);
	}
}

/** A beacon with a hand-driven clock and timer: `elapse(ms)` runs every
 *  tick that would have fired in that span. */
function tab(id: string, helloMs = 5000) {
	const timers: Array<{ fn: () => void; ms: number }> = [];
	const beacon = createTabBeacon({
		id,
		channel: () => new FakeBroadcastChannel('dsi-floor') as unknown as BroadcastChannel,
		now: () => clock,
		helloMs,
		setTimer: (fn, ms) => {
			timers.push({ fn, ms });
			return timers.length;
		},
		clearTimer: () => undefined
	});
	return {
		beacon,
		elapse(ms: number): void {
			clock += ms;
			// fire the due tick(s): each hello re-arms one timer
			const due = timers.filter((t) => ms >= t.ms);
			for (const t of due) {
				timers.splice(timers.indexOf(t), 1);
				t.fn();
			}
		},
		pending: () => timers.length
	};
}

beforeEach(() => {
	buses.clear();
	clock = 0;
	vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

describe('tab-beacon (ADR-0152 D3, 2.3-T)', () => {
	it('one tab → 1; a peer hello → 2; silence past 15 s → back to 1', () => {
		const a = tab('a');
		expect(a.beacon.count).toBe(1);
		const b = tab('b');
		expect(a.beacon.count).toBe(2); // a heard b's hello-on-load
		expect(b.beacon.count).toBe(1); // a's own hello went out before b existed — b hears a next tick
		a.elapse(5000); // a's next hello → b hears a
		expect(b.beacon.count).toBe(2);
		// b crashes: no more hellos. After 15 s of silence a forgets it.
		b.beacon.stop();
		a.elapse(15_001);
		expect(a.beacon.count).toBe(1);
		a.beacon.stop();
	});

	it('no BroadcastChannel → 1, nothing thrown, no timers', () => {
		vi.stubGlobal('BroadcastChannel', undefined);
		const timers: unknown[] = [];
		const beacon = createTabBeacon({ id: 'alone', setTimer: (fn) => { timers.push(fn); return timers.length; } }); // the DEFAULT channel path
		expect(beacon.count).toBe(1);
		expect(timers).toHaveLength(0);
		beacon.stop();
	});

	it('stop() closes the channel and the hellos end', () => {
		const a = tab('a');
		const b = tab('b');
		a.elapse(5000);
		expect(b.beacon.count).toBe(2);
		b.beacon.stop();
		expect((buses.get('dsi-floor') ?? new Set()).size).toBe(1); // only a's channel left
		a.beacon.stop();
		expect((buses.get('dsi-floor') ?? new Set()).size).toBe(0);
		const hellos = vi.fn();
		buses.set('dsi-floor', new Set([Object.assign(new FakeBroadcastChannel('dsi-floor'), { onmessage: hellos })]));
		a.elapse(5000); // a stopped: its tick must not fire any more
		expect(hellos).not.toHaveBeenCalled();
		a.beacon.stop(); // idempotent
	});

	it('a foreign message on the channel is ignored', () => {
		const a = tab('a');
		const ch = new FakeBroadcastChannel('dsi-floor');
		ch.postMessage({ dsi: 'something-else', id: 'x' });
		ch.postMessage({ dsi: 'floor-beacon', id: '' });
		ch.postMessage('not an object');
		expect(a.beacon.count).toBe(1);
		ch.postMessage({ dsi: 'floor-beacon', id: 'peer' });
		expect(a.beacon.count).toBe(2);
		a.beacon.stop();
		ch.close();
	});
});
