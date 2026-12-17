// fence.js — ReadFencedFileSystem (ADR-0128): SandboxedFileSystem plus one question.
//
// Before every read the fence resolves the target to its canonical path and asks the
// deny list (roots.js): is this path on it? Not listed → delegate to super unchanged,
// byte-identical to no fence, nothing logged. Listed → in audit (`enforce: false`) one
// deduplicated line and delegate; in enforce (`enforce: true`, the default) one line and
// the explained error (refusal.js). A `danger-full-access` deployment default delegates
// everything unfenced — the same alignment the sandbox gives writes. The fence never
// writes, deletes, or runs anything; the six mutations are untouched.
//
// The truth rule for the three metadata probes on a LISTED path (under enforce): the fence
// asks the backend (the fence may look; the caller learns only the answer) — an absent
// path answers exactly what an absent path returns (stat/lstat → undefined / the backend's
// not-found; listDir → the backend's not-found) with a `masked` line; an existing one gets
// the four-part refusal, so no size, mtime, or name leaks. Audit never masks. Every other
// method refuses before any backend read.
//
// A factory, not a bare class, so the two @deepseek-ai imports live in index.js and this
// module stays testable in the repo's runner with a fake base.

import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { DEFAULT_CONFIG_KEY, RootConfigError, Roots, expandHome, parseConfig } from './roots.js';
import { REFUSAL_MARK, buildError, buildLogLine, createDeduper } from './refusal.js';

/** A resolved target as the backend hands it back: an opaque canonical key and the path to show. @typedef {{ targetKey: string, displayPath: string }} FsTarget */

/** cordis provides `dshHomePath` as a function joining segments under the harness home. @typedef {(...segments: string[]) => string} DshHomePath */

/** The sandbox policy as the fence reads it. @typedef {{ defaultMode: string, workspaceRoot: string, additionalWritableRoots?: readonly string[] }} Policy */

/** The row's config: the local backend's two keys (passed through) plus the fence's. @typedef {{ cwd?: string, diffBasisMaxBytes?: number, enforce?: boolean, deny?: string[], dedupeWindowMs?: number, logFile?: string | false }} FenceConfig */

/** A named logger: `info` for the mount line, `warn` for refusals. @typedef {{ info: (line: string) => void, warn: (line: string) => void, error?: (line: string) => void }} LineLogger */

/** The cordis context the fence reads: the injected policy, the logging service, and the harness home the boot provides. @typedef {{ sandboxPolicy: Policy, logger: ((name: string) => LineLogger) | LineLogger, get?: (name: string) => unknown }} FenceContext */

/** The log file's default name under the harness home. */
export const LOG_FILE_NAME = 'read-fence.jsonl';

/** Any constructor: the base class the fence is built over. @typedef {new (...args: any[]) => any} AnyCtor */

/** The row's keys that are not the list's: the fence's own three and the local backend's two pass-throughs. Everything else must be `deny` or the mount fails. */
const FENCE_OWN_KEYS = ['enforce', 'dedupeWindowMs', 'logFile'];
const BACKEND_KEYS = ['cwd', 'diffBasisMaxBytes'];

/** How long one logged refusal covers its repeats (config: `dedupeWindowMs`). */
export const DEDUPE_WINDOW_MS = 60_000;

/** The eight read methods the fence decides; `resolve` is left as the backend's (it is the canonicaliser). */
export const FENCE_METHODS = Object.freeze(['lstat', 'stat', 'readText', 'streamText', 'readBytes', 'readByteRange', 'listDir', 'watch']);

/** The backend's not-found codes: a listed path that is simply not there is answered as absent. @param {unknown} error */
function notFound(error) {
  if (error === null || typeof error !== 'object' || !('code' in error)) return false;
  const code = /** @type {{ code?: unknown }} */ (error).code;
  return code === 'FS_NOT_FOUND' || code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Build the fence class over a given sandbox backend.
 * @param {{ SandboxedFileSystem: AnyCtor, FsError: import('./refusal.js').FsErrorCtor }} deps
 * @returns {AnyCtor} the fence class.
 */
export function createFence({ SandboxedFileSystem, FsError }) {
  for (const [name, value] of Object.entries({ SandboxedFileSystem, FsError })) {
    if (typeof value !== 'function') throw new TypeError(`read-fence: ${name} must be a function, got ${typeof value}`);
  }

  // Members are underscore-prefixed properties, never `#private` fields: cordis hands the service
  // out through a proxy receiver, and a Proxy cannot read a private field ("Receiver must be an
  // instance of class …" — caught live on the lane, 2026-12-17). The shipped services follow
  // the same convention.
  class ReadFencedFileSystem extends SandboxedFileSystem {
    static inject = ['sandboxPolicy'];

    /** @type {boolean} */
    enforce = true;
    /** @type {Roots} */
    deny;
    /** @type {LineLogger} */
    _logger;
    /** @type {ReturnType<createDeduper>} */
    _dedupe;
    /** @type {Promise<void>} */
    _ready;
    /** @type {string | null} where each emitted line is appended; null = logger only */
    _logFile;
    /** @type {Promise<void>} appends are chained so lines land in emission order */
    _logTail = Promise.resolve();

    /** @param {FenceContext} ctx @param {FenceConfig} config */
    constructor(ctx, config) {
      super(ctx, config);
      if (config.enforce !== undefined && typeof config.enforce !== 'boolean') {
        throw new RootConfigError('enforce', config.enforce, 'must be a boolean');
      }
      this.enforce = config.enforce === undefined ? true : /** @type {boolean} */ (config.enforce);
      const policy = ctx.sandboxPolicy;
      if (policy === undefined || policy === null) throw new Error('read-fence: ctx.sandboxPolicy is required (static inject)');
      // the list: validated synchronously (a bad entry fails the mount), canonicalised through the
      // backend's own resolve() — the same seam that spells every read target. Everything on the row
      // that is not the fence's own key or the backend's pass-through is handed to the validator, so a
      // stale `roots:` / `workspaces:` from the kaput bundle fails the mount loudly instead of vanishing.
      const listConfig = Object.fromEntries(Object.entries(config).filter(([key]) => !FENCE_OWN_KEYS.includes(key) && !BACKEND_KEYS.includes(key)));
      this.deny = new Roots(parseConfig({ ...listConfig, deny: listConfig.deny ?? [] }), { canonicalize: async (/** @type {string} */ path) => (await this.resolve(path)).targetKey });
      this._dedupe = createDeduper(config.dedupeWindowMs ?? DEDUPE_WINDOW_MS);
      if (config.logFile !== undefined && config.logFile !== false && typeof config.logFile !== 'string') {
        throw new RootConfigError('logFile', config.logFile, 'must be a path or false');
      }
      // the web host exports no plugin log line anywhere durable, so the fence keeps its own
      const home = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : undefined;
      const defaultFile = typeof home === 'function' ? String(home('logs', LOG_FILE_NAME)) : typeof home === 'string' ? join(home, 'logs', LOG_FILE_NAME) : '';
      this._logFile = config.logFile === false ? null : (expandHome(config.logFile ?? defaultFile) || null);
      this._logger = typeof ctx.logger === 'function' ? ctx.logger('dsh-fs-read-guard') : ctx.logger;
      this._ready = this._init(policy);
      this._ready.catch(() => undefined); // surfaced by the first read that awaits it
    }

    /** @param {Policy} policy @returns {Promise<void>} */
    async _init(policy) {
      await this.deny.init();
      if (this._logFile !== null) await mkdir(dirname(this._logFile), { recursive: true }).catch(() => undefined);
      this._log('info', `${REFUSAL_MARK} mounted ${JSON.stringify({ enforce: this.enforce, defaultMode: policy.defaultMode, deny: this.deny.list() })}`);
    }

    /** The list in force, once the config is canonicalised. @returns {Promise<Roots>} */
    async ready() {
      await this._ready;
      return this.deny;
    }

    /** @param {'info' | 'warn'} level @param {string} line */
    _log(level, line) {
      this._logger[level]?.(line);
      const file = this._logFile;
      if (file !== null) this._logTail = this._logTail.then(() => appendFile(file, line + '\n')).catch(() => undefined); // ordered; best-effort: a log must never break a read
    }

    /**
     * Check one read against the deny list. Never logs, never throws: the caller reports and acts.
     * @param {string} canonicalPath - the fence's decision path (the backend's targetKey).
     * @param {{ cwd?: string }} [opts] - the call's options; a `cwd` only names the scope on the log line.
     * @returns {Promise<{ allowed: boolean, emit?: boolean, suppressed?: number, scopeId?: string | null }>} `allowed`, or the deduper's ticket for the refusal line.
     */
    async _check(canonicalPath, opts) {
      const policy = /** @type {Policy} */ (this.ctx.sandboxPolicy);
      if (policy.defaultMode === 'danger-full-access') return { allowed: true }; // Full-access deployment: delegate unfenced, log nothing
      await this._ready;
      if (!(await this.deny.allowed(canonicalPath))) return { allowed: true };
      const cwd = opts?.cwd;
      const scopeId = typeof cwd === 'string' && cwd.length > 0 ? cwd : null;
      const { emit, suppressed } = this._dedupe.check(`${canonicalPath}|${scopeId}`);
      return { allowed: false, emit, suppressed, scopeId };
    }

    /** One decision line, when the deduper says this call is the one that speaks. @param {'would-deny' | 'denied' | 'masked'} event @param {string} method @param {string} requestedPath @param {string} canonicalPath @param {{ emit?: boolean, suppressed?: number, scopeId?: string | null }} ticket */
    _report(event, method, requestedPath, canonicalPath, ticket) {
      if (ticket.emit !== true) return;
      this._log('warn', buildLogLine({ event, method, requestedPath, canonicalPath, deny: this.deny.list(), scopeId: ticket.scopeId ?? null, suppressed: ticket.suppressed }));
    }

    /** The explained refusal (refusal.js). The list it names is the configured spelling — what the operator removes; the log line and mount line carry the canonical entries. @param {string} requestedPath @param {string} canonicalPath */
    _refuse(requestedPath, canonicalPath) {
      throw buildError({ requestedPath, canonicalPath, deny: this.deny.spellings, configKey: DEFAULT_CONFIG_KEY }, FsError);
    }

    /** The gate every content method passes: log once, and under enforce refuse. @param {string} method @param {string} requestedPath @param {string} canonicalPath @param {{ cwd?: string }} [opts] */
    async _decide(method, requestedPath, canonicalPath, opts) {
      const ticket = await this._check(canonicalPath, opts);
      if (ticket.allowed) return;
      this._report(this.enforce ? 'denied' : 'would-deny', method, requestedPath, canonicalPath, ticket);
      if (this.enforce) this._refuse(requestedPath, canonicalPath);
    }

    /**
     * The truth rule shared by the three metadata probes on a listed path. Audit: one line and
     * the backend's answer — audit never masks. Enforce: the probe runs once (the fence may look;
     * the caller learns only the answer); an absent path is answered as absent with a `masked`
     * line, an existing one gets the four-part refusal.
     * @template T
     * @param {string} method @param {string} requestedPath @param {string} canonicalPath @param {{ emit?: boolean, suppressed?: number, scopeId?: string | null }} ticket @param {() => Promise<T>} probe - the one backend call that tells absent from existing.
     * @returns {Promise<T | undefined>} the backend's metadata for an absent path (undefined or its not-found), never for an existing one.
     */
    async _truth(method, requestedPath, canonicalPath, ticket, probe) {
      if (!this.enforce) {
        this._report('would-deny', method, requestedPath, canonicalPath, ticket);
        return probe();
      }
      let result;
      try {
        result = await probe();
      } catch (error) {
        if (notFound(error)) this._report('masked', method, requestedPath, canonicalPath, ticket); // the backend's not-found IS the answer for a path that is not there
        throw error;
      }
      if (result === undefined || result === null) {
        this._report('masked', method, requestedPath, canonicalPath, ticket);
        return undefined; // exactly what an absent path returns
      }
      this._report('denied', method, requestedPath, canonicalPath, ticket);
      this._refuse(requestedPath, canonicalPath);
      return undefined;
    }

    /** The path-kind gate — the GUI door's first call, so its refusal explains itself. @param {string} path @param {{ cwd?: string }} [opts] @param {AbortSignal} [signal] */
    async lstat(path, opts, signal) {
      const target = /** @type {FsTarget} */ (await this.resolve(path, opts));
      const ticket = await this._check(target.targetKey, opts);
      if (ticket.allowed) return super.lstat(path, opts, signal);
      return this._truth('lstat', path, target.targetKey, ticket, () => super.lstat(path, opts, signal));
    }

    /** @param {FsTarget} target @param {AbortSignal} [signal] */
    async stat(target, signal) {
      const ticket = await this._check(target.targetKey, undefined);
      if (ticket.allowed) return super.stat(target, signal);
      return this._truth('stat', target.displayPath, target.targetKey, ticket, () => super.stat(target, signal));
    }

    /** @param {FsTarget} target @param {AbortSignal} [signal] */
    async readText(target, signal) {
      await this._decide('readText', target.displayPath, target.targetKey);
      return super.readText(target, signal);
    }

    /** @param {FsTarget} target @param {AbortSignal} [signal] */
    async streamText(target, signal) {
      await this._decide('streamText', target.displayPath, target.targetKey);
      return super.streamText(target, signal);
    }

    /** @param {FsTarget} target @param {AbortSignal | undefined} signal @param {number} maxBytes */
    async readBytes(target, signal, maxBytes) {
      await this._decide('readBytes', target.displayPath, target.targetKey);
      return super.readBytes(target, signal, maxBytes);
    }

    /** @param {FsTarget} target @param {{ offset: number, length: number }} range @param {AbortSignal} [signal] */
    async readByteRange(target, range, signal) {
      await this._decide('readByteRange', target.displayPath, target.targetKey);
      return super.readByteRange(target, range, signal);
    }

    /** @param {FsTarget} target @param {AbortSignal} [signal] */
    async listDir(target, signal) {
      const ticket = await this._check(target.targetKey, undefined);
      if (ticket.allowed) return super.listDir(target, signal);
      return this._truth('listDir', target.displayPath, target.targetKey, ticket, () => super.listDir(target, signal));
    }

    /** @param {FsTarget} target @param {(error?: Error) => void} changed @param {AbortSignal} signal */
    async watch(target, changed, signal) {
      await this._decide('watch', target.displayPath, target.targetKey);
      return super.watch(target, changed, signal);
    }
  }

  return ReadFencedFileSystem;
}

export default createFence;