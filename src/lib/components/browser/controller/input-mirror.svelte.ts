/**
 * InputMirror — the glass panel's input mirror (ADR-0019 shell standard;
 * extracted verbatim from BrowserPanel.svelte: ADR-0029 D6 input scaling,
 * ADR-0061 D2/D3/D5 the wire clipboard, D4 the context menu, D6 the live
 * pointer state, D7/D8 the selection verbs).
 *
 * Carries, unchanged:
 *   - letterbox-aware coordinate mapping against the transform-true wrap
 *     rect (displayed ÷ viewport), null on the bars — no phantom clicks;
 *   - move coalescing per animation frame; press/drag/release carries the
 *     live left-button state and clickCount from MouseEvent.detail;
 *   - the panel's OWN context menu (what the right-click landed on comes
 *     from the /element data pass) and its outside-pointerdown capture;
 *   - chunked, IN-ORDER text dispatch (>4096 client-side) for the native
 *     paste event and the header Paste button alike;
 *   - ⌘A / ⌘C as VERBS; every other chord and Alt swallowed, never dispatched.
 *
 * Per-mount by construction (ADR-0020 D1). The panel owns `wrap`,
 * `sessionId` and the frame viewport; this machine reads them LIVE through
 * getters. A 409 on any dispatch is the death notice — reported through the
 * panel's ONE death seam, `onDead(true)`.
 */
import { createMoveCoalescer, scalePoint } from '../mirror-input.ts';
import { pasteChunks } from '$lib/utils/paste-chunks.js';
import { dispatchClipboardPaste, type PasteOutcome } from '$lib/utils/browser-paste.js';

type CtxMenu = { px: number; py: number; href: string | null; src: string | null; selection: string | null };

export class InputMirror {
	#getWrap: () => HTMLDivElement | null;
	#getSessionId: () => string | null;
	#getApiBase: () => string;
	#getViewport: () => { w: number; h: number };
	#proxy: (body: unknown) => Promise<void>;
	#openTab: (url: string) => Promise<void>;
	#onDead: (notify: boolean) => void;
	#stop: (() => void) | null = null;

	/** The context menu's facts (null = closed) — the content layer renders it. */
	ctxMenu = $state<CtxMenu | null>(null);
	#ctxPoint: { x: number; y: number } | null = null;
	#leftHeld = false;

	/** ADR-0061 D6: the dispatch carries its LIVE pointer state — a
	 *  button-less mouseMoved is a HOVER in Chromium; press-drag-release never
	 *  selected anything without it. */
	#moves = createMoveCoalescer((cb) => requestAnimationFrame(cb), (x, y) =>
		void this.post(
			this.#leftHeld
				? { kind: 'mouse', type: 'mouseMoved', x, y, button: 'left', buttons: 1, clickCount: 1 }
				: { kind: 'mouse', type: 'mouseMoved', x, y }
		));

	constructor(
		getWrap: () => HTMLDivElement | null,
		getSessionId: () => string | null,
		getApiBase: () => string,
		getViewport: () => { w: number; h: number },
		proxy: (body: unknown) => Promise<void>,
		openTab: (url: string) => Promise<void>,
		onDead: (notify: boolean) => void
	) {
		this.#getWrap = getWrap;
		this.#getSessionId = getSessionId;
		this.#getApiBase = getApiBase;
		this.#getViewport = getViewport;
		this.#proxy = proxy;
		this.#openTab = openTab;
		this.#onDead = onDead;
		this.#stop = $effect.root(() => {
			$effect(() => {
				// the context menu closes on any pointerdown OUTSIDE it (capture, so a
				// glass click never both dismisses and acts)
				if (!this.ctxMenu) return;
				const onPD = (e: PointerEvent) => {
					const t = e.target as HTMLElement | null;
					if (t && t.closest('[data-testid="browser-ctxmenu"]')) return;
					this.ctxClose();
				};
				window.addEventListener('pointerdown', onPD, { capture: true });
				return () => window.removeEventListener('pointerdown', onPD, { capture: true });
			});
		});
	}

	async post(input: unknown): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/input', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(input)
			});
			if (res.status === 409) {
				this.#onDead(true); // the death notice rides upward (Ladder D4)
			}
		} catch {
			/* transient — the status strip shows liveness via frames anyway */
		}
	}

	#toViewportCx(e: MouseEvent): { x: number; y: number } | null {
		const wrap = this.#getWrap();
		if (!wrap) return null;
		const r = wrap.getBoundingClientRect();
		// letterbox-aware: maps against the CONTAINED image rect, and returns
		// null on the letterbox bars (no phantom clicks off-page)
		return scalePoint(e.clientX, e.clientY, r.left, r.top, r.width, r.height, this.#getViewport().w, this.#getViewport().h);
	}

	/** ADR-0061 D6 (amendment, 2026-11-12): clickCount comes from
	 *  MouseEvent.detail — Chromium word-selects only on a clickCount:2 pair. */
	pointerDown(e: MouseEvent): void {
		if (e.button !== 0) return;
		this.#leftHeld = true;
		const p = this.#toViewportCx(e);
		if (p) void this.post({ kind: 'mouse', type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: e.detail || 1 });
	}
	pointerUp(e: MouseEvent): void {
		if (e.button !== 0) return;
		this.#leftHeld = false;
		const p = this.#toViewportCx(e);
		if (p) void this.post({ kind: 'mouse', type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: e.detail || 1 });
	}
	pointerMove(e: MouseEvent): void {
		const p = this.#toViewportCx(e);
		if (p) this.#moves.push(p.x, p.y);
	}

	/** BUGFIX 2026-10-25 (rounds 1 and 2): Chrome's NATIVE right-click menu is
	 *  browser UI — it never renders in the page, so the screencast can never
	 *  show it. DSI supplies its OWN menu: what the right-click landed on comes
	 *  from the /element data pass; actions ride the wire (opentab / clipboard
	 *  / the page's own menu via a dispatched right-click). */
	contextMenu(e: MouseEvent): void {
		e.preventDefault();
		const p = this.#toViewportCx(e);
		this.#ctxPoint = p;
		// wrap-LOCAL coords: the menu renders inside the glass wrap (position
		// fixed is unreliable here — a floor ancestor transform becomes the
		// containing block for fixed elements and misplaced the menu)
		const rect = this.#getWrap()?.getBoundingClientRect();
		const menuW = 190, menuH = 240; // ADR-0061: +1 row (Copy text)
		const px = rect ? Math.min(e.clientX - rect.left, rect.width - menuW - 6) : e.clientX;
		const py = rect ? Math.min(e.clientY - rect.top, rect.height - menuH - 6) : e.clientY;
		this.ctxMenu = { px: Math.max(6, px), py: Math.max(6, py), href: null, src: null, selection: null };
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		void (async () => {
			try {
				const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/element', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ x: p?.x ?? 0, y: p?.y ?? 0 })
				});
				if (res.ok && this.ctxMenu) {
					const el = (await res.json()) as { href: string | null; src: string | null; selection: string | null };
					this.ctxMenu = { ...(this.ctxMenu as { px: number; py: number }), href: el.href, src: el.src, selection: el.selection ?? null };
				}
			} catch {
				/* menu still shows the wire-independent items */
			}
		})();
	}
	ctxClose(): void {
		this.ctxMenu = null;
	}
	#ctxSendRightClick(): void {
		const p = this.#ctxPoint;
		this.ctxClose();
		if (!p) return;
		void this.post({ kind: 'mouse', type: 'mousePressed', x: p.x, y: p.y, button: 'right', clickCount: 1 });
		void this.post({ kind: 'mouse', type: 'mouseReleased', x: p.x, y: p.y, button: 'right', clickCount: 1 });
	}
	ctxAct(action: string): void {
		const m = this.ctxMenu;
		this.ctxClose();
		if (!m) return;
		if (action === 'open-image' && m.src) return void this.#openTab(m.src);
		if (action === 'copy-image' && m.src) return void this.#ctxCopy(m.src);
		if (action === 'open-link' && m.href) return void this.#openTab(m.href);
		if (action === 'copy-link' && m.href) return void this.#ctxCopy(m.href);
		// ADR-0061 D4: the page's SELECTION rides the /element data pass —
		// Copy text delivers it to the operator's clipboard via ctxCopy.
		if (action === 'copy-text' && m.selection) return void this.#ctxCopy(m.selection);
		if (action === 'reload') return void this.#proxy({ action: 'reload' });
		if (action === 'send-right-click') return this.#ctxSendRightClick();
	}
	async #ctxCopy(text: string): Promise<void> {
		this.ctxClose();
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			/* clipboard permission denied — nothing honest to show */
		}
	}

	/** ADR-0061 D2/D3 — the wire clipboard, host→glass. The native paste
	 *  event carries the host clipboard in the operator's REAL browser (no
	 *  permission needed); preventDefault keeps the DSI page itself from
	 *  receiving the text. Chunks post IN ORDER — the relay chain is
	 *  serialized only if the client awaits each response. Empty clipboard
	 *  text is a no-op (no POST). */
	paste(e: ClipboardEvent): void {
		e.preventDefault();
		const text = e.clipboardData?.getData('text') ?? '';
		if (!text) return;
		void this.sendTextChunks(text);
	}
	/** ONE chunked kind:'text' dispatch path — the paste event and the
	 *  header Paste button (D5) both land here. */
	async sendTextChunks(text: string): Promise<void> {
		for (const chunk of pasteChunks(text)) await this.post({ kind: 'text', text: chunk });
	}
	/** The header Paste button's dispatch (D5): readText in the operator's
	 *  browser, then the same chunked path. Honest outcomes only. */
	pasteFromHost(): Promise<PasteOutcome> {
		if (!this.#getSessionId()) return Promise.resolve('denied');
		return dispatchClipboardPaste((chunk) => this.sendTextChunks(chunk));
	}
	wheel(e: WheelEvent): void {
		const p = this.#toViewportCx(e);
		if (!p) return;
		e.preventDefault();
		void this.post({ kind: 'mouse', type: 'mouseWheel', x: p.x, y: p.y, deltaX: e.deltaX, deltaY: e.deltaY });
	}

	/** ADR-0061 D7/D8 (amendments 2026-11-12): the selection chords cross
	 *  the wire as VERBS, never as key events. ⌘A selects all inside the
	 *  glass; ⌘C reads the glass selection over the point-less /element
	 *  pass and writes it to the OPERATOR's clipboard. Every other chord
	 *  stays swallowed (the v-prefix lesson — chords never dispatch). */
	async #glassSelectionVerb(selectAllMode: boolean): Promise<void> {
		const sessionId = this.#getSessionId();
		if (!sessionId) return;
		try {
			const res = await fetch(this.#getApiBase() + '/api/browser/' + sessionId + '/element', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(selectAllMode ? { selectAll: true } : { selectionOnly: true })
			});
			if (res.ok && !selectAllMode) {
				const el = (await res.json()) as { selection: string | null };
				if (el.selection) {
					try {
						await navigator.clipboard.writeText(el.selection);
					} catch {
						/* clipboard permission denied — nothing honest to show */
					}
				}
			}
		} catch {
			/* transient — the next chord retries */
		}
	}
	/** The canvas key relay. Carries NO Alt-digit arm — the window-level
	 *  owner (the shell's onWindowKey) has it; single owner, no double fire. */
	onKey(e: KeyboardEvent): void {
		if (e.metaKey || e.ctrlKey) {
			// the selection verbs: preventDefault keeps the DSI page from
			// select-all-ing / copying ITSELF (the operator's target is glass)
			const k = e.key.toLowerCase();
			if (!e.altKey && (k === 'a' || k === 'c')) {
				e.preventDefault();
				void this.#glassSelectionVerb(k === 'a');
				return;
			}
			return; // every other chord stays off the wire
		}
		if (e.altKey) return; // Alt+N owns the window level; others never dispatch
		// printable keyDowns MUST carry text — CDP inserts characters only
		// from the text field (raw key events without it move no caret)
		void this.post({
			kind: 'key',
			type: e.type === 'keydown' ? 'keyDown' : 'keyUp',
			key: e.key,
			code: e.code,
			windowsVirtualKeyCode: e.keyCode,
			text: e.type === 'keydown' && e.key.length === 1 ? e.key : undefined
		});
	}

	/** Releases the effect root (the outside-pointerdown listener with it). */
	destroy(): void {
		this.#stop?.();
		this.#stop = null;
	}
}
