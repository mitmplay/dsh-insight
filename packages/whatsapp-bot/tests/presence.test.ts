import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startComposing } from '../src/presence.ts';

describe('presence — the composing loop (W2 2.4-T)', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('fires composing at t=0 and again at t=8 000 (default interval), to the jid', async () => {
		const send = vi.fn(async () => {});
		const h = startComposing(send as never, '1@s.whatsapp.net');
		await vi.advanceTimersByTimeAsync(0);
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith('composing', '1@s.whatsapp.net');
		await vi.advanceTimersByTimeAsync(7_999);
		expect(send).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(send).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(8_000);
		expect(send).toHaveBeenCalledTimes(3);
		h.stop();
	});

	it('a custom intervalMs is honoured', async () => {
		const send = vi.fn(async () => {});
		const h = startComposing(send as never, 'j', { intervalMs: 1_000 });
		await vi.advanceTimersByTimeAsync(3_000);
		expect(send).toHaveBeenCalledTimes(4); // t=0, 1000, 2000, 3000
		h.stop();
	});

	it('stop() clears the timer — nothing fires afterwards; stop is idempotent', async () => {
		const send = vi.fn(async () => {});
		const h = startComposing(send as never, 'j', { intervalMs: 1_000 });
		await vi.advanceTimersByTimeAsync(1_000);
		expect(send).toHaveBeenCalledTimes(2);
		h.stop();
		h.stop();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(send).toHaveBeenCalledTimes(2);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('a throwing sendPresenceUpdate does not reject and logs exactly once across failures', async () => {
		const log = vi.fn();
		const send = vi.fn(async () => {
			throw new Error('connection closed');
		});
		const h = startComposing(send as never, 'j', { intervalMs: 1_000, log });
		await vi.advanceTimersByTimeAsync(2_000);
		expect(send).toHaveBeenCalledTimes(3);
		expect(log).toHaveBeenCalledTimes(1);
		expect(log.mock.calls[0]?.[0]).toMatch(/^\[whatsapp-bot\] presence update failed.*connection closed/);
		h.stop();
	});

	it('uses the injected setInterval/clearInterval (the timers are a seam, never the real ones in tests)', () => {
		const setInterval = vi.fn(() => 42) as never;
		const clearInterval = vi.fn();
		const send = vi.fn(async () => {});
		const h = startComposing(send as never, 'j', { setInterval, clearInterval });
		expect(setInterval).toHaveBeenCalledTimes(1);
		h.stop();
		expect(clearInterval).toHaveBeenCalledWith(42);
	});
});
