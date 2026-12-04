/**
 * Hub-level pins for ADR-0053 D4 on the floor wire (ADR-0088 D1): the ONE
 * reconnect ladder lives in the floor hub, and every re-open must carry the
 * rows' PAINTED offsets in the resume map — not the mount-time snapshot the
 * attach was first opened with (the regression behind the two heal tests:
 * the floor attach captured a payload object nobody updated).
 *
 * Harness idiom: a fake EventSource (unnamed data lines, frames addressed
 * as { channel: 'terminal', data: { event, sessionId, ... } }), fake timers
 * for the >=1000ms ladder step, both hubs reset between tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetStreamHubForTests, subscribeTerminalStream } from '../../src/lib/services/terminal/stream-hub.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	closed = false;
	onmessage: ((ev: { data: string }) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	close(): void {
		this.closed = true;
	}
	/** Fire ONE terminal-channel frame down the floor wire. */
	frame(data: Record<string, unknown>): void {
		// a real EventSource delivers nothing once close() released it
		if (this.closed) return;
		this.onmessage?.({ data: JSON.stringify({ channel: 'terminal', data }) });
	}
	fail(): void {
		this.onerror?.(new Event('error'));
	}
	/** The terminal attach's payload as this connection's subs body carries it. */
	payload(): { ids?: string[]; resume?: Record<string, number> } {
		const marker = 'subs=';
		const at = this.url.indexOf(marker);
		const subs = JSON.parse(decodeURIComponent(this.url.slice(at + marker.length))) as Array<{ channel: string; payload?: unknown }>;
		return (subs.find((s) => s.channel === 'terminal')?.payload ?? {}) as { ids?: string[]; resume?: Record<string, number> };
	}
}

const output = (sessionId: string, text: string, nextOffset: number) => ({ event: 'output', sessionId, text, nextOffset });

function latest(): FakeEventSource {
	return FakeEventSource.instances[FakeEventSource.instances.length - 1];
}

describe('terminal hub — the ladder re-opens from the rows painted offsets (ADR-0053 D4 via the floor wire)', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		FakeEventSource.instances = [];
		vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);
		resetStreamHubForTests();
		resetFloorStreamHubForTests();
	});

	afterEach(() => {
		resetStreamHubForTests();
		resetFloorStreamHubForTests();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('a. one row: after an output frame the re-open URL resumes that row from its painted offset', async () => {
		const seen: number[] = [];
		const off = subscribeTerminalStream('s1', 0, { onFrame: (_k, d) => seen.push(Number(d.nextOffset)) });
		const first = latest();
		expect(first.payload()).toMatchObject({ ids: ['s1'], resume: { s1: 0 } });
		first.frame(output('s1', 'hi', 4096));
		expect(seen).toEqual([4096]); // the frame reached the row

		first.fail();
		await vi.advanceTimersByTimeAsync(1001);

		expect(FakeEventSource.instances).toHaveLength(2);
		expect(latest()).not.toBe(first);
		expect(first.closed).toBe(true);
		// on the floor wire the resume map rides INSIDE the encoded subs body
		// (no bare `resume=` query key) — decode and pin the exact map
		expect(decodeURIComponent(latest().url)).toContain('"resume":{"s1":4096}');
		expect(latest().payload()?.resume).toEqual({ s1: 4096 });
		off();
	});

	it('b. two rows: each painted offset rides the reconnect resume map', async () => {
		subscribeTerminalStream('s1', 0, { onFrame: () => undefined });
		subscribeTerminalStream('s2', 0, { onFrame: () => undefined });
		await vi.advanceTimersByTimeAsync(301); // the debounced set swap settles
		const first = latest();
		first.frame(output('s1', 'a', 4096));
		first.frame(output('s2', 'b', 8192));

		first.fail();
		await vi.advanceTimersByTimeAsync(1001);

		expect(latest()).not.toBe(first);
		expect(latest().payload()?.resume).toEqual({ s1: 4096, s2: 8192 });
		resetStreamHubForTests();
		resetFloorStreamHubForTests();
	});

	it('c. row-side dedupe holds across the re-open: a frame at/below the painted offset is not dispatched', async () => {
		const seen: string[] = [];
		const off = subscribeTerminalStream('s1', 0, { onFrame: (_k, d) => seen.push(String(d.text)) });
		latest().frame(output('s1', 'hi', 4096));
		latest().fail();
		await vi.advanceTimersByTimeAsync(1001);

		latest().frame(output('s1', 'stale', 4096)); // the server tail replays from 4096
		latest().frame(output('s1', 'older', 100));
		expect(seen).toEqual(['hi']);
		latest().frame(output('s1', 'fresh', 5000));
		expect(seen).toEqual(['hi', 'fresh']);
		off();
	});

	it('d. a late frame from the released attach (old generation) never reaches the row', async () => {
		const seen: string[] = [];
		const off = subscribeTerminalStream('s1', 0, { onFrame: (_k, d) => seen.push(String(d.text)) });
		const old = latest();
		old.fail();
		await vi.advanceTimersByTimeAsync(1001);
		expect(latest()).not.toBe(old);
		expect(old.closed).toBe(true); // the ladder RELEASED the old attach

		old.frame(output('s1', 'late-from-old', 9999)); // the old socket fires after the ladder replaced it
		expect(seen).toEqual([]);
		latest().frame(output('s1', 'live', 1));
		expect(seen).toEqual(['live']);
		off();
	});

	it('e. a closed row (unsubscribed) is absent from the reconnect resume map', async () => {
		const off1 = subscribeTerminalStream('s1', 0, { onFrame: () => undefined });
		const off2 = subscribeTerminalStream('s2', 0, { onFrame: () => undefined });
		await vi.advanceTimersByTimeAsync(301);
		latest().frame(output('s1', 'a', 4096));
		latest().frame(output('s2', 'b', 8192));
		off2();
		await vi.advanceTimersByTimeAsync(301); // the set shrink settles on a fresh attach

		const beforeError = latest();
		beforeError.fail();
		await vi.advanceTimersByTimeAsync(1001);

		expect(latest()).not.toBe(beforeError);
		const payload = latest().payload();
		expect(payload.ids).toEqual(['s1']);
		expect(payload.resume).toEqual({ s1: 4096 });
		off1();
	});
});
