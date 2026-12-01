/**
 * ADR-0087 1.2-T — the open receipt (The Glass Must Be Watchable):
 *  - the birth stamp carries conversationId when the harness id resolves,
 *    omits it when it does not;
 *  - the open response carries panelAttached + visibility;
 *  - a resolver throw still returns the open (200 shape) confessing
 *    visibility:"unverified" — the open itself never fails.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const resolver = vi.hoisted(() => ({ resolveConversationId: vi.fn() }));

vi.mock('$lib/server/browser/conversation-resolver.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/browser/conversation-resolver.js')>();
	return { ...actual, resolveConversationId: resolver.resolveConversationId };
});

import { browserRegistry } from '$lib/server/browser/registry.js';

type GlassBirth = { id: string; ownerSessionId?: string; conversationId?: string; headless: boolean };

let port = 9671;
const opened: string[] = [];

async function openExtra(opts: Record<string, unknown> = {}): Promise<{ id: string; panelAttached?: boolean; visibility?: string }> {
	const info = await browserRegistry.open({ spawnMcp: false, headless: true, port: port++, ...opts });
	opened.push(info.id);
	return info;
}

afterEach(async () => {
	resolver.resolveConversationId.mockReset();
	while (opened.length) await browserRegistry.close(opened.pop() as string);
}, 120_000);

describe('registry visibility receipt (ADR-0087 D1/D2)', () => {
	it('a resolvable owner stamps conversationId on the birth and answers live', async () => {
		resolver.resolveConversationId.mockResolvedValue('session-conv-42');
		const births: GlassBirth[] = [];
		const off = browserRegistry.onBirth((b) => births.push(b));
		const info = await openExtra({ ownerSessionId: 'session-agent-42' });
		off();
		expect(info.panelAttached).toBe(true);
		// ADR-0088 D4: a born glass sits on its start page — the birth receipt
		// is mirroring:start-page, never a claimed 'live' (that answer is
		// earned later, from frames of the navigated target).
		expect(info.visibility).toBe('mirroring:start-page');
		expect(births).toHaveLength(1);
		expect(births[0]).toEqual({ id: info.id, ownerSessionId: 'session-agent-42', conversationId: 'session-conv-42', headless: true });
	}, 120_000);

	it('an unresolvable owner omits conversationId and confesses unverified', async () => {
		resolver.resolveConversationId.mockResolvedValue(null);
		const births: GlassBirth[] = [];
		const off = browserRegistry.onBirth((b) => births.push(b));
		const info = await openExtra({ ownerSessionId: 'session-ghost' });
		off();
		expect(info.panelAttached).toBe(false);
		expect(info.visibility).toBe('unverified');
		expect(births[0]).toEqual({ id: info.id, ownerSessionId: 'session-ghost', conversationId: undefined, headless: true });
	}, 120_000);

	it('a resolver throw degrades to unverified — the open still returns', async () => {
		resolver.resolveConversationId.mockRejectedValue(new Error('listing down'));
		const info = await openExtra({ ownerSessionId: 'session-agent-7' });
		expect(info.id).toBeTruthy();
		expect(info.panelAttached).toBe(false);
		expect(info.visibility).toBe('unverified');
	}, 120_000);

	it('an ownerless open keeps the unverified receipt (D5 unchanged)', async () => {
		const info = await openExtra();
		expect(resolver.resolveConversationId).not.toHaveBeenCalled();
		expect(info.panelAttached).toBe(false);
		expect(info.visibility).toBe('unverified');
	}, 120_000);
});
