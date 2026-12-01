/**
 * Page glass-born rule pins (The Glass That Announces Itself, Wave 2.2-T).
 * The pure rule lives in born-hub.svelte.ts; the page wiring is pinned by
 * source (a +page.svelte route module is not unit-reachable in this repo's
 * vitest setup — it boots the whole floor).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { shouldOpenGlassPanel, type GlassBornFrame } from '$lib/services/browser/born-hub.svelte';

const frame = (over: Partial<GlassBornFrame> = {}): GlassBornFrame => ({
	id: 'g1',
	ownerSessionId: 's1',
	headless: false,
	...over
});

describe('shouldOpenGlassPanel (ADR D3/D4/D5)', () => {
	const panels = (rows: { kind: string; openedBy?: string }[]) => rows;
	const live = new Set(['s1', 's2']);

	it('D5: an ownerless birth is ignored', () => {
		expect(shouldOpenGlassPanel(frame({ ownerSessionId: undefined }), live, panels([]))).toBe(false);
	});

	it('D4: a browser panel already keyed to the owner (openedBy) is ignored', () => {
		expect(
			shouldOpenGlassPanel(frame(), live, panels([{ kind: 'browser', openedBy: 's1' }]))
		).toBe(false);
	});

	it('D4 negative: ANOTHER conversation\'s browser panel does NOT trip the dedup', () => {
		expect(
			shouldOpenGlassPanel(
				frame({ ownerSessionId: 's2' }),
				live,
				panels([{ kind: 'browser', openedBy: 's1' }, { kind: 'conversation' }])
			)
		).toBe(true);
	});

	it('D5: an owner not live on this floor is ignored', () => {
		expect(
			shouldOpenGlassPanel(frame({ ownerSessionId: 's9' }), live, panels([]))
		).toBe(false);
	});

	it('live owner, no panel yet -> open', () => {
		expect(
			shouldOpenGlassPanel(frame(), live, panels([{ kind: 'conversation' }, { kind: 'terminal' }]))
		).toBe(true);
	});

	// ── ADR-0087 (The Glass Must Be Watchable) — the conversation match key ──

	it('D5 via conversationId: a birth whose conversation translation is live opens (the wire repro)', () => {
		// the harness child id is NOT a floor session; the conversation id IS.
		expect(
			shouldOpenGlassPanel(
				frame({ ownerSessionId: 'session-agent-1', conversationId: 's1' }),
				live,
				panels([{ kind: 'conversation' }])
			)
		).toBe(true);
	});

	it('D5 via conversationId: an untranslatable conversation is not live -> ignored', () => {
		expect(
			shouldOpenGlassPanel(
				frame({ ownerSessionId: 'session-agent-1', conversationId: 's9' }),
				live,
				panels([{ kind: 'conversation' }])
			)
		).toBe(false);
	});

	it('ownerSessionId fallback is unchanged for births without a translation', () => {
		expect(shouldOpenGlassPanel(frame({ conversationId: undefined }), live, panels([]))).toBe(true);
		expect(shouldOpenGlassPanel(frame({ ownerSessionId: 's9', conversationId: undefined }), live, panels([]))).toBe(false);
	});

	it('D4 dedup keys on the conversation translation, not the raw owner id', () => {
		const dedup = [{ kind: 'browser', openedBy: 's1' }];
		expect(shouldOpenGlassPanel(frame({ ownerSessionId: 'session-agent-1', conversationId: 's1' }), live, dedup)).toBe(false);
		// a panel keyed to the RAW harness id does not trip the conversation key
		const rawKeyed = [{ kind: 'browser', openedBy: 'session-agent-1' }];
		expect(shouldOpenGlassPanel(frame({ ownerSessionId: 'session-agent-1', conversationId: 's1' }), live, rawKeyed)).toBe(true);
	});

	it('the produced open carries openedBy and NO browserSessionId (source pin)', () => {
		const src = readFileSync('src/routes/+page.svelte', 'utf8');
		expect(src).toContain('subscribeGlassBorn(onGlassBorn)');
		expect(src).toContain('shouldOpenGlassPanel(frame, ownSessions, floorApi.floor.panels)');
		// the opener call: chip-flow shape — the RULE's match key as openedBy
		// (conversation translation ?? owner id, ADR-0087 D1), NO session id arg
		expect(src).toContain(
			'floorApi.openBrowserPanel(undefined, false, undefined, frame.conversationId ?? frame.ownerSessionId, undefined)'
		);
		// the glass-born handler region never names the registry id field
		const handler = src.slice(src.indexOf('function onGlassBorn'), src.indexOf('// ── Mount'));
		expect(handler).not.toContain('browserSessionId');
	});

	it('the terminal onSessionBorn path stays untouched (source pin)', () => {
		const src = readFileSync('src/routes/+page.svelte', 'utf8');
		expect(src).toContain('const offSessionBorn = subscribeSessionBorn(onSessionBorn)');
		expect(src).toContain('addPanelFromSidebar({ kind: \'terminal\', action: frame.deskIntent });');
	});
});
