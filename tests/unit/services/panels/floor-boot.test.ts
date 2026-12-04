/**
 * The boot ladder — +page Thin Shell (ADR-0019 W3, ADR-0096 lane A wave 3,
 * task 3.1-T): the blob-save effect (drag gate, desk-mirror ride, legacy
 * font carry-through) and the registry mount / unmount, as plain modules.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import {
	configureFloorRegistry,
	doAdd,
	floor,
	initFloor,
	makePanel,
	resetFloorState,
	st
} from '$lib/services/panels/floor-registry.svelte';
import * as dragModule from '$lib/services/panels/floor-registry.svelte';
import { floorReads } from '$lib/services/panels/floor-reads.svelte';
import {
	addPanelFromSidebar,
	resetPanelRegistryForTests,
	summonGlassFromRegistry
} from '$lib/services/panels/panel-registry';
import { getWorkspaceState } from '$lib/services/conversation/workspace-context.svelte';
import { pagePrefs } from '$lib/services/workspace/page-prefs.svelte';
import { PANEL_PREFS_KEY } from '$lib/utils/panel-prefs';
import { DeskMirrors } from '$lib/services/panels/floor-registry/desk-mirrors.svelte';
import { installFloorPersistence } from '$lib/services/panels/floor-registry/persistence.svelte';
import { mountFloorRegistry, publishWorkspaceContext } from '$lib/services/panels/floor-registry/mount';
import { effectRoot } from '../../../stubs/runes-helpers.svelte';

let stop: (() => void) | null = null;
const flush = () => {
	for (let i = 0; i < 3; i++) flushSync();
};
const saved = () =>
	JSON.parse(localStorage.getItem(PANEL_PREFS_KEY) ?? 'null') as {
		panels?: Array<{ kind: string; desk?: { cols: number } }>;
		termFontSize?: number;
	} | null;

beforeEach(() => {
	resetFloorState();
	localStorage.clear();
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
	stop?.();
	stop = null;
	resetPanelRegistryForTests();
	vi.restoreAllMocks();
	localStorage.clear();
});

describe('installFloorPersistence — the blob save effect', () => {
	it('does not write while a floor drag is armed and writes once it clears', () => {
		stop = effectRoot(() => {
			installFloorPersistence({
				profile: null,
				panels: () => floor.panels,
				selectedPanelId: () => floor.selectedPanelId,
				mirrors: new DeskMirrors()
			});
			return () => {};
		});
		flush();
		expect(saved()).not.toBeNull(); // the settle write
		localStorage.removeItem(PANEL_PREFS_KEY);
		st.drag = { x: 1 } as never;
		doAdd({ kind: 'prompt-manager' });
		flush();
		expect(saved()).toBeNull(); // gated — no per-frame stringify
		st.drag = null;
		flush();
		expect(saved()?.panels?.map((p) => p.kind).sort()).toEqual(['conversation', 'prompt-manager']);
	});

	it('a desk mirror published AFTER install rides the terminal entry of the saved blob', () => {
		const mirrors = new DeskMirrors();
		stop = effectRoot(() => {
			installFloorPersistence({
				profile: null,
				panels: () => floor.panels,
				selectedPanelId: () => floor.selectedPanelId,
				mirrors
			});
			return () => {};
		});
		flush();
		doAdd({ kind: 'terminal' });
		flush();
		const deskId = floor.panels.find((p) => p.kind === 'terminal')?.id ?? '';
		mirrors.publish(deskId, { cols: 80, rows: 24 } as never); // the version counter re-runs the effect
		flush();
		const terminal = saved()?.panels?.find((p) => p.kind === 'terminal');
		expect(terminal?.desk?.cols).toBe(80);
	});

	it('carries termFontSize through unchanged and never assigns pagePrefs.termFontSize', () => {
		const before = pagePrefs.termFontSize;
		const setter = vi.spyOn(pagePrefs, 'termFontSize', 'set');
		stop = effectRoot(() => {
			installFloorPersistence({
				profile: null,
				panels: () => floor.panels,
				selectedPanelId: () => floor.selectedPanelId,
				mirrors: new DeskMirrors()
			});
			return () => {};
		});
		flush();
		expect(saved()?.termFontSize).toBe(before);
		expect(setter).not.toHaveBeenCalled();
	});
});

describe('mountFloorRegistry — the mount ladder', () => {
	it('registers the handlers, then unmount() nulls them and clears the workspace context', () => {
		publishWorkspaceContext(null);
		expect(getWorkspaceState()).not.toBeNull();
		const unmount = mountFloorRegistry({
			summonGlass: () => {
				throw new Error('not reached');
			}
		});
		expect(addPanelFromSidebar({ kind: 'terminal' })).not.toBe(false);
		unmount();
		// Registry lifecycle (commitment 8): invoke-after-destroy → false.
		expect(addPanelFromSidebar({ kind: 'terminal' })).toBe(false);
		expect(summonGlassFromRegistry({ index: 0 }, { replace: true })).toBe(false);
		expect(getWorkspaceState()).toBeNull();
	});

	it('unmount() disposes the floor gestures AFTER the registrations are cleared', () => {
		const dispose = vi.spyOn(dragModule, 'disposeFloorGestures');
		const unmount = mountFloorRegistry({ summonGlass: () => {} });
		unmount();
		expect(dispose).toHaveBeenCalledTimes(1);
		expect(addPanelFromSidebar({ kind: 'terminal' })).toBe(false); // already cleared when dispose ran
	});
});
