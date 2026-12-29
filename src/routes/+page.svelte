<script lang="ts">
	/**
	 * Workspace route — the floor SHELL (ADR-0019 W3): configure the
	 * floor-registry dep seam once, seed/restore through initFloor,
	 * persist the blob, and render. ALL floor state, mutators, and read
	 * views live in services/panels/{floor-registry,floor-reads} — the
	 * names below are wiring aliases so the markup reads unchanged.
	 */
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import AppSidebar from '$lib/components/common/layout/AppSidebar.svelte';
	import DeadSessionCard from '$lib/components/sessions/DeadSessionCard.svelte';
	import ConversationPanel from '$lib/components/conversation/panel/ConversationPanel.svelte';
	import PromptManagerPanel from '$lib/components/prompt-manager/PromptManagerPanel.svelte';
	import ChordPalette from '$lib/components/panels/ChordPalette.svelte';
	import TerminalDesk from '$lib/components/terminal/TerminalDesk.svelte';
	import { registerJobTabLauncher } from '$lib/services/jobs/follow-client.svelte';
	import BrowserManager from '$lib/components/browser/BrowserManager.svelte';
	import { captureHarnessSessionKey, harnessSessionKey, removeBrowserSlot } from '$lib/services/panels/browser-session-resolver.js';
	import SettingsSkillsPanel from '$lib/components/settings-skills/SettingsSkillsPanel.svelte';
	import PluginManagerPanel from '$lib/components/settings-plugins/PluginManagerPanel.svelte';
	import SettingsEditorPanel from '$lib/components/panels/SettingsEditorPanel.svelte';
	import InjectedDocPanel from '$lib/components/panels/InjectedDocPanel.svelte';
	import WorkspaceExplorerPanel from '$lib/components/workspace-explorer/WorkspaceExplorerPanel.svelte';
	import WorkspaceFilePanel from '$lib/components/workspace-file/WorkspaceFilePanel.svelte';
	// W4 (ADR-0062): the zoom frame lives in the container-base package.
	import { PanelsZoom } from '@deepseek-insight/container-base';
	import PanelColumn from '$lib/components/panels/PanelColumn.svelte';
	import PanelLoupe from '$lib/components/panels/PanelLoupe.svelte';
	import FloorToast from '$lib/components/panels/FloorToast.svelte';
	import FloorStarvedBanner from '$lib/components/panels/FloorStarvedBanner.svelte';
	// W4 (ADR-0062 D6): the rail ships as the package's RailColumn.
	import { RailColumn as StickyColumnContainer } from '@deepseek-insight/container-base';
	import EmptyFloor from '$lib/components/panels/EmptyFloor.svelte';
	import { addPanelFromSidebar } from '$lib/services/panels/panel-registry';
	import { subscribeSessionBorn, type SessionBornFrame } from '$lib/services/terminal/stream-hub.svelte';
	import { subscribeGlassBorn, shouldOpenGlassPanel, type GlassBornFrame } from '$lib/services/browser/born-hub.svelte';
	import { panelHeaderLabel } from '$lib/services/panels/panel-rows';
	import { appConfig } from '$lib/services/config/app-config.svelte';
	import { pagePrefs } from '$lib/services/workspace/page-prefs.svelte';
	import { pageFeeds } from '$lib/services/workspace/page-feeds.svelte';
	import * as floorApi from '$lib/services/panels/floor-registry.svelte';
	import { FloorChord } from '$lib/services/panels/floor-registry/chord.svelte';
	import { DeskMirrors } from '$lib/services/panels/floor-registry/desk-mirrors.svelte';
	import { GlassRestore } from '$lib/services/panels/floor-registry/glass-restore.svelte';
	import { installFloorPersistence, installSeedStrip } from '$lib/services/panels/floor-registry/persistence.svelte';
	import { createSidebarResize } from '$lib/services/panels/floor-registry/sidebar-resize';
	import { mountFloorRegistry, publishWorkspaceContext } from '$lib/services/panels/floor-registry/mount';
	import * as m from '$lib/paraglide/messages';
	import { t } from '$lib/services/locale/locale-state.svelte';
	import { releaseGlasses } from '$lib/services/panels/glass-release.js';
	import {
		agentFor,
		agentLabelFor,
		a2aRowsFor,
		filePanelRoot,
		floorReads,
		panelParentFor,
		panelTitleFor,
		panelWorkspaceFor,
		seedColdOf
	} from '$lib/services/panels/floor-reads.svelte';
	import { loadPanelPrefs, PANEL_WORKSPACE_EXPLORER_WIDTH } from '$lib/utils/panel-prefs';
	import { sanitizeWorkspaceProfile } from '@deepseek-insight/container-base';
	import type { DsiPanelEntry } from '$lib/types';

	// ── Dep seam (one configure, then the machine runs itself) ──────────
	const activeProfile = sanitizeWorkspaceProfile(page.url.searchParams.get('profile') ?? '');
	function seedSessionId(): string | null {
		const fromQuery = page.url.searchParams.get('sessionKey');
		return fromQuery !== null && fromQuery.length > 0 ? fromQuery : null;
	}
	// RCA 2026-10-30 "The Key That Cleaned Itself Away": capture the key NOW,
	// while it is still in the URL — the cleanup $effect below strips it right
	// after hydration, and a later reader (the glass chip-open) must still
	// know whose conversation this page is (ADR-0045 amendment 3 D7).
	// NO restored-blob fallback (retracted same day): the panel blob lives in
	// localStorage, SHARED by every DSI tab — the last saver wins, so a bare
	// reload of X3/X4 read X2's panels and claimed X2's identity (observed:
	// two glasses minted with session-f2c2d33b as owner). The ONLY truthful
	// sources are the deep-link query param (this load) and the per-tab
	// sessionStorage memory the capture keeps (survives F5, dies with tab).
	// A tab that lost its key stays keyless until a fresh GUI deep link.
	captureHarnessSessionKey(seedSessionId());
	const seededInitially = seedSessionId() !== null;
	const seedCold = seedColdOf(page.data);
	pagePrefs.init(activeProfile);
	pagePrefs.installSidebarAutoSave();
	const initialPrefs = loadPanelPrefs(activeProfile);
	let terminalDeskRef: { applyAction: (action: 'new-tab' | 'split-down' | 'clear-tab') => void } | null = $state(null);
	const mirrors = new DeskMirrors();
	floorApi.configureFloorRegistry({
		getLineageFacts: () => floorReads.lineageFacts,
		getMoveFacts: () => floorReads.moveFacts,
		getWorkspaceFor: (sid) => panelWorkspaceFor(sid),
		ensureCold: (sid) => ensureCold(sid),
		rememberEdge: (child, parent) => pageFeeds.rememberEdge(child, parent),
		getPanelWidth: () => pagePrefs.panelWidth,
		setPanelWidthPreset: (w) => (pagePrefs.panelWidth = w),
		setTreePct: (pct) => (pagePrefs.treePct = pct),
		setExplorerHidden: (hidden) => (pagePrefs.explorerHidden = hidden),
		getSettingsHomes: () => appConfig().settingsHomes,
		applyTerminalDeskAction: (a) => terminalDeskRef?.applyAction(a),
		// The Glass Close Ladder (ADR 2026-10-24 D1/D2): the cascade's wire
		// kill — fire-and-forget close per doomed glass; an ok answer prunes
		// the slot entry so the ghost rows drop in the same stroke (D4).
		releaseGlasses: (ids) => void releaseGlasses(ids)
	});
	// Seed resets to one panel; a bare arrival restores the stored blob.
	floorApi.initFloor(
		seededInitially
			? [floorApi.makePanel(seedSessionId()!, seedCold?.agentPreset ?? null)]
			: initialPrefs.panels,
		seededInitially ? null : initialPrefs.selectedPanelId
	);
	if (seededInitially) floorApi.selectPanel(floorApi.floor.panels[0]?.id ?? null);

	// Job Follower Tab (ADR-0035): a roster click with NO terminal panel on
	// the floor LAUNCHES one (the one-live-terminal add grammar) — the desk
	// then registers as the opener and replays the queued request. Without
	// this launcher the click was a silent no-op (RCA 2026-10-21).
	registerJobTabLauncher(() => floorApi.doAdd({ kind: 'terminal' }));
	if (seededInitially && seedCold !== undefined) {
		pageFeeds.primeSeed(seedSessionId()!, seedCold); // full cold props on paint one
	}

	const glassRestore = new GlassRestore();

	// ── Derived reads (template names unchanged) ────────────────────────
	const panels = $derived(floorApi.floor.panels as DsiPanelEntry[]);
	const selectedPanelId = $derived(floorApi.floor.selectedPanelId);
	const selected = $derived(floorApi.floor.selected);
	const loupePanel = $derived(floorApi.floor.loupePanel);
	const conversationPanels = $derived(floorReads.conversationPanels);
	// ADR-0059 D1: the wire fetcher arms the ledger-birth watcher — a dead
	// panel whose reserved session is born self-heals (clear + cold re-run).
	pageFeeds.installFeeds(() => conversationPanels.map((p) => p.sessionId), (id) => floorApi.fetchColdFromWire(id));

	async function ensureCold(sessionId: string): Promise<void> {
		await pageFeeds.runCold(sessionId, floorApi.fetchColdFromWire);
	}

	// ── Persistence (R2: one effect, every change) + seed strip (R1) ────
	// The browser panel's floor slot rides localStorage (the blob does not
	// persist the browser species) — the boot auto-restore pins to it.
	glassRestore.install();
	installFloorPersistence({ profile: activeProfile, panels: () => panels, selectedPanelId: () => selectedPanelId, mirrors });
	installSeedStrip(seededInitially);

	// ── App sidebar (layout state page-owned in pagePrefs) ──────────────
	let pageRoot = $state<HTMLElement | null>(null);
	let floorEl = $state<HTMLElement | null>(null);
	function toggleSidebar(): void {
		pagePrefs.sidebarCollapsed = !pagePrefs.sidebarCollapsed;
	}
	const sidebarResize = createSidebarResize();

	const floorChord = new FloorChord({ mirrors, toggleSidebar });

	/**
	 * The Desk That Opens Itself (ADR 2026-11-29 D1/D3): the PAGE's own ear for
	 * wire births. Registered at floor mount, so a mint that asked to be shown
	 * ("desk: new-tab | split-down") is heard by every live page whatever
	 * panels it holds. The rule:
	 *  - headless birth (no deskIntent) -> nothing (Headless Split D2);
	 *  - NO terminal panel mounted -> the one door a panel walks through,
	 *    addPanelFromSidebar({ kind: 'terminal', action }); the desk that
	 *    mounts adopts the newborn through its rebuild ladder. A false
	 *    return (floor not mounted) is ignored - the intent persists in the
	 *    registry for the next mount;
	 *  - a desk IS mounted -> nothing to forward: the desk's own born listener
	 *    adopts the session live, display-first (one tab). Forwarding to
	 *    applyTerminalDeskAction would MINT a second session (applyAction is
	 *    mintSession()), the double tab the ADR forbids - so the page never
	 *    does it.
	 * The opener never writes desk tabs and never touches the baton.
	 */
	function onSessionBorn(frame: SessionBornFrame): void {
		if (frame.deskIntent !== 'new-tab' && frame.deskIntent !== 'split-down') return;
		if (terminalDeskRef) return; // mounted desk: its own adoptBorn handles the birth
		addPanelFromSidebar({ kind: 'terminal', action: frame.deskIntent });
	}

	/**
	 * The Glass That Announces Itself (ADR 2026-11-30 D3/D4/D5): the page's ear
	 * for GLASS births. The rule (all gated through the pure shouldOpenGlassPanel):
	 *  - no ownerSessionId -> ignore (headless/invisible stays invisible, D5);
	 *  - a browser panel with openedBy === ownerSessionId already on the floor
	 *    -> ignore (D4 dedup — keyed by openedBy, never "any browser panel");
	 *  - the owner conversation not live on this floor -> ignore (D5);
	 *  - else open via floorApi.openBrowserPanel — the same call shape the chip
	 *    flow produces — carrying openedBy: ownerSessionId and NO session id:
	 *    the panel's mount flow attaches to the newborn glass, the page never
	 *    writes registry ids into panel state.
	 */
	function onGlassBorn(frame: GlassBornFrame): void {
		const ownSessions = floorApi.floor.panels
			.filter((p) => p.kind === 'conversation')
			.map((p) => (p as { sessionId: string }).sessionId);
		const pageKey = harnessSessionKey();
		if (pageKey) ownSessions.push(pageKey);
		if (!shouldOpenGlassPanel(frame, ownSessions, floorApi.floor.panels)) return;
		// ADR-0087 D1: the panel's openedBy carries the SAME match key the rule
		// used (conversation translation ?? owner id) — the D4 dedup compares
		// like with like on the next birth.
		floorApi.openBrowserPanel(undefined, false, undefined, frame.conversationId ?? frame.ownerSessionId, undefined);
	}
	
	// ── Mount: register registry actions + publish workspace context ────
	// Each register* takes its own handler type; a zipped
	// registrations/handlers forEach cannot correlate the arrays' element
	// types (TS union parameter), so registrations are made explicitly and
	// the tuple below serves only the null-clearing destroy loop.
	onMount(() => {
		// ADR-0065 5.1/D10: the panel registry console, DEV builds ONLY —
		// the dynamic import sits behind the static DEV guard so the prod
		// bundle carries neither the module nor this wiring (5.1-T strip).
		if (import.meta.env.DEV) {
			void import('$lib/dev/panel-debug-global').then((m) => m.installPanelDebugGlobal());
		}
		// D17: the chord hears keys in the CAPTURE phase — bubble-phase
		// svelte:window is blind behind leaf stopPropagation (xterm ate the
		// armed chord's t, operator report + CDP probe 2026-10-31).
		floorChord.attach();
		const unmount = mountFloorRegistry({ summonGlass: (glass, opts) => glassRestore.summon(glass, opts) });
		// The page's births ear (ADR 2026-11-29 D1) - the hub stays open for it
		// from floor mount (births-only: ids=[] + born=1), closed by the teardown.
		const offSessionBorn = subscribeSessionBorn(onSessionBorn);
		// The glass-births ear (ADR 2026-11-30 D2/D3) - its own refcounted hub
		// (module isolation from the terminal hub), closed by the same teardown.
		const offGlassBorn = subscribeGlassBorn(onGlassBorn);
	publishWorkspaceContext(activeProfile);
		return () => {
			// Registry lifecycle (commitment 8): invoke-after-destroy → false.
			offSessionBorn();
			offGlassBorn();
			floorChord.detach();
			unmount();
		};
	});
</script>

<svelte:window
	onmousemove={(e) => {
		// The Drag Frame ADR 2026-10-27: coalesce the floor drag to ONE
		// width write per animation frame (mousemove outruns the display).
		floorApi.onPanelWindowMouseMoveCoalesced(e);
	}}
	onmouseup={() => {
		floorApi.onPanelWindowMouseUp();
	}}
/>

<!-- The armed chord's face (D16/D18): centered view over route chord
	state; the 10s idle decay lives in the palette and resets the chord here. -->
	<ChordPalette
	open={floorChord.chord.armed}
	rows={floorChord.paletteRows()}
	since={floorChord.chord.since}
	prefix={floorChord.chord.prefix}
	onexpire={() => floorChord.expire()}
/>

<svelte:head>
	<!-- i18n-skip: brand, never translated -->
	<title>Workspace — deepseek-insight</title>
</svelte:head>

{#snippet sidebarRail()}
	<!-- One rail component, two hosts (OCI railColumn snippet pattern):
	     the SAME markup renders beside the floor (standalone — owns its
	     width wrapper + gutter) or inside StickyColumnContainer (embedded
	     — the column owns both). Re-homing swaps the host site, so the
	     rail re-mounts — harmless: its only local state (the session
	     filter) re-seeds from session-filter-prefs, a persisted pref. -->
	<AppSidebar
		profile={activeProfile}
		collapsed={pagePrefs.sidebarCollapsed}
		width={pagePrefs.sidebarWidth}
		embedded={floorReads.sidebarInZoom}
		currentSessionId={selected?.kind === 'conversation' ? selected.sessionId : ''}
		paneledSessionIds={conversationPanels.map((p) => p.sessionId)}
		captureContainer={pageRoot}
		trayContainer={floorEl}
		glassRows={floorReads.spineGlassRows}
		bind:panelWidth={pagePrefs.panelWidth}
		bind:zoom={pagePrefs.zoom}
		onresizeall={floorApi.resizeAll}
		onToggleCollapse={toggleSidebar}
		onResizeStart={(e) => sidebarResize.start(e)}
	/>
{/snippet}

<!-- The per-panel body ladder, ONE source for TWO render sites (The
     Panel Loupe ADR D7, 2026-09-04): the column renders it with the
     floor's panel id; the loupe renders the SAME ladder with
     `floorPanelId = null` — ConversationPanel's documented outside-floor
     shape (D3), so the lens's /new reports it cannot run here instead of
     editing the floor slot. Everything else — the dead card, the cold
     full-props mount, the onNeedCold mount — is byte-identical at both
     sites. -->
{#snippet panelBody(panel: DsiPanelEntry, floorPanelId: string | null, hostClose?: () => void)}
	{#if panel.kind === 'terminal'}
		<!-- Terminal branch (Web Terminal spec Wave 5) — kind switches before
		     the session path: a terminal slot has no session. The content
		     self-gates on terminal.enabled and owns its whole lifecycle. -->
		<div class="panel-manager-body" data-testid="panel-terminal">
			<!-- The desk (Terminal Desk ADR D1, Wave 2): tabs + rows in the ONE
			     terminal slot. Shell exit (its LAST shell) auto-closes the panel
			     the same way the header × did pre-desk. -->
			<!-- Zoom only on the FLOOR site — the loupe renders the same
			     snippet OUTSIDE the transform (its own mount site), where
			     the pocket must not engage. -->
			<TerminalDesk
				bind:this={terminalDeskRef}
				restored={panel.desk ?? null}
				zoom={floorPanelId ? pagePrefs.zoom : 1}
				onMirror={(m) => mirrors.publish(panel.id, m)}
				onShellExit={() => floorApi.removePanel(panel.id)}
			/>
		</div>
	{:else if panel.kind === 'browser'}
		<!-- Browser branch (The Glass Browser spec W2, ADR-0029 D4). The
		     header 🗑 (BrowserClosed, Glass Close Ladder Amendment 1,
		     2026-10-24 operator ruling) is a FULL CLOSE — same as a
		     close-panel: the wire session is killed (releaseGlasses → the
		     registry's idempotent close, slot pruned on ok) AND the panel
		     leaves the floor. The old fold (ADR-0037 D1) is retired on
		     this surface. -->
		<BrowserManager
			browserSessionId={'browserSessionId' in panel ? panel.browserSessionId : undefined}
			onclose={() => {
				if ('browserSessionId' in panel && panel.browserSessionId) {
					void releaseGlasses([panel.browserSessionId]);
				}
				floorApi.removePanel(panel.id);
			}}
			openedBy={panel.openedBy}
			headedOpen={'headedOpen' in panel ? panel.headedOpen === true : false}
			parentTitle={panel.openedBy ? (panelTitleFor(panel.openedBy) ?? panel.openedBy) : null}
			depth={panel.openedBy ? (floorReads.lineageFacts.depthById.get(panel.openedBy) ?? 0) : 0}
			onsession={(id) => floorApi.setBrowserSessionId(panel.id, id)}
			onclosed={() => {
				// The Glass Close Ladder (ADR 2026-10-24 D4): the touch answered
				// 409 CLOSED — prune the slot entry so the ghost rows drop in
				// the same stroke, no reload.
				if ('browserSessionId' in panel && panel.browserSessionId) {
					removeBrowserSlot(panel.browserSessionId);
				}
			}}
		/>
	{:else if panel.kind === 'injected-doc'}
		<!-- Injected-doc branch (Loadinjected ADR D1/D2): the kind's SINGLE
		     floor content — extension-routed Markdown / Monaco readOnly over
		     the LOGGED payload, resolved from this conversation's transcript
		     snapshot (the floor's cold seed; no fetch). Root-scoped Escape +
		     onclose per the manager/settings embedding rule. -->
		<div class="panel-manager-body">
			<InjectedDocPanel
				sourceSessionId={panel.sourceSessionId}
				displayPath={panel.displayPath}
				entries={pageFeeds.coldCache[panel.sourceSessionId]?.entries ?? []}
				onclose={hostClose ?? (() => floorApi.removePanel(panel.id))}
			/>
		</div>
	{:else if panel.kind === 'prompt-manager'}
		<!-- Manager branch (ADR D6/D8) — KIND SWITCHES BEFORE THE SESSION
		     PATH: a manager slot has no session, so the dead/cold ladder
		     below is unreachable for it by type. The EMBEDDED host (W4):
		     root-scoped Escape (D3 — two managers close independently),
		     edit pair portaled under document.body (BC-7 — unscaled under
		     zoom), --mgr-bleed matched to the scroll box's padding, and
		     onclose removing the slot (the sidebar row leaves with it).
		     onchanged stays a lazy no-op (ADR fact 9: the strip refetches
		     on its next trigger, never eagerly). hostClose: in the lens the
		     content's close closes the LENS copy — the host decides what
		     close means (The Loupe for Every Panel, 2026-09-08). -->
		<div class="panel-manager-body" data-testid="panel-manager">
			<PromptManagerPanel
				onclose={hostClose ?? (() => floorApi.removePanel(panel.id))}
				escapeScope="root"
				host="panel"
			/>
		</div>
	{:else if panel.kind === 'plugin-rack'}
		<!-- Plugin-rack branch (The Plugin Rack ADR, 2026-09-27, D1):
		     the content owns its fetches (/api/plugins); close is
		     PanelColumn's chrome — the rack takes no onclose. -->
		<div class="panel-manager-body" data-testid="panel-plugins">
			<PluginManagerPanel
				refreshToken={panel.refresh ?? 0}
				initialTab={panel.tab ?? 'install'}
				ontabchange={(v) => floorApi.setRackTab(panel.id, v)}
			/>
		</div>
	{:else if panel.kind === 'skill-shelf'}
		<!-- Skill-shelf branch (The Skill Shelf ADR, 2026-09-20, D1): the
		     content owns its fetches (/api/skills); close is PanelColumn's
		     chrome — the shelf takes no onclose (2026-09-21). -->
		<div class="panel-manager-body" data-testid="panel-skills">
			<SettingsSkillsPanel
				refreshToken={panel.refresh ?? 0}
				initialTab={panel.tab ?? 'install'}
				initialCollapsed={panel.collapsed ?? null}
				initialSearch={panel.searchQ ?? ''}
				initialReload={panel.reload ?? null}
				ontabchange={(v) => floorApi.setShelfTab(panel.id, v)}
				oncollapsedchange={(ids) => floorApi.setShelfCollapsed(panel.id, ids)}
				onsearchchange={(q) => floorApi.setShelfSearch(panel.id, q)}
				onreloadchange={(r) => floorApi.setShelfReload(panel.id, r)}
			/>
		</div>
	{:else if panel.kind === 'settings-editor'}
		<!-- Settings branch (Settings Panel ADR D3/D6, 2026-09-07): same
		     embedding rule as the manager — root-scoped Escape, onclose
		     removing the slot, the content owns its fetches (/api/settings). -->
		<div class="panel-manager-body" data-testid="panel-settings">
			<SettingsEditorPanel target={panel.target} onclose={hostClose ?? (() => floorApi.removePanel(panel.id))} />
		</div>
	{:else if panel.kind === 'workspace-explorer'}
		<!-- Explorer branch (Workspace Explorer ADR D2): the LIVE tree —
		     the panel fetches its own levels over the HTTP route and owns
		     that cache; the owner owns expanded (persisted) and the
		     open-file intent (W4). -->
		<WorkspaceExplorerPanel
			sessionId={panel.sessionId}
			root={panel.root}
			home={panel.home}
			expanded={panel.expanded}
			tab={panel.tab ?? 'explorer'}
			onToggle={(path) => floorApi.toggleExplorerPath(panel.id, path)}
			onOpenFile={(path) => {
				if (panel.home !== undefined) {
					floorApi.openExplorerTab(panel.id, path);
					return;
				}
				if (panel.sessionId !== null) floorApi.openWorkspaceFile(panel.sessionId, path);
			}}
			onCollapseAll={() => floorApi.collapseExplorerPaths(panel.id)}
			onTabChange={(tab) => floorApi.setExplorerTab(panel.id, tab)}
			collapsedRepos={panel.collapsedRepos ?? []}
			onToggleRepo={(repoRel) => floorApi.toggleExplorerRepo(panel.id, repoRel)}
			onCollapseAllRepos={(repos) => floorApi.collapseExplorerRepos(panel.id, repos)}
			treePct={pagePrefs.treePct}
			onTreePctChange={(pct) => floorApi.setExplorerTreePct(panel.id, pct)}
			explorerHidden={pagePrefs.explorerHidden}
			ontoggleexplorer={() => floorApi.setExplorerHidden(panel.id, !pagePrefs.explorerHidden)}
			pendingOpenFile={floorApi.floor.pendingFileIntents[panel.id] ?? null}
			onPendingOpenConsumed={(nonce) => floorApi.consumeFileIntent(panel.id, nonce)}
			pendingOpenFolder={floorApi.floor.pendingFolderIntents[panel.id] ?? null}
			revealedFolder={panel.revealedFolder ?? null}
			onFolderConsumed={(nonce) => floorApi.consumeFolderIntent(panel.id, nonce)}
			openTabs={panel.openTabs ?? []}
			activeFile={panel.activeFile ?? null}
			onOpenTab={(path) => floorApi.openExplorerTab(panel.id, path)}
			onCloseTab={(path) => floorApi.closeExplorerTab(panel.id, path)}
			onActivateTab={(path) => floorApi.activateExplorerTab(panel.id, path)}
		/>
	{:else if panel.kind === 'workspace-file'}
		<!-- File branch (Workspace Explorer W4, ADR D2): the LIVE file —
		     the panel fetches its own content over the HTTP route; root
		     feeds the copy fallback from its explorer / the session row. -->
		<WorkspaceFilePanel
			sessionId={panel.sessionId}
			path={panel.path}
			root={filePanelRoot(panel.sessionId)}
			view={panel.view ?? 'edit'}
			onviewchange={(v) => floorApi.setFileView(panel.id, v)}
			onclose={() => floorApi.removePanel(panel.id)}
		/>
	{:else if panel.kind === 'conversation'}
		{@const p = panel}
		{#key p.sessionId}
			{#if pageFeeds.deadSessions[p.sessionId]}
				<!-- Born-Late Panel (ADR-0059 T3): the dead card is one owned
				     component; the retry rides the route's wire fetcher. -->
				<DeadSessionCard
					failure={pageFeeds.deadSessions[p.sessionId]}
					onretry={() => void pageFeeds.retryDead(p.sessionId, (id) => floorApi.fetchColdFromWire(id))}
					onclose={() => floorApi.removePanel(p.id)}
				/>
			{:else if pageFeeds.coldCache[p.sessionId]}
				{@const cold = pageFeeds.coldCache[p.sessionId]!}
				<ConversationPanel
					panelId={floorPanelId}
					sessionId={p.sessionId}
					onFileLink={(href) => void floorApi.openFileLinkFromMarkdown(p.sessionId, href)}
					onFileOpen={(path) => void floorApi.openFileLinkFromMarkdown(p.sessionId, path)}
					title={panelTitleFor(p.sessionId)}
					workspace={panelWorkspaceFor(p.sessionId)}
					workspaces={floorReads.spineWorkspaces}
					agent={agentFor(p)}
					agentDisplay={agentLabelFor(p)}
					subagent={floorReads.lineageFacts.subagentIds.has(p.sessionId)}
					depth={floorReads.lineageFacts.depthById.get(p.sessionId) ?? 0}
					parentSessionId={panelParentFor(p.sessionId)}
					entries={cold.entries}
					lastSeq={cold.lastSeq}
					running={cold.running}
					hasMore={cold.hasMore}
					pendingAnswers={cold.pendingAnswers}
					settledAnswers={cold.settledAnswers}
					permission={cold.permission}
					imageLimits={cold.imageLimits ?? undefined}
					knobEvents={cold.knobEvents}
					deliverables={cold.deliverables}
					a2aRows={a2aRowsFor(p.sessionId)}
					a2aTitles={floorReads.spineTitles}
					onOpenExplorer={floorApi.openWorkspaceExplorer}
					onOpenBrowser={floorReads.lineageFacts.subagentIds.has(p.sessionId) ? undefined : ((shift: boolean) => floorApi.openBrowserPanel(undefined, false, undefined, p.sessionId, undefined, shift))}
					focusComposer={p.id === floorApi.floor.focusComposerId}
					oncomposerfocus={() => floorApi.clearFocusComposer()}
					focused={p.id === selectedPanelId}
				/>
			{:else if pageFeeds.coldInFlight.has(p.sessionId)}
				<div class="panel-loading" data-testid="panel-loading">Loading…</div>
			{:else}
				<ConversationPanel
					panelId={floorPanelId}
					sessionId={p.sessionId}
					onFileLink={(href) => void floorApi.openFileLinkFromMarkdown(p.sessionId, href)}
					onFileOpen={(path) => void floorApi.openFileLinkFromMarkdown(p.sessionId, path)}
					title={panelTitleFor(p.sessionId)}
					workspace={panelWorkspaceFor(p.sessionId)}
					workspaces={floorReads.spineWorkspaces}
					agent={agentFor(p)}
					agentDisplay={agentLabelFor(p)}
					subagent={floorReads.lineageFacts.subagentIds.has(p.sessionId)}
					depth={floorReads.lineageFacts.depthById.get(p.sessionId) ?? 0}
					parentSessionId={panelParentFor(p.sessionId)}
					lastSeq={-1}
					running={false}
					a2aRows={a2aRowsFor(p.sessionId)}
					a2aTitles={floorReads.spineTitles}
					onNeedCold={(sid) => void ensureCold(sid)}
					onOpenExplorer={floorApi.openWorkspaceExplorer}
					onOpenBrowser={floorReads.lineageFacts.subagentIds.has(p.sessionId) ? undefined : ((shift: boolean) => floorApi.openBrowserPanel(undefined, false, undefined, p.sessionId, undefined, shift))}
					focusComposer={p.id === floorApi.floor.focusComposerId}
					oncomposerfocus={() => floorApi.clearFocusComposer()}
					focused={p.id === selectedPanelId}
				/>
			{/if}
		{/key}
	{/if}
{/snippet}

<div class="flex h-dvh conversation-page" bind:this={pageRoot}>
	{#if !floorReads.sidebarInZoom}
		<!-- Standalone rail: placement 'none', or 'panels-zoom' collapsed
		     (the 34px stub always renders beside the floor — OCI parity). -->
		{@render sidebarRail()}
	{/if}

	<!-- The floor wrapper: PanelsZoom's layout slot (flex:1 moves here;
	     the viewport fills it) and the tray canvas-copy's capture target
	     (bind:this → trayContainer down through AppSidebar into the
	     sidebar-hosted ControlBar, 2026-10-22). -->
	<div class="floor" bind:this={floorEl}>
		<!-- ADR-0152 D3: the starvation banner, above the panel columns —
		     renders ONLY while a live conversation poll starved. -->
		<FloorStarvedBanner />
		<!-- railWidth rides the zoom frame's geometry fingerprint: mounting,
		     unmounting, or resizing the in-zoom rail re-measures the frame
		     (OCI `leading ? railWidth : ''`). -->
		<PanelsZoom zoom={pagePrefs.zoom} {panels} railWidth={floorReads.sidebarInZoom ? pagePrefs.sidebarWidth : null} {selectedPanelId}>
		{#if floorReads.sidebarInZoom}
			<!-- Leading sticky column (OCI StickyColumnContainer): the rail
			     scales with zoom and scrolls with the row; its trailing
			     gutter exists only while panel columns follow. -->
			<StickyColumnContainer
				width={pagePrefs.sidebarWidth}
				label={t(m.resizeSidebar)}
				showGutter={panels.length > 0}
				onResizeStart={(e) => sidebarResize.start(e)}
			>
				{@render sidebarRail()}
			</StickyColumnContainer>
		{/if}
		{#each panels as panel, index (panel.id)}
				<PanelColumn
					{panel}
					{index}
					selected={panel.id === selectedPanelId}
					widthBadge={floorReads.badgeByPanelId.get(panel.id) ?? null}
					copyValue={panel.kind === 'workspace-file'
						? filePanelRoot(panel.sessionId).replace(/\/+$/, '') + '/' + panel.path
						: undefined}
					canMoveLeft={(floorReads.rowFactsByPanelId.get(panel.id)?.canMoveUp) ?? index > 0}
					canMoveRight={(floorReads.rowFactsByPanelId.get(panel.id)?.canMoveDown) ?? index < panels.length - 1}
					onremove={(opts) => floorApi.removePanel(panel.id, { family: opts?.shiftKey !== true })}
					onactivate={() => floorApi.selectPanel(panel.id)}
					onloupe={() => floorApi.openLoupe(panel.id)}
				>
					{@render panelBody(panel, panel.id)}
				</PanelColumn>
			{/each}
	</PanelsZoom>
	<!-- The empty floor centers over the whole floor, NOT inside the zoom
	     row (the row is width: max-content, so a 100%-wide child there
	     collapses to its own text width and cannot center). -->
	{#if panels.length === 0}
		<EmptyFloor />
	{/if}
	</div>

	{#if loupePanel !== null}
		<!-- The loupe at the route root, OUTSIDE .floor (The Panel Loupe
		     ADR D2): the DOM portals to document.body regardless — the
		     mount site keeps the component out of the zoom transform's
		     subtree. One loupe, never persisted (D5): Escape/mask/× clear
		     loupePanelId; closing the louvered panel from the floor clears
		     it through floorApi.clearLoupeIfGone. ANY kind lenses (The Loupe for
		     Every Panel, 2026-09-08): the header rides the panel's label
		     variant, and the body snippet's hostClose makes the content's
		     close close the LENS copy, never the floor slot. -->
		<PanelLoupe
			panelId={loupePanel.id}
			sessionId={loupePanel.kind === 'conversation' ? loupePanel.sessionId : ''}
			label={panelHeaderLabel(loupePanel)}
			onclose={floorApi.closeLoupe}
		>
			{@render panelBody(loupePanel, null, floorApi.closeLoupe)}
		</PanelLoupe>
	{/if}

	<FloorToast toast={floorApi.floor.toast} ondismiss={floorApi.dismissFloorToast} />
</div>

<style>
	.conversation-page {
		/* Three-State Lamp (ADR-0023): the floor rides the token layer */
		background-color: var(--color-surface);
	}
	/* Embedded manager host (W4, ADR D8): the slot's scroll box — the
	   column gives the width, this box owns the vertical scroll the
	   modal got from .mgr-modal's overflow. NO padding: this host never
	   carries a session (the kind switch above guarantees it), and the
	   manager's own chrome pads its content; --mgr-bleed: 0 keeps the
	   sticky-header bleed aligned with the zero padding. */
	.panel-manager-body {
		height: 100%;
		overflow-y: auto;
		padding: 0;
		font-size: 0.8125rem;
		--mgr-bleed: 0rem;
	}
	/* Floor wrapper — takes over PanelsZoom's row slot (flex:1) and
	   hands the height down (the viewport fills it); bind:this makes it
	   the tray canvas-copy's capture target. */
	.floor {
		position: relative;
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		min-height: 0;
	}

	.panel-loading {
		display: flex;
		align-items: center;
		justify-content: center;
		height: 100%;
		color: var(--color-text-secondary, #6c757d);
		font-size: 0.875rem;
	}
</style>
