import { pagePrefs } from '$lib/services/workspace/page-prefs.svelte';

const SETTLE_MS = 180;

/**
 * ViewportFollow — the glass panel's viewport-follow machine (ADR-0019 shell
 * standard; extracted verbatim from BrowserPanel.svelte's 2026-10-26 block).
 *
 * Carries, unchanged:
 *   - ADR-0031 amendment 2: the glass box size IS the page viewport — the
 *     frame comes back at panel size, so content renders at native scale;
 *   - ADR-0041 D1: the eye's ruler is the transform-true rect (visual px),
 *     the same pixel space as the coord mapper;
 *   - ADR-0041 D2: a zoom-only change moves the VISUAL box without a layout
 *     resize — the floor zoom (page-prefs) is the second, reactive input;
 *   - ADR-0048 D1: a SETTLE GATE (180ms quiet window) — a continuous gesture
 *     re-arms on every REAL box change and exactly ONE POST fires after the
 *     hand stops; the ±2px dead-band runs BEFORE the re-arm so a frame
 *     stream over an unchanged box can never starve the gate.
 *
 * Per-mount by construction (ADR-0020 D1): the panel constructs one
 * instance at init; mount lifetime is the state lifetime. The two effects
 * ride one `$effect.root` whose stop handle `destroy()` releases.
 *
 * The panel owns `wrap` and `sessionId` (state homes) — this machine reads
 * them LIVE through getters and owns nothing but its timers and memos.
 */
export class ViewportFollow {
	#getWrap: () => HTMLDivElement | null;
	#getSessionId: () => string | null;
	#getApiBase: () => string;
	#stop: (() => void) | null = null;

	#viewportTimer: ReturnType<typeof setTimeout> | null = null;
	#lastViewport = { w: 0, h: 0 };
	/** The last SEEN box — the settle detector's reference. The posted
	 *  viewport (#lastViewport) only moves when the POST fires, so re-arm
	 *  decisions keyed on it would starve (every pre-settle call would
	 *  look "changed"). A call whose box equals the pending box must let
	 *  the pending timer be. */
	#lastSeen = { w: 0, h: 0 };

	constructor(getWrap: () => HTMLDivElement | null, getSessionId: () => string | null, getApiBase: () => string) {
		this.#getWrap = getWrap;
		this.#getSessionId = getSessionId;
		this.#getApiBase = getApiBase;
		// $effect.root keeps the machine legal both inside component init and
		// outside it (direct unit tests) — the root's lifetime is this instance's.
		this.#stop = $effect.root(() => {
			$effect(() => {
				// wrap binds late (the status gate renders it) — observe the real
				// element, re-armed whenever the binding lands
				const el = this.#getWrap();
				if (!el) return;
				const ro = new ResizeObserver(() => this.sync());
				ro.observe(el);
				return () => ro.disconnect();
			});
			$effect(() => {
				// ADR-0041 D2: a zoom-only change moves the VISUAL box without a
				// layout resize — the ResizeObserver above is transform-blind. The
				// floor zoom (page-prefs, the single authority) is the reactive
				// input; the debounce and ±2px gates collapse drags into one POST.
				void pagePrefs.zoom;
				this.sync();
			});
		});
	}

	/** The eye's ruler — the transform-true rect (visual px). */
	measure(): { w: number; h: number } {
		const wrap = this.#getWrap();
		if (!wrap) return { w: 0, h: 0 };
		const r = wrap.getBoundingClientRect();
		return { w: Math.round(r.width), h: Math.round(r.height) };
	}

	sync(): void {
		const sessionId = this.#getSessionId();
		const wrap = this.#getWrap();
		if (!sessionId || !wrap) return;
		const { w, h } = this.measure();
		if (w < 100 || h < 80) return; // collapsed/hidden — nothing honest to send
		if (Math.abs(w - this.#lastViewport.w) < 2 && Math.abs(h - this.#lastViewport.h) < 2) return;
		// ADR-0048 D1: re-arm only on a change vs the last SEEN box — a call
		// reporting the box already pending settles with the pending timer
		// (per-SEEN-change re-arming is the gesture semantics; per-CALL
		// re-arming is what starved the 2026-10-26 debounce). A stale POST
		// stays harmless (idempotent setViewport); a starved one letterboxed
		// forever.
		if (Math.abs(w - this.#lastSeen.w) < 2 && Math.abs(h - this.#lastSeen.h) < 2) return;
		this.#lastSeen = { w, h };
		if (this.#viewportTimer) clearTimeout(this.#viewportTimer);
		this.#viewportTimer = setTimeout(() => {
			this.#viewportTimer = null;
			if (!this.#getSessionId() || !this.#getWrap()) return;
			const m = this.measure();
			if (m.w < 100 || m.h < 80) return;
			if (Math.abs(m.w - this.#lastViewport.w) < 2 && Math.abs(m.h - this.#lastViewport.h) < 2) return;
			this.#lastViewport = { w: m.w, h: m.h };
			void fetch(this.#getApiBase() + '/api/browser/' + this.#getSessionId() + '/viewport', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ width: m.w, height: m.h })
			}).catch(() => undefined);
		}, SETTLE_MS);
	}

	/** The posted viewport forgets its last POST — the next box re-posts even
	 *  if it matches. The frame handler calls this when the frame size
	 *  relapses to the launch default behind the panel's back (round 8b):
	 *  only a re-POST re-applies the viewport. */
	resetPosted(): void {
		this.#lastViewport = { w: 0, h: 0 };
	}

	/** Releases the effect root (the ResizeObserver above with it). The
	 *  settle timer is deliberately NOT cleared — the pre-move code never
	 *  cleared it either, and its callback re-guards session and wrap. */
	destroy(): void {
		this.#stop?.();
		this.#stop = null;
	}
}
