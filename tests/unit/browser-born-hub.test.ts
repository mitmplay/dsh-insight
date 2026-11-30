/**
 * born-hub unit pins (The Glass That Announces Itself, Wave 2.1-T).
 * The EventSource is stubbed globally — the hub opens ONE connection for the
 * FIRST subscriber and closes it on the LAST unsubscribe (refcount contract).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
	subscribeGlassBorn,
	resetGlassBornHubForTests,
	type GlassBornFrame
} from '$lib/services/browser/born-hub.svelte';

class MockEventSource {
	static instances: MockEventSource[] = [];
	url: string;
	closed = false;
	listeners = new Map<string, ((ev: MessageEvent) => void)[]>();
	constructor(url: string) {
		this.url = url;
		MockEventSource.instances.push(this);
	}
	addEventListener(type: string, cb: (ev: MessageEvent) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(cb);
		this.listeners.set(type, list);
	}
	close(): void {
		this.closed = true;
	}
	/** Test helper: fire one SSE frame of the given event type. */
	emit(type: string, data: string): void {
		for (const cb of this.listeners.get(type) ?? []) cb({ data } as MessageEvent);
	}
}

describe('born hub (subscribeGlassBorn)', () => {
	let offs: (() => void)[];
	beforeEach(() => {
		offs = [];
		MockEventSource.instances = [];
		vi.stubGlobal('EventSource', MockEventSource);
		resetGlassBornHubForTests();
	});
	afterEach(() => {
		for (const off of offs.splice(0).reverse()) off();
		resetGlassBornHubForTests();
		vi.unstubAllGlobals();
	});

	it('first subscriber opens exactly one births-only EventSource; second shares it', () => {
		offs.push(subscribeGlassBorn(() => {}));
		expect(MockEventSource.instances).toHaveLength(1);
		expect(MockEventSource.instances[0].url).toBe('/api/browser/events?born=1');
		offs.push(subscribeGlassBorn(() => {}));
		expect(MockEventSource.instances).toHaveLength(1);
	});

	it('a glass-born frame is parsed and delivered to every subscriber', () => {
		const got: GlassBornFrame[] = [];
		offs.push(subscribeGlassBorn((f) => got.push(f)));
		offs.push(subscribeGlassBorn((f) => got.push(f)));
		MockEventSource.instances[0].emit(
			'glass-born',
			JSON.stringify({ id: 'g1', ownerSessionId: 's1', headless: false })
		);
		expect(got).toEqual([
			{ id: 'g1', ownerSessionId: 's1', headless: false },
			{ id: 'g1', ownerSessionId: 's1', headless: false }
		]);
	});

	it('a malformed frame is dropped silently', () => {
		const got: GlassBornFrame[] = [];
		offs.push(subscribeGlassBorn((f) => got.push(f)));
		MockEventSource.instances[0].emit('glass-born', 'not json');
		expect(got).toEqual([]);
	});

	it('unsubscribing ONE of TWO keeps the source open; the LAST unsubscribe closes it', () => {
		const offA = subscribeGlassBorn(() => {});
		const offB = subscribeGlassBorn(() => {});
		offA();
		expect(MockEventSource.instances[0].closed).toBe(false);
		offB();
		expect(MockEventSource.instances[0].closed).toBe(true);
		// a fresh subscriber re-opens a fresh connection
		offs.push(subscribeGlassBorn(() => {}));
		expect(MockEventSource.instances).toHaveLength(2);
	});

	it('source pin: the module never references terminal services (module isolation)', () => {
		const src = readFileSync('src/lib/services/browser/born-hub.svelte.ts', 'utf8');
		expect(src).not.toContain('terminal');
	});
});
