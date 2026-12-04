/**
 * floor-reads glass rows — +page Thin Shell (ADR-0019 W4, ADR-0096 lane A
 * wave 3, task 4.1-T): the folded-glass row views and the sidebar placement
 * as plain getters over the slot-store mirror.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import {
	configureFloorRegistry,
	initFloor,
	makePanel,
	resetFloorState
} from '$lib/services/panels/floor-registry.svelte';
import { floorReads } from '$lib/services/panels/floor-reads.svelte';
import { persistBrowserSlots } from '$lib/services/panels/browser-session-resolver.js';
import { pagePrefs } from '$lib/services/workspace/page-prefs.svelte';

const flush = () => {
	for (let i = 0; i < 3; i++) flushSync();
};

beforeEach(() => {
	resetFloorState();
	localStorage.clear();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(JSON.stringify({ ok: true, sessions: [] }), { status: 200 }))
	);
	configureFloorRegistry({
		getLineageFacts: () => floorReads.lineageFacts,
		getMoveFacts: () => floorReads.moveFacts,
		getWorkspaceFor: () => null,
		ensureCold: async () => {},
		rememberEdge: () => {},
		getPanelWidth: () => 480,
		setPanelWidthPreset: () => {},
		setTreePct: () => {},
		setExplorerHidden: () => {},
		getSettingsHomes: () => ({}),
		applyTerminalDeskAction: () => {},
		releaseGlasses: () => {}
	});
	initFloor([makePanel('s-floor', null)], null);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	localStorage.clear();
});

describe('floorReads — folded glass rows (two homes by the OPENER state)', () => {
	it('a folded glass whose opener is PANELED lands in the ghost rows, never the spine', () => {
		persistBrowserSlots([{ index: 0, folded: true, sessionId: 'b-1', openedBy: 's-floor' }]);
		flush();
		expect(floorReads.foldedGlassRows.map((r) => r.parentSessionId)).toEqual(['s-floor']);
		expect(floorReads.spineGlassRows).toEqual([]);
	});

	it('a folded glass whose opener is UNPANELED lands in the SPINE with sessionId, openedBy and the title fallback', () => {
		persistBrowserSlots([{ index: 0, folded: true, sessionId: 'b-2', openedBy: 's-gone' }]);
		flush();
		expect(floorReads.foldedGlassRows).toEqual([]);
		// the title comes from the spine merge (panelTitleFor); the row shape is pinned here
		expect(floorReads.spineGlassRows).toHaveLength(1);
		expect(floorReads.spineGlassRows[0]).toMatchObject({ sessionId: 'b-2', openedBy: 's-gone' });
		expect(typeof floorReads.spineGlassRows[0].title).toBe('string');
	});

	it('an UNFOLDED slot is no folded row at all', () => {
		persistBrowserSlots([{ index: 0, sessionId: 'b-3', openedBy: 's-floor' }]);
		flush();
		expect(floorReads.allFoldedGlassRows).toEqual([]);
	});
});

describe('floorReads — sidebarInZoom', () => {
	it('is false on the default placement, whatever the collapse state', () => {
		expect(floorReads.sidebarInZoom).toBe(false);
		pagePrefs.sidebarCollapsed = true;
		expect(floorReads.sidebarInZoom).toBe(false);
	});
});
