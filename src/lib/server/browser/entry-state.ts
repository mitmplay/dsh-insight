/**
 * ADR-0095 D1/D2 — the one ledger. Every browser/* module imports the entry
 * from here; nothing else holds state().
 *
 * The per-glass record (RegistryEntry), its types and refusal, the ordinal
 * helpers, the process-global ledger with its boot-time orphan sweep, and the
 * lookup/subscription functions over the entry. This module imports NO
 * decomposition sibling — relay.js, conversation-resolver.js, chassis-shared.js
 * and insight-config.js are the unchanged shared layer (ADR-0095 §6).
 */
import { spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { CDPSession, BrowserContext, Page } from 'playwright-core';

import { readBrowserConfig } from '$lib/server/insight-config.js';
import { resolveConversationId } from './conversation-resolver.js';
import { OWNER_MARKER } from './chassis-shared.js';
import { BrowserRelay } from './relay.js';

/** The plain-open identity spoofs (ADR-0046 D3 reasoning, kept for plain
 *  launches;
 *  ADR-0047 D3). */
export const PLAIN_IDENTITY = {
	userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
	timezoneId: 'America/New_York',
	locale: 'en-US'
} as const;

/** Glass-tab-ids task 1: per-session ordinal tab id seams. Pure map
 *  surgery over RegistryEntry — no CDP, no I/O — so the whole lifecycle
 *  (mint → heal-preserve → retire) is unit-testable without a browser.
 *  Ordinals start at 1 and are NEVER reused within a session. */
export type TabRef = number | 'active' | string;
export type TabIdResolution = { ok: true; targetId: string; tabId: number } | { ok: false; error: string };

export type OrdinalEntry = Pick<RegistryEntry, 'tabIds' | 'nextTabId' | 'activeTargetId'>;

/** Mint the next ordinal for targetId (idempotent: an already-minted
 *  targetId returns its existing ordinal — lazy attach and heal re-enter). */
export function mintTabId(entry: OrdinalEntry, targetId: string): number {
	// Lazy init: hand-built test entries and pre-task live entries may not
	// carry the map yet — mint is the seam that creates it, so the other
	// helpers can rely on it existing (empty = no ordinals minted).
	const tabIds = (entry.tabIds ??= new Map<number, string>());
	for (const [ord, tid] of tabIds) {
		if (tid === targetId) return ord;
	}
	entry.nextTabId ??= 1; // hand-built test entries may not carry the counter
	const ord = entry.nextTabId;
	entry.nextTabId = ord + 1;
	entry.tabIds.set(ord, targetId);
	return ord;
}

/** ADR-0040 Amendment 4 (D-A5): the OWNER hand claims a newborn. Called
 *  from the entry's own context 'page' listener — a claimed targetId is
 *  owner-born no matter what the browser-level watcher saw first. Pure. */
export function claimOwnerBirth(entry: RegistryEntry, targetId: string): void {
	(entry.ownBirths ??= new Set<string>()).add(targetId);
}

/** ADR-0040 Amendment 4 (D-A6): a GUEST birth is a citizen without the
 *  throne — mint an ordinal, append tabOrder (lands LAST), and NEVER move
 *  the active pointer (appear without stealing focus). Guards: closed
 *  sessions refuse; a target the entry already knows (or the owner hand
 *  claimed) is a no-op. Pure. Returns true when the guest was admitted. */
export function admitGuestBirth(
	e: Pick<RegistryEntry, 'tabOrder' | 'tabs' | 'closed'> & Partial<Pick<RegistryEntry, 'ownBirths'>>,
	targetId: string
): boolean {
	if (e.closed) return false;
	if (e.ownBirths?.has(targetId)) return false;
	if (e.tabOrder.includes(targetId) || e.tabs.has(targetId)) return false;
	e.tabOrder.push(targetId);
	mintTabId(e as unknown as OrdinalEntry, targetId);
	return true;
}

/** Retire a closed tab: drop both map sides. The ordinal itself is gone —
 *  mintTabId never hands it out again. */
export function retireTabId(entry: OrdinalEntry, targetId: string): void {
	if (!entry.tabIds) return;
	for (const [ord, tid] of entry.tabIds) {
		if (tid === targetId) {
			entry.tabIds.delete(ord);
			return;
		}
	}
}

/** HEAL PRESERVES ORDINALS: healHandles swaps a dead CDP handle for a
 *  fresh session — the tab's ordinal must survive with its value
 *  rewritten to the new targetId. An unknown page (first sight during
 *  heal) falls back to a fresh mint. */
export function healPreserveOrdinal(entry: OrdinalEntry, oldTargetId: string, newTargetId: string): number {
	const tabIds = (entry.tabIds ??= new Map<number, string>());
	for (const [ord, tid] of tabIds) {
		if (tid === oldTargetId) {
			entry.tabIds.set(ord, newTargetId);
			return ord;
		}
	}
	return mintTabId(entry, newTargetId);
}

/** Resolve a tab reference — ordinal (number / numeric string), the
 *  'active' pointer, or a raw targetId — to { targetId, tabId }. A
 *  retired or unknown ordinal is an EXPLICIT error: no silent
 *  nearest-match (glass-tab-ids global constraint). */
export function resolveTab(entry: OrdinalEntry, ref: TabRef): TabIdResolution {
	if (ref === 'active') {
		if (!entry.activeTargetId) return { ok: false, error: 'no active tab' };
		for (const [ord, tid] of entry.tabIds ?? []) {
			if (tid === entry.activeTargetId) return { ok: true, targetId: tid, tabId: ord };
		}
		return { ok: false, error: 'active tab has no ordinal: ' + entry.activeTargetId };
	}
	if (typeof ref === 'number' || /^\d+$/.test(ref)) {
		const ord = Number(ref);
		const tid = entry.tabIds?.get(ord);
		if (tid === undefined) return { ok: false, error: 'unknown or retired tab ordinal: ' + ord };
		return { ok: true, targetId: tid, tabId: ord };
	}
	// raw targetId
	for (const [ord, tid] of entry.tabIds ?? []) {
		if (tid === ref) return { ok: true, targetId: tid, tabId: ord };
	}
	return { ok: false, error: 'unknown tab: ' + ref };
}

export class BrowserRegistryRefusal extends Error {
	readonly code: 'NO_SESSION' | 'CLOSED' | 'NO_TARGET' | 'BUSY';
	constructor(code: 'NO_SESSION' | 'CLOSED' | 'NO_TARGET' | 'BUSY', message: string) {
		super(message);
		this.name = 'BrowserRegistryRefusal';
		this.code = code;
	}
}

export interface BrowserSessionInfo {
	id: string;
	port: number;
	pid: number | null;
	profileDir: string;
	createdAt: string;
	mcp: 'child' | 'in-process' | 'none';
	/** MCP brain liveness: 'up' (child alive / connection open), 'down'
	 *  (child died or create failed) — the mirror works regardless (D7
	 *  fallback contract: the glass never depends on the brain). */
	mcpHealth: 'up' | 'down';
	/** Brain failure reason when health is 'down'; null otherwise. */
	mcpError: string | null;
	/** ADR-0045 amendment 3 D7 — owning harness conversation session id;
	 *  null for legacy sessions. The driver's identity match key. */
	ownerSessionId: string | null;
	/** ADR-0047 downgrade — Shift opened this glass HEADED (visible
	 *  window, disposable profile). Informational. */
	headedOpen: boolean;
	/** ADR-0088 D3 — true when open() re-homed the owner's EXISTING live
	 *  glass instead of launching a second one (the receipt says so; the
	 *  launch paths never set it). */
	rehomed?: boolean;
}

export interface OpenOptions {
	/** Headed is the point (ADR-0029 D1); override only in tests. */
	headless?: boolean;
	/** Test seam: skip the MCP child spawn (Wave 3 wires it for real). */
	spawnMcp?: boolean;
	/** Test seam: fixed port. */
	port?: number;
	/** Birth viewport — the opener measures its BrowserContent box and passes
	 *  it so the glass is born at the size of the panel it will live in
	 *  (BUGFIX round 11: no more desktop-scale first render). */
	width?: number;
	height?: number;
	/** Initial page URL — navigating paints the page, which is what makes
	 *  screencast emit its first frame (a blank page paints nothing). */
	url?: string;
	/** ADR-0045 amendment 3 D7 — the opener panel's harness session id;
	 *  recorded so drivers can claim their OWN glass. */
	ownerSessionId?: string;
	/** ADR-0047 downgrade - Shift+Click's HEADED open: a visible window on
	 *  a disposable profile. No host Chrome, no consent, nothing borrowed. */
	headedOpen?: boolean;
	/** ADR-0054 (Glass Chassis): set when this glass was born REMOTELY via
	 *  the GLASS_CHASSIS_URL companion — close() posts /close to it (the
	 *  companion kills the browser + removes the host-side disposable
	 *  profile). Undefined for local births. */
	chassisUrl?: string;
}

/** One attached page of the glass context: its own CDP session + relay
 *  (ADR-0040 D1 — one relay per page; only the ACTIVE tab streams). */
export interface TabHandle {
	targetId: string;
	/** Glass-tab-ids task 1: the session-stable ordinal minted by
	 *  mintTabId — the panel-facing tab id (never reused in a session). */
	tabId: number;
	cdp: CDPSession;
	relay: BrowserRelay;
	/** ADR-0041: the Playwright page — headless viewport changes MUST go
	 *  through Playwright's own API, or its context-level launch viewport
	 *  emulation re-asserts over any raw CDP override (the fight that kept
	 *  innerWidth pinned at the birth size). */
	page: Page;
}

export interface RegistryEntry {
	id: string;
	createdAt: string;
	context: BrowserContext;
	/** Attached tab handles keyed by CDP targetId (ADR-0040 D2). */
	tabs: Map<string, TabHandle>;
	/** Creation order of the session's tabs — the strip's row order (D5
	 *  amendment 2026-10-27): CDP's Target.getTargets order is NOT creation
	 *  order, so the strip appended new tabs wherever Chrome listed them. */
	tabOrder: string[];
	/** Glass-tab-ids task 1: ordinal → targetId. Stable per-session tab
	 *  ids the panel can address: minted on attach, retired on close,
	 *  NEVER reused (resolveTab is the only reader seam). */
	tabIds: Map<number, string>;
	/** Next ordinal mintTabId hands out (starts at 1; only grows). */
	nextTabId: number;
	/** The active-tab pointer — server-owned, never panel state (D2). */
	activeTargetId: string | null;
	/** D5 amendment 2026-10-27: stream subscribers re-bind when the pointer
	 *  moves — a brain-driven activate() must repoint the SSE, not just the
	 *  strip (the panel only reconnects itself on its OWN strip clicks). */
	activeListeners?: Set<(targetId: string) => void>;
	/** ADR-0040 Amendment 4 (D-A4): browser-scoped birth discovery — one
	 *  browser-level CDP session watching Target.targetCreated for THIS
	 *  Chrome only. Optional: hand-built test entries lack it. */
	browserCdp?: CDPSession;
	/** ADR-0040 Amendment 4 (D-A5): targetIds the OWNER hand (the entry's
	 *  own context 'page' event) has claimed. A browser-level birth that
	 *  matches a claim within the grace window is owner-born (follows);
	 *  an unclaimed one is a GUEST — mints WITHOUT moving the pointer
	 *  (appear without stealing focus, operator ruling 2026-10-31). */
	ownBirths?: Set<string>;
	/** Last requested panel viewport, re-applied on every switch (D4). */
	viewport: { width: number; height: number };
	/** Live zoom slider (2026-10-28, operator-approved): the SESSION's
	 *  content zoom — starts at the config default (browser.contentZoom),
	 *  superseded per-session by setZoom(). Hand-built test entries may
	 *  lack it; readers fall back via "e.zoom ?? cfg.contentZoom". */
	zoom: number;
	/** ADR-0041: headless glasses drive the page via Emulation (no real
	 *  window to resize); headed ones via Browser.setWindowBounds. */
	headless: boolean;
	/** ADR-0047 downgrade - Shift opened this glass HEADED. Informational. */
	headedOpen?: boolean;
	/** BUG 2026-10-26c: the LEARNED OS window chrome offset (outer − page).
	 *  applyPanelViewport's one-shot evaluate can race out and answer 0,
	 *  which strands the page 87px short of the request; the repair's
	 *  feedback loop measures the truth off the surface frames and stores
	 *  it here, so every later resize starts warm. */
	chrome?: { w: number; h: number };
	port: number;
	/** The brain port this session's brain bound (config/env resolved at
	 *  create — per-create read, ADR-0030 D3). */
	brainPort: number;
	/** Reaper inputs (ADR-0030 D2): the stream route notes subscribers,
	 *  MCP tool traffic notes activity. Zero subscribers + idle past
	 *  `browser.idleMs` = reaper-eligible. */
	streamSubscribers: number;
	lastMcpActivity: number;
	pid: number | null;
	profileDir: string;
	mcpChild: ChildProcess | null;
	/** In-process brain (DSI_MCP_IN_PROCESS=1, ADR-0029 D7): the
	 *  createConnection handle + its sibling SSE listener. */
	mcpInProcess: { connection: unknown; httpServer: unknown; port: number; release?: () => void } | null;
	mcpHealth: 'up' | 'down';
	/** Why the brain is down (spawn/connect/bind failure) — surfaces in the
	 *  status strip and list(); null when up or never attempted. */
	mcpError: string | null;
	/** ADR-0045 amendment 3 D7/D8 — the owning harness conversation's session
	 *  id (DSH_SESSION_ID shape, "session-<uuid>"). The OWNERSHIP authority:
	 *  drivers resolve their own glass by this, never by registry index.
	 *  Null for legacy sessions opened before the field existed. */
	ownerSessionId: string | null;
	closed: boolean;
	/** ADR-0088 D4: the frame seq seen at the last receipt computation —
	 *  advancing frames (seq moved since) are the liveness witness. */
	visibilityProbe?: { seq: number; at: number };
	/** Ghost Glass Fix 2 (RCA 2026-10-31): death-broadcast subscribers —
	 *  the stream route pushes one 'died' SSE event through these before
	 *  teardown. Lives ON the process-global entry, so an HMR reload of
	 *  browser modules (the very thing that severed SSEs this RCA chased)
	 *  cannot strand the registry-side half of the handshake. */
	deathListeners?: Set<(reason: string) => void>;
	/** ADR-0054: chassis-born glasses record the companion bridge's base
	 *  URL here — close() posts the owner-release to it across the machine
	 *  boundary. Undefined for locally-born sessions. */
	chassisUrl?: string;
}

export type GlassBirth = {
	id: string;
	ownerSessionId?: string;
	/** ADR-0087 D1 — the harness id translated to the live conversation
	 *  session id (floor D5/D4 key). Undefined when unresolvable. */
	conversationId?: string;
	headless: boolean;
};
export type GlassBirthListener = (birth: GlassBirth) => void;

/** The Glass That Announces Itself (ADR 2026-11-30 D1): registry-LEVEL birth
 *  listeners. Unlike deathListeners (per-entry), a birth is heard by clients
 *  that do not know the id yet — so the listener home is the process global,
 *  same HMR rule as state(): a module hot reload cannot strand the Set.
 *  (onDeath at :726 is per-entry; onBirth is NOT stored on an entry.) */
function birthListeners(): Set<GlassBirthListener> {
	const g = globalThis as { __DSI_BROWSER_BIRTH_LISTENERS__?: Set<GlassBirthListener> };
	return (g.__DSI_BROWSER_BIRTH_LISTENERS__ ??= new Set());
}

export function state(): { entries: Map<string, RegistryEntry>; closed: Set<string> } {
	const p = process as { __DSI_BROWSER_STATE__?: { entries: Map<string, RegistryEntry>; closed: Set<string> } };
	if (!p.__DSI_BROWSER_STATE__) {
		p.__DSI_BROWSER_STATE__ = { entries: new Map(), closed: new Set() };
		sweepOrphanProfiles(new Set([...p.__DSI_BROWSER_STATE__.entries.keys()].map((id) => id.slice(0, 8))));
	}
	return p.__DSI_BROWSER_STATE__;
}

/** Fix 2026-11-05 (browser-proxy-verbs profile-dir flake): every profile dir
 *  open() creates carries an OWNER MARKER (the creating process's pid). Under
 *  vitest, parallel workers boot at staggered times and an empty keep-set
 *  would rmSync a SIBLING worker's LIVE profile dir mid-test (the sibling's
 *  entry map is invisible here) — existsSync then flips false between open()
 *  and the leak-guard assertion. The marker makes ownership visible across
 *  processes: a dir whose marker pid is STILL ALIVE and is not ours is a live
 *  foreign session and must be skipped; a dead-pid marker (crashed worker) or
 *  no marker (the mop pins this arm — legacy/production leftovers) is swept
 *  exactly as before. Production (one registry per machine) is unaffected:
 *  markers only exist for pids this rule would protect, and dead owners sweep. */
function foreignLiveOwner(dir: string): boolean {
	try {
		const raw = readFileSync(join(dir, OWNER_MARKER), 'utf8');
		const pid = (JSON.parse(raw) as { pid?: number }).pid;
		if (typeof pid !== 'number' || pid === process.pid) return false;
		process.kill(pid, 0); // ESRCH when the owner is dead -> sweepable
		return true;
	} catch {
		return false; // no marker / unreadable / dead owner
	}
}

function sweepOrphanProfiles(keep: Set<string>): void {
	try {
		const root = readBrowserConfig().profileRoot;
		for (const name of readdirSync(root)) {
			if (keep.has(name)) continue;
			if (foreignLiveOwner(join(root, name))) continue;
			// Ghost Glass Fix 3 (RCA 2026-10-31 Bug 3): sweeping the fingerprint
			// is not removing the body — an orphan Chrome keeps a live CDP port
			// forever (proven: PID 3462, port 9549, dir swept, process immortal).
			// Kill the holder BEFORE the dir goes, so the reaper contract ("an
			// invisible browser must not outlive its last driver") holds even on
			// this abnormal-death path.
			// The kill arm is gated off under vitest: each test worker is a
			// legitimate sibling holder — this worker's keep-set cannot see
			// another worker's LIVE sessions, and killing them is the sweep
			// overreaching its per-process authority (observed live: workers
			// SIGKILLed each other's Chromes mid-suite). Production boots have
			// ONE registry; the injected-deps pins carry the correctness proof.
			if (!process.env.VITEST) {
				killOrphanChrome(name, {
					listPids: () => spawnSync('ps', ['axo', 'pid=,command='], { encoding: 'utf8', timeout: 5000 }).stdout ?? '',
					killPid: (pid, sig) => process.kill(pid, sig)
				});
			}
			rmSync(join(root, name), { recursive: true, force: true });
		}
	} catch {
		// no config / no dir / nothing sweepable — a sweep is best-effort
	}
}

/** Ghost Glass Fix 3 (RCA 2026-10-31 Bug 3): PURE matcher — which process
 *  rows hold a Chrome --user-data-dir that ENDS at the swept profile name?
 *  The name must terminate the dir (path separator before it, end/space
 *  after it), so a PREFIX-sharing sibling profile never matches. */
export function orphanChromePids(psOutput: string, profileName: string): number[] {
	const needle = '--user-data-dir=';
	const pids: number[] = [];
	for (const line of psOutput.split('\n')) {
		const at = line.indexOf(needle);
		if (at === -1) continue;
		const rest = line.slice(at + needle.length);
		const end = rest.search(/[\s"']/);
		const dir = (end === -1 ? rest : rest.slice(0, end)).replace(/\/+$/, '');
		if (!dir.endsWith('/' + profileName)) continue;
		const pid = Number.parseInt(line.trimStart(), 10);
		if (Number.isFinite(pid)) pids.push(pid);
	}
	return pids;
}

/** Ghost Glass Fix 3: the sweep kill arm with the OS injected — SIGKILL
 *  every holder of the profile dir. Best-effort both ways: a failed ps
 *  listing or an already-dead pid (ESRCH) never blocks the dir sweep. */
export function killOrphanChrome(
	profileName: string,
	deps: { listPids: () => string; killPid: (pid: number, signal: NodeJS.Signals) => void }
): void {
	let out: string;
	try {
		out = deps.listPids();
	} catch {
		return;
	}
	for (const pid of orphanChromePids(out, profileName)) {
		try {
			deps.killPid(pid, 'SIGKILL');
		} catch {
			// ESRCH / EPERM — the orphan already died or is unkillable; sweep on
		}
	}
}

// ---- lookup + subscriptions over the entry (formerly BrowserRegistry members) ----

export function listEntries(): BrowserSessionInfo[] {
	return [...state().entries.values()].map((e) => ({
		id: e.id,
		port: e.port,
		pid: e.pid,
		profileDir: e.profileDir,
		createdAt: e.createdAt,
		ownerSessionId: e.ownerSessionId ?? null,
		headedOpen: e.headedOpen === true,
		mcp: e.mcpChild ? ('child' as const) : e.mcpInProcess ? ('in-process' as const) : ('none' as const),
		mcpHealth: e.mcpHealth,
		mcpError: e.mcpError
	}));
}

export function peekEntry(id: string): RegistryEntry {
	const e = state().entries.get(id);
	if (!e) throw new BrowserRegistryRefusal('NO_SESSION', 'no such browser session');
	return e;
}

/** True when the id was closed (tombstoned) — routes use it to answer
 *  409 CLOSED instead of a misleading 404. */
export function isClosed(id: string): boolean {
	return state().closed.has(id);
}

/** Re-bind lookup (ADR-0030 D1): does this persisted id still own a live
 *  session? Pure read — never creates, never throws. */
export function findLive(id: string | null | undefined): boolean {
	if (!id) return false;
	return state().entries.has(id) && !state().closed.has(id);
}

/** The ACTIVE tab's relay — what the stream route binds (ADR-0040 D2). */
export function relay(id: string): BrowserRelay {
	const e = peekEntry(id);
	const h = e.activeTargetId ? e.tabs.get(e.activeTargetId) : null;
	if (!h) throw new BrowserRegistryRefusal('CLOSED', 'no active tab handle');
	return h.relay;
}

/** D5 amendment 2026-10-27: watch the active pointer. The stream route
 *  re-binds its relay on every fire so a brain-driven activate (creation
 *  auto-focus) repoints the MIRROR, not just the strip highlight. */
/** Ghost Glass Fix 2 (RCA 2026-10-31): the death handshake's registry
 *  side. Subscribers hear ONE reason ('closed' human, 'reaped' reaper);
 *  subscribing to an already-dead id hears the truth immediately instead
 *  of polling a ghost. Same shape as onActiveChange. */
export function onDeath(id: string, cb: (reason: string) => void): () => void {
	const e = state().entries.get(id);
	if (!e || e.closed) {
		cb('closed');
		return () => undefined;
	}
	(e.deathListeners ??= new Set()).add(cb);
	return () => {
		e.deathListeners?.delete(cb);
	};
}

export function onActiveChange(id: string, cb: (targetId: string) => void): () => void {
	const e = peekEntry(id);
	(e.activeListeners ??= new Set()).add(cb);
	return () => {
		e.activeListeners?.delete(cb);
	};
}

/** The Glass That Announces Itself (ADR 2026-11-30 D1): the birth
 *  broadcast's registry side, beside onDeath (:726) but REGISTRY-LEVEL —
 *  a birth is heard before any client knows the id, so per-entry storage
 *  is impossible. Listener home is the process-global Set (HMR rule,
 *  see birthListeners()). Returns an unsubscribe. */
export function onBirth(cb: GlassBirthListener): () => void {
	birthListeners().add(cb);
	return () => {
		birthListeners().delete(cb);
	};
}

/** Fire the birth broadcast exactly ONCE per successful open — called at
 *  the two successful-open terminations only (local open() return and
 *  openViaChassis() return). A listener bomb never breaks the open. */
export function announceBirth(
	entry: Pick<RegistryEntry, 'id' | 'ownerSessionId' | 'headless'>,
	conversationId?: string
): void {
	const birth: GlassBirth = {
		id: entry.id,
		ownerSessionId: entry.ownerSessionId ?? undefined,
		conversationId,
		headless: entry.headless === true
	};
	for (const cb of [...birthListeners()]) {
		try {
			cb(birth);
		} catch {
			// same tolerance as the death broadcast (:1545) — an open must succeed
		}
	}
}

/** ADR-0087 D1: the harness→conversation translation, never throwing —
 *  any failure resolves null and the receipt says "unverified". */
export async function resolveOwnerConversation(ownerSessionId: string | null): Promise<string | null> {
	if (!ownerSessionId) return null;
	try {
		return await resolveConversationId(ownerSessionId);
	} catch {
		return null;
	}
}
