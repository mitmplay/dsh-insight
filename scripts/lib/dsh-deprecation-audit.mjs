/**
 * dsh-deprecation-audit — the pure core of the release audit (ADR-0147 D3).
 *
 * Two host lenses, both read at the OLD tag; one presence pass at the NEW tag:
 *   README_LENS — the packages/api/{pkg}/README.md files, the wire's promises
 *   GUIDE_LENS  — docs/upgrade-guide/<version>/<feature>/guide.md, the env / dsh CLI / config promises
 * A name the old tag flagged with a retirement verb is a row: DEBT while the
 * name still reads above zero at <new> in CODE scope, BREAK once it reads 0.
 * The presence pass runs over EVERY registered name, flagged or not (karpathy
 * L2.6 — the verb list is the weakest point). Granularity is per lens (ADR-0148
 * D1, D2): the wire lens keeps a README name only when a retirement verb sits
 * beside it; the guide lens keeps every name on the line. And a registered name
 * the host's code no longer contains, that no lens promised away, is a row too:
 * ABSENT (ADR-0148 D3) — a silent retirement or a registry misbucket.
 *
 * Pure: the only I/O is `git grep` through execFileSync — no network, no
 * checkout, no fetch. CODE_PATHSPEC is the ONE scope the whole feature shares
 * with the ownership rule (src/lib/server/dsh-surface.ts): docs/ is excluded
 * because a changelog mention is not a read.
 */
import { execFileSync } from 'node:child_process';

/** A registry shaped like DSH_SURFACE (values, not keys, are the names).
 * @typedef {{ wire?: Record<string, string> | string[], env?: { host?: string[], dsi?: string[] }, cli?: { dsh?: string[] }, config?: string[] }} Registry */
/** @typedef {{ name: string, flaggedAt: string }} Flagged */
/** @typedef {{ surface: string, name: string, flaggedAt: string, status: 'DEBT' | 'BREAK' | 'ABSENT' }} Row */
/** @typedef {{ rows: Row[], debts: number, breaks: number, absent: number, verdict: string, presence?: Map<string, number>, checked?: number }} AuditResult */
/** @typedef {'wire' | 'env.host' | 'cli.dsh' | 'config'} Surface */

/** Code directories only — ownership and presence share this scope. */
export const CODE_PATHSPEC = Object.freeze(['packages', 'bin', 'apps', 'lib', 'scripts']);

/** The retirement verbs, as a regex source (case-insensitive). Stems, so an
 * imperative guide line ("Remove `DSH_X` from launch environments") reads like a
 * past-tense one ("removed") — the 2.1-T fixture proved the bare `removed` missed
 * it (wave-2 note). One line edits the list. */
export const VERB_SOURCE = 'remov|no longer|deprecat|renamed|replaced|stop setting';
/** @type {RegExp} */
export const VERB_RE = new RegExp(VERB_SOURCE, 'i');

/**
 * The words a README may put between a retirement verb and the name it retires
 * (ADR-0148 D2) — the second knob beside VERB_SOURCE. The wire lens keeps a
 * name only when every gap word is on this list. Articles, auxiliaries and
 * copulas, time adverbs, the verb stems themselves (`deprecat` covers
 * `deprecated`/`deprecation`, `remov` covers `removed`), and the domain nouns
 * the host READMEs use for a method. A stem matches any word that starts with
 * it; every other entry is a whole word. Any other word — another name, a noun
 * like `clients` — breaks adjacency. One line edits the list.
 * @type {readonly string[]}
 */
export const WIRE_GAP_WORDS = Object.freeze([
	// articles
	'a', 'an', 'the',
	// auxiliaries / copulas
	'is', 'are', 'was', 'were', 'has', 'have', 'had', 'been', 'be', 'being', 'will',
	// time adverbs (`no longer` is two words)
	'now', 'no', 'longer', 'still', 'also', 'since',
	// the verbs, as stems
	'deprecat', 'remov', 'renamed', 'replaced',
	// domain nouns
	'method', 'entry', 'point', 'endpoint', 'flag', 'api', 'call',
]);

/** How far a verb may sit from the name it retires, in whitespace-separated words. */
export const WIRE_WINDOW = 4;

/** The wire lens: API READMEs at the old tag. flaggedAt = the README path. */
export const README_LENS = Object.freeze({
	surface: 'wire',
	pathspec: 'packages/api/*/README.md',
	/** @param {string} path */
	locate: (path) => path,
	/** @type {TokenRule} verb-adjacent (ADR-0148 D2) — `verbAdjacent`. */
	token: verbAdjacent,
});

/** The guide lens keeps every candidate token on the line (ADR-0148 D1). */
export const GUIDE_LENS = Object.freeze({
	/** @type {readonly Surface[]} */
	surfaces: Object.freeze(['env.host', 'cli.dsh', 'config']),
	pathspec: 'docs/upgrade-guide/**/guide.md',
	/** @param {string} path */
	locate: (path) => path.replace(/\/guide\.md$/, ''),
	/** @type {TokenRule} */
	token: everyToken,
});

/** Candidate tokens per surface, pulled from a flagged line.
 * @type {Record<Surface, RegExp>} */
const TOKEN_RE = {
	wire: /\b[a-z][A-Za-z0-9]*\/[A-Za-z0-9][A-Za-z0-9/_-]*/g,
	'env.host': /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g,
	'cli.dsh': /(?<![\w-])--[a-z][a-z-]*/g,
	config: /`([^`]+)`/g,
};

/**
 * A token rule: which candidate matches on a flagged line's content count as
 * flagged names. `matches` are TOKEN_RE matches in content order.
 * @typedef {(content: string, matches: RegExpExecArray[]) => RegExpExecArray[]} TokenRule
 */

/** Every candidate — the guide lens's rule, and the default. @type {TokenRule} */
function everyToken(_content, matches) {
	return matches;
}

/** A gap word: backticks and edge punctuation stripped (`the,` → `the`; `:` → ''). */
/** @param {string} w @returns {string} */
const gapWord = (w) => w.replace(/`/g, '').replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');

/** Is `word` on WIRE_GAP_WORDS? Stems match by prefix; the list is case-insensitive. */
/** @param {string} word @returns {boolean} */
function isGapWord(word) {
	const w = word.toLowerCase();
	return WIRE_GAP_WORDS.some((g) => (g === 'deprecat' || g === 'remov' ? w.startsWith(g) : w === g));
}

/**
 * The wire lens's rule (ADR-0148 D2): a candidate is kept iff some VERB_RE match
 * sits within WIRE_WINDOW whitespace-separated words of it on either side, the
 * text between them (backticks stripped) holds no `,` `;` or `.`, and every gap
 * word is on WIRE_GAP_WORDS. A verb that overlaps the candidate's own span does
 * not count (`api-session/removed` carries its own verb). Backticks are not a
 * signal.
 * @type {TokenRule}
 * @param {string} content @param {RegExpExecArray[]} matches @returns {RegExpExecArray[]}
 */
export function verbAdjacent(content, matches) {
	/** @type {number[]} */
	const words = [];
	for (const m of content.matchAll(/\S+/g)) words.push(m.index);
	/** index of the whitespace-separated word that owns offset `at` */
	/** @param {number} at @returns {number} */
	const wordAt = (at) => {
		let lo = 0;
		let hi = words.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (words[mid] <= at) lo = mid; else hi = mid - 1;
		}
		return lo;
	};
	/** [start, end) of a whitespace word — the end is the next word's start */
	/** @param {number} wi @returns {number} */
	const wordEnd = (wi) => (wi + 1 < words.length ? words[wi + 1] : content.length);
	// a verb stem match (`Deprecat` in `Deprecated`) snaps to its whole words
	const verbs = [...content.matchAll(new RegExp(VERB_SOURCE, 'gi'))].map((v) => ({ start: words[wordAt(v.index)], end: wordEnd(wordAt(v.index + v[0].length - 1)) }));
	return matches.filter((c) =>
		verbs.some((v) => {
			if (v.start < c.index + c[0].length && c.index < v.end) return false;
			if (Math.abs(wordAt(c.index) - wordAt(v.start)) > WIRE_WINDOW) return false;
			const gap = v.start < c.index ? content.slice(v.end, c.index) : content.slice(c.index + c[0].length, v.start); // verb left | verb right
			if (/[,;.]/.test(gap)) return false;
			return gap.split(/\s+/).map(gapWord).filter(Boolean).every(isGapWord);
		}),
	);
}

/**
 * Names on the retirement lines of one lens's `git grep -n` output.
 * `text` lines are `path:line:content` (the caller strips the `<rev>:` prefix).
 * @param {{ kind: Surface, text: string, locate?: (path: string) => string, token?: TokenRule }} args
 * @returns {Flagged[]} first flagged location per name, in file order
 */
export function flaggedNames({ kind, text, locate = (p) => p, token = everyToken }) {
	const re = TOKEN_RE[kind];
	if (!re) throw new Error('unknown lens kind: ' + kind);
	const verbRe = new RegExp(VERB_SOURCE, 'i');
	/** @type {Flagged[]} */
	const out = [];
	const seen = new Set();
	for (const line of text.split(/\r?\n/)) {
		if (!line || !verbRe.test(line)) continue;
		const sep1 = line.indexOf(':');
		const sep2 = line.indexOf(':', sep1 + 1);
		const path = line.slice(0, sep1);
		const content = line.slice(sep2 + 1);
		const matches = [...content.matchAll(re)];
		for (const m of token(content, matches)) {
			const name = m[1] ?? m[0];
			if (seen.has(name)) continue;
			seen.add(name);
			out.push({ name, flaggedAt: locate(path) });
		}
	}
	return out;
}

/**
 * Cross flagged names against presence counts. DEBT = presence > 0, BREAK = 0.
 * ABSENT (ADR-0148 D3): a registered name with presence 0 that no lens flagged —
 * `registered` carries the lensed names per surface as `{ surface, name }`.
 * A flagged name is never ABSENT (flagged-and-absent stays BREAK).
 * @param {{ flagged: { surface: string, name: string, flaggedAt: string }[], presence: Map<string, number>, registered?: ({ surface: string, name: string } | string)[] }} args
 * @returns {AuditResult}
 */
export function classify({ flagged, presence, registered = [] }) {
	/** @type {Row[]} */
	const rows = flagged.map((f) => {
		const count = presence.get(f.name) ?? 0;
		return { surface: f.surface, name: f.name, flaggedAt: f.flaggedAt, status: count > 0 ? 'DEBT' : 'BREAK' };
	});
	const flaggedSet = new Set(flagged.map((f) => f.name));
	for (const r of registered) {
		const name = typeof r === 'string' ? r : r.name;
		if (flaggedSet.has(name) || presence.get(name) !== 0) continue;
		rows.push({ surface: typeof r === 'string' ? '' : r.surface, name, flaggedAt: '<none>', status: 'ABSENT' });
	}
	const debts = rows.filter((r) => r.status === 'DEBT').length;
	const breaks = rows.filter((r) => r.status === 'BREAK').length;
	const absent = rows.length - debts - breaks;
	const verdict = rows.length === 0 ? 'nothing owed' : `${debts} debt, ${breaks} breaks` + (absent ? ` (${absent} absent)` : '');
	return { rows, debts, breaks, absent, verdict };
}

/** One row as the operator reads it. @param {Row} row @returns {string} */
export function formatRow(row) {
	return `${row.surface} | ${row.name} | flagged at ${row.flaggedAt} | ${row.status}`;
}

/** The registered names per lensed surface, from a registry shaped like DSH_SURFACE.
 * @param {Registry} registry @returns {Record<Surface, string[]>} */
export function registryNames(registry) {
	/** @param {Record<string, string> | string[] | undefined} o @returns {string[]} */
	const vals = (o) => (Array.isArray(o) ? o : o && typeof o === 'object' ? Object.values(o) : []);
	return {
		wire: vals(registry.wire),
		'env.host': [...(registry.env?.host ?? [])],
		'cli.dsh': [...(registry.cli?.dsh ?? [])],
		config: [...(registry.config ?? [])],
	};
}

/** git grep only; "no match" (exit 1) is an empty string, anything else throws.
 * @param {string} repo @param {string[]} args @returns {string} */
function gitGrep(repo, args) {
	try {
		return execFileSync('git', ['-C', repo, 'grep', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) {
		if (/** @type {{ status?: number }} */ (e).status === 1) return '';
		throw e;
	}
}

/** @param {string} text @param {string} rev @returns {string} */
const stripRev = (text, rev) =>
	text
		.split(/\r?\n/)
		.filter(Boolean)
		.map((l) => (l.startsWith(rev + ':') ? l.slice(rev.length + 1) : l))
		.join('\n');

/** `git grep -c -w <name> <rev> -- <CODE_PATHSPEC>`, summed over files.
 * @param {string} repo @param {string} rev @param {string} name @returns {number} */
export function presenceCount(repo, rev, name) {
	const out = gitGrep(repo, ['-c', '-w', '-e', name, rev, '--', ...CODE_PATHSPEC]);
	return out
		.split(/\r?\n/)
		.filter(Boolean)
		.reduce((sum, l) => sum + Number(l.slice(l.lastIndexOf(':') + 1)), 0);
}

/**
 * The whole audit. Shells out to `git grep` and nothing else; never checks out, never fetches.
 * @param {{ repo: string, oldTag: string, newTag: string, registry: Registry }} args
 * @returns {AuditResult & { presence: Map<string, number>, checked: number }}
 */
export function runAudit({ repo, oldTag, newTag, registry }) {
	const names = registryNames(registry);
	/** @type {{ lens: { surface?: string, pathspec: string, locate: (path: string) => string, token: TokenRule }, kinds: readonly Surface[] }[]} */
	const lenses = [
		{ lens: README_LENS, kinds: ['wire'] },
		{ lens: GUIDE_LENS, kinds: GUIDE_LENS.surfaces },
	];
	/** @type {{ surface: string, name: string, flaggedAt: string }[]} */
	const flagged = [];
	for (const { lens, kinds } of lenses) {
		const text = stripRev(gitGrep(repo, ['-n', '-i', '-E', VERB_SOURCE, oldTag, '--', lens.pathspec]), oldTag);
		for (const kind of kinds) {
			if (names[kind].length === 0) continue;
			const registered = new Set(names[kind]);
			for (const f of flaggedNames({ kind, text, locate: lens.locate, token: lens.token })) {
				if (registered.has(f.name)) flagged.push({ surface: lens.surface === 'wire' ? 'wire' : kind, name: f.name, flaggedAt: f.flaggedAt });
			}
		}
	}
	// presence for EVERY registered name on the lensed surfaces — not only flagged ones
	const presence = new Map();
	let checked = 0;
	/** @type {Surface[]} */
	const surfaces = ['wire', 'env.host', 'cli.dsh', 'config'];
	for (const kind of surfaces) {
		for (const name of names[kind]) {
			presence.set(name, presenceCount(repo, newTag, name));
			checked += 1;
		}
	}
	// the ABSENT source reads the same lensed lists the registry cross reads (ADR-0148 D3)
	const registered = surfaces.flatMap((kind) => names[kind].map((name) => ({ surface: kind, name })));
	const result = classify({ flagged, presence, registered });
	return { ...result, presence, checked };
}
