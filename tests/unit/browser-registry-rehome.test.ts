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
 * ADR-0088 D3 — Wave 3 task 3.1-T: wire-open RE-HOMES the owner's live
 * glass, never duplicates. Seam-driven (the real-launch integration runs
 * in browser-registry-visibility-receipt.test.ts's family under an
 * operator environment): a seeded CHASSIS entry answers the re-home path
 * without a launch — the exact-match owner rule, the rehomed:true receipt
 * with the FIRST glass's id, the re-announced birth, and the closed-glass
 * arm (a closed entry is NOT re-homed: the open proceeds to the launch
 * path).
 */

import {
	browserRegistry,
	__seedRegistryEntryForTests,
	__unseedRegistryEntryForTests,
	type BrowserSessionInfo
} from '$lib/server/browser/registry.js';
import type { GlassReceipt } from '$lib/server/browser/conversation-resolver.js';

const OWNER_A = 'session-rehome-owner-a';
const OWNER_B = 'session-rehome-owner-b';

const opened: string[] = [];

let seq = 1;
function chassisEntry(over: Record<string, unknown> = {}): Record<string, unknown> {
	const id = 'glass-' + seq++;
	return {
		id,
		context: null,
		tabs: new Map(),
		activeTargetId: 'target-1',
		tabOrder: ['target-1'],
		tabIds: new Map([[1, 'target-1']]),
		nextTabId: 2,
		viewport: { width: 730, height: 830 },
		zoom: 1,
		headless: true,
		headedOpen: false,
		port: 19560,
		pid: null,
		profileDir: '/tmp/chassis-profile-' + id,
		brainPort: 19515,
		streamSubscribers: 0,
		lastMcpActivity: Date.now(),
		mcpChild: null,
		mcpInProcess: null,
		mcpHealth: 'down',
		mcpError: 'chassis-born (test seed)',
		closed: false,
		ownerSessionId: OWNER_A,
		ownBirths: new Set(),
		chassisUrl: 'http://127.0.0.1:19599',
		createdAt: new Date().toISOString(),
		...over
	};
}

beforeEach(() => {
	realSeams();
	seams.pageInfo.mockResolvedValue({
		url: 'data:text/html,<title>Glass Browser</title><body>x</body>',
		title: 'Glass Browser'
	});
	seams.resolveOwnerConversation.mockResolvedValue('session-conv-A');
});

afterEach(() => {
	vi.restoreAllMocks();
	realSeams();
});

describe('registry re-home (ADR-0088 D3, 3.1-T)', () => {
	it('the same owner opened twice gets ONE glass; the second response says rehomed:true with the FIRST id', async () => {
		const births: Array<{ id: string; ownerSessionId?: string; headless: boolean }> = [];
		const off = browserRegistry.onBirth((b) => births.push(b));
		const entry = chassisEntry();
		__seedRegistryEntryForTests(entry as never);
		// open() is declared BrowserSessionInfo, but the re-home path Object.assigns
		// the D4 glass receipt onto it (rehomedInfo) — the wire carries both.
		const info = (await browserRegistry.open({ ownerSessionId: OWNER_A })) as BrowserSessionInfo & GlassReceipt;
		// the re-home re-announces (delayed past the mount-subscribe window):
		// wait past REHOME_ANNOUNCE_DELAY_MS for the re-attach birth
		await vi.waitFor(() => expect(births.length).toBe(1), { timeout: 5000 });
		off();
		expect(info.id).toBe(entry.id); // the FIRST glass's id
		expect(info.rehomed).toBe(true);
		expect(info.profileDir).toBe(entry.profileDir); // no second profile dir minted
		// the re-home re-announces glass-born (a page that lost the panel re-attaches)
		expect(births[0].id).toBe(entry.id);
		expect(births[0].ownerSessionId).toBe(OWNER_A);
		// the re-stamped D4 receipt rides the same response
		expect(info.panelAttached).toBe(true);
		__unseedRegistryEntryForTests(entry.id as string);
	});

	it('a DIFFERENT owner is NOT re-homed — the exact-match rule never crosses owners', async () => {
		const entry = chassisEntry();
		__seedRegistryEntryForTests(entry as never);
		// OWNER_B has no live entry: the open proceeds to a REAL launch (a
		// second glass) — the discriminator is the response: a different id,
		// its own profile dir, and no rehomed flag.
		const second = await browserRegistry.open({ ownerSessionId: OWNER_B, spawnMcp: false, headless: true });
		opened.push(second.id);
		expect(second.id).not.toBe(entry.id);
		expect(second.rehomed).toBeUndefined();
		expect(second.profileDir).not.toBe(entry.profileDir);
		__unseedRegistryEntryForTests(entry.id as string);
	});

	it('a CLOSED first glass is NOT re-homed — the open proceeds to a fresh launch', async () => {
		const entry = chassisEntry({ closed: true });
		__seedRegistryEntryForTests(entry as never);
		const fresh = await browserRegistry.open({ ownerSessionId: OWNER_A, spawnMcp: false, headless: true });
		opened.push(fresh.id);
		expect(fresh.id).not.toBe(entry.id); // a NEW glass, not the closed one
		expect(fresh.rehomed).toBeUndefined();
		__unseedRegistryEntryForTests(entry.id as string);
	});
});