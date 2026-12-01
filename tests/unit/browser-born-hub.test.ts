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
import { subscribeFloorChannel } from '$lib/services/floor/stream-hub.svelte';

class MockEventSource {
	static instances: MockEventSource[] = [];
	url: string;
	closed = false;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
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
	/** Test helper: fire ONE floor wire frame on the given channel (the
	 *  ADR-0088 D1 unnamed data line — the hub demuxes by the channel tag). */
	emit(type: string, data: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(data);
		} catch {
			parsed = data; // a torn payload rides as-is — the hub drops it
		}
		this.onmessage?.({ data: JSON.stringify({ channel: type, data: parsed }) } as unknown as MessageEvent<string>);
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
		// ADR-0088 D1: the births ride THE floor wire, not a private births URL
		expect(MockEventSource.instances[0].url).toContain('/api/floor/stream?subs=');
		expect(decodeURIComponent(MockEventSource.instances[0].url)).toContain('glass-born');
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

	it('a glass-born frame carrying conversationId passes it through (ADR-0087 2.1)', () => {
		const got: GlassBornFrame[] = [];
		offs.push(subscribeGlassBorn((f) => got.push(f)));
		MockEventSource.instances[0].emit(
			'glass-born',
			JSON.stringify({ id: 'g2', ownerSessionId: 'session-agent-1', conversationId: 'session-conv-1', headless: true })
		);
		expect(got).toEqual([
			{ id: 'g2', ownerSessionId: 'session-agent-1', conversationId: 'session-conv-1', headless: true }
		]);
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

	it('teardown closes no private socket it no longer owns — another channel keeps THE wire open', () => {
		// ADR-0088 D1: born-hub owns NO socket — releasing its attach must not
		// close the connection another floor consumer still holds.
		const offOther = subscribeFloorChannel('jobs-roster', undefined, () => {});
		const offA = subscribeGlassBorn(() => {});
		const offB = subscribeGlassBorn(() => {});
		offA();
		offB();
		expect(MockEventSource.instances[0].closed).toBe(false); // the wire lives
		offOther();
		expect(MockEventSource.instances[0].closed).toBe(true); // last consumer closes
	});
});