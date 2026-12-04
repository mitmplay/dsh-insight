/**
 * FloorChord — +page Thin Shell (ADR-0019 W1, ADR-0096 lane A wave 3). The
 * Width-Preset Chord machine, moved WHOLE out of the floor shell
 * (src/routes/+page.svelte L406–617 at 27dea64d): the chord state, the two
 * counts, the palette rows, the thirteen verbs, the capture-phase keydown
 * and the preset apply. Constructed per mount by the route; the route keeps
 * only `toggleSidebar` (the markup handler and the verb's one write home)
 * and attaches the listener in its onMount (boot order preserved).
 */
import { decideChordKeydown, IDLE_CHORD } from '@deepseek-insight/container-base';
import {
	chordOptions,
	FLOOR_CHORD_TABLES,
	resolveTerminalChordPlan,
	terminalChordOptions,
	type ChordVerb
} from '$lib/utils/chord-config';
import * as m from '$lib/paraglide/messages';
import { t } from '$lib/services/locale/locale-state.svelte';
import { appConfig } from '$lib/services/config/app-config.svelte';
import { pagePrefs } from '$lib/services/workspace/page-prefs.svelte';
import * as floorApi from '$lib/services/panels/floor-registry.svelte';
import { applyWidthPreset } from '$lib/services/panels/floor-registry.svelte';
import { agentFor, panelWorkspaceFor } from '$lib/services/panels/floor-reads.svelte';
import { clampPanelZoom } from '$lib/utils/panel-prefs';
import { applySidebarLane } from '$lib/config';
import { clampSidebarWidth } from '$lib/utils/sidebar-prefs';
import type { DsiConversationPanel } from '$lib/types';
import type { DeskMirrors } from './desk-mirrors.svelte';

export class FloorChord {
	/** Deps are LIVE call-outs (proven gate 4) — never captured values. */
	constructor(
		private readonly deps: { mirrors: DeskMirrors; toggleSidebar: () => void }
	) {}

	chord = $state(IDLE_CHORD);
	subagentConversationCount(): number {
		const subagents = floorApi.floorSeam().getLineageFacts().subagentIds;
		return floorApi.floor.panels.filter((p) => p.kind === 'conversation' && subagents.has(p.sessionId)).length;
	}
	deskSessionCount(): number {
		// ASSIGNED sessions, not tabs: the mirror publishes a tab before its
		// row's self-open ladder lands a session (ADR-0052 amendment — the
		// settle signal and the palette gating both read this).
		// The ledger is DeskMirrors' (moved with this machine); read it LIVE.
		return this.deps.mirrors.assignedSessionCount();
	}
	paletteRows() {
		// ADR-0052 D4: the palette renders the ARMED prefix's table — Alt+T's
		// terminal rows (labels via paraglide, i18n) instead of the Alt+S set.
		if (this.chord.prefix === 't') {
			return terminalChordOptions(this.deskSessionCount(), {
				t: t(() => m.chordTerminalNewTab()),
				s: t(() => m.chordTerminalSplitDown()),
				c: t(() => m.chordTerminalClear())
			});
		}
		const kinds = [...new Set(floorApi.floor.panels.map((p) => p.kind))];
		const selected = floorApi.floor.panels.find((p) => p.id === floorApi.floor.selectedPanelId);
		return chordOptions({
			presets: appConfig().panel.presets,
			panelKinds: kinds,
			subagentCount: this.subagentConversationCount(),
			focusedConversation: selected?.kind === 'conversation'
		});
	}
	dispatchVerb(verb: ChordVerb | 'term-new-tab' | 'term-split-down' | 'term-clear-tab'): void {
		const panels = floorApi.floor.panels;
		const removeKind = (...kinds: string[]) =>
			panels.filter((p) => kinds.includes(p.kind)).forEach((p) => floorApi.removePanel(p.id));
		switch (verb) {
			case 'a': {
				// D22: the sweep also takes the config shelf (plugin rack + skill shelf).
				const subagents = floorApi.floorSeam().getLineageFacts().subagentIds;
				for (const p of panels) {
					if (
						p.kind === 'terminal' ||
						p.kind === 'workspace-explorer' ||
						p.kind === 'plugin-rack' ||
						p.kind === 'skill-shelf'
					)
						floorApi.removePanel(p.id);
					else if (p.kind === 'conversation' && subagents.has(p.sessionId)) floorApi.removePanel(p.id);
				}
				return;
			}
			case 'b':
				return removeKind('browser');
			case 'c':
				return removeKind('settings-home', 'skill-shelf', 'plugin-rack');
			case 'p': {
				const open = panels.find((p) => p.kind === 'prompt-manager');
				return open ? floorApi.removePanel(open.id) : void floorApi.doAdd({ kind: 'prompt-manager' });
			}
			case 'g': {
				// D23: toggle the plugin manager — the rack add request dedupes to focus.
				const open = panels.find((p) => p.kind === 'plugin-rack');
				return open ? floorApi.removePanel(open.id) : void floorApi.doAdd({ kind: 'plugin-rack' });
			}
			case 'k': {
				// D24: toggle the skill manager the same way over skill-shelf.
				const open = panels.find((p) => p.kind === 'skill-shelf');
				return open ? floorApi.removePanel(open.id) : void floorApi.doAdd({ kind: 'skill-shelf' });
			}
			case 'n': {
				// D20 as amended by ADR-0085 D1/D2 (2026-11-25): a STANDALONE
				// birth — same agent + workspace, no anchor, no family. The
				// request carries no afterSessionId, so the floor's Focused
				// Slot (The Focused Slot, 2026-08-31) lands the newborn directly
				// LEFT of the focused session, climbing to the family head when a
				// sub-agent is focused (D3); no lineage edge is remembered.
				// Composer focused on first mount.
				const anchor = panels.find(
					(p): p is DsiConversationPanel =>
						p.kind === 'conversation' && p.id === floorApi.floor.selectedPanelId
				);
				if (!anchor) return;
				void (async () => {
					const workspace = panelWorkspaceFor(anchor.sessionId);
					// The agent rides the SESSION, not the panel entry (ADR-0006 R3,
					// agentFor): a panel opened from its ghost row, the control bar, the
					// a2a chip or the scheduler carries agentPreset null, while the
					// host record knows the preset. And null is never SENT: the host
					// rejects it (400 bad-preset) and the birth dies silently — the
					// /new --add contract (2026-08-26): unknown → omit, host default.
					const agentPreset = agentFor(anchor);
					const res = await fetch('/api/dsh/sessions', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							...(agentPreset !== null ? { agentPreset } : {}),
							...(workspace ? { cwd: workspace } : {})
						})
					});
					const body = (await res.json()) as { ok: boolean; sessionId?: string; agentPreset?: string | null };
					if (!res.ok || !body.ok || !body.sessionId) return; // silent no-op on failure
					// Same workspace PRIVILEGE access (operator report 2026-10-31):
					// session.create carries no permission knobs, so the newborn sits
					// at the host default. The anchor's access mode resolves the same
					// way the cold page does (GET /permission → history-tail + live
					// projections) — re-apply it via the native /permission line
					// (ADR-0007 R5), custom excepted (no single preset name).
					const permRes = await fetch(`/api/dsh/session/${anchor.sessionId}/permission`);
					const permBody = (await permRes.json()) as {
						ok: boolean;
						permission?: { current: string } | null;
					};
					const preset = permBody.ok ? permBody.permission?.current : undefined;
					if (preset && preset !== 'custom') {
						await fetch(`/api/dsh/session/${body.sessionId}/permission`, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ line: `/permission ${preset}` })
						});
					}
					floorApi.doAdd({
						sessionId: body.sessionId,
						agentPreset: body.agentPreset ?? anchor.agentPreset,
						focus: true
					});
				})();
				return;
			}
			case 's':
				// D19: the same write the sidebar chevron makes.
				this.deps.toggleSidebar();
				return;
			case 'term-new-tab':
			case 'term-split-down': {
				// ADR-0052 D2/D3: the chord is the THIRD caller of the desk's
				// action channel (after the desk buttons and the wire grammar).
				// The routing is the PURE resolveTerminalChordPlan (D3 amendment
				// 2026-11-07): closed desk → ADD only (the virgin self-open row
				// IS the new tab — the old tick+applyAction raced the ladder and
				// minted a second session); split-down waits for the settle
				// signal, the mirror publishes only once ≥1 tab exists (10s cap).
				const desk = panels.find((p) => p.kind === 'terminal');
				const plan = resolveTerminalChordPlan(verb, !!desk, this.deskSessionCount());
				if (plan.kind === 'apply') return floorApi.floorSeam().applyTerminalDeskAction(plan.action);
				if (plan.kind === 'add') return void floorApi.doAdd({ kind: 'terminal' });
				if (plan.kind === 'add-then-split') {
					floorApi.doAdd({ kind: 'terminal' });
					const started = Date.now();
					const settle = setInterval(() => {
						if (this.deskSessionCount() >= 1) {
							clearInterval(settle);
							floorApi.floorSeam().applyTerminalDeskAction('split-down');
						} else if (Date.now() - started > 10_000) {
							clearInterval(settle); // the desk never settled — give up silently, D4 truthful gating holds
						}
					}, 100);
				}
				return; // noop: desk restoring — the ladder fills it
			}
			case 'term-clear-tab': {
				// The clear verb (2026-11-07): truthful like the s row — the
				// palette only offers c when the desk renders ≥1 session, and
				// the desk's clearTabChord no-ops on an empty selection.
				return floorApi.floorSeam().applyTerminalDeskAction('clear-tab');
			}
			case 't': {
				const open = panels.find((p) => p.kind === 'terminal');
				return open ? floorApi.removePanel(open.id) : void floorApi.doAdd({ kind: 'terminal' });
			}
			case 'w':
				return removeKind('workspace-explorer');
		}
	}
	onKeyDown(e: KeyboardEvent): void {
		// canArm is UNCONDITIONAL since the verb layer (D14): the chord always
		// owns a/b/c/p/t/w; D4 silent absence now gates only which digit rows
		// the palette lists (chordOptions), never the arming itself.
		const res = decideChordKeydown(this.chord, e, true, Date.now(), FLOOR_CHORD_TABLES);
		if (res.preventDefault) {
			// D17: capture phase + stopPropagation — a leaf like xterm's helper
			// textarea must never see (or swallow) a chord-owned key.
			e.preventDefault();
			e.stopPropagation();
		}
		this.chord = res.state;
		if (res.action.type === 'verb')
			this.dispatchVerb(res.action.verb as ChordVerb | 'term-new-tab' | 'term-split-down' | 'term-clear-tab');
		if (res.action.type !== 'apply') return;
		const presets = appConfig().panel.presets;
		const { agent, glass, sidebar, zoom } = presets;
		const a = agent[res.action.n];
		const g = glass[res.action.n];
		const s = sidebar[res.action.n];
		const z = zoom?.[res.action.n];
		if (a === undefined && g === undefined && s === undefined && z === undefined) return; // AC 3
		applyWidthPreset(a, g);
		// Sidebar LANE (ADR-0006a ext 5): one lane per slot, width implies expand
		// (D28); the writes land through pagePrefs — the same home as a drag.
		const laneWrites = applySidebarLane(s, clampSidebarWidth);
		if (laneWrites.width !== undefined) pagePrefs.sidebarWidth = laneWrites.width;
		if (laneWrites.collapsed !== undefined) pagePrefs.sidebarCollapsed = laneWrites.collapsed;
		// Zoom preset is PERCENT (80 = 0.8) — the single zoom bound site clamps.
		if (z !== undefined) pagePrefs.zoom = clampPanelZoom(z / 100);
	}
	/** The palette's idle decay (10 s) resets the chord here. */
	expire(): void {
		this.chord = IDLE_CHORD;
	}

	// D17: the chord hears keys in the CAPTURE phase — bubble-phase
	// svelte:window is blind behind leaf stopPropagation (xterm ate the
	// armed chord's t, operator report + CDP probe 2026-10-31).
	// A method reference loses `this` at the window — bind once per mount.
	private readonly onKeyDownBound: (e: KeyboardEvent) => void = this.onKeyDown.bind(this);

	attach(): void {
		window.addEventListener('keydown', this.onKeyDownBound, true);
	}

	detach(): void {
		window.removeEventListener('keydown', this.onKeyDownBound, true);
	}
}
