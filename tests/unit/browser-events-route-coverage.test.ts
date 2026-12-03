/**
 * Coverage seams for the births-only SSE route that the real-registry suite
 * (browser-events-route.test.ts) does not pin deterministically: the
 * ReadableStream cancel arm, the push() catch arm (controller dead while the
 * listener still fires) and the ?born=1 query pass-through. The registry is
 * mocked, so no browser is spawned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (birth: unknown) => void;
const listeners = new Set<Listener>();
let offSpy: ReturnType<typeof vi.fn>;

vi.mock('$lib/server/browser/registry.js', () => ({
	browserRegistry: {
		onBirth: (fn: Listener) => {
			listeners.add(fn);
			return offSpy;
		}
	}
}));

import { GET } from '../../src/routes/api/browser/events/+server';

const RealStream = globalThis.ReadableStream;
const BIRTH = { id: 'glass-1', ownerSessionId: 's-9', headless: true };
const FRAME = 'event: glass-born\ndata: ' + JSON.stringify(BIRTH) + '\n\n';

function open(url = 'http://localhost/api/browser/events?born=1') {
	const res = GET({ url: new URL(url) });
	return { res, reader: (res.body as ReadableStream<Uint8Array>).getReader() };
}

const decode = async (p: Promise<ReadableStreamReadResult<Uint8Array>>): Promise<string> =>
	new TextDecoder().decode((await p).value ?? new Uint8Array());

const fire = (birth: unknown = BIRTH): void => {
	for (const l of listeners) l(birth);
};

beforeEach(() => {
	listeners.clear();
	offSpy = vi.fn();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('events route — stream seams', () => {
	it('?born=1 is accepted and the birth frame is enqueued as event: glass-born', async () => {
		const { res, reader } = open();
		expect(res.status).toBe(200);
		expect(listeners.size).toBe(1);
		fire();
		expect(await decode(reader.read())).toBe(FRAME);
		expect(offSpy).not.toHaveBeenCalled();
	});

	it('reader.cancel() runs the cancel arm: off is called and a later birth pushes nothing', async () => {
		const { reader } = open();
		await reader.cancel();
		expect(offSpy).toHaveBeenCalledTimes(1);
		// the listener is still in the Set — the closed guard drops the frame
		expect(() => fire()).not.toThrow();
		expect(offSpy).toHaveBeenCalledTimes(1);
		const { reader: r2 } = open('http://localhost/api/browser/events');
		await r2.cancel();
		expect((await r2.read()).done).toBe(true);
	});

	it('a dead controller (stream closed without the cancel arm) hits the push catch arm: off called, nothing thrown', async () => {
		// Capture the controller through a wrapping ReadableStream so the
		// stream can be closed WITHOUT running the source's cancel() —
		// state.closed stays false and the next enqueue throws.
		let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
		class CapturingStream<T> extends RealStream<T> {
			constructor(src: UnderlyingDefaultSource<T>, init?: QueuingStrategy<T>) {
				super(
					{
						...src,
						start(c) {
							controller = c as unknown as ReadableStreamDefaultController<Uint8Array>;
							src.start?.(c);
						}
					},
					init
				);
			}
		}
		vi.stubGlobal('ReadableStream', CapturingStream);

		const { reader } = open();
		expect(controller).toBeDefined();
		// close() from the producer side — the source cancel arm never runs
		controller!.close();
		expect((await reader.read()).done).toBe(true);
		expect(offSpy).not.toHaveBeenCalled();

		// listener still registered and state.closed is false -> enqueue throws
		expect(() => fire()).not.toThrow();
		expect(offSpy).toHaveBeenCalledTimes(1);
		// now closed: a second birth is dropped by the guard, off not re-run
		expect(() => fire()).not.toThrow();
		expect(offSpy).toHaveBeenCalledTimes(1);
	});
});
