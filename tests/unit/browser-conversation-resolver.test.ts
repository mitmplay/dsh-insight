import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
	resolveConversationId,
	visibilityReceipt,
	resetConversationResolverForTests,
	type SessionRowLike,
	type SessionListing
} from '../../src/lib/server/browser/conversation-resolver.js';

function listing(rows: SessionRowLike[]): SessionListing {
	return async () => rows;
}

const CONV = 'session-conv-1';
const CHILD = 'session-agent-1';

describe('resolveConversationId (ADR-0087 D1)', () => {
	beforeEach(() => resetConversationResolverForTests());

	it('chain hit: a child harness id walks to its live conversation parent', async () => {
		const rows: SessionRowLike[] = [
			{ sessionId: CONV },
			{ sessionId: CHILD, parentSessionId: CONV, origin: 'subagent' }
		];
		expect(await resolveConversationId(CHILD, listing(rows))).toBe(CONV);
	});

	it('chain miss: no listing row anywhere resolves null', async () => {
		expect(await resolveConversationId('session-ghost', listing([]))).toBeNull();
	});

	it('ADR-0088 DoD: a negative is cached briefly, never forever — after the TTL a learned session resolves', async () => {
		vi.useFakeTimers();
		let rows: SessionRowLike[] = [];
		expect(await resolveConversationId('session-brand-new', listing(rows))).toBeNull(); // first ask: too early, cached negative
		rows = [{ sessionId: 'session-brand-new' }]; // the host learns the session
		expect(await resolveConversationId('session-brand-new', listing(rows))).toBeNull(); // still inside the TTL
		await vi.advanceTimersByTimeAsync(10_500); // past NEGATIVE_TTL_MS
		expect(await resolveConversationId('session-brand-new', listing(rows))).toBe('session-brand-new'); // NOT ownerless forever
		vi.useRealTimers();
	});

	it('cycle-safe walk: a cyclic lineage terminates null, never spins', async () => {
		const rows: SessionRowLike[] = [
			{ sessionId: 'session-a', parentSessionId: 'session-b', origin: 'subagent' },
			{ sessionId: 'session-b', parentSessionId: 'session-a', origin: 'subagent' }
		];
		expect(await resolveConversationId('session-a', listing(rows))).toBeNull();
	});

	it('bounded walk: a deeper-than-cap lineage stops at depth 10', async () => {
		const rows: SessionRowLike[] = [];
		for (let i = 0; i < 30; i += 1) {
			rows.push({ sessionId: 'session-' + i, parentSessionId: 'session-' + (i + 1), origin: 'subagent' });
		}
		expect(await resolveConversationId('session-0', listing(rows))).toBeNull();
	});

	it('listing failure resolves null and never throws', async () => {
		const boom: SessionListing = async () => {
			throw new Error('connection down');
		};
		await expect(resolveConversationId(CHILD, boom)).resolves.toBeNull();
	});

	it('a conversation id given directly resolves to itself with no walk', async () => {
		const rows: SessionRowLike[] = [{ sessionId: CONV }];
		expect(await resolveConversationId(CONV, listing(rows))).toBe(CONV);
	});

	it('subagent rows are never conversation answers', async () => {
		const rows: SessionRowLike[] = [{ sessionId: CHILD, origin: 'subagent' }];
		expect(await resolveConversationId(CHILD, listing(rows))).toBeNull();
	});

	it('memo: the second call for the same id does not re-list', async () => {
		let calls = 0;
		const once: SessionListing = async () => {
			calls += 1;
			return [{ sessionId: CONV }];
		};
		await resolveConversationId(CONV, once);
		await resolveConversationId(CONV, once);
		expect(calls).toBe(1);
	});
});

describe('visibilityReceipt (ADR-0087 D2)', () => {
	it('resolved → panelAttached:true / visibility:live', () => {
		expect(visibilityReceipt(CONV)).toEqual({ panelAttached: true, visibility: 'live' });
	});

	it('null → panelAttached:false / visibility:unverified', () => {
		expect(visibilityReceipt(null)).toEqual({ panelAttached: false, visibility: 'unverified' });
	});
});