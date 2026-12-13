// vitest: node project (serverOnlyTestFiles)
import { describe, expect, it } from 'vitest';

import { createPairRegistry, PAIR_GRACE_TTL_MS } from '$lib/server/whatsapp-pair-registry.js';

function squareGrid(n: number, bit = '1'): string[] {
	return Array.from({ length: n }, () => bit.repeat(n));
}

describe('whatsapp-pair-registry (ADR-0117 D1)', () => {
	it('stores valid qr snapshot, rotates v1 -> v2, and clones modules defensively', () => {
		let t = Date.parse('2026-12-13T08:00:00.000Z');
		const reg = createPairRegistry(() => t);
		const mods1 = squareGrid(21, '1');
		const r1 = reg.upsert({
			bot: 'whatsapp-1',
			slot: 1,
			state: 'qr',
			version: 1,
			qr: '2@v1',
			modules: mods1,
			expiresAt: '2026-12-13T08:03:00.000Z',
			allowCount: 0,
			privateMessage: 'mention',
			wakeupBot: '@'
		});
		expect(r1.ok).toBe(true);
		if (r1.ok) {
			expect(r1.record.version).toBe(1);
			expect(r1.record.qr).toBe('2@v1');
			expect(r1.record.modules).toHaveLength(21);
			r1.record.modules![0] = '0'.repeat(21);
		}
		expect(reg.get('whatsapp-1')?.modules?.[0]).toBe('1'.repeat(21));

		t += 20_000;
		const r2 = reg.upsert({
			bot: 'whatsapp-1',
			slot: 1,
			state: 'qr',
			version: 2,
			qr: '2@v2',
			modules: squareGrid(25, '0'),
			expiresAt: '2026-12-13T08:03:00.000Z'
		});
		expect(r2.ok).toBe(true);
		const got = reg.get('whatsapp-1');
		expect(got?.version).toBe(2);
		expect(got?.qr).toBe('2@v2');
		expect(got?.modules).toHaveLength(25);
		expect(got?.allowCount).toBe(0);
		expect(got?.privateMessage).toBe('mention');
	});

	it('wipes qr and modules immediately on paired, expired, and error states', () => {
		const reg = createPairRegistry(() => Date.parse('2026-12-13T08:00:00.000Z'));
		for (const state of ['paired', 'expired', 'error'] as const) {
			reg.upsert({
				bot: 'whatsapp-1',
				slot: 1,
				state: 'qr',
				version: 1,
				qr: 'secret-qr',
				modules: squareGrid(21)
			});
			const res = reg.upsert({
				bot: 'whatsapp-1',
				slot: 1,
				state,
				qr: 'should-be-stripped',
				modules: squareGrid(21),
				...(state === 'paired' ? { number: '628123456789', allowCount: 0, privateMessage: 'mention', wakeupBot: '@' } : { reason: 'done' })
			});
			expect(res.ok, state).toBe(true);
			const snap = reg.get('whatsapp-1');
			expect(snap?.state).toBe(state);
			expect(snap?.qr).toBeNull();
			expect(snap?.modules).toBeNull();
		}
	});

	it('auto-expires qr past expiresAt with wiped secret and evicts terminal records after 10 minutes', () => {
		let t = Date.parse('2026-12-13T08:00:00.000Z');
		const reg = createPairRegistry(() => t);
		reg.upsert({
			bot: 'whatsapp-1',
			slot: 1,
			state: 'qr',
			version: 1,
			qr: '2@live',
			modules: squareGrid(21),
			expiresAt: '2026-12-13T08:03:00.000Z'
		});
		// Before expiry: still active qr
		t = Date.parse('2026-12-13T08:02:59.000Z');
		expect(reg.get('whatsapp-1')?.state).toBe('qr');
		// At expiry: normalized to expired and secrets wiped
		t = Date.parse('2026-12-13T08:03:00.000Z');
		const expired = reg.get('whatsapp-1');
		expect(expired?.state).toBe('expired');
		expect(expired?.qr).toBeNull();
		expect(expired?.modules).toBeNull();
		// Within grace TTL: still readable
		t = Date.parse('2026-12-13T08:03:00.000Z') + PAIR_GRACE_TTL_MS - 1;
		expect(reg.get('whatsapp-1')?.state).toBe('expired');
		// Past 10-minute grace TTL: evicted
		t = Date.parse('2026-12-13T08:03:00.000Z') + PAIR_GRACE_TTL_MS;
		expect(reg.get('whatsapp-1')).toBeNull();
		expect(reg.list()).toEqual([]);
	});

	it('list() orders records newest-first', () => {
		let t = Date.parse('2026-12-13T08:00:00.000Z');
		const reg = createPairRegistry(() => t);
		reg.upsert({ bot: 'alpha', slot: 1, state: 'qr', version: 1, qr: 'a' });
		t += 5000;
		reg.upsert({ bot: 'beta', slot: 1, state: 'qr', version: 1, qr: 'b' });
		expect(reg.list().map((r) => r.bot)).toEqual(['beta', 'alpha']);
	});

	it('rejects malformed payloads (bad bot name, bad slot, bad state, missing qr/version, malformed modules)', () => {
		const reg = createPairRegistry();
		const badPayloads: unknown[] = [
			null,
			[],
			{ bot: 'BadName', slot: 1, state: 'qr', version: 1, qr: 'x' },
			{ bot: 'whatsapp-1', slot: 0, state: 'qr', version: 1, qr: 'x' },
			{ bot: 'whatsapp-1', slot: 10, state: 'qr', version: 1, qr: 'x' },
			{ bot: 'whatsapp-1', slot: 1.5, state: 'qr', version: 1, qr: 'x' },
			{ bot: 'whatsapp-1', slot: 1, state: 'unknown' },
			{ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1 },
			{ bot: 'whatsapp-1', slot: 1, state: 'qr', qr: 'x' },
			{ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 0, qr: 'x' },
			{ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: 'x', modules: squareGrid(20) },
			{ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: 'x', modules: squareGrid(178) },
			{ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: 'x', modules: ['1'.repeat(21), '1'.repeat(20), ...squareGrid(19).map(() => '1'.repeat(21))] },
			{ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: 'x', modules: Array.from({ length: 21 }, () => '2'.repeat(21)) }
		];
		for (const bad of badPayloads) {
			expect(reg.upsert(bad).ok, JSON.stringify(bad)).toBe(false);
		}
	});
});
