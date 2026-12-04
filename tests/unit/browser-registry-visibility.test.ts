// ADR-0095 1.7-T/1.8-T: the receipt path lives in birth-chassis.ts and calls the
// page-verbs pageInfo() and the ledger's resolveOwnerConversation() ACROSS module
// boundaries - spies on the singleton no longer steer it, and a vi.spyOn on a
// module namespace is not seen cross-module under vitest. Each seam below is a
// pass-through module mock of that one export; its default is the real function.
const seams = vi.hoisted(() => ({
	pageInfo: vi.fn(),
	resolveOwnerConversation: vi.fn(),
	real: {
		pageInfo: null as unknown as (...a: unknown[]) => unknown,
		resolveOwnerConversation: null as unknown as (...a: unknown[]) => unknown
	}
}));
vi.mock('$lib/server/browser/page-verbs.js', async (orig) => {
	const mod = await orig<typeof import('$lib/server/browser/page-verbs.js')>();
	seams.real.pageInfo = mod.pageInfo as unknown as (...a: unknown[]) => unknown;
	seams.pageInfo.mockImplementation((...a: unknown[]) => seams.real.pageInfo(...a));
	return { ...mod, pageInfo: seams.pageInfo };
});
vi.mock('$lib/server/browser/entry-state.js', async (orig) => {
	const mod = await orig<typeof import('$lib/server/browser/entry-state.js')>();
	seams.real.resolveOwnerConversation = mod.resolveOwnerConversation as unknown as (...a: unknown[]) => unknown;
	seams.resolveOwnerConversation.mockImplementation((...a: unknown[]) => seams.real.resolveOwnerConversation(...a));
	return { ...mod, resolveOwnerConversation: seams.resolveOwnerConversation };
});
/** Back to the real functions - the mocks are file-wide, so every test starts clean. */
function realSeams(): void {
	seams.pageInfo.mockImplementation((...a: unknown[]) => seams.real.pageInfo(...a));
	seams.resolveOwnerConversation.mockImplementation((...a: unknown[]) => seams.real.resolveOwnerConversation(...a));
}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
/**
 * ADR-0088 D4 — Wave 3 task 3.2-T: visibility is claimed from mirror
 * frames, not from navigation. Pins (pure matrix + one live glass):
 *   - start-page-only glass → mirroring:start-page;
 *   - a target navigation with flowing mirror frames → live;
 *   - no mirror frame → unattached;
 *   - unresolved owner → unverified (ADR-0087 default);
 *   - panelAttached keeps its ADR-0087 semantics unchanged.
 */

import { browserRegistry, __seedRegistryEntryForTests, __unseedRegistryEntryForTests } from '$lib/server/browser/registry.js';
import { glassVisibilityReceipt } from '$lib/server/browser/conversation-resolver.js';

const witness = (over: Record<string, unknown> = {}) => ({
	conversationId: 'session-conv-1',
	hasFrame: true,
	targetUrl: 'https://example.com/page',
	isStartPage: false,
	framesAdvancing: true,
	...over
});

describe('glassVisibilityReceipt — the pure D4 matrix (3.2-T)', () => {
	it('an unresolved owner keeps ADR-0087: panelAttached false, unverified', () => {
		expect(glassVisibilityReceipt(witness({ conversationId: null }))).toEqual({
			panelAttached: false,
			visibility: 'unverified'
		});
	});

	it('no mirror frame → unattached (panelAttached stays true)', () => {
		expect(glassVisibilityReceipt(witness({ hasFrame: false }))).toEqual({
			panelAttached: true,
			visibility: 'unattached'
		});
	});

	it('the start page reports mirroring:start-page — even with frames', () => {
		expect(glassVisibilityReceipt(witness({ isStartPage: true }))).toEqual({
			panelAttached: true,
			visibility: 'mirroring:start-page'
		});
	});

	it('stale frames of the target page are NOT live — honest doubt', () => {
		expect(glassVisibilityReceipt(witness({ framesAdvancing: false }))).toEqual({
			panelAttached: true,
			visibility: 'unverified'
		});
	});

	it('flowing frames of the target page ARE live', () => {
		expect(glassVisibilityReceipt(witness({}))).toEqual({
			panelAttached: true,
			visibility: 'live'
		});
	});
});

describe('registry glass receipt — computed per call from the mirror (3.2-T)', () => {
	// Seam-driven integration: the registry's private state compiles to a
	// plain property (the jobs-roster test idiom), so a seeded entry with a
	// stub relay exercises the REAL receipt path (peek → mirrorWitness →
	// glassVisibilityReceipt) without launching a glass. The real-launch
	// integration lives in browser-registry-visibility-receipt.test.ts.
	const OWNER = 'session-visibility-owner';
	type Entry = {
		id: string; port: number; pid: number | null; profileDir: string; createdAt: string;
		tabs: Map<string, { relay: { latestFrame(): { seq: number } | null } }>;
		activeTargetId: string | null;
		ownerSessionId: string | null;
		closed: boolean;
		headedOpen?: boolean;
		mcpChild?: null; mcpInProcess?: null; mcpHealth: 'up' | 'down'; mcpError: string | null;
		visibilityProbe?: { seq: number; at: number };
	};

	function seedEntry(): { entry: Entry; relay: { latestFrame(): { seq: number } | null; emit(seq: number): void } } {
		let seq = 5;
		const relay = {
			latestFrame: () => (seq > 0 ? { seq } : null),
			emit: (s: number) => {
				seq = s;
			}
		};
		const entry = {
			id: 'seeded-glass',
			port: 19555,
			pid: 4242,
			profileDir: '/tmp/seeded-profile',
			createdAt: new Date().toISOString(),
			tabs: new Map([['target-1', { relay }]]),
			activeTargetId: 'target-1',
			ownerSessionId: OWNER,
			closed: false,
			mcpChild: null,
			mcpInProcess: null,
			mcpHealth: 'down' as const,
			mcpError: null
		};
		__seedRegistryEntryForTests(entry as never);
		return { entry: entry as Entry, relay };
	}

	function unseed(id: string): void {
		__unseedRegistryEntryForTests(id);
	}

	beforeEach(() => {
		realSeams();
		seams.pageInfo.mockResolvedValue({ url: 'https://example.com/page', title: 'Example' });
	});

	it('a glass on its start page reports mirroring:start-page', async () => {
		seams.resolveOwnerConversation.mockResolvedValue('session-conv-1');
		const { entry, relay } = seedEntry();
		seams.pageInfo.mockResolvedValue({
			url: 'data:text/html,<title>Glass Browser</title><body>waiting</body>',
			title: 'Glass Browser'
		});
		const receipt = await browserRegistry.glassReceipt(entry.id);
		expect(receipt.panelAttached).toBe(true);
		expect(receipt.visibility).toBe('mirroring:start-page');
		unseed(entry.id);
		void relay;
	});

	it('flowing frames of the target page report live — and a frozen screencast does NOT', async () => {
		seams.resolveOwnerConversation.mockResolvedValue('session-conv-1');
		const { entry, relay } = seedEntry();
		// the FIRST receipt establishes the probe (frame seq 5) — honest doubt
		// until frames are observed MOVING (a still frame proves nothing)
		const first = await browserRegistry.glassReceipt(entry.id);
		expect(first.visibility).toBe('unverified');
		relay.emit(6); // frames ADVANCED since the probe
		const live = await browserRegistry.glassReceipt(entry.id);
		expect(live.visibility).toBe('live');
		// the screencast freezes: the seq never moves again
		relay.emit(6);
		const frozen = await browserRegistry.glassReceipt(entry.id);
		expect(frozen.visibility).toBe('unverified'); // a frozen mirror is not live
		unseed(entry.id);
	});

	it('no mirror frame reports unattached; an unresolved owner reports unverified', async () => {
		// resolve the owner FIRST — the unattached arm needs a resolved conversation
		seams.resolveOwnerConversation.mockResolvedValue('session-conv-1');
		const { entry } = seedEntry();
		entry.tabs.get('target-1')!.relay = { latestFrame: () => null };
		const unattached = await browserRegistry.glassReceipt(entry.id);
		expect(unattached).toEqual({ panelAttached: true, visibility: 'unattached' });
		entry.ownerSessionId = 'session-never-resolves';
		seams.resolveOwnerConversation.mockResolvedValue(null);
		const unknown = await browserRegistry.glassReceipt(entry.id);
		expect(unknown).toEqual({ panelAttached: false, visibility: 'unverified' });
		unseed(entry.id);
	});
});