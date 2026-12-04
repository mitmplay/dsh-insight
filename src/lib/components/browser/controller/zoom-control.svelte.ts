/**
 * ZoomControl — the glass panel's live zoom slider machine (ADR-0019 shell
 * standard; extracted verbatim from BrowserPanel.svelte's 2026-10-28 block,
 * operator-approved).
 *
 * Carries, unchanged:
 *   - null = unknown / not fetched — the slider stays hidden until GET
 *     /zoom proves the config knob is on;
 *   - the LIVE effect: a debounced (~100ms) POST — the registry stores the
 *     per-session zoom and evaluates every attached tab instantly;
 *   - fix round 1: a refused/failed POST (400, network) rolls the optimistic
 *     local value back — the slider never lies about the session.
 *
 * Per-mount by construction (ADR-0020 D1). The panel owns `sessionId`; this
 * machine reads it LIVE through a getter and owns its value and its timer.
 */
export class ZoomControl {
	#getSessionId: () => string | null;
	#getApiBase: () => string;

	zoom = $state<number | null>(null);
	zoomKnobEnabled = $state(false);
	#zoomTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(getSessionId: () => string | null, getApiBase: () => string) {
		this.#getSessionId = getSessionId;
		this.#getApiBase = getApiBase;
	}

	async fetch(): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/zoom');
			if (!res.ok) return;
			const d = (await res.json()) as { zoom?: number; knobEnabled?: boolean };
			this.zoom = typeof d.zoom === 'number' ? d.zoom : null;
			this.zoomKnobEnabled = d.knobEnabled === true;
		} catch {
			// endpoint unreachable — keep the slider hidden, never break the panel
		}
	}

	/** The LIVE effect: debounced (~100ms) POST; a refused/failed POST rolls
	 *  the optimistic local value back. */
	push(v: number): void {
		const prev = this.zoom;
		this.zoom = v;
		if (this.#zoomTimer) clearTimeout(this.#zoomTimer);
		this.#zoomTimer = setTimeout(() => {
			this.#zoomTimer = null;
			if (!this.#getSessionId()) return;
			void fetch(this.#getApiBase() + '/api/browser/' + this.#getSessionId() + '/zoom', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ zoom: this.zoom })
			})
				.then((res) => {
					if (!res.ok && prev !== null) this.zoom = prev;
				})
				.catch(() => {
					if (prev !== null) this.zoom = prev;
				});
		}, 100);
	}

	/** fix round 1: no post-unmount zoom POST — cancels the pending debounce. */
	destroy(): void {
		if (this.#zoomTimer) clearTimeout(this.#zoomTimer);
		this.#zoomTimer = null;
	}
}
