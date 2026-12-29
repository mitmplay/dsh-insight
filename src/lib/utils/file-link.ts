/**
 * file-link — pure predicates for transcript file links (File Link Intent
 * spec, 2026-09-25; ADR The File Link Intent D2/D4). No DOM, no I/O: the
 * sanitizer (markdown.ts) stays pure and the transcript handler stays
 * testable — this module is the shared layer both import.
 *
 * The CONFINEMENT authority is the host (workspace-tree/workspace-file
 * routes refuse outside-workspace reads); these predicates are a client
 * fast-fail, not a security boundary.
 */

/** True when the segment escapes the workspace — never a real file. */
export function hasDotDotSegment(path: string): boolean {
	return path.split('/').some((segment) => segment === '..');
}

/**
 * Should this href be treated as a workspace file link? Scheme-free
 * relative paths only: http(s) is the external branch, anything carrying
 * a scheme (javascript:, data:, mailto:) or a protocol-relative // is
 * refused (BC-12 layering), /api/ is DSI's own capability surface and
 * must never be re-interpreted as a workspace file.
 */
export function isFileLinkHref(href: string): boolean {
	const value = href.trim();
	if (value === '') return false;
	if (/^https?:\/\//i.test(value)) return false;
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false;
	if (value.startsWith('//')) return false;
	if (value.startsWith('/api/')) return false;
	return true;
}

/**
 * The second spelling (ADR-0151 The Second Spelling D1/D3): a file-link
 * href may arrive percent-encoded (`%20` for every space) while the host
 * lists the file under its real name. Admit the decoded value ONLY when
 * it is a different, still-safe file-link path: the value must contain
 * `%`, `decodeURIComponent` must not throw, the result must differ from
 * the input, pass `isFileLinkHref` (an encoded scheme or `//` refused the
 * same way as its raw form) and carry no `..` segment (an encoded
 * `%2E%2E` never reaches the probe). Born HERE, in the resolver's terms —
 * never in `parseFileLinkHref`, which keeps the href as written.
 * Returns the decoded spelling, or null when there is no second one.
 */
export function decodePercentPath(path: string): string | null {
	if (!path.includes('%')) return null;
	let decoded: string;
	try {
		decoded = decodeURIComponent(path);
	} catch {
		return null;
	}
	if (decoded === path) return null;
	if (!isFileLinkHref(decoded)) return null;
	if (hasDotDotSegment(decoded)) return null;
	return decoded;
}

/**
 * Normalize a file-link href to a workspace-relative path: strip a
 * leading './', collapse duplicate slashes, strip a single leading slash.
 * Returns null when the path escapes the workspace ('..' anywhere) or
 * normalizes to empty.
 */
/**
 * Split a line anchor (#L139, #L139-L150) off a file-link href. The
 * anchor is a DISPLAY hint for the file panel, never part of the path —
 * letting it ride made the host read 404 (workspace-file/not-found,
 * RCA 2026-09-26). Returns the bare path plus the parsed 1-based range
 * (null when absent or malformed — a bad anchor degrades to no target,
 * it never breaks the open).
 */
export function parseFileLinkHref(href: string): {
	path: string;
	lines: { start: number; end: number } | null;
} {
	const value = stripAngleWrapper(href.trim());
	const hash = value.indexOf('#');
	const raw = hash === -1 ? splitColonAnchor(value).path : value.slice(0, hash);
	const anchor = hash === -1 ? '' : value.slice(hash + 1);
	let lines: { start: number; end: number } | null = null;
	if (hash === -1) lines = splitColonAnchor(value).lines;
	// GitHub style #L12-L15 AND the bare #12-15 variant both parse —
	// operators write both; a number is a number.
	const single = anchor.match(/^L?(\d+)$/);
	const range = anchor.match(/^L?(\d+)-L?(\d+)$/);
	if (single) {
		const n = Number(single[1]);
		if (n >= 1) lines = { start: n, end: n };
	} else if (range) {
		const s = Number(range[1]);
		const e = Number(range[2]);
		// 1-based only, and a reversed range is malformed, not swapped —
		// a bad anchor degrades to no target, it never guesses.
		if (s >= 1 && e >= s) lines = { start: s, end: e };
	}
	return { path: normalizeFileLinkPath(raw) ?? '', lines };
}

/** CommonMark angle-bracket destinations (<path> and their %3C/%3E
 *  encodings) are destination syntax, never path bytes - renderers that
 *  hand the wrapper through must not have it reach the host read. */
/**
 * The colon anchor arm (ADR-0028 The Colon Anchor): IDE-style :line
 * suffixes — path/file.ts:334, :10-20 — are the SAME fact as #L anchors
 * in IDE clothes, so they split into the display hint the same way.
 * Digits-only tail after the LAST colon; a malformed tail (:0, :20-10)
 * degrades to no hint and KEEPS the colon in the path (never guesses,
 * hash-grammar posture); any other colon stays path bytes (a:b/c.ts).
 */
function splitColonAnchor(
	value: string
): { path: string; lines: { start: number; end: number } | null } {
	const colon = value.lastIndexOf(':');
	if (colon === -1) return { path: value, lines: null };
	const tail = value.slice(colon + 1);
	const single = tail.match(/^(\d+)$/);
	const range = tail.match(/^(\d+)-(\d+)$/);
	if (single) {
		const n = Number(single[1]);
		if (n >= 1) return { path: value.slice(0, colon), lines: { start: n, end: n } };
	} else if (range) {
		const s = Number(range[1]);
		const e = Number(range[2]);
		if (s >= 1 && e >= s) return { path: value.slice(0, colon), lines: { start: s, end: e } };
	}
	return { path: value, lines: null };
}

function stripAngleWrapper(value: string): string {
	return value
		.replace(/^(?:%3C|<)/i, '')
		.replace(/(?:%3E|>)$/i, '');
}

export function normalizeFileLinkPath(href: string): string | null {
	let value = stripAngleWrapper(href.trim()).replace(/^\.\//, '').replace(/\/{2,}/g, '/');
	// A line anchor is display metadata, not path bytes — strip it before
	// normalization so '#L139' never reaches the host read (RCA above).
	// The colon arm (:139, ADR-0028) rides the same ruling.
	const hash = value.indexOf('#');
	if (hash !== -1) value = value.slice(0, hash);
	value = splitColonAnchor(value).path;
	if (value.startsWith('/')) value = value.slice(1);
	if (value === '' || hasDotDotSegment(value)) return null;
	return value;
}

/**
 * Client-local mirror of DshWorkspaceDirectoryListing entry type
 * (src/lib/server/dsh-rpc.ts:332) — never import $lib/server/* from client.
 */
type WorkspaceDirEntryType = 'file' | 'directory' | 'other';

/**
 * The deep fallback’s root lister: the workspace root’s top-level
 * DIRECTORY names, via the same confined tree route the existence gate
 * uses. Any refusal degrades to an empty list — the fallback then
 * silently does nothing and the honest drop stands.
 */
export async function workspaceRootDirs(
	sessionId: string,
	fetchImpl: typeof fetch = fetch
): Promise<string[]> {
	try {
		const res = await fetchImpl(
			`/api/dsh/workspace-tree?sessionId=${encodeURIComponent(sessionId)}&path=.`
		);
		if (!res.ok) return [];
		const body = (await res.json()) as {
			ok?: boolean;
			listing?: { entries?: { name: string; type: WorkspaceDirEntryType }[] };
		};
		if (body?.ok !== true || !Array.isArray(body.listing?.entries)) return [];
		return body.listing.entries
			.filter((e) => e.type === 'directory' && !e.name.startsWith('.'))
			.map((e) => e.name);
	} catch {
		return [];
	}
}

/**
 * Resolve a file-link path AGAINST the workspace root (Fullpath Bow ADR
 * 2026-09-26 D1): the assistant speaks in its own cwd's paths, which sit
 * one level ABOVE the workspace root, so real links carry the root path or
 * the root's basename folder as a prefix. Order is fixed: (a) absolute-root
 * prefix, (b) basename prefix, (c) as-is. A blank root resolves as-is. The
 * HOST stays the existence/confinement authority — this is resolution, not
 * validation.
 */
export function resolveFileLinkPath(path: string, root: string | null | undefined): string {
	const collapse = (s: string) => s.split('/').filter((seg) => seg !== '').join('/');
	const value = collapse(path);
	// A workspace root may be stored unexpanded (~/owner/repo) while link
	// paths are fully expanded (/home/owner/repo/...). BROWSER-SAFE: no
	// process.env here (RCA 2026-09-26 — process is undefined in the client
	// and the whole click handler died on it); the tilde is simply stripped
	// and the segment-boundary last resort bridges any remaining form gap.
	const rawRoot = (root ?? '').trim();
	const candidates = new Set([
		collapse(rawRoot),
		collapse(rawRoot === '~' ? '' : rawRoot.startsWith('~/') ? rawRoot.slice(2) : rawRoot)
	]);
	candidates.delete('');
	if (value === '' || candidates.size === 0) return value;
	for (const rootVal of candidates) {
		if (value === rootVal) return path;
		if (value.startsWith(rootVal + '/')) return value.slice(rootVal.length + 1);
	}
	const firstBase = [...candidates][0]?.split('/').pop() ?? '';
	if (firstBase !== '' && firstBase !== '.' && firstBase !== '..' && value.startsWith(firstBase + '/')) {
		return value.slice(firstBase.length + 1);
	}
	// LAST resort for expanded absolute links vs an unexpanded root:
	// segment-boundary marker only — "/agentic-ai/" can never hit
	// 'agentic-ai-notes/'
	for (const rootVal of candidates) {
		const base = rootVal.split('/').pop() ?? '';
		if (base === '' || base === '.' || base === '..') continue;
		const marker = '/' + base + '/';
		const idx = value.indexOf(marker);
		if (idx > 0) return value.slice(idx + marker.length);
	}
	return value;
}

/** What the host says a workspace entry is: a file or a directory. An
 *  `'other'` entry (socket, broken symlink) is neither — it resolves null. */
export type WorkspaceEntryKind = 'file' | 'directory';

/**
 * The kind gate (ADR-0155 D2): probe the dirname via the confined tree
 * route and read the matching entry's `type`. Any refusal (404
 * missing/outside, 415, 502, transport), an absent name, or an `'other'`
 * entry resolves null — the click drops. Uses the injected fetch so tests
 * mount the double.
 */
export async function workspaceEntryKind(
	sessionId: string,
	path: string,
	fetchImpl: typeof fetch = fetch
): Promise<WorkspaceEntryKind | null> {
	const clean = path.split('#')[0];
	if (clean === '' || hasDotDotSegment(clean)) return null;
	const slash = clean.lastIndexOf('/');
	const dir = slash === -1 ? '.' : clean.slice(0, slash);
	const base = slash === -1 ? clean : clean.slice(slash + 1);
	try {
		const res = await fetchImpl(
			`/api/dsh/workspace-tree?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(dir)}`
		);
		if (!res.ok) return null;
		const body = (await res.json()) as {
			ok?: boolean;
			listing?: { entries?: { name: string; type: WorkspaceDirEntryType }[] };
		};
		if (body?.ok !== true || !Array.isArray(body.listing?.entries)) return null;
		const type = body.listing.entries.find((entry) => entry.name === base)?.type;
		return type === 'file' || type === 'directory' ? type : null;
	} catch {
		// transport failure → null; nothing else can throw here
		return null;
	}
}

/**
 * The boolean existence gate over `workspaceEntryKind`: true for a file
 * OR a directory, false for an absent name and for `'other'` entries.
 */
export async function workspaceFileExists(
	sessionId: string,
	path: string,
	fetchImpl: typeof fetch = fetch
): Promise<boolean> {
	return (await workspaceEntryKind(sessionId, path, fetchImpl)) !== null;
}
/**
 * The floor's probe order (Fullpath Bow ADR 2026-09-26 D1): resolve against
 * the root, probe the resolved candidate, then ONE as-is retry when the
 * resolution changed — a root-basename collision must not silently win.
 * Returns the workspace-relative path to publish together with the kind
 * the probe reported for it (ADR-0155 D2 — the gate, not the panel, reads
 * the file-or-directory fact), or null when every candidate refuses (the
 * click drops).
 *
 * ADR-0151 The Second Spelling D2: the path as written (raw) is probed
 * completely FIRST — classic candidates, then the deep fallback — and only
 * then the percent-decoded spelling (`decodePercentPath`) runs the very
 * same two stages. Bounded: ≤ 3 classic probes per spelling, 6 total. The
 * first candidate the host confirms is the return value, whichever
 * spelling produced it. The root is listed at most ONCE across both.
 */
export async function resolveFileLinkTarget(
	sessionId: string,
	path: string,
	root: string | null | undefined,
	kindOf: (sessionId: string, path: string) => Promise<WorkspaceEntryKind | null> = workspaceEntryKind,
	listRoot?: (sessionId: string) => Promise<string[]>
): Promise<{ path: string; kind: WorkspaceEntryKind } | null> {
	const decoded = decodePercentPath(path);
	const spellings: string[] = [path];
	if (decoded !== null) spellings.push(decoded);
	// The root listing is hoisted so listRoot is called at most ONCE across
	// both spellings (ADR-0151 D2); null = not yet listed, refused → [].
	let rootDirs: string[] | null = null;
	for (const spelling of spellings) {
		const resolved = resolveFileLinkPath(spelling, root);
		// The spine workspace can sit ABOVE the session's real DSH workspace
		// (harness root vs repo root) — so the candidate list also tries the
		// path minus its first segment. Bounded: at most 3 probes, then the
		// honest drop. The HOST stays the existence/confinement authority.
		const candidates: string[] = [resolved];
		const slash = resolved.indexOf('/');
		if (slash !== -1 && resolved !== spelling) candidates.push(resolved.slice(slash + 1));
		if (!candidates.includes(spelling)) candidates.push(spelling);
		for (const candidate of candidates) {
			const kind = await kindOf(sessionId, candidate);
			if (kind !== null) return { path: candidate, kind };
		}
		// Deep fallback (2026-10-05 incident): the harness floor can be the
		// session root while the assistant's bare link lives under a repo
		// subdirectory (root ~/agentic-ai, file deepseek-insight/src/...). The
		// classic candidates never ADD a prefix, so they all miss. List the
		// root ONCE and probe <top-level-dir>/<path> with early exit — bounded
		// by the root's top-level directory count.
		if (listRoot && resolved !== '' && !hasDotDotSegment(resolved)) {
			try {
				if (rootDirs === null) rootDirs = await listRoot(sessionId);
				// ADR-0120 D4: if the path's first segment is already a top-level
				// workspace directory (e.g. a deleted worktree under deepseek-insight/),
				// prepending another root folder cannot be right — skip wasted probes.
				const firstSeg = resolved.split('/')[0] ?? '';
				if (firstSeg === '' || !rootDirs.includes(firstSeg)) {
					for (const dir of rootDirs) {
						if (dir === '' || dir === '.' || dir === '..') continue;
						const candidate = dir + '/' + resolved;
						const kind = await kindOf(sessionId, candidate);
						if (kind !== null) return { path: candidate, kind };
					}
				}
			} catch {
				// listing refused → the honest drop stands
			}
		}
	}
	return null;
}
