	import { isPollDeadline, pollStarveSignal } from '$lib/config';
	import { appConfig } from '$lib/services/config/app-config.svelte';
/**
 * floor-registry/drag — the gutter-drag resize machine + afterglow, the
 * honest-slider settle, and the two absorbed legacy jobs (ADR-0022 W4).
 *
 * Moved WHOLE from the state home (floor-registry.svelte.ts): the gutter
 * drag (snapshot → move → mouseup badge freeze → 10s fade), the ControlBar
 * resize-all, the markdown file-link gate, and the dual-fetch wire cold
 * load. Reactive gesture state (drag snapshot, badge fading) lives in the
 * state home's `st` hub; the non-reactive gesture refs (start index,
 * fade timer, badge ids) in `dragRefs` — this module writes them, the
 * home stays the ONE state writer home (ADR-0019 D2).
 */
import { SvelteSet } from 'svelte/reactivity';
import { subscribeFloorChannel, whenFloorWireOpen } from '$lib/services/floor/stream-hub.svelte';
import { clampPanelWidth, resizeAllByRegistry, applyPresetWidthsByRegistry } from '$lib/utils/panel-prefs';
// W3 (ADR-0062 D8): the pure drag math lives in the package; the DSI
// config-driven bound site is INJECTED as the clamp.
import { isUniformRow, resizeOne, scaleProportionally } from '@deepseek-insight/container-base';
import type { WidthClamp } from '@deepseek-insight/container-base';
const clampWidth: WidthClamp = (width, kind) => clampPanelWidth(width, kind as DsiPanelEntry['kind']);
import { parseFileLinkHref, resolveFileLinkTarget, workspaceRootDirs } from '$lib/utils/file-link';
import type { ColdLoad } from '$lib/services/workspace/page-feeds.svelte';
import {
	failureFromHostCode,
	tailFailed,
	wireLost,
	type ColdFailure
} from '$lib/services/conversation/cold-failure';
import type { DsiEntry, DsiPanelEntry } from '$lib/types';
import {
	st,
	floorSeam,
	dragRefs,
	openWorkspaceExplorer,
	sessionWorkspaceExplorer,
	openWorkspaceFile,
	openWorkspaceFolder,
	showFloorToast,
	disposeFloorToast
} from '$lib/services/panels/floor-registry.svelte';

const d = floorSeam;

/** Width-badge afterglow (2026-08-28): the panel ids whose width left
 * the drag snapshot at mouseup — badged through a 10s fade after the
 * drag ends. LIVE visibility is derived from `drag` + `panels`. */
function changedBadgeIds(): SvelteSet<string> {
	if (st.drag === null) return new SvelteSet();
	const ids = new SvelteSet<string>();
	for (let i = 0; i < st.panels.length; i++) {
		if (st.panels[i].width !== st.drag.widths[i]) ids.add(st.panels[i].id);
	}
	return ids;
}

export function doStartPanelResize(e: MouseEvent, index: number): void {
	// A new gesture opens a FRESH frame window — a frame still queued from
	// the previous drag must not swallow this drag's first move.
	if (moveFrame !== null) {
		cancelAnimationFrame(moveFrame);
		moveFrame = null;
	}
	pendingMove = null;
	dragRefs.startIndex = index;
	st.drag = { startX: e.clientX, widths: st.panels.map((p) => p.width), shift: e.shiftKey };
	// A new drag cancels any afterglow — badges go LIVE again (or hide
	// until a width actually leaves the new snapshot).
	if (dragRefs.timer !== null) {
		clearTimeout(dragRefs.timer);
		dragRefs.timer = null;
	}
	st.widthBadgeFading = false;
	dragRefs.ids.clear();
}

// ── Coalesced move (The Drag Frame ADR 2026-10-27) ───────────────────
// Mousemove fires at input-device rate (often faster than the display);
// the coalescer keeps ONE pending frame and applies only the LATEST
// event, so the floor does at most one width write + one relayout per
// animation frame. The machine below stays synchronous — the route's
// <svelte:window onmousemove> calls the coalescer; the unit tests call
// the raw machine.
let pendingMove: MouseEvent | null = null;
let moveFrame: number | null = null;

export function onPanelWindowMouseMoveCoalesced(e: MouseEvent): void {
	if (st.drag === null) return; // no active drag — drop, never queue a frame
	if (moveFrame !== null) {
		pendingMove = e; // a frame is already queued — just refresh the latest
		return;
	}
	// First move of a frame window applies IMMEDIATELY (instant feedback at
	// drag start; a test environment with an unpumped rAF still sees the
	// write), then the frame coalesces every later move into one apply.
	onPanelWindowMouseMove(e);
	moveFrame = requestAnimationFrame(() => {
		moveFrame = null;
		const ev = pendingMove;
		pendingMove = null;
		if (ev !== null) onPanelWindowMouseMove(ev);
	});
}

export function onPanelWindowMouseMove(e: MouseEvent): void {
	if (!st.drag) return;
	const delta = e.clientX - st.drag.startX;
	if (st.drag.shift) {
		// Shift+drag: proportional — every panel keeps its snapshot share.
		st.panels = scaleProportionally(st.panels, st.drag.widths, delta, clampWidth);
		return;
	}
	// Plain drag: individual — only the dragged panel's width moves
	// (2026-08-28); the neighbors keep their values.
	st.panels = resizeOne(st.panels, st.drag.widths, dragRefs.startIndex, delta, clampWidth);
}

export function onPanelWindowMouseUp(): void {
	if (st.drag === null) return;
	// Flush the coalesced frame: the drag's FINAL position must land before
	// the badge set freezes against the snapshot.
	if (moveFrame !== null) {
		cancelAnimationFrame(moveFrame);
		moveFrame = null;
	}
	if (pendingMove !== null) {
		const ev = pendingMove;
		pendingMove = null;
		onPanelWindowMouseMove(ev);
	}
	// Arm the afterglow BEFORE clearing the snapshot: the changed set
	// (computed against `drag`) freezes into the fading ids.
	const frozen = changedBadgeIds();
	dragRefs.ids.clear();
	for (const id of frozen) dragRefs.ids.add(id);
	st.drag = null;
	st.widthBadgeFading = true;
	if (dragRefs.timer !== null) clearTimeout(dragRefs.timer);
	dragRefs.timer = setTimeout(() => {
		st.widthBadgeFading = false;
		dragRefs.ids.clear();
		dragRefs.timer = null;
	}, 10_000);
	// Honest slider (mouseUP, never mid-drag): a drag that lands ALL
	// panels uniform syncs the width preset — the slider then tells the
	// truth; a mixed row leaves the preset untouched.
	if (isUniformRow(st.panels)) d().setPanelWidthPreset(st.panels[0].width);
}

/** Mount cleanup — the drag afterglow timer and any pending coalesced
 *  move frame die with the page. */
export function disposeFloorGestures(): void {
	if (moveFrame !== null) {
		cancelAnimationFrame(moveFrame);
		moveFrame = null;
		pendingMove = null;
	}
	if (dragRefs.timer !== null) {
		clearTimeout(dragRefs.timer);
		dragRefs.timer = null;
	}
	disposeFloorToast();
}

// ── ControlBar (W5 5.1): resize-all sets every panel + the preset ────
/** Honest-slider's "slider sets all panels" leg (REALTIME, 2026-08-27):
 * one width for every flagged lane + the uniform preset. ADR-0065 W3:
 * the sweep loops the PANEL CONTRACT REGISTRY — only kinds flagged
 * resizableByPreset join (today: conversation), each through its OWN
 * band; this module names no kinds. The preset follows the
 * conversation-band clamp (the same convention as before the registry). */
export function resizeAll(width: number): void {
	const w = clampPanelWidth(width);
	d().setPanelWidthPreset(w);
	st.panels = resizeAllByRegistry(st.panels, w);
}

// ── Width Preset Chord (ADR-0006a): one preset snaps every lane ──────
/** Alt+S + digit lands here: every flagged lane follows its chord leg —
 *  each clamped through the kind's own band (panel-prefs declarations)
 *  so a yaml value can't escape the kind's bounds. ADR-0065 W3: the
 *  sweep is the registry loop (applyPresetWidthsByRegistry) — the
 *  declarations own which lane follows agent px and which follows glass
 *  px; workspace lanes are unflagged and keep their widths. The
 *  honest-slider preset follows the conversation width (the same
 *  convention resizeAll uses). Persistence is the existing dsi-panels
 *  save effect — the reload restore path needs no new writer. */
export function applyWidthPreset(agentPx?: number, glassPx?: number): void {
	const a = agentPx === undefined ? undefined : clampPanelWidth(agentPx, 'conversation');
	if (a !== undefined) d().setPanelWidthPreset(a);
	st.panels = applyPresetWidthsByRegistry(st.panels, agentPx, glassPx);
}

// ── Markdown file-link gate (File Link Intent ADR 2026-09-25 D3) ─────
/** A transcript file link publishes ONLY after the tree route proves
 * the entry exists inside the session's workspace and reports its kind
 * (ADR-0155 D2) — the gate lives in the shared util; anything else drops
 * the click. A FILE publishes the file intent; a DIRECTORY reveals the
 * folder (openWorkspaceFolder — no tab, no file read); an `other` entry
 * never passes the gate. No navigation ever
 * happens. No explorer yet ⇒ OPEN ONE (amendment 2026-09-25): the link
 * itself opens the panel; without a workspace root there is nothing to
 * open. W2 (T2.3): moved wholesale from the route — pure machine over
 * the deps seam + the shared utils. */
export async function openFileLinkFromMarkdown(sessionId: string, rawHref: string): Promise<void> {
	const { path, lines } = parseFileLinkHref(rawHref);
	if (path === '') return;
	// Fullpath Bow ADR 2026-09-26 D1: resolve against the session's
	// workspace root BEFORE the gate; the helper owns the resolved-first,
	// as-is-retry probe order and returns null when both candidates refuse.
	const resolved = await resolveFileLinkTarget(
		sessionId,
		path,
		d().getWorkspaceFor(sessionId),
		undefined,
		workspaceRootDirs
	);
	if (resolved === null) {
		showFloorToast(path);
		return;
	}
	if (!sessionWorkspaceExplorer(sessionId)) {
		const root = d().getWorkspaceFor(sessionId);
		if (!root) return;
		openWorkspaceExplorer(sessionId, root);
	}
	const { path: target, kind } = resolved;
	switch (kind) {
		case 'directory':
			openWorkspaceFolder(sessionId, target);
			return;
		case 'file':
			openWorkspaceFile(sessionId, target, lines);
			return;
	}
}

// ── Runtime cold load — wire frame (ADR-0088 D2) ─────────────────────
/** The platform-guard fallback: the OLD dual fetch (/events?full=1 then
 *  /history), kept byte-for-byte for unit environments without
 *  EventSource (roster-push-client idiom) — the happy path on a real
 *  page never touches HTTP. /events?full=1 carries entries+lastSeq+
 *  running+pending/settled answers; /history carries hasMore. Its
 *  beforeSeq anchor needs the tail's lastSeq, so the events response
 *  resolves first — the only serialization. W2 (T2.6): moved wholesale
 *  from the route — a pure wire read over the global fetch.
 *
 *  ADR-0145 D4: every failure classifies itself before leaving this
 *  function — a refused route is wire-lost; an ok:false body maps its
 *  host code through the shared vocabulary; a body that fails without
 *  naming any error is an honest tail-failed. `null` is retired. */
export async function fetchColdOverHttp(sessionId: string): Promise<ColdLoad | ColdFailure> {
	// ADR-0152 D3: the cold twin's fetches carry the SAME deadline as the polls.
	// A deadline rejection is classified here like every other failure — it
	// never escapes as a throw (the function's own contract).
	const deadlineFetch = async (url: string): Promise<Response | null> => {
		try {
			return await fetch(url, { signal: pollStarveSignal(appConfig().conversation.pollStarveMs) });
		} catch (err) {
			if (isPollDeadline(err)) return null;
			throw err;
		}
	};
	const eventsRes = await deadlineFetch(
		`/api/dsh/session/${encodeURIComponent(sessionId)}/events?full=1`
	);
	if (eventsRes === null) return tailFailed('the cold load hit its deadline — no answer within conversation.pollStarveMs');
	if (!eventsRes.ok) return wireLost(`the cold twin's /events route answered HTTP ${eventsRes.status}`);
	const events = (await eventsRes.json()) as {
		ok: boolean;
		entries?: DsiEntry[];
		lastSeq?: number;
		running?: boolean;
		pendingAnswers?: ColdLoad['pendingAnswers'];
		settledAnswers?: ColdLoad['settledAnswers'];
		permission?: ColdLoad['permission'];
		imageLimits?: ColdLoad['imageLimits'];
		knobEvents?: ColdLoad['knobEvents'];
		deliverables?: ColdLoad['deliverables'];
		error?: { code: string; message: string };
	};
	if (!events.ok) {
		if (!events.error) {
			return tailFailed(`the cold twin answered ok:false with no error shape (HTTP ${eventsRes.status})`);
		}
		return failureFromHostCode(events.error.code ?? 'unknown', events.error.message ?? '');
	}
	const lastSeq = events.lastSeq ?? -1;
	// Tail hasMore: /history requires beforeSeq; anchor just under the
	// tail — a non-empty older page means older history exists.
	let hasMore = false;
	// A deadline on the history page is a degraded answer, not a failure:
	// the tail already loaded; hasMore simply stays false this round.
	const historyRes = await deadlineFetch(
		`/api/dsh/session/${encodeURIComponent(sessionId)}/history?beforeSeq=${lastSeq + 1}`
	);
	if (historyRes !== null && historyRes.ok) {
		const history = (await historyRes.json()) as {
			ok: boolean;
			entries?: DsiEntry[];
			hasMore?: boolean;
		};
		if (history.ok) hasMore = (history.entries?.length ?? 0) > 0 || history.hasMore === true;
	}
	return {
		title: null,
		workspace: null,
		// The dual fetch carries no session row — the panel's agent chip
		// falls back to the spine summaries.
		agentPreset: null,
		entries: events.entries ?? [],
		lastSeq,
		running: events.running ?? false,
		hasMore,
		pendingAnswers: events.pendingAnswers ?? [],
		settledAnswers: events.settledAnswers ?? [],
		permission: events.permission ?? null,
		imageLimits: events.imageLimits ?? null,
		knobEvents: events.knobEvents ?? [],
		deliverables: events.deliverables ?? []
	};
}

/** The cold-reply frame's data leg (the floor stream hub's answer).
 *  ADR-0145 D3/D4: the frame carries the classified failure when the
 *  load is null — exactly one of the two legs is non-null. */
interface FloorColdReplyWire {
	requestId?: string;
	load?: ColdLoad | null;
	failure?: ColdFailure | null;
}

/** The wire round trip's reply timeout: a lost reply resolves wire-lost
 *  through the dead-card path — NEVER a hung loader (the pageFeeds
 *  coldInFlight guard depends on the settle). */
export const COLD_REPLY_TIMEOUT_MS = 8000;

/**
 * fetchColdFromWire (ADR-0088 D2): a cold-request/cold-reply round trip
 * on THE floor wire — one tiny POST carries the request; the session tail
 * (the EXTRACTED buildColdTail the HTTP route also serves) rides back as
 * a cold-reply frame. The requester matches by requestId (a stale or
 * foreign reply is ignored); a lost/timed-out reply resolves wire-lost.
 * The HTTP dual fetch survives ONLY behind the no-EventSource platform
 * guard (unit environments). page-feeds.svelte.ts and the +page.svelte
 * panel branches are untouched — this swap is invisible above the seam.
 */
export async function fetchColdFromWire(sessionId: string): Promise<ColdLoad | ColdFailure> {
	if (typeof EventSource === 'undefined') return fetchColdOverHttp(sessionId);
	const requestId =
		typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
			? crypto.randomUUID()
			: 'req-' + Math.random().toString(36).slice(2);
	let settle: ((value: ColdLoad | ColdFailure) => void) | null = null;
	const replyPromise = new Promise<ColdLoad | ColdFailure>((resolve) => {
		settle = resolve;
	});
	// Subscribe FIRST (the reply channel must be live before the request
	// fires), release in finally — the attach lives exactly one round trip.
	const off = subscribeFloorChannel<FloorColdReplyWire>('cold-reply', undefined, (data) => {
		if (!data || typeof data !== 'object') return;
		if (data.requestId !== requestId) return; // a stale/foreign reply — ignored
		// ADR-0145 D4: the frame's classified failure rides through; a
		// frame with NEITHER leg (an old server mid-HMR — load:null,
		// failure:null) is honestly wire-lost, the one value null used
		// to lie about.
		settle?.(data.failure ?? data.load ?? wireLost('the cold-reply frame carried neither load nor failure'));
	});
	// RCA 2026-12-02 (the first cold load on a fresh page loses the wire
	// race): subscribe alone does NOT put the reply sink on the server —
	// THE EventSource is still handshaking when the POST below lands, the
	// server pushes the reply into a sink set that does not hold us, and
	// the 8 s backstop then declares a live session "reaped". The gate was
	// built for this (whenFloorWireOpen, "the cold request's gate") and
	// imported here without ever being awaited — await it before the POST.
	// A bounded wait: a dead wire still settles through the backstop below
	// rather than hanging the loader.
	await whenFloorWireOpen(2000);
	// The timeout backstop starts BEFORE the request: a POST that hangs in
	// a starved socket pool (the freeze this ADR kills) must still settle
	// wire-lost — a backstop created after an await can never fire. A
	// background-tab throttle can stretch the wait, but it ends.
	const timer = new Promise<ColdFailure>((resolve) => {
		setTimeout(
			() => resolve(wireLost(`the cold reply never landed within ${COLD_REPLY_TIMEOUT_MS} ms`)),
			COLD_REPLY_TIMEOUT_MS
		);
	});
	try {
		const res = await fetch('/api/floor/stream', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ requestId, sessionId })
		});
		if (!res.ok) return wireLost(`the floor wire refused the cold request: HTTP ${res.status}`);
		// Lost reply → wire-lost on the timeout; a matched reply resolves early.
		return await Promise.race([replyPromise, timer]);
	} catch (err) {
		// a failed POST classifies wire-lost — the dead-card path, never a throw
		return wireLost(`the cold-request POST failed: ${err instanceof Error ? err.message : String(err)}`);
	} finally {
		off();
	}
}
