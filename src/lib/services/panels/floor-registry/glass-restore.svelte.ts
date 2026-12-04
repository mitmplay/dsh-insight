/**
 * GlassRestore — +page Thin Shell (ADR-0019 W2, ADR-0096 lane A wave 3).
 * Glass reload survival, moved WHOLE out of the floor shell
 * (src/routes/+page.svelte L157–236 + the slot effect L295–333 at 27dea64d):
 * the slot-store prime, the boot probe, the summon verb and the localStorage
 * slot effect. Constructed per mount by the route at the position the prime
 * and the first probe stood; `install()` is called at component init where the
 * effect stood, so the effect keeps component scope and its place before the
 * save effect (the HMR re-adopt depends on that order).
 */
import {
	glassReadoptCandidate,
	harnessSessionKey,
	persistBrowserSlots,
	primeBrowserSlotStore,
	readBrowserSlots
} from '$lib/services/panels/browser-session-resolver.js';
import * as floorApi from '$lib/services/panels/floor-registry.svelte';

export class GlassRestore {
	// The Sticky Glass (ADR-0030 D1): the session survives the reload — the
	// PANEL must too. The floor blob does not persist the browser species
	// (sanitizePanels folds it into conversation), so a bare arrival
	// restores it ONLY when the persisted session is still live on the
	// server. No live id → no auto-open: a browser must never come back to
	// life uninvited (least-surprise, ADR-0029 D8's rejection stands); the
	// chip remains the way to summon a fresh one.
	// ADR-0037 D4 — the ONE summon seam, two summoners (boot + sidebar
	// sidebar ghost rows). Probes the live set, re-mints every UNFOLDED glass
	// whose own session answers live (reload survival, Amendment 3), and
	// prunes folded entries whose session died (the honest row).
	// In-flight latch: the HMR re-adopt below can request the restore from
	// a reactive tick that fires more than once while the fetch is pending —
	// concurrent calls would double-summon (the panels guard inside only
	// helps AFTER a summon lands).
	private restoringGlasses = false;
	async restore(): Promise<void> {
		if (this.restoringGlasses) return;
		this.restoringGlasses = true;
		try {
			if (floorApi.floor.panels.some((panel) => panel.kind === 'browser')) return;
			const res = await fetch('/api/browser');
			if (!res.ok) return;
			const body = (await res.json()) as { sessions?: Array<{ id: string; ownerSessionId?: string | null }> };
			// ADR-0045 amendment 3 D7 — a live session owned by ANOTHER
			// conversation is not ours to restore; null owner (legacy) re-binds
			// as before. localStorage keeps only slot memory (D8).
			// RCA 2026-10-30 (reload half): seedSessionId() reads the RAW query —
			// null on every bare reload after the cleanup strips sessionKey — so
			// a glass minted by THIS conversation pruned as "foreign" on reload
			// (observed live: slots wiped, panel lost). The identity authority is
			// harnessSessionKey(): load-time capture → sessionStorage v2 → URL.
			// RCA 2026-10-30 (hosted-set half): a page hosts MANY conversations —
			// a + New chat panel's chip mints the glass with the OPENER's session
			// as owner (ADR-0045 amendment: owner = opener panel), which is never
			// the deep-link key. Ownership check is therefore a SET: every
			// conversation panel currently hosted on this floor, plus the page
			// identity. Anything else on the registry is genuinely foreign.
			const ownSessions = new Set<string>(
				floorApi.floor.panels
					.filter((p) => p.kind === 'conversation')
					.map((p) => (p as { sessionId: string }).sessionId)
			);
			const pageKey = harnessSessionKey();
			if (pageKey) ownSessions.add(pageKey);
			const live = new Set((body.sessions ?? []).map((s) => s.id));
			const ownerOf = new Map((body.sessions ?? []).map((s) => [s.id, s.ownerSessionId ?? null]));
			const mine = (id: string): boolean => {
				const owner = ownerOf.get(id);
				return owner == null || ownSessions.has(owner);
			};
			const slots = readBrowserSlots();
			const dead = slots.filter((s) => s.sessionId && (!live.has(s.sessionId) || !mine(s.sessionId)));
			if (dead.length > 0) persistBrowserSlots(slots.filter((s) => !dead.includes(s)));
			for (const slot of slots) {
				if (slot.folded) continue; // a folded glass never comes back uninvited (ADR-0029 D8)
				if (!slot.sessionId || !live.has(slot.sessionId) || !mine(slot.sessionId)) continue;
				this.summon(slot);
			}
		} catch {
			/* a boot-time probe must never break the floor */
		} finally {
			this.restoringGlasses = false;
		}
	}

	/** Bring ONE folded glass back (the summon; the replace verb is the
	 *  same re-bind — the glass owns its slot identity, D4). keepSelection:
	 *  boot restore keeps the operator's focus (true, the default); the
	 *  ghost-click summon focuses the GLASS (false, Ladder focus contract). */
	// FOLD-LOG summon
	summon(
		glass: { index?: number; width?: number; openedBy?: string; sessionId?: string },
		opts: { keepSelection?: boolean } = {}
	): void {
		floorApi.openBrowserPanel(glass.index, opts.keepSelection ?? true, glass.width, glass.openedBy, glass.sessionId);
	}

	install(): void {
		$effect(() => {
			// Amendment 3: the slot is a LIST — one entry per glass, each with
			// its own width, opener, and resolved sessionId (the boot restore
			// re-binds N glasses to N live sessions). A boot-time tick sees no
			// browser panel (the restore is still async); the browserSeen latch
			// only lets a POST-glass no-glass tick clear the list — no ghost.
			const glasses = floorApi.floor.panels.filter((panel) => panel.kind === 'browser');
			if (glasses.length > 0) {
				this.browserSeen = true;
				persistBrowserSlots(
					glasses.map((g) => ({
						index: floorApi.floor.panels.indexOf(g),
						width: g.width,
						openedBy: g.openedBy,
						sessionId: g.browserSessionId
					}))
				);
			} else if (this.browserSeen) {
				this.browserSeen = false;
				// ADR-0037 D3: a FOLD keeps its entry — marked, not wiped. The
				// boot restore skips folded entries; the probe prunes the dead.
				persistBrowserSlots(readBrowserSlots().map((s) => ({ ...s, folded: true })));
			} else if (glassReadoptCandidate(readBrowserSlots())) {
				// HMR RE-ADOPT (2026-10-30): a dependency-module HMR re-instantiates
				// the floor registry's module state (panels reset) WITHOUT re-running
				// this component's init — the init-only restore never fires again and
				// the glass vanishes from the floor while its Chrome lives on. The
				// signature is exact: this instance never saw a glass (browserSeen
				// false — a real fold lands in the branch above) yet an UNFOLDED slot
				// with a sessionId says one was on the floor. Re-run the restore —
				// the SAME contract as a hard reload (ADR-0037 D4 seam); dead or
				// foreign-owned slots are pruned inside the restore, and a live
				// re-bind changes nothing else on the floor.
				void this.restore();
			}
		});
	}

	// The browserSeen latch — only a POST-glass no-glass tick clears the list.
	private browserSeen = false;

	// Boot order (route L235–236): prime the slot store, then the first probe.
	constructor() {
		primeBrowserSlotStore();
		void this.restore();
	}
}
