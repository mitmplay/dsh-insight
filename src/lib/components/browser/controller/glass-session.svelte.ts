/**
 * GlassSession — the glass panel's session machine (ADR-0019 shell
 * standard; extracted verbatim from BrowserPanel.svelte).
 *
 * Carries, unchanged:
 *   - the frame wire in ONE place (ADR-0152 D2): the session SUBSCRIBES
 *     to the tab's glass wire (floor/glass-wire.svelte.ts) — it constructs
 *     no EventSource; frame / died / error arrive as tagged frames;
 *     resume (fromSeq) is the subscription's payload;
 *   - the SSE lifecycle in ONE place (ADR-0029; round-5 bugfix: a
 *     server-side switch left the panel subscribed to the OLD relay), with
 *     the Ghost Glass death arms (RCA 2026-10-31): a 'died' event and a
 *     definitive tabs 404/409 both flip the lamp and empty the strip;
 *   - the status lamp and its failure reason, written at mount by the shell;
 *   - the tab strip mirror and its 2s poll-while-live (ADR-0040 D5, D2), and
 *     the EXTERNAL-activate re-attach (D5 amendment 2026-10-27);
 *   - tab activate with the BOUNDARY frame paint and the seq-carried
 *     re-attach (ADR-0040 D4); tab creation as ONE choreography (ADR-0042
 *     D3); tab close with the resync from the top;
 *   - frame drawing: the canvas bitmap is ALWAYS the wrap box, the frame
 *     contain-fit with manual letterboxing (round 8b, 2026-10-26); the
 *     frame size over dpr IS the viewport — the input mapper's divisor (D6).
 *
 * The two frame handlers below are NOT unified on purpose: the activate
 * path carries the round-8b viewport relapse reset, the plain attach path
 * does not. Two different semantics stay two handlers.
 *
 * Per-mount by construction (ADR-0020 D1). The panel owns `sessionId`,
 * `wrap` and `canvas`; this machine reads them LIVE through getters. The
 * shell's cold open writes the lamp (`status`, `reBound`, `dpr`) at mount —
 * mount-time wiring, like the seed of any other machine.
 */
import { subscribeGlassWire, type GlassFrame } from '$lib/services/floor/glass-wire.svelte';

export type GlassTab = { targetId: string; tabId: number; url: string; title: string; active: boolean };
export type GlassStatus = 'opening' | 'connecting' | 'live' | 'failed' | 'closed';

export class GlassSession {
	#getWrap: () => HTMLDivElement | null;
	#getCanvas: () => HTMLCanvasElement | null;
	#getSessionId: () => string | null;
	#getApiBase: () => string;
	#measure: () => { w: number; h: number };
	#sync: () => void;
	#resetPosted: () => void;
	#onClosed: () => void;
	#stop: (() => void) | null = null;

	/** True when mount re-bound to a surviving session (ADR-0030 D1) —
	 *  surfaced in the status strip for the operator. */
	reBound = $state(false);
	status = $state<GlassStatus>('opening');
	failReason = $state<string | null>(null);
	/** Viewport size from the latest frame metadata — the scale DIVISOR (D6). */
	viewport = $state<{ w: number; h: number }>({ w: 0, h: 0 });
	/** ADR-0040 D5: the tab strip — the registry's tab list mirrored here;
	 *  the SERVER stays the authority (activeTargetId), this is a view. */
	tabs = $state<GlassTab[]>([]);
	switching = $state(false);
	/** The last active tab the strip poll saw — an EXTERNAL activate (the
	 *  brain's, D5 amendment 2026-10-27) must re-attach the SSE or the mirror
	 *  keeps painting the old face while the strip highlights the new one. */
	#lastSeenActive: string | null = null;

	#offGlass: (() => void) | null = null; // the glass wire subscription
	/** The mirrored page's devicePixelRatio — frame images arrive in DEVICE
	 *  pixels; input coords must be CSS px (D6). Read once per session via
	 *  the /page route (the shell's cold open and the tab verbs write it). */
	dpr = 1;

	#tabsPoll: ReturnType<typeof setInterval> | null = null;
	#lastTabFetch = 0;

	constructor(
		getWrap: () => HTMLDivElement | null,
		getCanvas: () => HTMLCanvasElement | null,
		getSessionId: () => string | null,
		getApiBase: () => string,
		measure: () => { w: number; h: number },
		sync: () => void,
		resetPosted: () => void,
		onClosed: () => void
	) {
		this.#getWrap = getWrap;
		this.#getCanvas = getCanvas;
		this.#getSessionId = getSessionId;
		this.#getApiBase = getApiBase;
		this.#measure = measure;
		this.#sync = sync;
		this.#resetPosted = resetPosted;
		this.#onClosed = onClosed;
		this.#stop = $effect.root(() => {
			$effect(() => {
				if (this.status !== 'live' || !this.#getSessionId()) {
					if (this.#tabsPoll) {
						clearInterval(this.#tabsPoll);
						this.#tabsPoll = null;
					}
					return;
				}
				if (!this.#tabsPoll) {
					this.#tabsPoll = setInterval(() => this.maybeRefreshTabs(), 2000);
				}
				return () => {
					if (this.#tabsPoll) {
						clearInterval(this.#tabsPoll);
						this.#tabsPoll = null;
					}
				};
			});
		});
	}

	/** Ghost Glass Fix 2 (RCA 2026-10-31): the server's death announcement is
	 *  a `died` frame — the panel flips to the closed lamp instantly (no
	 *  2s poll wait, no ghost strip) and releases its subscription. Same
	 *  handshake as the tabs 404 arm. */
	#onGlassFrame(frame: GlassFrame, activate: boolean): void {
		if (frame.event === 'died') {
			this.status = 'closed';
			this.tabs = [];
			this.#releaseGlass();
			return;
		}
		if (frame.event === 'error') {
			if (this.status !== 'closed') this.status = 'failed';
			return;
		}
		this.status = 'live';
		this.failReason = null;
		this.draw({ jpeg: String(frame.jpeg ?? ''), metadata: (frame.metadata ?? {}) as Record<string, unknown> });
		// the activate path alone carries the round-8b viewport relapse reset
		if (activate && this.#getWrap() && this.viewport.w > 0 && Math.abs(this.viewport.w - this.#measure().w) > 8) this.#resetPosted();
		this.#sync();
		this.maybeRefreshTabs();
	}

	/** The ONE frame seam (ADR-0152 D2): subscribe the tab's glass wire at
	 *  `fromSeq` — never a private EventSource. Re-attaching releases the
	 *  previous subscription first (one subscription per session). */
	#attachGlass(fromSeq: number, activate: boolean): void {
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		this.#releaseGlass();
		const base = this.#getApiBase();
		this.#offGlass = subscribeGlassWire({ glassId: sessionId, fromSeq }, (frame) => this.#onGlassFrame(frame, activate), base);
	}

	/** Release the wire subscription (never the session). */
	#releaseGlass(): void {
		this.#offGlass?.();
		this.#offGlass = null;
	}


	/** The ONE death seam: the lamp goes closed and the SSE is released. */
	markClosed(): void {
		this.status = 'closed';
		this.#releaseGlass();
	}

	async refreshTabs(): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/tabs');
			if (res.ok) {
				// the strip is furniture — a malformed payload (proxy quirk, route
				// drift) degrades to 'no tabs', never a render throw on tabs.length
				const data = (await res.json().catch(() => null)) as { tabs?: GlassTab[] } | null;
				this.tabs = Array.isArray(data?.tabs) ? data.tabs : [];
				const act = this.tabs.find((t) => t.active)?.targetId ?? null;
				if (act && act !== this.#lastSeenActive) {
					const firstRead = this.#lastSeenActive === null;
					this.#lastSeenActive = act;
					// the panel's OWN activateTab re-attaches itself (switching guard);
					// this arm catches a REGISTRY-SIDE activate — brain tab creation
					// (D5 amendment) — so the mirror follows without a page reload
					if (!firstRead && !this.switching) this.attachStream(0);
				}
			} else if (res.status === 404 || res.status === 409) {
				// Ghost Glass Fix 1 (RCA 2026-10-31): a DEFINITIVE not-found for a
				// session this panel is DISPLAYING is the DEATH handshake — the
				// registry holds no such glass and never will again. Flip to the
				// closed lamp, empty the strip, tell the operator once. Genuine
				// network blips still fall through to the transient catch below.
				this.markClosed();
				this.tabs = [];
			}
		} catch {
			/* transient — the strip refetches on the next switch */
		}
	}

	/** ADR-0040 D4: activate paints the BOUNDARY frame from the response —
	 *  the panel never waits on a blank paint — then re-attaches the SSE at
	 *  the carried seq so the stream resumes on the new relay's ring. */
	async activateTab(targetId: string): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId || this.switching || this.tabs.find((t) => t.targetId === targetId)?.active) return;
		this.switching = true;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/activate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ targetId })
			});
			if (res.status === 409) {
				this.markClosed();
				this.#onClosed();
				return;
			}
			if (!res.ok) return;
			const boundary = (await res.json()) as { seq: number; jpeg: string | null; url: string };
			if (boundary.jpeg) this.draw({ jpeg: boundary.jpeg, metadata: { boundary: true } });
			const p = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/page?targetId=' + encodeURIComponent(targetId));
			if (p.ok) this.dpr = ((await p.json()) as { dpr?: number }).dpr ?? 1;
		this.#attachGlass(boundary.seq, true);
			void this.refreshTabs();
		} catch {
			/* transient — the strip keeps the old face */
		} finally {
			this.switching = false;
		}
	}

	/** One place owns the frame lifecycle — mount, strip-activate, context-menu
	 *  open/close all re-attach through here (round-5 bugfix: a server-side
	 *  switch left the panel subscribed to the OLD, paused relay = frozen). */
	attachStream(fromSeq: number): void {
		this.#attachGlass(fromSeq, false);
	}

	/** ADR-0042 D3: ONE client choreography for tab creation — the context
	 *  menu's open-link/image (url present) and the strip's + chip (url
	 *  empty = BLANK, the birth state again). Empty body per D1: absence is
	 *  the blank signal, never a literal about:blank. Callers own their own
	 *  ctxClose(). */
	async openTab(url: string): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/opentab', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(url ? { url } : {})
			});
			if (!res.ok) return;
			const b = (await res.json()) as { targetId: string; seq: number; jpeg: string | null };
			if (b.jpeg) this.draw({ jpeg: b.jpeg, metadata: { boundary: true } });
			const p2 = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/page?targetId=' + encodeURIComponent(b.targetId));
			if (p2.ok) this.dpr = ((await p2.json()) as { dpr?: number }).dpr ?? 1;
			this.attachStream(b.seq);
			void this.refreshTabs();
		} catch {
			/* transient */
		}
	}

	async closeTab(targetId: string): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		try {
			await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/closetab', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ targetId })
			});
			// the survivor may be a NEW active face — resync from the top
			this.attachStream(0);
			void this.refreshTabs();
		} catch {
			/* transient */
		}
	}

	draw(f: { jpeg: string; metadata: Record<string, unknown> }): void {
		const img = new Image();
		img.onload = () => {
			const canvas = this.#getCanvas();
			const wrap = this.#getWrap();
			if (!canvas || !wrap) return;
			// BUGFIX round 8b (operator: switching tabs shrinks again): the frame
			// size can relapse to the launch default (1920x993 observed) when
			// something re-applies emulation behind our back. So the canvas bitmap
			// is ALWAYS the wrap box (CSS 1:1, no object-fit dependence) and the
			// frame is contain-fit into it with manual letterboxing — any frame
			// size renders identically, native scale when sizes match.
			// BUGFIX 2026-10-26 (operator: black bands at floor zoom 0.853): the
			// bitmap ruler must be the SAME transform-true rect the viewport POST
			// uses (ADR-0041 D1). clientWidth is layout px — at zoom z the bitmap
			// was 1/z bigger than the (visual-sized) frame, and contain-fit
			// letterboxed it: black bands left/right AND top/bottom.
			const box = this.#measure();
			const cw = Math.max(1, box.w);
			const ch = Math.max(1, box.h);
			if (canvas.width !== cw || canvas.height !== ch) {
				canvas.width = cw;
				canvas.height = ch;
			}
			this.viewport = { w: img.width / this.dpr, h: img.height / this.dpr };
			const ctx = canvas.getContext('2d');
			if (!ctx) return;
			ctx.fillStyle = '#000';
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			const scale = Math.min(canvas.width / img.width, canvas.height / img.height);
			const dw = img.width * scale, dh = img.height * scale;
			ctx.drawImage(img, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
		};
		img.src = 'data:image/jpeg;base64,' + f.jpeg;
	}

	/** BUGFIX round 2 (operator: a third brain tab was missed between ticks):
	 *  poll every 2s AND refresh on SSE activity when the last fetch is stale
	 *  — a video page frames constantly, so the strip tracks the brain at
	 *  ~2s granularity without hammering Target.getTargets. */
	maybeRefreshTabs(): void {
		if (Date.now() - this.#lastTabFetch < 2000) return;
		this.#lastTabFetch = Date.now();
		void this.refreshTabs();
	}

	/** DETACH ONLY (ADR-0030 D1/D2): an unmount releases the EventSource,
	 *  never the session — the persisted id re-binds on the next mount. Also
	 *  stops the poll (with its effect root). */
	destroy(): void {
		this.#releaseGlass();
		if (this.#tabsPoll) clearInterval(this.#tabsPoll);
		this.#stop?.();
		this.#stop = null;
	}
}