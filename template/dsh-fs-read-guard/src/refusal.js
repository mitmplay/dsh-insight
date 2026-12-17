// refusal.js — the explained refusal (ADR-0128 D3): a typed error whose message names
// the path, its resolved form, that it is on the deny list, the list itself, and where to
// remove an entry; one JSON log line; a per-(path, scope) deduper. Pure: no I/O, no
// @deepseek-ai import — the fence hands in its own FsError class so this module stays
// testable in the repo's runner.

/** What a refusal knows about the read it refuses. @typedef {{ requestedPath: string, canonicalPath?: string, deny: readonly string[], configKey: string }} Refusal */

/** An error class taking `(message, code)` — the backend's `FsError`. @typedef {new (message: string, code: string) => Error & { code: string }} FsErrorCtor */

/** One fence event: `would-deny` in audit, `denied` in enforce, `masked` for a metadata probe answered as absent. @typedef {'would-deny' | 'denied' | 'masked'} RefusalEvent */

/** The code the error carries — a FS_ERROR_CODES member, so the in-process tool layer routes it as a permission failure. */
export const REFUSAL_CODE = 'FS_PERMISSION_DENIED';

/** The mark that survives the wire: non-RemoteError codes are re-coded gateway/internal, messages pass verbatim. */
export const REFUSAL_MARK = '[read-fence]';

/** The phrase every refusal contains — what a user greps for. */
export const DENY_PHRASE = 'on the read-fence deny list';

/** The row the list lives under, named in every refusal so the reader knows where to act. */
export const ROW_NAME = 'fs-read-fence row of the fs-read-guard bundle';

/** Quote a path for a message; never anything but the path itself. @param {string} value */
const q = (value) => JSON.stringify(String(value));

/**
 * The refusal message, four parts: the path (and its resolved form when it differs),
 * the reason, the denied paths, and where to remove an entry.
 * @param {Refusal} refusal
 * @returns {string} the message.
 */
export function buildMessage({ requestedPath, canonicalPath, deny, configKey }) {
  const subject = canonicalPath !== undefined && canonicalPath !== requestedPath
    ? `${q(requestedPath)} (resolved as ${q(canonicalPath)})`
    : q(requestedPath);
  const list = deny.length === 0 ? '(none)' : deny.map(q).join(', ');
  return `${REFUSAL_MARK} ${subject} is ${DENY_PHRASE}. Denied paths: ${list}. `
    + `Remove the entry under ${q(configKey)} in the ${ROW_NAME}.`;
}

/**
 * The typed error the fence throws. The class is injected: the fence passes its
 * backend's `FsError`, tests pass a stand-in.
 * @param {Refusal} refusal - the same fields as {@link buildMessage}.
 * @param {FsErrorCtor} FsErrorCtor - `(message, code)` constructor.
 * @returns {Error & { code: string }} the error to throw.
 */
export function buildError(refusal, FsErrorCtor) {
  return new FsErrorCtor(buildMessage(refusal), REFUSAL_CODE);
}

/**
 * One structured log line, built from NAMED path fields only — the input object is
 * never spread, so file bytes or content a caller happens to hold cannot reach the log.
 * @param {{ event: RefusalEvent, method: string, requestedPath: string, canonicalPath?: string, deny: readonly string[], scopeId?: string | null, suppressed?: number, now?: number }} fields
 * @returns {string} one JSON object, no trailing newline.
 */
export function buildLogLine({ event, method, requestedPath, canonicalPath, deny, scopeId, suppressed = 0, now = Date.now() }) {
  return JSON.stringify({
    ts: new Date(now).toISOString(),
    fence: 'read-fence',
    event,
    method,
    requestedPath,
    canonicalPath,
    scopeId: scopeId ?? null,
    deny,
    ...(suppressed > 0 ? { suppressed } : {}),
  });
}

/** The deduper's verdict on one refusal. @typedef {{ emit: boolean, suppressed: number }} Verdict */

/**
 * Suppress repeats of the same refusal per (path, scope) within a window, and
 * report how many were held back on the next emitted line. Expired entries are
 * pruned as they are seen, so a retrying model across many paths cannot grow it.
 * @param {number} windowMs - how long one emitted refusal covers its repeats.
 * @returns {{ check: (key: string, now?: number) => Verdict, readonly size: number }}
 */
export function createDeduper(windowMs) {
  if (!Number.isFinite(windowMs) || windowMs < 0) throw new Error(`read-fence dedupe window must be a non-negative number of ms, got ${String(windowMs)}`);
  /** @type {Map<string, { lastEmit: number, held: number }>} */
  const entries = new Map();
  /** @param {string} key @param {number} [now] @returns {Verdict} */
  const check = (key, now = Date.now()) => {
    for (const [k, entry] of entries) {
      if (now - entry.lastEmit >= windowMs && entry.held === 0) entries.delete(k);
    }
    const entry = entries.get(key);
    if (entry === undefined || now - entry.lastEmit >= windowMs) {
      const suppressed = entry?.held ?? 0;
      entries.set(key, { lastEmit: now, held: 0 });
      return { emit: true, suppressed };
    }
    entry.held += 1;
    return { emit: false, suppressed: 0 };
  };
  return { check, get size() { return entries.size; } };
}

export default { REFUSAL_CODE, REFUSAL_MARK, DENY_PHRASE, ROW_NAME, buildMessage, buildError, buildLogLine, createDeduper };