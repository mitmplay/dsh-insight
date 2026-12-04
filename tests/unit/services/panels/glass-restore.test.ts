/**
 * GlassRestore — +page Thin Shell (ADR-0019 W2, ADR-0096 lane A wave 3, task
 * 2.1-T). Glass reload survival as a plain module: the probe's catch arm and
 * in-flight latch, the short-circuit, dead-slot pruning + the live own-slot
 * summon, and the summon's keepSelection forwarding.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import {
	configureFloorRegistry,
	floor,
	initFloor,
	makePanel,
	resetFloorState
} from '$lib/services/panels/floor-registry.svelte';
import { floorReads } from '$lib/services/panels/floor-reads.svelte';
import * as registry from '$lib/services/panels/floor-registry.svelte';
import { GlassRestore } from '$lib/services/panels/floor-registry/glass-restore.svelte';

const SLOT_KEY = 'dsi.browser.panelIndex';

let probeSessions: Array<{ id: string; ownerSessionId?: string | null }> = [];
let probeMode: 'ok' | 'reject' | 'pending' = 'ok';
let fetchMock: ReturnType<typeof vi.fn>;
let release: (() => void) | null = null;

async function settle(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		flushSync();
		await Promise.resolve();
	}
}

beforeEach(() => {
	resetFloorState();
	localStorage.clear();
	probeSessions = [];
	probeMode = 'ok';
	release = null;
	fetchMock = vi.fn(async () => {
		if (probeMode === 'reject') throw new Error('probe unreachable');
		if (probeMode === 'pending') {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		}
		return new Response(JSON.stringify({ ok: true, sessions: probeSessions }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	});
	vi.stubGlobal('fetch', fetchMock);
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

const browserPanels = () => floor.panels.filter((p) => p.kind === 'browser');

describe('GlassRestore — the boot probe', () => {
	it('a probe fetch that REJECTS is swallowed and the latch re-arms (a second restore probes again)', async () => {
		probeMode = 'reject';
		const g = new GlassRestore();
		await settle();
		expect(browserPanels()).toHaveLength(0);
		await g.restore();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('concurrent calls while the fetch is pending issue ONE fetch (the in-flight latch)', async () => {
		probeMode = 'pending';
		const g = new GlassRestore();
		void g.restore();
		void g.restore();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		release?.();
		await settle();
		release?.();
		await settle();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('a browser panel already on the floor short-circuits without fetching', async () => {
		const g = new GlassRestore();
		await settle(); // the constructor's own probe
		const bootProbes = fetchMock.mock.calls.length;
		openOnFloor();
		await g.restore();
		expect(fetchMock).toHaveBeenCalledTimes(bootProbes);
	});
});

function openOnFloor(): void {
	registry.openBrowserPanel(undefined, true, undefined, undefined, undefined);
}

describe('GlassRestore — slots', () => {
	it('a DEAD slot is pruned from storage; a live legacy-owned slot is summoned with keepSelection', async () => {
		localStorage.setItem(
			SLOT_KEY,
			JSON.stringify([
				{ index: 0, sessionId: 'b-dead' },
				{ index: 1, sessionId: 'b-live', width: 700 }
			])
		);
		probeSessions = [{ id: 'b-live', ownerSessionId: null }];
		new GlassRestore();
		await settle();
		expect(browserPanels()).toHaveLength(1);
		expect(browserPanels()[0].browserSessionId).toBe('b-live');
		const stored = JSON.parse(localStorage.getItem(SLOT_KEY) ?? '[]') as Array<{ sessionId?: string }>;
		expect(stored.map((s) => s.sessionId)).not.toContain('b-dead');
		expect(browserPanels()[0].width).toBe(700);
	});

	it('a live session owned by ANOTHER conversation is foreign — pruned, never summoned', async () => {
		localStorage.setItem(SLOT_KEY, JSON.stringify([{ index: 0, sessionId: 'b-foreign' }]));
		probeSessions = [{ id: 'b-foreign', ownerSessionId: 's-other' }];
		new GlassRestore();
		await settle();
		expect(browserPanels()).toHaveLength(0);
		expect(JSON.parse(localStorage.getItem(SLOT_KEY) ?? '[]')).toHaveLength(0);
	});

	it('summon(glass, { keepSelection: false }) forwards FALSE — the glass takes the focus', () => {
		const g = new GlassRestore();
		g.summon({ index: 0, width: 720 }, { keepSelection: false });
		expect(browserPanels()).toHaveLength(1);
		expect(floor.selectedPanelId).toBe(browserPanels()[0].id);
	});
});
