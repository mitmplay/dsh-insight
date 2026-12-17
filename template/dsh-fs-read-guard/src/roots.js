// roots.js — the read-fence deny list (ADR-0128). Pure: config in, validated and
// canonical entries out; one containment test. Nothing else: no roots, no workspaces, no
// session roots, no temp areas — the list is the whole question ("is this path on it?").
//
// No @deepseek-ai import on purpose: the compiled dsh-fs-sandbox lib keeps isPathUnder
// module-private, and the repo's own test runner cannot resolve @deepseek-ai/*. The
// containment test below is a faithful port of isPathUnder — @deepseek-ai/dsh-fs-sandbox
// src/containment.ts L13–76 (MIT) — and the fence injects the backend's own resolve() as the
// canonicaliser, so entries and targets are spelled by the same seam.

import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, resolve, sep, win32 } from 'node:path';

/** @typedef {import('node:fs').BigIntStats} BigIntStats */

/** The validated config: one key, every entry a literal path. @typedef {{ deny: string[] }} ParsedConfig */

/** Async path → canonical path; the backend's `resolve()` targetKey is the production one. @typedef {(path: string) => Promise<string>} Canonicalize */

/** Config keys this module understands; anything else is a typo and fails the mount. */
export const CONFIG_KEYS = Object.freeze(['deny']);

/** The read-fence's own config key inside the row — named in every refusal. */
export const DEFAULT_CONFIG_KEY = 'deny';

/** Characters that would make an entry a pattern rather than a path. */
const GLOB_CHARS = /[*?\[\]{}]/u;

/** Reason an entry was rejected; the message names the key and the entry. */
export class RootConfigError extends Error {
  /** @param {string} key - the config key the entry came from. @param {unknown} entry - the rejected value. @param {string} reason - why. */
  constructor(key, entry, reason) {
    super(`read-fence config ${JSON.stringify(key)}: ${reason} — ${JSON.stringify(entry)}`);
    this.name = 'RootConfigError';
    this.key = key;
    this.entry = entry;
  }
}

/**
 * Validate one deny entry: a non-empty string, absolute or `~/`-prefixed, no NUL, no glob
 * characters. A file and a directory are both fine (a file entry denies exactly that file;
 * a directory entry denies everything beneath it). Existence is NOT required: an absent
 * entry is canonicalised through its deepest existing ancestor and matches nothing until
 * it exists.
 * @param {unknown} entry - the configured value.
 * @param {string} key - the config key it came from, for the error.
 * @returns {string} the entry, unchanged.
 */
export function validateEntry(entry, key) {
  if (typeof entry !== 'string' || entry.length === 0) {
    throw new RootConfigError(key, entry, 'must be a non-empty string');
  }
  if (entry.includes('\0')) throw new RootConfigError(key, entry, 'must not contain NUL');
  const home = entry === '~' || entry.startsWith('~/');
  if (!home && !(isAbsolute(entry) || win32.isAbsolute(entry))) {
    throw new RootConfigError(key, entry, 'must be absolute or start with ~/');
  }
  if (GLOB_CHARS.test(entry)) throw new RootConfigError(key, entry, 'must be a literal path, not a glob');
  return entry;
}

/**
 * Validate the whole config. Unknown keys are rejected so a misspelled key never
 * silently widens or narrows the list.
 * @param {unknown} config - the row's config object.
 * @returns {ParsedConfig} `{ deny }` with the entries validated.
 */
export function parseConfig(config) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new RootConfigError('.', config, 'must be an object');
  }
  const record = /** @type {Record<string, unknown>} */ (config);
  for (const key of Object.keys(record)) {
    if (!CONFIG_KEYS.includes(key)) throw new RootConfigError(key, record[key], 'is not a read-fence config key');
  }
  const value = record.deny ?? [];
  if (!Array.isArray(value)) throw new RootConfigError('deny', value, 'must be an array of paths');
  return { deny: value.map((entry) => validateEntry(entry, 'deny')) };
}

/** Expand a leading `~/` or a bare `~` to the home directory; anything else is returned as is. @param {string} path */
export function expandHome(path) {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return joinHome(homedir(), path.slice(2));
  return path;
}

/** @param {string} home @param {string} rest */
function joinHome(home, rest) {
  return home.endsWith(sep) ? home + rest : home + sep + rest;
}

/** @param {unknown} error @returns {error is NodeJS.ErrnoException} */
function missing(error) {
  return error !== null && typeof error === 'object' && ('code' in error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/**
 * The canonical identity of a path: the realpath of its deepest existing ancestor
 * plus the rest — the same rule the local backend's resolve() applies. `~` is expanded
 * first. On macOS `/etc/passwd` → `/private/etc/passwd`.
 * @param {string} path - absolute or `~/`-prefixed path.
 * @returns {Promise<string>} the canonical absolute path.
 */
export async function canonicalizePath(path) {
  let current = resolve(expandHome(path));
  /** @type {string[]} */
  const tail = [];
  for (;;) {
    try {
      return resolve(await realpath(current), ...tail);
    } catch (error) {
      if (!missing(error)) throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(current, ...tail);
      tail.unshift(current.slice(parent.length).replace(/^[\\/]+/u, ''));
      current = parent;
    }
  }
}

/**
 * Canonical containment, ported from isPathUnder (dsh-fs-sandbox src/containment.ts
 * L58–76): a lexical fast path for canonical spellings, then a filesystem-identity
 * walk over the target's existing ancestors for alias-equivalent spellings (case,
 * 8.3 names). Throws the backend's errno-coded error when an ancestor cannot be
 * inspected.
 * @param {string} path - canonical target key, which may end in a missing suffix.
 * @param {string} entry - canonical deny entry.
 * @param {boolean} [caseSensitive] - whether the lexical comparison preserves case.
 * @returns {Promise<boolean>} whether the target is the entry or lies beneath it.
 */
export async function isPathUnder(path, entry, caseSensitive = process.platform !== 'win32') {
  if (isLexicallyUnder(path, entry, caseSensitive)) return true;
  const entryInfo = await statIfPresent(entry);
  if (!entryInfo) return false;
  let ancestor = path;
  for (;;) {
    const info = await statIfPresent(ancestor);
    if (info && info.dev === entryInfo.dev && info.ino === entryInfo.ino) return true;
    const parent = dirname(ancestor);
    if (parent === ancestor) return false;
    ancestor = parent;
  }
}

/** @param {string} path @param {boolean} caseSensitive */
function comparable(path, caseSensitive) {
  return caseSensitive ? path : path.toLowerCase();
}

/** @param {string} path @param {string} entry @param {boolean} caseSensitive */
function isLexicallyUnder(path, entry, caseSensitive) {
  const target = comparable(path, caseSensitive);
  const base = comparable(entry, caseSensitive);
  if (target === base) return true;
  const prefix = base.endsWith(sep) ? base : base + sep;
  return target.startsWith(prefix);
}

/** @param {string} path @returns {Promise<BigIntStats | undefined>} */
async function statIfPresent(path) {
  try {
    return await stat(path, { bigint: true });
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

/** True when the canonical target lies under any one of the canonical deny entries. @param {string} canonicalPath @param {readonly string[]} deny @returns {Promise<boolean>} */
export async function isDenied(canonicalPath, deny) {
  for (const entry of deny) {
    if (await isPathUnder(canonicalPath, entry)) return true;
  }
  return false;
}

/**
 * The deny list: configured entries, canonicalised once at mount, and one membership
 * test over the canonical spellings.
 */
export class Roots {
  /** @type {string[]} */
  #entries = [];
  /** @type {string[]} the configured spellings, as written — what an operator removes from the row */
  #spellings = [];
  /** @type {Canonicalize} */
  #canonicalize;
  /** @type {ParsedConfig} */
  parsed;

  /**
   * @param {ParsedConfig} parsed - the output of {@link parseConfig}.
   * @param {{ canonicalize?: Canonicalize }} [deps] - async path → canonical path; the fence injects its backend's resolve().
   */
  constructor(parsed, { canonicalize = canonicalizePath } = {}) {
    this.#canonicalize = canonicalize;
    this.parsed = parsed;
    this.#spellings = [...new Set(parsed.deny)];
  }

  /** Build a list from raw config: validate (sync, throws on a bad entry), then canonicalise every entry. @param {unknown} config @param {{ canonicalize?: Canonicalize }} [deps] @returns {Promise<Roots>} */
  static async create(config, { canonicalize = canonicalizePath } = {}) {
    const list = new Roots(parseConfig(config), { canonicalize });
    await list.init();
    return list;
  }

  /**
   * Canonicalise every configured entry. Called by {@link Roots.create}; a caller that
   * constructs `new Roots(parseConfig(config), deps)` itself calls this once so the
   * config is validated synchronously at mount and only the I/O is deferred.
   * @returns {Promise<void>}
   */
  async init() {
    this.#entries = await Promise.all(this.parsed.deny.map((entry) => this.#canonicalize(entry)));
    return undefined;
  }

  /** Canonical deny entries, in config order, deduplicated. @returns {string[]} */
  get configured() { return [...new Set(this.#entries)]; }

  /** The entries as configured (validated, not canonicalised), deduplicated — the spellings a refusal names. @returns {string[]} */
  get spellings() { return [...this.#spellings]; }

  /** Every entry in force — the canonical list, deduplicated, in config order. @returns {string[]} */
  list() {
    return this.configured;
  }

  /** Whether the canonical target is on the deny list. @param {string} canonicalPath @returns {Promise<boolean>} */
  allowed(canonicalPath) { return isDenied(canonicalPath, this.list()); }
}

export default Roots;