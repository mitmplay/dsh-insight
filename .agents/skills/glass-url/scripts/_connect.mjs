#!/usr/bin/env node
/**
 * _connect.mjs — shared glass connection for the glass-url driver.
 *
 * EXPORTS (do not guess — this header is the contract, keep it in sync):
 *   die(msg)                 — print a JSON error and exit 1.
 *   identityFrom(argv)       — caller identity, first-wins: --owner-session
 *                              flag > GLASS_OWNER_SESSION > DSH_SESSION_ID
 *                              (the harness built-in is CONDITIONAL —
 *                              dsh-shell-env index.js:89 injects it only
 *                              when the execution carries an agent binding,
 *                              RCA 2026-10-30 "the session id is gone" —
 *                              so explicit beats inherited).
 *   pickSession(sessions, envId)
 *                            — PURE D7 resolver (unit-tested): match the
 *                              caller's identity to ownerSessionId. NEVER
 *                              registry index (ADR-0045 amendment 3).
 *                              Returns { session } | { session:null, error }.
 *                              SEMANTICS FROZEN (spec constraint): callers
 *                              compose with summonGlass, never edit this.
 *   floorFromStamp(env, dieFn)
 *                            — the ONLY floor source: DSI_UI verbatim or a
 *                              loud die. Probing, scanning and fallbacks are
 *                              retired (ADR-0089 D2 — a floor's address is
 *                              its stamp, never a guess).
 *   resolveDsiBase(opts)     — floorFromStamp → ONE GET /api/browser →
 *                              { base, reg }. Dies loud when the stamped
 *                              floor does not answer.
 *   resolveOrSummon(opts)    — resolveDsiBase → pickSession; an empty
 *                              owned-match births the caller's own glass on
 *                              the stamped floor (ONE POST, settle, ONE
 *                              re-list) and adopts it (ADR-0089 D5). A
 *                              receipt of panelAttached:false or
 *                              visibility:"unverified" dies loud — the stamp
 *                              names a floor that does not hold this
 *                              session. Never retries another floor.
 *   connect()                — resolveOrSummon → CDP connect →
 *                              { session, browser, ctx, base }.
 *   pick(ctx, substr)        — page whose URL contains substr; NEVER
 *                              positional "newest" among foreign tabs (D2).
 *   isFloorTab(url, base)    — origin compare against the RESOLVED base.
 */
import { chromium } from 'playwright-core';

/**
 * @typedef {Object} GlassSession
 * @property {string} id
 * @property {number} [port]
 * @property {string|null} [ownerSessionId]
 * @property {string} [createdAt]
 * @property {boolean} [panelAttached]
 * @property {string} [visibility]
 * @typedef {Object} PickResult
 * @property {GlassSession|null|undefined} session
 * @property {boolean} [degraded]
 * @property {string} [note]
 * @property {string} [error]
 */

// ── The Floor Seam (ADR-0089 "The Slot Ledger", D2 + D5) ───────────────────
// A floor's address is its stamp, never a guess. The DSI_UI env var is the
// single declared source: drivers read it verbatim or die loud naming the
// stamp and its fix. There is NO probe list, NO port scan, NO fallback —
// every such mechanism dialled a stranger's floor on 2026-12-01 (RCA "The
// Floor That Was Guessed"). And the summon is the driver's own job: no
// glass owned by the caller on the stamped floor → one POST with the
// caller's identity → read the receipt (panelAttached is load-bearing) →
// one re-list → adopt. No retry on any other floor: one stamp, one birth,
// one honest death (ADR-0089 D5).

/** @param {{ env?: Record<string, string|undefined>, dieFn?: (msg: string) => never }} [opts] @returns {string} */
export function floorFromStamp({ env = process.env, dieFn = die } = {}) {
 // A const alias, not the destructured binding: TypeScript only treats a
 // never-returning call (the die below) as ending this path when the callee
  // is an explicitly-typed const/readonly reference; a destructured param with
  // a default counts as mutable, and `ui` would stay `string | undefined` past the die.
  /** @type {(msg: string) => never} */
  const dieLoud = dieFn;
  const ui = env.DSI_UI;
  if (!ui || !/^http:\/\//.test(ui)) {
    dieLoud('no DSI_UI floor stamp in env — the stamp is the ONLY floor source (ADR-0089 D2). ' +
      'A DSI floor writes DSI_UI=<floor url> into every session it spawns: launch this session ' +
      'through the floor, or export DSI_UI=http://127.0.0.1:<floor-ui-port> yourself and retry.');
  }
  return ui.replace(/\/$/, '');
}

/** @param {{ env?: Record<string, string|undefined>, fetchImpl?: typeof fetch, dieFn?: (msg: string) => never, timeoutMs?: number }} [opts] @returns {Promise<{ base: string, reg: { sessions: GlassSession[] } }>} */
export async function resolveDsiBase({ env = process.env, fetchImpl = fetch, dieFn = die, timeoutMs = 3000 } = {}) {
  const base = floorFromStamp({ env, dieFn });
  let reg;
  try {
    const res = await fetchImpl(base + '/api/browser', { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    reg = await res.json();
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    dieFn('the stamped floor ' + base + ' (DSI_UI) did not answer GET /api/browser (' +
      detail + ') — is the floor named by your stamp actually up? The driver ' +
      'never falls back to another floor (ADR-0089 D2).');
  }
  if (!reg?.sessions) {
    dieFn('the stamped floor ' + base + ' (DSI_UI) answered without a sessions listing — not a ' +
      'DSI floor registry; check the DSI_UI stamp (ADR-0089 D2).');
  }
  return { base, reg };
}

/** True when a receipt/listing entry says the floor panel never attached —
 *  the wrong-floor signature (KB "How a Glass Browser Auto-Creates" step 4). */
/** @param {GlassSession|any} x @returns {boolean} */
function unheld(x) {
  return !x || x.panelAttached === false || x.visibility === 'unverified';
}

/** The self-summon (ADR-0089 D5): exactly ONE POST carrying the caller's
 *  identity, a settle wait, exactly ONE re-list, adopt the new glass.
 *  An unheld receipt or listing dies loud — no retry on any other floor. */
/** @param {{ base: string, identity: string, fetchImpl?: typeof fetch, dieFn?: (msg: string) => never, settleMs?: number }} opts @returns {Promise<{ session: GlassSession, receipt: any }>} */
export async function summonGlass({ base, identity, fetchImpl = fetch, dieFn = die, settleMs = 1500 }) {
  /** @type {(what: string) => never} */
  const unheldDie = (what) => dieFn('the stamped floor ' + base + ' birthed a glass whose panel did not attach (' +
    what + ' said panelAttached:false / visibility:"unverified") — the DSI_UI stamp names a floor that does not ' +
    'hold this session (' + (identity ?? 'no identity') + '). Launch through the floor that owns your session so ' +
    'its stamp and registry agree. No retry: one stamp, one birth, one honest death (ADR-0089 D5).');
  /** @type {GlassSession|null} */
  let receipt = null;
  try {
    const res = await fetchImpl(base + '/api/browser', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerSessionId: identity }),
      signal: AbortSignal.timeout(timeoutMsOf(8000)),
    });
    receipt = await res.json();
  } catch { receipt = null; }
  if (unheld(receipt)) unheldDie('the birth receipt');
  if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
  /** @type {{ sessions?: GlassSession[] }|null} */
  let listing = null;
  try {
    const res = await fetchImpl(base + '/api/browser', { signal: AbortSignal.timeout(timeoutMsOf(8000)) });
    listing = await res.json();
  } catch { listing = null; }
  const mine = ((listing?.sessions ?? []).filter((s) => (s.ownerSessionId ?? null) === identity))
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
  const last = mine.at(-1);
  if (!last || unheld(last)) unheldDie('the re-list after the birth');
  return { session: last, receipt };
}

/** @param {number} ms @returns {number} */
function timeoutMsOf(ms) { return ms; }

/** resolveDsiBase → pickSession → (empty owned-match) summonGlass. The whole
 *  wire decision tree without the CDP step, so tests can pin every branch. */
/** @param {{ env?: Record<string, string|undefined>, fetchImpl?: typeof fetch, identity?: string|undefined, pickSessionFn?: (s: GlassSession[]|null|undefined, id: string|undefined) => PickResult, dieFn?: (msg: string) => never, timeoutMs?: number, settleMs?: number }} [opts] @returns {Promise<{ base: string, session: GlassSession, degraded?: boolean, note?: string }>} */
export async function resolveOrSummon({ env = process.env, fetchImpl = fetch, identity = undefined, pickSessionFn = pickSession, dieFn = die, timeoutMs = 3000, settleMs = 1500 } = {}) {
 // Same const-alias rule as floorFromStamp: the die below must narrow `identity`.
  /** @type {(msg: string) => never} */
  const dieLoud = dieFn;
  const { base, reg } = await resolveDsiBase({ env, fetchImpl, dieFn, timeoutMs });
  const verdict = pickSessionFn(reg.sessions, identity);
  if (verdict.session) {
    return { base, session: verdict.session, degraded: verdict.degraded, note: verdict.note };
  }
  if (!identity) dieLoud(verdict.error ?? 'no glass resolved and no caller identity — pass --owner-session <id>');
  const { session } = await summonGlass({ base, identity, fetchImpl, dieFn, settleMs });
  return { base, session };
}

/** True when a tab url's ORIGIN is the resolved floor's origin (D2): the
 *  DSI tab is the floor's own page, whatever port it landed on. */
/** @param {string} url @param {string} base @returns {boolean} */
export function isFloorTab(url, base) {
  try { return new URL(url).origin === new URL(base).origin; } catch { return false; }
}

/** @param {string} msg @returns {never} */
export function die(msg) {
  console.error(JSON.stringify({ error: msg, fallback: 'set DSI_UI to your floor (the floor stamps it at spawn), then re-run the driver — it resolves, summons and adopts the glass itself (ADR-0089 D2/D5).' }));
  process.exit(1);
}

/** @param {string[]} argv @returns {string|undefined} */
export function identityFrom(argv) {
  const flag = argv.indexOf('--owner-session');
  if (flag !== -1 && argv[flag + 1]) return argv[flag + 1];
  if (process.env.GLASS_OWNER_SESSION) return process.env.GLASS_OWNER_SESSION;
  if (process.env.DSH_SESSION_ID) return process.env.DSH_SESSION_ID;
  return undefined;
}

/** @param {GlassSession[]|null|undefined} sessions @param {string|undefined} envId @returns {PickResult} */
export function pickSession(sessions, envId) {
  const list = sessions ?? [];
  if (envId) {
    const mine = list.filter((s) => (s.ownerSessionId ?? null) === envId);
    if (mine.length === 1) return { session: mine[0], degraded: false };
    if (mine.length > 1) {
      const newest = [...mine].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))).at(-1);
      return { session: newest, degraded: false, note: 'multiple glasses owned by ' + envId + ' — newest wins' };
    }
    if (list.length === 1 && (list[0].ownerSessionId ?? null) === null) {
      return { session: list[0], degraded: true, note: 'legacy session without ownerSessionId — degraded match' };
    }
    return { session: null, error: 'no glass owned by ' + envId + ' on the stamped floor — the driver will self-summon one (ADR-0089 D5); live glasses belong to other conversations and are untouchable (D7)' };
  }
  if (list.length === 1) {
    return { session: list[0], degraded: true, note: 'no explicit identity in env — degraded single-session resolution' };
  }
  return { session: null, error: 'multiple live glasses and no explicit identity — pass --owner-session <id> (or GLASS_OWNER_SESSION) from the session id you already know; refusing to guess (D7)' };
}

/** @returns {Promise<{ session: GlassSession, browser: import('playwright-core').Browser, ctx: import('playwright-core').BrowserContext, base: string }>} */
export async function connect() {
  const { base, session, degraded, note } = await resolveOrSummon({ env: process.env, identity: identityFrom(process.argv) });
  if (degraded || note) console.error(JSON.stringify({ warn: note ?? 'degraded', sessionId: session.id }));
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + session.port).catch(() => null);
  if (!browser) die('CDP connect failed on port ' + session.port);
  return { session, browser, ctx: browser.contexts()[0], base };
}

/** @param {import('playwright-core').BrowserContext} ctx @param {string} substr @returns {import('playwright-core').Page|undefined} */
export function pick(ctx, substr) {
  return ctx.pages().find((p) => p.url().includes(substr));
}
