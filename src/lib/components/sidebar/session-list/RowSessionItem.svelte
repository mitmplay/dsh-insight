<script lang="ts">
	/**
	 * RowSessionItem — ONE spine row: the anchor a session gets on
	 * the recency list (extracted from SidebarSessionList,
	 * 2026-08-28). Owns everything a row IS: the seed href, the
	 * floor verbs (plain click adds a panel, Shift+click replaces the
	 * selected panel — ADR-0006 R5 verbs, reversed 2026-08-28), the
	 * workspace-path tooltip,
	 * the lineage depth (ADR D6 — forwarded to the interior; the row
	 * itself never indents, so every column after the workspace starts
	 * at the same x on every row), the shared interior
	 * (WorkspaceRowItem), and the trailing relative time.
	 *
	 * Presentational per row: no list logic lives here — the owner
	 * filters and maps sessions in. The anchor's default navigation
	 * is the fallback everywhere a floor is NOT mounted (the
	 * registry's graceful no-op lets the <a> navigate).
	 */
	import { relativeTime } from '$lib/utils/time';
	import WorkspaceRowItem from '../../sessions/WorkspaceRowItem.svelte';
	import BirthDoorBadge from './BirthDoorBadge.svelte';
	import RowJobBadge from './RowJobBadge.svelte';
	import {
		addPanelFromSidebar,
		replaceSelectedFromRegistry,
		summonGlassFromRegistry,
		panelRegistryActive
	} from '$lib/services/panels/panel-registry';
	import { getWorkspaceState } from '$lib/services/conversation/workspace-context.svelte';
	import { conversationSeedUrl } from '$lib/utils/seed-url';
	import { resolve } from '$app/paths';
	import type { DsiSessionSummary, DsiWorkspaceSummary } from '$lib/types';
	import { isScheduledSession, refreshScheduleLedger } from '$lib/services/schedule-ledger.svelte';
	import { subagentCountFor } from '$lib/services/panels/panel-rows';

	let {
		session,
		depth = 0,
		workspaces,
		rows = []
	}: {
		/** The session this row renders. */
		session: DsiSessionSummary;
		/** Nesting depth (ADR D6): 0 = flat row, N = sub-agent depth cue
		 *  rendered by the interior's workspace slot (never row padding). */
		depth?: number;
		/** Host workspace registry — the authority for chip ghost styling. */
		workspaces: DsiWorkspaceSummary[];
		/** The whole row list (ADR-0078 D2, 2026-11-23): the list owner
		 *  threads it so this caller can derive the per-parent sub-agent
		 *  count caller-side (dumb number into WorkspaceRowItem; no store
		 *  subscription, D3 — no behavior keys to the badge). Default []
		 *  keeps direct mounts rendering byte-identically. */
		rows?: DsiSessionSummary[];
	} = $props();

	/** Seed deep link (?sessionKey=, ADR-0006 R1) — the agent chip rides
	 *  the session row, never the URL (R3); the ACTIVE profile rides
	 *  along so a middle-click opens the same desk, not the default one. */
	function conversationHref(): string {
		return conversationSeedUrl(session.sessionId, getWorkspaceState()?.profile ?? null);
	}

	/** A folded glass's spine row (origin 'browser', 2026-10-22): the
	 *  sessionId is the browser-session registry id, NOT a conversation —
	 *  no seed href, and the click summons the glass (the ONE summon
	 *  seam, ADR-0037 D4) instead of the floor add/replace verbs. */
	const isGlass = $derived((session.origin as string | null | undefined) === 'browser');

	/** Scheduled Mark (ADR-0057 D2 + Amendment 2026-11-11 D1-prime): the
	 *  fact source is the schedule-ledger join (the pinned host writes no
	 *  origin); header origin stays as the forward-compatible second key.
	 *  WorkspaceRowItem takes a dumb boolean; no behavior keys to it (D3). */
	const scheduled = $derived(session.origin === 'scheduled' || isScheduledSession(session.sessionId));

	/** Sub-Agent Parent count (ADR-0078 D2): derived from the threaded
	 *  row list — origin-'subagent' children of THIS session. A child
	 *  row itself has no matching children, so it paints nothing (D1). */
	const subagents = $derived(subagentCountFor(session.sessionId, rows));

	$effect(() => {
		void refreshScheduleLedger();
	});

	/** Tooltip (W4 4.2): workspace path + affordance when on the floor.
	 *  (Row attribute — no props, no state: pure function of the row.
	 *  The cwd cue is EXTENDED, never replaced — commitment 5 — and
	 *  the floor hint only shows when a floor is actually mounted, so
	 *  the home-page spine and the pre-floor title contract stay
	 *  byte-identical.) */
	function rowTitle(): string | undefined {
		if (!panelRegistryActive()) return session.workspace ?? undefined;
		return session.workspace
			? `${session.workspace} — Shift+click to replace panel`
			: 'Shift+click to replace panel';
	}

	/** Row click — plain click adds a panel, Shift+click replaces the
	 *  selected panel (ADR-0006 R5 verbs, reversed 2026-08-28); with no
	 *  floor mounted the registry's no-op lets the anchor navigate. */
	function onRowClick(e: MouseEvent): void {
		if (isGlass) {
			// The ghost-summon family rule (operator bug 2026-10-24): the
			// glass never lands as an orphan — its opener conversation comes
			// back first (addPanelFromSidebar dedupes to focus when the
			// opener is already paneled), then the glass summons and pins
			// beside its family (D6).
			if (session.parentSessionId) {
				addPanelFromSidebar({
					sessionId: session.parentSessionId,
					agentPreset: session.agentPreset
				});
			}
			summonGlassFromRegistry(
				{ sessionId: session.sessionId, openedBy: session.parentSessionId ?? undefined },
				// the operator clicked the BROWSER — the summon must focus it,
				// not restore the opener's selection (focus contract)
				{ replace: false, keepSelection: false }
			);
			e.preventDefault();
			return;
		}
		const verb = e.shiftKey ? replaceSelectedFromRegistry : addPanelFromSidebar;
		const handled = verb({
			sessionId: session.sessionId,
			agentPreset: session.agentPreset
		});
		if (handled) {
			e.preventDefault();
		}
	}
</script>

<a
	class="row"
	class:child={depth > 0}
	href={isGlass ? undefined : resolve(conversationHref() as '/')}
	data-testid="sidebar-session-card"
	data-session-id={session.sessionId}
	data-depth={depth}
	title={rowTitle()}
	onclick={onRowClick}
>
	<WorkspaceRowItem
		running={session.running}
		browser={isGlass}
		workspace={session.workspace}
		{workspaces}
		label={session.title ?? 'untitled'}
		{scheduled}
		{subagents}
		{depth}
		fork={session.parentSessionId != null && session.origin !== 'subagent' && !isGlass}
	/>
	<!-- The Birth Mark (ADR-0104 D2): the `bot` pill on a bot-born session. Reads
	     session.birthDoor (the registry join) and nothing else — a hand-started
	     bot-ops / bot-coder session carries no door and wears no badge. -->
	<BirthDoorBadge door={session.birthDoor} />
	<!-- The Job Badge (ADR-0026 D2): state ON the owner row, never a new
	     row. The badge's root stops propagation, so a badge or popover
	     click never fires the row's open/replace verbs. -->
	<RowJobBadge sessionId={session.sessionId} />
	<span class="time">{relativeTime(session.updatedAt)}</span>
</a>

<style>
	.row {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		min-width: 0;
		padding: 0.3rem 0.5rem;
		border-radius: 0.375rem;
		/* 11px (2026-11-06 coherence fix, same call as SidebarOpenPanelRows):
		   the row label must match the ghost rows and the panel rows'
		   0.6875rem — the 0.75rem default made the tiers type-incoherent. */
		font-size: 0.6875rem;
		color: var(--color-text-primary, #212529);
		transition: background-color 0.15s ease;
	}

	/* Nested sub-agent row (W4 task 4.1, ADR D6): same anchor grammar,
	   quieter voice — smaller label, same hover/click contract. The row
	   itself never indents (columns after the workspace stay x-aligned
	   across rows); the depth cue is WorkspaceRowItem's branch slot. */
	.row.child :global(.label) {
		font-size: 0.6875rem;
	}

	a.row:hover,
	a.row:focus-visible {
		background: var(--color-surface-hover, #e9ecef);
		outline: none;
	}

	/* Row interior (status glyph, workspace chip, label) lives in
	   WorkspaceRowItem — shared with the panel group since 2026-08-26. */

	.time {
		flex-shrink: 0;
		font-size: 0.625rem;
		color: var(--color-text-muted, #adb5bd);
		font-variant-numeric: tabular-nums;
	}
</style>
