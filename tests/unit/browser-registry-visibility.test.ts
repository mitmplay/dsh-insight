/**
 * ADR-0088 D4 — Wave 3 task 3.2-T: visibility is claimed from mirror
 * frames, not from navigation. Pins (pure matrix + one live glass):
 *   - start-page-only glass → mirroring:start-page;
 *   - a target navigation with flowing mirror frames → live;
 *   - no mirror frame → unattached;
 *   - unresolved owner → unverified (ADR-0087 default);
 *   - panelAttached keeps its ADR-0087 semantics unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { browserRegistry, __seedRegistryEntryForTests, __unseedRegistryEntryForTests } from '$lib/server/browser/registry.js';
import { glassVisibilityReceipt } from '$lib/server/browser/conversation-resolver.js';
// The registry's private state compiles to plain properties (the jobs-roster
// test idiom), so the seam is spied through the REAL method signatures —
// vi.spyOn only accepts keys whose value is a function, so `unknown` is not one.
type RegistrySeam = {
	pageInfo: (id: string, targetId?: string) => Promise<{ url: string; title: string }>;
	resolveOwnerConversation: (ownerSessionId: string | null) => Promise<string | null>;
};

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
		vi.spyOn(browserRegistry as unknown as RegistrySeam, 'pageInfo').mockResolvedValue({ url: 'https://example.com/page', title: 'Example' });
	});

	it('a glass on its start page reports mirroring:start-page', async () => {
		vi.spyOn(browserRegistry as unknown as RegistrySeam, 'resolveOwnerConversation').mockResolvedValue('session-conv-1');
		const { entry, relay } = seedEntry();
		vi.spyOn(browserRegistry as unknown as RegistrySeam, 'pageInfo').mockResolvedValue({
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
		vi.spyOn(browserRegistry as unknown as RegistrySeam, 'resolveOwnerConversation').mockResolvedValue('session-conv-1');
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
		vi.spyOn(browserRegistry as unknown as RegistrySeam, 'resolveOwnerConversation').mockResolvedValue('session-conv-1');
		const { entry } = seedEntry();
		entry.tabs.get('target-1')!.relay = { latestFrame: () => null };
		const unattached = await browserRegistry.glassReceipt(entry.id);
		expect(unattached).toEqual({ panelAttached: true, visibility: 'unattached' });
		entry.ownerSessionId = 'session-never-resolves';
		vi.spyOn(browserRegistry as unknown as RegistrySeam, 'resolveOwnerConversation').mockResolvedValue(null);
		const unknown = await browserRegistry.glassReceipt(entry.id);
		expect(unknown).toEqual({ panelAttached: false, visibility: 'unverified' });
		unseed(entry.id);
	});
});