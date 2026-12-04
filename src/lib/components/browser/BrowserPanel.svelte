<!--
	BrowserPanel — the glass (The Glass Browser spec Wave 2, task 2.1;
	ADR-0029 D1/D3/D6/D8). A dumb canvas over the session's CDP screencast:
	frames arrive on SSE (/api/browser/[id]/stream), operator input is
	scaled (displayed ÷ viewport, D6), coalesced per animation frame, and
	POSTed to /api/browser/[id]/input. panel-close is the OWNER-RELEASE
	(D8): it POSTs /api/browser/[id]/close — killing the browser — then
	reports upward so the floor removes the panel. Terminal-transport
	parody by design (EventSource + POST, the Terminal KB shape).
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { t } from '$lib/services/locale/locale-state.svelte';
	import * as m from '$lib/paraglide/messages';
	import { harnessSessionKey, persistId } from '$lib/services/panels/browser-session-resolver.js';
	import BrowserHeader from './BrowserHeader.svelte';
	import BrowserContent from './BrowserContent.svelte';
	import BrowserTab from './BrowserTab.svelte';
	import BrowserNew from './buttons/BrowserNew.svelte';
	import BrowserProvenance from './BrowserProvenance.svelte';
	// glass-tab-ids Task 4: the omnibox speaks the SAME grammar as the wire
	// door — one parser, two doors (src/lib/browser/tab-grammar.ts).
	import { parseTabCommand } from '$lib/browser/tab-grammar.js';
	// wire clipboard + input mirror live in controller/input-mirror.svelte.ts
	import { ViewportFollow } from './controller/viewport-follow.svelte';
	import { ZoomControl } from './controller/zoom-control.svelte';
	import { ProxyVerbs } from './controller/proxy-verbs.svelte';
	import { InputMirror } from './controller/input-mirror.svelte';
	import { GlassSession } from './controller/glass-session.svelte';

	let {
		/** The browser-session registry id; undefined = this panel OPENS the
		 *  session on mount (the singleton panel's cold shape). */
		browserSessionId = undefined,
		/** Fold callback (ADR-0037 D1): the header ✕ — removePanel only. */
		onclose,
		/** The death notice (Glass Close Ladder ADR 2026-10-24 D4): a touch
		 *  answered 409 CLOSED — the session is gone. The panel never kills
		 *  and never prunes; it only reports so the route can prune. */
		onclosed,
		/** Test seam: base URL for the API (e2e runs same-origin; default ''). */
		apiBase = '',
		/** Provenance (ADR-0036 D3): the opener session's id, its live spine
		 *  title, and the opener's lineage depth — the lineage chip's facts.
		 *  openedBy absent (ControlBar open) means NO chip, honestly. */
		openedBy = undefined,
		headedOpen = false,
		parentTitle = null,
		depth = 0,
		onsession,
	}: {
		browserSessionId?: string | undefined;
		onclose?: () => void;
		onclosed?: () => void;
		apiBase?: string;
		openedBy?: string | undefined;
		/** ADR-0046 D0 - the Shift+Click intent from the chip; rides the
		 *  open POST as headedOpen. Never set by re-bind/restore. */
		headedOpen?: boolean;
		parentTitle?: string | null;
		depth?: number;
		onsession?: (id: string) => void;
	} = $props();

	let sessionId = $state<string | null>(null);
	let canvas: HTMLCanvasElement | null = $state(null);
	let wrap: HTMLDivElement | null = $state(null);
	let closing = $state(false);
	/** Proxy verbs (ADR-0031 D1/D2): the panel ACTS on the header's
	 *  intent — one in-flight guard for the whole proxy row, history
	 *  bounds from the last navigate answer (the documented give-up). */
	let header: { clearInput(): void; setOmniboxValue(v: string): void } | null = $state(null);
	const SEARCH_URL = 'https://www.google.com/search?q=';
	/** glass-tab-ids Task 4: the focused tab's URL IS the omnibox hint, but
	 *  a 2000-char SPA URL would eat the strip — truncate the hint at 64. */
	const OMNIBOX_PLACEHOLDER_MAX = 64;
	/** The omnibox placeholder: the ACTIVE tab's URL (64-char truncated) when
	 *  one is active; the localized "Search or type a URL" when none is.
	 *  Empty OR about:blank (any case, optional fragment suffix like
	 *  'about:blank#blocked') is NO URL — a fresh tab must show the
	 *  original placeholder, not the blank URL. */
	// Focus polish round 2 (operator live report): a FRESH tab's birth page is
	// a data: URL (the registry's 'Glass Browser — waiting' page), so the whole
	// data: family counts as NO URL — the placeholder falls back to 'Search or
	// type a URL', and the copy-URL icon stays disabled.
	function isNoUrl(u: string): boolean {
		const s = u.toLowerCase();
		return !s || s === 'about:blank' || s.startsWith('about:blank#') || s.startsWith('data:');
	}
	const omniboxPlaceholder = $derived.by(() => {
		const act = session.tabs.find((tb) => tb.active);
		const url = act?.url ?? '';
		if (isNoUrl(url)) return t(m.browserUrlPlaceholder);
		return url.length > OMNIBOX_PLACEHOLDER_MAX ? url.slice(0, OMNIBOX_PLACEHOLDER_MAX) : url;
	});
	/** The tab strip's overflow container — bound for STRIP-LOCAL reveal
	 *  scrolls (2026-10-28): scrollIntoView's ancestor walk reached the
	 *  floor's panels-viewport and stole the operator's selection-follow. */
	let stripEl = $state<HTMLElement | undefined>(undefined);
	// The machines (ADR-0019 shell standard, ADR-0020 shape): per-mount
	// controllers built with LIVE getters — the shell is the only place two
	// machines meet, and it owns the state they read.
	const viewportFollow = new ViewportFollow(() => wrap, () => sessionId, () => apiBase);
	const session = new GlassSession(
		() => wrap,
		() => canvas,
		() => sessionId,
		() => apiBase,
		() => viewportFollow.measure(),
		() => viewportFollow.sync(),
		() => viewportFollow.resetPosted(),
		() => onclosed?.()
	);
	const zoomControl = new ZoomControl(() => sessionId, () => apiBase);
	const proxyVerbs = new ProxyVerbs(() => sessionId, () => apiBase, () => header, () => focusedTab?.targetId, dead);
	const mirror = new InputMirror(
		() => wrap,
		() => sessionId,
		() => apiBase,
		() => session.viewport,
		(body) => proxyVerbs.proxy(body),
		(url) => session.openTab(url),
		dead
	);

	/** Focus polish 2026-10-28: the FOCUSED tab's facts for the header's
	 *  prefix copy-URL icon (null = no real URL — the isNoUrl guard, so an
	 *  empty/about:blank tab disables the copy) and the info line's
	 *  '{sessionTitle} | {tab title}' suffix (FULL text; CSS truncates). */
	const focusedTab = $derived(session.tabs.find((tb) => tb.active) ?? null);
	const focusedTitle = $derived(focusedTab?.title ?? '');
	const focusedUrl = $derived(focusedTab && !isNoUrl(focusedTab.url) ? focusedTab.url : null);

	/** The death seam (Glass Close Ladder ADR 2026-10-24 D4) — every machine's "the
	 *  session is gone" lands here: close the SSE, set the lamp closed, report
	 *  upward only when the caller saw the owner-RELEASE (409). */
	function dead(notify: boolean): void {
		session.markClosed();

		if (notify) onclosed?.();
	}

	/** A prop-seeded session is persisted too, so the NEXT reload re-binds
	 *  to it instead of opening a twin (ADR-0030 D1). */
	function persistSeeded(id: string): void {
		persistId(id);
	}

	/** The strip ✕ and the omnibox close verb: the menu is the mirror's, the
	 *  tab is the session's. */
	function ctxCloseTab(targetId: string): Promise<void> {
		mirror.ctxClose();
		return session.closeTab(targetId);
	}

	// Alt+N tab focus (glass-tab-ids, fix round 1): WINDOW-level owner via
	// <svelte:window> — keyboard events reach the canvas onKey only while the
	// mirror canvas holds focus, and operators' focus lives on the strip/UI,
	// so the panel shortcut must bind wherever focus is (chrome semantics).
	// Panel shortcut ALWAYS wins while the panel is mounted; the combo is
	// never forwarded to the glass page. The canvas onKey path deliberately
	// carries NO Alt-digit arm — single owner prevents double activation.
	// Match on event.code (Digit1..Digit9), NOT event.key: macOS Option-key
	// char remapping would break key matching. N is strip POSITION; Alt+0
	// arms the LAST tab; an empty slot is a no-op.
	function onWindowKey(e: KeyboardEvent): void {
		if (!e.altKey) return;
		const m = /^Digit([0-9])$/.exec(e.code);
		if (!m) return;
		e.preventDefault();
		e.stopPropagation();
		const n = Number(m[1]);
		const target = n === 0 ? session.tabs.at(-1)?.targetId : session.tabs[n - 1]?.targetId;
		if (target) {
			void session.activateTab(target);
		}
		// always consumed — never forwarded to the page
	}
	/** The canvas key relay lives in the mirror; the shell keeps the name
	 *  (the window-level Alt+N owner above is the only other key path). */
	function onKey(e: KeyboardEvent): void {
		mirror.onKey(e);
	}

	/** A URL/search phrase is a URL when the route would take it verbatim;
	 *  anything else rides the search engine (ADR-0031 D2). glass-tab-ids
	 *  Task 4 adds the dotted-host arm: "example.com" navigates, it does not
	 *  search (the same shape the tab-grammar parser accepts after "glass"). */
	function toTarget(text: string): string {
		return /^[a-z][a-z0-9+.-]*:\/\/|^data:text\/html/.test(text) || /^([^\s/]+\.[^\s/]{2,})$/.test(text)
			? text
			: SEARCH_URL + encodeURIComponent(text);
	}

	/** glass-tab-ids Task 4: the omnibox speaks tab grammar. A parsed command
	 *  acts (open/focus/close/query-active); anything the parser passes over
	 *  falls through to the classic URL-or-search split in the ACTIVE tab.
	 *  tabId→targetId resolution is PANEL-LOCAL — read off the tabs payload
	 *  the strip poll already holds; no server round-trip resolves it. */
	async function handleOmniboxSubmit(text: string): Promise<void> {
		const cmd = parseTabCommand(text);
		if (cmd.kind === 'open') {
			// "glass <url>" opens verbatim; "glass <text>" opens the engine.
			await session.openTab(cmd.url ?? SEARCH_URL + encodeURIComponent(cmd.text ?? ''));
			return;
		}
		if (cmd.kind === 'focus') {
			const target = session.tabs.find((tb) => tb.tabId === cmd.tabId)?.targetId;
			if (!target) {
				console.warn('[browser-panel] omnibox: no tab tab:' + cmd.tabId);
				return; // never navigate on an unknown ordinal
			}
			await session.activateTab(target);
			// "reuse tab:N <url>": navigate AFTER the focus lands (proxy acts
			// on the session's active target, which the activate just set).
			if (cmd.url) await proxyVerbs.proxy({ url: toTarget(cmd.url) });
			return;
		}
		if (cmd.kind === 'close') {
			const target =
				cmd.tabId === 'active'
					? session.tabs.find((tb) => tb.active)?.targetId
					: session.tabs.find((tb) => tb.tabId === cmd.tabId)?.targetId;
			if (!target) {
				console.warn('[browser-panel] omnibox: close resolved to no tab', cmd.tabId);
				return;
			}
			await ctxCloseTab(target);
			return;
		}
		if (cmd.kind === 'query-active') {
			// "active" → echo "tab:N <url>" into the box; DO NOT navigate.
			const act = session.tabs.find((tb) => tb.active);
			if (act) header?.setOmniboxValue('tab:' + act.tabId + ' ' + act.url);
			return;
		}
		if (cmd.kind === 'error') {
			console.warn('[browser-panel] omnibox:', cmd.error);
			return; // surface = console + no-op; a bad grammar never navigates
		}
		// url-or-search: URL-shaped rides verbatim, a phrase rides the engine.
		void proxyVerbs.proxy({ url: toTarget(text) });
	}

	/** The FOLD (ADR-0037 D1): the header close button only reports
	 *  upward - the route's onclose is removePanel, the panel leaves the
	 *  floor, and the SERVER SESSION STAYS ALIVE (the reaper is the
	 *  bound; the slot entry keeps the re-bind facts). The old
	 *  owner-release kill (POST /close on this click, ADR-0029 D8) is
	 *  retired from this surface: kills belong to the reaper and
	 *  cascade close now. */
	function fold(): void {
		onclose?.();
	}

	onMount(() => {
		(async () => {
			try {
				// cold shape: the prop is the seed, read ONCE here (mount-time
				// intent) — the panel never hot-swaps sessions. No prop: the
				// resolver re-binds the persisted live id or opens fresh
				// (ADR-0030 D1/D4) — a hard reload lands HERE, not in a kill.
				sessionId ??= browserSessionId ?? null;
				if (!sessionId) {
					// Amendment 3: a chip-spawned glass OPENS FRESH — the global
					// persisted id is another glass's session, and re-binding to it
					// would share one profile across glasses (the reported bug:
					// both glasses showing the same session id). Re-bind rides the
					// ENTRY's browserSessionId (the slot's per-glass sessionId).
					// BUGFIX round 11 (operator design): measure THIS panel's glass box
				// BEFORE opening — the glass is born at the size of its panel.
				// ADR-0041 D1: the rect (visual px), so a glass born on a zoomed
				// floor starts at the size the operator SEES, not the layout box.
				const birth = viewportFollow.measure();
				const birthW = Math.max(200, birth.w);
				const birthH = Math.max(120, birth.h);
				const res = await fetch(apiBase + '/api/browser', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					// ADR-0045 amendment 3 D7 (corrected by RCA 2026-10-30): the
					// OWNER is this glass's OPENER — openedBy is the conversation
					// panel's own session id, wired by the chip at +page.svelte
					// (openBrowserPanel(..., p.sessionId)). PANEL-SCOPED fact:
					// a page hosts many conversations, so any page-global capture
					// (URL param, shared blob) forges the map — v1/v2 of this fix
					// both died on that. harnessSessionKey() only backs the
					// keyless ControlBar singleton.
					body: JSON.stringify({
						...(birthW > 0 ? { width: birthW, height: birthH } : {}),
						...((openedBy ?? harnessSessionKey()) ? { ownerSessionId: (openedBy ?? harnessSessionKey())! } : {}),
						// The Headed Downgrade (2026-11-05): the chip's Shift asks for a
						// HEADED open - a visible window on a disposable profile.
						...(headedOpen ? { headedOpen: true } : {})
					})
				});
					if (!res.ok) {
						// ADR-0054 (Glass Chassis) honesty: a chassis-stamped open
						// failure's 500 body carries the registry's message — it NAMES
						// the glass chassis (unreachable / writer-held refused). The
						// operator must see that, not a generic "open failed: 500".
						let reason = 'open failed: ' + res.status;
						try {
							const body = (await res.json()) as { message?: string };
							if (body?.message) reason = body.message;
						} catch { /* body not json — the generic reason stands */ }
						throw new Error(reason);
					}
					const info = (await res.json()) as { id: string };
					sessionId = info.id;
					session.reBound = false;
					// Amendment 3: report the session up — the slot list carries one
					// sessionId per glass so the boot restore re-binds each glass
					// to its OWN session.
					onsession?.(sessionId);
					persistSeeded(sessionId);
					const p = await fetch(apiBase + '/api/browser/' + sessionId + '/page');
					if (p.ok) session.dpr = ((await p.json()) as { dpr?: number }).dpr ?? 1;
				}
				session.status = 'connecting';
				// ADR-0040 D5: the strip mirrors the registry's tab list
				void session.refreshTabs();
				// zoom slider: learn the session's starting zoom + knob state
				void zoomControl.fetch();
				// fromSeq=0 forces the server to push its LATEST frame on attach
				session.attachStream(0);
			} catch (e) {
				session.status = 'failed';
				session.failReason = (e as Error).message;
			}
		})();
	});

	$effect(() => {
		// BUGFIX round 3 (operator: third tab invisible): in a narrow panel the
		// strip can overflow — keep the ACTIVE tab visible. Trigger is the
		// ACTIVE TAB IDENTITY, not the tabs array: the poll refreshes the array
		// every 2s and a fresh identity must not re-fire a no-change reveal
		// (2026-10-28 operator: the reveal fought PanelsZoom's selection-follow
		// on the floor). The scroll is STRIP-LOCAL by hand — scrollIntoView
		// walks every scrollable ancestor and yanked the floor's panels-viewport
		// too, dragging the operator's focused session out of view (the traced
		// second actor: BrowserPanel scrollIntoView 1.3s after the reveal).
		// Component-local ref: document.querySelector would grab the FIRST
		// panel's strip when several Glass panels share a floor.
		const activeId = session.tabs.find((tb) => tb.active)?.targetId ?? null;
		void activeId;
		const strip = stripEl;
		if (!activeId || !strip) return;
		const el = strip.querySelector<HTMLElement>('[data-testid="browser-tab"][data-active="true"]');
		if (!el) return;
		const s = strip.getBoundingClientRect();
		const c = el.getBoundingClientRect();
		let target = strip.scrollLeft;
		if (c.left < s.left) target -= s.left - c.left;
		else if (c.right > s.right) target += c.right - s.right;
		else return; // chip fully visible — hands off
		strip.scrollLeft = Math.max(0, Math.min(target, strip.scrollWidth - strip.clientWidth));
	});

	onDestroy(() => {
		// DETACH ONLY (ADR-0030 D1/D2): an unmount — hard reload, tab close,
		// floor teardown — releases the EventSource, never the session. The
		// browser, its profile, and the brain on the brain port survive; the
		// persisted id re-binds on the next mount. Kills live with the
		// reaper and cascade close now (ADR-0037 D2) - the header fold is
		// just an unmount.
		session.destroy();
		zoomControl.destroy(); // fix round 1: no post-unmount zoom POST
		viewportFollow.destroy();
		mirror.destroy();
	});
</script>

<svelte:window onkeydown={onWindowKey} />
<div class="glass-browser-icons relative flex h-full flex-col bg-surface-elevated" data-testid="panel-browser">
	<BrowserHeader
		bind:this={header}
		status={session.status}
		reBound={session.reBound}
		{sessionId}
		{closing}
		busy={proxyVerbs.busy}
		canBack={proxyVerbs.canBack}
		canForward={proxyVerbs.canForward}
		onclose={() => fold()}
		onnavigate={handleOmniboxSubmit}
		placeholder={omniboxPlaceholder}
		onreload={() => void proxyVerbs.proxy({ action: 'reload' })}
		onpaste={() => mirror.pasteFromHost()}
		onhistory={(dir) => proxyVerbs.goHistory(dir)}
		focusTargetId={focusedTab?.targetId ?? null}
		onhistoryto={(i) => void proxyVerbs.goHistoryTo(i)}
		copyUrl={focusedUrl}
	/>
	{#if openedBy}
		<BrowserProvenance
			{openedBy}
			{parentTitle}
			{focusedTitle}
			{depth}
			zoomKnobEnabled={zoomControl.zoomKnobEnabled}
			zoom={zoomControl.zoom}
			zoomLabel={t(m.browserZoom)}
			onzoom={(fraction) => zoomControl.push(fraction)}
		/>
	{/if}
	{#if session.tabs.length >= 1}
		<!-- ADR-0040 D5: the tab strip — panel furniture fed by the registry;
		     a click is an activate, the boundary frame paints the answer.
		     ADR-0042 D3: the + chip at the strip's END is the operator's tab
		     CREATE — an absent-URL opentab (the birth state again); the panel
		     performs it exactly like activate: boundary paint, dpr, SSE
		     re-attach, immediate refresh. No address-bar focus grab (D3). -->
		<div bind:this={stripEl} class="flex items-center gap-1 overflow-x-auto border-b border-surface-border px-1 py-0.5 text-[11px]" data-testid="browser-tab-strip">
			{#each session.tabs as t, i (t.targetId)}
				<BrowserTab tab={t} position={i + 1} disabled={session.switching} onactivate={(id) => void session.activateTab(id)} onclose={(id) => void ctxCloseTab(id)} />
			{/each}
			<BrowserNew
				class="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-accent-blue/20 bg-accent-blue/10 text-text-secondary hover:bg-accent-blue/20 disabled:opacity-40"
				label={t(m.browserNewTab)}
				testid="browser-tab-new"
				disabled={session.switching || session.status !== 'live'}
				onclick={() => void session.openTab('')}
			/>
		</div>
	{/if}
	<BrowserContent
		status={session.status}
		failReason={session.failReason}
		bind:wrap
		bind:canvas
		ondown={(e) => mirror.pointerDown(e)}
		onup={(e) => mirror.pointerUp(e)}
		onmove={(e) => mirror.pointerMove(e)}
		onwheel={(e) => mirror.wheel(e)}
		onkey={onKey}
		onpaste={(e) => mirror.paste(e)}
		ctxMenu={mirror.ctxMenu}
		onctxaction={(a) => mirror.ctxAct(a)}
		onctxclose={() => mirror.ctxClose()}
		oncontextmenu={(e) => mirror.contextMenu(e)}
	/>
</div>
<style>
	/* One icon color grammar (glass-tab-ids, 2026-10-28 operator-approved):
	   every svg icon inside the panel reads accent purple. Scoped to the
	   panel root — never a global bare svg rule. State semantics (disabled,
	   active chip, hover) keep their own colors. */
	.glass-browser-icons :global(svg) {
		color: var(--color-accent-purple);
	}
	/* Fix round 1 (2026-10-28): the text-glyph controls (←/→/⟳, tab ✕)
	   join the same grammar. The destructive close keeps its white-on-red
	   hover affordance; the trash-bin (session delete) stays red — both
	   carve-outs are deliberate destructive-action affordances. */
	.glass-browser-icons :global(.browser-glyph) {
		color: var(--color-accent-purple);
	}
	.glass-browser-icons :global(.browser-glyph-destructive:hover) {
		color: #fff;
	}
	.glass-browser-icons :global(.browser-icon-trash) {
		color: red;
	}
</style>
