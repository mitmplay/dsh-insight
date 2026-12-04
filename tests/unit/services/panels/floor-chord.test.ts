/**
 * FloorChord + DeskMirrors — +page Thin Shell (ADR-0019 W1, ADR-0096 lane A
 * wave 3, task 1.1-T). The chord machine as a plain module: the capture-phase
 * listener, the one sidebar write, the Alt+T plan reading the desk-mirror
 * ledger LIVE (a mirror published after construction counts), detach, expire.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { IDLE_CHORD } from '@deepseek-insight/container-base';
import {
	configureFloorRegistry,
	doAdd,
	floor,
	floorSeam,
	initFloor,
	makePanel,
	resetFloorState
} from '$lib/services/panels/floor-registry.svelte';
import { floorReads } from '$lib/services/panels/floor-reads.svelte';
import { DeskMirrors } from '$lib/services/panels/floor-registry/desk-mirrors.svelte';
import { FloorChord } from '$lib/services/panels/floor-registry/chord.svelte';
import type { TerminalDeskMirror } from '$lib/types';

function press(init: { key: string; code?: string; altKey?: boolean }): KeyboardEvent {
	const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
	window.dispatchEvent(e);
	flushSync();
	return e;
}

const altS = () => press({ key: 's', code: 'KeyS', altKey: true });
const altT = () => press({ key: 't', code: 'KeyT', altKey: true });

let actions: string[];
let toggles: number;
let mirrors: DeskMirrors;
let chord: FloorChord;

beforeEach(() => {
	resetFloorState();
	actions = [];
	toggles = 0;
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
		applyTerminalDeskAction: (a) => {
			actions.push(a);
		},
		releaseGlasses: () => {}
	});
	initFloor([makePanel('s-floor', null)], null);
	mirrors = new DeskMirrors();
	chord = new FloorChord({ mirrors, toggleSidebar: () => (toggles += 1) });
});

afterEach(() => {
	chord.detach();
	vi.restoreAllMocks();
});

describe('FloorChord — the listener', () => {
	it('attach() hears keys in the CAPTURE phase and a chord-owned key is swallowed', () => {
		chord.attach();
		const arm = altS();
		expect(arm.defaultPrevented).toBe(true); // D17
		expect(chord.chord.armed).toBe(true);
		expect(chord.chord.prefix).toBe('s');
	});

	it('detach() removes the listener — a later chord key changes nothing', () => {
		chord.attach();
		chord.detach();
		const arm = altS();
		expect(arm.defaultPrevented).toBe(false);
		expect(chord.chord).toEqual(IDLE_CHORD);
	});
});

describe('FloorChord — the verbs', () => {
	it("verb 's' makes the SAME sidebar write through the one home (toggleSidebar)", () => {
		chord.attach();
		altS();
		press({ key: 's', code: 'KeyS' });
		expect(toggles).toBe(1);
	});

	it("Alt+T 't' with a live desk holding ≥1 assigned session APPLIES new-tab — read live, after construction", () => {
		chord.attach();
		doAdd({ kind: 'terminal' });
		const deskId = floor.panels.find((p) => p.kind === 'terminal')?.id ?? '';
		expect(deskId).not.toBe('');
		// the mirror lands AFTER the chord was constructed — the count is a live read
		mirrors.publish(deskId, { tabs: [{ sessionIds: ['t-1'] }] } as unknown as TerminalDeskMirror);
		altT();
		press({ key: 't', code: 'KeyT' });
		expect(actions).toEqual(['new-tab']);
		expect(floor.panels.filter((p) => p.kind === 'terminal')).toHaveLength(1);
	});

	it("Alt+T 't' with a desk that holds NO session yet ADDS nothing and applies nothing (the noop arm)", () => {
		chord.attach();
		doAdd({ kind: 'terminal' });
		altT();
		press({ key: 't', code: 'KeyT' });
		// desk restoring — the ladder fills it (D4 truthful gating)
		expect(actions).toEqual([]);
		expect(floor.panels.filter((p) => p.kind === 'terminal')).toHaveLength(1);
	});

	it('expire() returns the chord to IDLE', () => {
		chord.attach();
		altS();
		expect(chord.chord.armed).toBe(true);
		chord.expire();
		expect(chord.chord).toEqual(IDLE_CHORD);
	});
});

describe('DeskMirrors — the ledger', () => {
	it('publish bumps the version and the snapshot is a plain copy', () => {
		const v0 = mirrors.version;
		mirrors.publish('p1', { tabs: [] } as unknown as TerminalDeskMirror);
		expect(mirrors.version).toBe(v0 + 1);
		const snap = mirrors.snapshot();
		mirrors.publish('p2', { tabs: [] } as unknown as TerminalDeskMirror);
		expect(Object.keys(snap)).toEqual(['p1']);
		expect(snap.p1).not.toBe(mirrors.record.p2);
	});

	it('the count sums assigned sessions across tabs and tolerates a mirror without tabs', () => {
		expect(mirrors.assignedSessionCount()).toBe(0);
		mirrors.publish('a', { tabs: [{ sessionIds: ['t-1', 't-2'] }, { sessionIds: ['t-3'] }] } as never);
		mirrors.publish('b', {} as TerminalDeskMirror);
		expect(mirrors.assignedSessionCount()).toBe(3);
	});
});
