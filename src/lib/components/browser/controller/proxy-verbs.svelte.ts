/**
 * ProxyVerbs — the glass panel's proxy verbs (ADR-0019 shell standard;
 * extracted verbatim from BrowserPanel.svelte: ADR-0031 D1/D2 and the
 * 2026-10-28 operator-approved long-press history pick).
 *
 * Carries, unchanged:
 *   - ONE POST for every proxy verb; the ANSWER (success or refusal) clears
 *     the input and refreshes the history bounds;
 *   - one in-flight guard for the whole proxy row (the busy lamp);
 *   - history bounds from the last navigate answer (the documented give-up);
 *   - a dead session surfaces as the closed status, never a crash (404/409)
 *     — reported through the panel's ONE death seam, `onDead(notify)`.
 *
 * Per-mount by construction (ADR-0020 D1). The panel owns `sessionId`, the
 * header binding and the focused tab; this machine reads them LIVE through
 * getters and owns only its busy flag and its bounds.
 */
export class ProxyVerbs {
	#getSessionId: () => string | null;
	#getApiBase: () => string;
	#getHeader: () => { clearInput(): void } | null;
	#getFocusTargetId: () => string | undefined;
	#onDead: (notify: boolean) => void;

	busy = $state(false);
	canBack = $state(false);
	canForward = $state(false);

	constructor(
		getSessionId: () => string | null,
		getApiBase: () => string,
		getHeader: () => { clearInput(): void } | null,
		getFocusTargetId: () => string | undefined,
		onDead: (notify: boolean) => void
	) {
		this.#getSessionId = getSessionId;
		this.#getApiBase = getApiBase;
		this.#getHeader = getHeader;
		this.#getFocusTargetId = getFocusTargetId;
		this.#onDead = onDead;
	}

	/** One POST for every proxy verb; the ANSWER (success or refusal)
	 *  clears the input and refreshes the history bounds. */
	async proxy(body: unknown): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId || this.busy) return;
		this.busy = true;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/navigate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			});
			if (res.ok) {
				const info = (await res.json()) as { currentIndex?: number; entryCount?: number };
				const idx = info.currentIndex ?? 0;
				const count = info.entryCount ?? 1;
				this.canBack = idx > 0;
				this.canForward = idx < count - 1;
				this.#getHeader()?.clearInput();
			} else if (res.status === 404 || res.status === 409) {
				// death notice (Ladder D4) rides the seam only on 409
				this.#onDead(res.status === 409);
			}
		} catch {
			/* transient — the status strip shows liveness via frames anyway */
		} finally {
			this.busy = false;
		}
	}

	goHistory(dir: 'back' | 'forward'): void {
		void this.proxy({ action: dir });
	}

	/** Long-press history dropdown (operator-approved 2026-10-28): the
	 *  header reports the picked list index; the panel performs the TRUE
	 *  travel POST (Page.navigateToHistoryEntry — no new history entry)
	 *  and the answer refreshes the bounds exactly like a proxy verb. */
	async goHistoryTo(index: number): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId || this.busy) return;
		this.busy = true;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/history', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ targetId: this.#getFocusTargetId(), index })
			});
			if (res.ok) {
				const info = (await res.json()) as { currentIndex?: number; entryCount?: number };
				const idx = info.currentIndex ?? 0;
				const count = info.entryCount ?? 1;
				this.canBack = idx > 0;
				this.canForward = idx < count - 1;
				this.#getHeader()?.clearInput();
			} else if (res.status === 409) {
				this.#onDead(true);
			}
		} catch {
			/* transient — the mirror keeps painting whatever face is live */
		} finally {
			this.busy = false;
		}
	}
}
