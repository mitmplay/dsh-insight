/**
 * connection/rpc-forwards — every unary host forward of the relay (ADR-0019
 * move-whole, ADR-0096 lane A W4): one stateless function per wire method,
 * `conn` first — argument shaping, `conn.rpc`, the cast, and the conservative
 * normalize; plus normalizeScheduledEntry. The three page/list forwards
 * that read the session directory take it as a parameter. No module state:
 * RpcRelay's forward methods are one-line calls into this file.
 */

import { DSH_ARGS, DSH_METHODS } from '$lib/server/dsh-rpc';
import type { DshAttachmentValue, DshCommandReceipt, DshCommandRow, DshPromptContent, DshScheduleListResult, DshScheduleViewResult, DshSkillList, DshWorkspaceDirectoryListing, DshWorkspaceFileBytes, DshWorkspaceFileText } from '$lib/server/dsh-rpc';
import type { DshConnection, DshHistoryPage, DshWorkspaceCreateResult, DshSessionEventLike, RawSessionProjections, RenameResult } from '$lib/server/dsh-connection';
import type { DsiDirectoryEntry, DsiDirectoryListing, DsiJobKillResult, DsiModelDirectory, DsiModelSelection, DsiScheduledTask } from '$lib/types';
import { readDshPresetEnglishConfig } from '$lib/server/insight-config';
import { normalizeModelDirectory, normalizeModelSelection, normalizePreset, perSessionSelectionOf, expandRecords } from './normalize';
import type { SessionDirectory } from './session-directory';
import type { DshPreset, RawPresetRow } from './normalize';

/**
 * Normalize ONE schedule/list row into the shelf's DsiScheduledTask
 * (ADR-0058 W2 task 2.1) — the NULL-WHEN-ABSENT discipline (origin/
 * parentSessionId precedent): every absent field is null, the title
 * defaults to '' (an empty label the shelf renders as an em-dash), and a
 * junk row — no readable id, or a status outside the ledger's three
 * values — is SKIPPED, never defaulted. Read-only input; never throws.
 */
export function normalizeScheduledEntry(raw: unknown): DsiScheduledTask | null {
	if (raw === null || typeof raw !== 'object') return null;
	const entry = raw as {
		id?: unknown;
		status?: unknown;
		// Flat ScheduleCatalogEntry members (the wire shape); `record` is the
		// storage-shaped fallback only.
		title?: unknown;
		kind?: unknown;
		scheduledAt?: unknown;
		record?: { kind?: unknown; title?: unknown; scheduledAt?: unknown } | null;
		target?: { kind?: unknown; sessionId?: unknown } | null;
		lastDelivery?: { deliveredAt?: unknown; targetSessionId?: unknown } | null;
	};
	if (typeof entry.id !== 'string' || entry.id.length === 0) return null;
	if (entry.status !== 'active' && entry.status !== 'paused' && entry.status !== 'ended') return null;
	const rec = entry.record ?? null;
	const tgt = entry.target ?? null;
	// Wire truth (host packages/schedule/schedule/src/types.ts 460): the
	// ScheduleCatalogEntry is FLAT — ScheduleRecord & { ... } — so title/kind/
	// scheduledAt sit at the entry's TOP level. The nested `record` member is
	// storage-shaped (tables.tasks[id].record), kept as a defensive fallback.
	const title = typeof entry.title === 'string' ? entry.title : rec?.title;
	const kind = typeof entry.kind === 'string' ? entry.kind : rec?.kind;
	const scheduledAt = typeof entry.scheduledAt === 'string' ? entry.scheduledAt : rec?.scheduledAt;
	const delivery = entry.lastDelivery ?? null;
	const deliveredAt = typeof delivery?.deliveredAt === 'string' ? delivery.deliveredAt : null;
	const deliveryTarget = typeof delivery?.targetSessionId === 'string' ? delivery.targetSessionId : null;
	const sessionId = tgt?.sessionId;
	return {
		id: entry.id,
		title: typeof title === 'string' ? title : '',
		status: entry.status,
		kind: typeof kind === 'string' ? kind : null,
		scheduledAt: typeof scheduledAt === 'string' ? scheduledAt : null,
		targetKind: typeof tgt?.kind === 'string' ? tgt.kind : null,
		// An empty string is no session — the click gate needs a non-empty id.
		targetSessionId: typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null,
		lastDelivery:
			deliveredAt !== null || deliveryTarget !== null ? { deliveredAt, targetSessionId: deliveryTarget } : null
	};
}

/**
 * The tail-page through-cursor (session/events `throughSeq`, named
 * `session/page` before dsh 0.4.0-alpha.1). The
 * list projection's watermark (asOfSeq) is the LOWEST served-projection
 * row seq (session-projection-cache cachedSnapshot) and FREEZES while no
 * projection updates — mid-turn it sat at the last projection-relevant
 * event while the follow stream ran dozens of seqs ahead, so a page cut
 * there ended below the live truth, rewound the client's mark, and
 * pinned every later poll into a gap→resync loop. The follow buffer's
 * cursor IS the host's stream truth (seeded by the host's own snapshot
 * cursor, advanced only by host events), so a subscribed session pages
 * through it; the watermark stays the fallback for sessions without a
 * buffer (never subscribed — the pre-2026-09 behavior).
 *
 * A session the list does not name at all, and a listed row whose served
 * projection carries no cursor, both page with `throughSeq: -1` — the
 * 0.1.3 wire's unconstrained tail-page form (validated ≥ −1; the page is
 * bounded by its own cursor, never by ours). The HOST still owns every
 * refusal: a missing session rejects session/not-found before the cursor
 * is read (the cold load's 404 branch), never a client-invented error.
 *
 * 0.1.3-alpha.1: cold fork children serve `asOfSeq: -1` (the host's cold
 * blank-probe left with the v2 list projection) — a negative watermark is
 * "no served cursor", not "below the ledger head".
 */
async function pageCursorFor(conn: DshConnection, sessions: SessionDirectory, sessionId: string): Promise<number> {
	const live = conn.sessions.bufferFor(sessionId).lastSeq;
	if (live >= 0) return live;
	const row = (await sessions.rawListSessions()).find((r) => r.sessionId === sessionId);
	const throughSeq = row?.projections?.asOfSeq;
	if (typeof throughSeq === 'number' && throughSeq >= 0) return throughSeq;
	return -1;
}

/**
 * session.history successor (0.1.2): the tail page via `session/events`
 * (`session/page` until dsh 0.4.0-alpha.1 removed it).
 * throughSeq comes from pageCursorFor: the follow buffer's cursor when
 * the session has one, else the session/list projections (asOfSeq) of
 * the same session, else −1 — the 0.1.3 unconstrained tail-page form.
 */
export async function history(conn: DshConnection, sessions: SessionDirectory, sessionId: string): Promise<DshHistoryPage> {
	const throughSeq = await pageCursorFor(conn, sessions, sessionId);
	return pageAsHistory(
		await conn.rpc(
			DSH_METHODS.page,
			DSH_ARGS.page({ address: sessions.addressFor(sessionId), throughSeq })
		)
	);
}

/** Workspace registry adoption (2026-08-23, DSH parity): the Add
 *  workspace button's host call. Raw view passthrough — DSI renders
 *  only title/path; ordering and session membership stay host-owned. */
export async function createWorkspace(conn: DshConnection, path: string): Promise<DshWorkspaceCreateResult> {
	return (await conn.rpc(
		DSH_METHODS.workspaceCreate,
		DSH_ARGS.workspaceCreate({ path })
	)) as DshWorkspaceCreateResult;
}

/** Workspace rename (Chip Menu ADR D3): {request:{workspaceId,title}}
 *  → the updated Workspace view. Refusals throw DshRpcError
 *  (workspace/not-found, workspace/name-conflict). No cache mutation —
 *  the workspace/follow upsert frame owns the registry (ADR D6). */
export async function renameWorkspace(conn: DshConnection, workspaceId: string, title: string): Promise<DshWorkspaceCreateResult> {
	return (await conn.rpc(
		DSH_METHODS.workspaceRename,
		DSH_ARGS.workspaceRename(workspaceId, title)
	)) as DshWorkspaceCreateResult;
}

/** Workspace delete (Chip Menu ADR D3): {request:{workspaceId}} → the
 *  removed id. The host removes ONLY the registry row (sessions survive,
 *  ungrouped); the workspace/follow remove frame owns the registry
 *  (ADR D6) — no local mutation here. */
export async function deleteWorkspace(conn: DshConnection, workspaceId: string): Promise<{ workspaceId: string }> {
	return (await conn.rpc(
		DSH_METHODS.workspaceDelete,
		DSH_ARGS.workspaceDelete(workspaceId)
	)) as { workspaceId: string };
}

/**
 * workspaceFiles/read — one page of a UTF-8 text file inside the
 * session's workspace (Workspace Explorer W2 task 2.1). Flat args
 * {workspaceFileScopeId, path, range} per the descriptor — NO request
 * wrapper (scope wire renamed from agentId, host 2026-09-09).
 * Host refusals (not-found, outside-workspace, too-large, not-text,
 * not-regular-file) reject as DshRpcError; the route maps the codes.
 *
 * @param sessionId - owning session; the host confines the read to its
 *                    workspace root by containment, never prefix match.
 * @param path - workspace path, absolute or root-relative.
 * @param range - line window; omitted fields take the host's page defaults.
 */
export async function readWorkspaceFile(conn: DshConnection, sessionId: string, path: string, range?: { offset?: number; limit?: number }): Promise<DshWorkspaceFileText> {
	return (await conn.rpc(
		DSH_METHODS.workspaceFileRead,
		DSH_ARGS.workspaceFileRead(sessionId, path, range)
	)) as DshWorkspaceFileText;
}

/**
 * workspaceFiles/readBytes — one byte window of a workspace file, raw
 * bytes (base64 receipt), no text decoding and no binary refusal
 * (2026-09-10: binary previews such as images read through this; read
 * refuses them workspace-file/not-text).
 *
 * @param sessionId - owning session; the host confines the read to its
 *                    workspace root by containment.
 * @param path - workspace path, absolute or root-relative.
 * @param range - byte window {offset, length}; omitted fields take the
 *                    host's window defaults.
 */
export async function readWorkspaceFileBytes(conn: DshConnection, sessionId: string, path: string, range?: { offset?: number; length?: number }): Promise<DshWorkspaceFileBytes> {
	return (await conn.rpc(
		DSH_METHODS.workspaceFileReadBytes,
		DSH_ARGS.workspaceFileReadBytes(sessionId, path, range)
	)) as DshWorkspaceFileBytes;
}

/**
 * workspaceFiles/list — one directory level inside the session's
 * workspace (Workspace Explorer bugfix 2026-09-09: the picker's
 * directoryPicker/list is native-only on real hosts — the LIVE tree
 * lists through this session-authorized namespace instead). Flat args
 * {workspaceFileScopeId, path}; path is workspace-relative, '' = the root.
 */
export async function listWorkspaceDirectory(conn: DshConnection, sessionId: string, path: string): Promise<DshWorkspaceDirectoryListing> {
	return (await conn.rpc(
		DSH_METHODS.workspaceFileList,
		DSH_ARGS.workspaceFileList(sessionId, path)
	)) as DshWorkspaceDirectoryListing;
}

/**
 * host.listDirectory — one browsed directory level for the Add-workspace
 * folder picker (DSH parity: the directory-picker browse capability).
 * Absent path lists the host home directory. Conservative normalize:
 * garbage rows drop out, never throw, never invent data.
 */
export async function listDirectory(conn: DshConnection, path?: string): Promise<DsiDirectoryListing> {
	const raw = (await conn.rpc(DSH_METHODS.listDirectory, DSH_ARGS.listDirectory(path))) as {
		path?: unknown;
		home?: unknown;
		crumbs?: unknown;
		entries?: unknown;
		truncated?: unknown;
	};
	const entry = (v: unknown): DsiDirectoryEntry | null => {
		if (v === null || typeof v !== 'object') return null;
		const e = v as { name?: unknown; path?: unknown; hidden?: unknown };
		if (typeof e.name !== 'string' || typeof e.path !== 'string') return null;
		return { name: e.name, path: e.path, hidden: e.hidden === true };
	};
	const rows = (v: unknown): DsiDirectoryEntry[] =>
		Array.isArray(v)
			? v.flatMap((x) => {
					const e = entry(x);
					return e ? [e] : [];
				})
			: [];
	return {
		path: typeof raw?.path === 'string' ? raw.path : '',
		home: typeof raw?.home === 'string' ? raw.home : '',
		crumbs: rows(raw?.crumbs),
		entries: rows(raw?.entries),
		truncated: raw?.truncated === true
	};
}

/**
 * host.pickDirectory — the NATIVE interaction: the host opens one OS
 * chooser on its own display and resolves the picked absolute path
 * (null = operator cancelled). The signal follows the caller — a
 * disconnected browser closes the host's dialog mid-choice
 * (api-proxy pickDirectory's carrier contract).
 */
/**
 * Wave 3 (task 3.2) — session.attachment: the session-authorized durable
 * image read. Returns the ref plus canonical base64 data; host refusals
 * (unknown id, foreign session) reject as DshRpcError → 502 upstream.
 *
 * 0.2.2 contract (2026-10-29 release jump): verify-by-ref — the wire arg
 * is the FULL image reference inside request.attachment; id-only reads
 * reject gateway/input-invalid (live-probed). The ref is the DsiImageRef
 * the ledger fold already carries (content.ts imageRefsOfContent).
 *
 * @param sessionId - owning session (gateway permission scope).
 * @param ref - complete image reference from the folded session log.
 */
export async function readAttachment(conn: DshConnection, sessionId: string, ref: Record<string, unknown>): Promise<DshAttachmentValue> {
	return (await conn.rpc(
		DSH_METHODS.attachment,
		DSH_ARGS.attachment({ sessionId, attachment: ref })
	)) as DshAttachmentValue;
}

export async function pickDirectory(conn: DshConnection, signal?: AbortSignal): Promise<{ path: string | null }> {
	// The wire value IS the picked absolute path (bare string), or null on
	// operator cancel (DirectoryPickerController.pick) — NOT an object
	// carrying it. Reading `.path` off the string answered null for every
	// successful pick, so the panel closed as if the operator had cancelled
	// (2026-09-11 bug: native Add-workspace flow went silently nowhere).
	const raw = (await conn.rpc(DSH_METHODS.pickDirectory, DSH_ARGS.pickDirectory(), signal)) as unknown;
	return { path: typeof raw === 'string' && raw.length > 0 ? raw : null };
}

/**
 * POC-2 W3 — session.history PAGE ending at beforeSeq−1 (ledger truth, BC-4).
 * Live-probed semantics (PRD §1.2): the page covers events with seq <
 * beforeSeq; hasMore=false at the ledger head. Drives load-older paging —
 * the ring buffer is freshness-only and never consulted here.
 */
export async function historyPage(conn: DshConnection, sessions: SessionDirectory, sessionId: string, beforeSeq: number): Promise<DshHistoryPage> {
	const throughSeq = await pageCursorFor(conn, sessions, sessionId);
	return pageAsHistory(
		await conn.rpc(
			DSH_METHODS.page,
			DSH_ARGS.page({ address: sessions.addressFor(sessionId), throughSeq, beforeSeq })
		)
	);
}

/** Adapt a 0.1.2 SessionPage {records,hasMore} to the DshHistoryPage shape. */
export function pageAsHistory(raw: unknown): DshHistoryPage {
	const page = raw as {
		records?: unknown[];
		hasMore?: boolean;
		projections?: RawSessionProjections;
	};
	const records = Array.isArray(page?.records) ? page.records : [];
	const events = expandRecords(records as Array<{ type: string; event?: DshSessionEventLike }>);
	// 2026-09-16 chip-hidden bug fix: the TAIL page's projections block
	// (the permissions/imageLimits/goal baselines, DSH's own client seeds
	// from the same block) rode the wire but was dropped here — every
	// projection seeded from the cold load read undefined. Raw passthrough:
	// the ingesters (permission-state et al) own the validation.
	return {
		events: events.map((event) => ({ event })),
		hasMore: page?.hasMore === true,
		...(page?.projections !== undefined ? { projections: page.projections } : {})
	};
}

/**
 * POC-2 W3 — session.create → {sessionId, …}.
 * Live-probed round-trip 2026-08-21 (probe7 → real session id).
 * Birth Workspace Attach (2026-11-06, The Frozen Roster amendment D5):
 * the location is EITHER workspaceId OR cwd — never both (the host
 * refuses the pair gateway/bad-request; commands.js:113-115). With
 * workspaceId the host derives the cwd from the workspace row and
 * attaches the session to the roster at birth.
 */
export async function createSession(conn: DshConnection, cwd?: string, agentPreset?: string, workspaceId?: string): Promise<{ sessionId: string; agentPreset?: string }> {
	const location =
		workspaceId !== undefined
			? { workspaceId }
			: cwd === undefined
				? {}
				: { cwd };
	return (await conn.rpc(
		DSH_METHODS.create,
		DSH_ARGS.create({ ...location, ...(agentPreset === undefined ? {} : { agentPreset }) })
	)) as {
		sessionId: string;
		agentPreset?: string;
	};
}

/**
 * session/fork {request:{sessionId,atSeq?}} → {sessionId} — the fork child
 * (The Fork Button ADR, 2026-09-01). An undefined atSeq is OMITTED from the
 * args, never sent as null: the host then cuts at the source's last
 * completed turn (host-enforced; see DSH_METHODS.fork for the pinned
 * contract and refusals).
 */
export async function forkSession(conn: DshConnection, sessionId: string, atSeq?: number): Promise<{ sessionId: string }> {
	return (await conn.rpc(
		DSH_METHODS.fork,
		DSH_ARGS.fork({
			sessionId,
			...(atSeq === undefined ? {} : { atSeq })
		})
	)) as { sessionId: string };
}

/**
 * POC-2 W3 — agentPreset.list → {presets:[…]} (live-probed 2026-08-21,
 * rpc-map.ts line 54). Presets are the picker's only source of truth.
 * The shipped-preset English overlay honors ~/.dsi/settings.yaml
 * `dsh.presetEnglish` (default true; read live per call — no cache, so
 * an operator edit applies on the next fetch without a restart).
 */
export async function listPresets(conn: DshConnection): Promise<{ presets: DshPreset[] }> {
	const overlayEnglish = readDshPresetEnglishConfig().presetEnglish;
	const raw = (await conn.rpc(DSH_METHODS.presets, DSH_ARGS.presets())) as { presets?: unknown };
	const presets = Array.isArray(raw?.presets) ? raw.presets : [];
	return { presets: presets.map((row) => normalizePreset(row as RawPresetRow, overlayEnglish)) };
}

/**
 * session.prompt — returns after the receipt only (BC-3 boundary lives
 * upstream). Wave 2: a string payload still maps to exactly one text
 * part (byte-identical for every pre-existing caller); a content array
 * passes through verbatim — the route owns validation and ordering
 * (buildPromptContent, images first, text last).
 */
export async function prompt(conn: DshConnection, sessionId: string, payload: string | readonly DshPromptContent[], mode: 'queue' | 'steer' = 'queue'): Promise<{ accepted: boolean }> {
	const content = typeof payload === 'string' ? [{ type: 'text' as const, text: payload }] : payload;
	// 0.1.2: requestId is client-minted (SessionRequestId) and persisted on
	// the accepted user message; rpcId factory doubles as its source.
	return (await conn.rpc(
		DSH_METHODS.prompt,
		DSH_ARGS.prompt({
			requestId: conn.rpcIdFactory(),
			sessionId,
			mode,
			content,
			clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
		})
	)) as { accepted: boolean };
}

/**
 * commands/execute (2026-08-25 fix) — the NATIVE slash-command surface the
 * host's own web GUI uses (Typert Gateway remote; session.prompt has no
 * slash interception — the 2026-08-25 RCA). Executes one line on the
 * session's agent; the host durably logs command/run + command/done (and
 * the permission command appends its knob events — the poll fold's
 * confirmation). Returns null on an admission miss (the line named no
 * registered command): ok:true, the command never ran — the honest
 * receipt callers must distinguish from a success.
 */
export async function executeCommand(conn: DshConnection, sessionId: string, line: string): Promise<DshCommandReceipt | null> {
	const value = (await conn.rpc(
		DSH_METHODS.commandExecute,
		DSH_ARGS.commandExecute(sessionId, line, [])
	)) as DshCommandReceipt | undefined;
	return value ?? null;
}

/**
 * commands/list (Slash Menu W1, task 1.2) — the host's command catalog,
 * name-sorted rows {name, description, input?{hint, images?}}. Live-pinned
 * 2026-08-30 (see tests/unit/dsh-rpc.test.ts): agentId IS the sessionId.
 * May resume a cold session on the host — callers fetch on first menu
 * open, never on panel mount (ADR §3.3).
 */
export async function listCommands(conn: DshConnection, sessionId: string): Promise<DshCommandRow[]> {
	return (await conn.rpc(DSH_METHODS.commandsList, DSH_ARGS.commandsList(sessionId))) as DshCommandRow[];
}

/**
 * skills/list (Slash Menu W1, task 1.2) — the session's user-invocable
 * skill catalog {skills:[{name, description, whenToUse?, modelInvocable}]}.
 * Live-pinned 2026-08-30. Never activates a cold session — the menu may
 * read it freely on first open.
 */
export async function listSkills(conn: DshConnection, sessionId: string): Promise<DshSkillList> {
	return (await conn.rpc(DSH_METHODS.skillsList, DSH_ARGS.skillsList(sessionId))) as DshSkillList;
}

/** session.cancel */
export async function cancel(conn: DshConnection, sessionId: string): Promise<{ accepted: boolean }> {
	return (await conn.rpc(DSH_METHODS.cancel, DSH_ARGS.cancel({ sessionId }))) as { accepted: boolean };
}

/**
 * schedule/list — the whole scheduler ledger page, normalized
 * NULL-WHEN-ABSENT. READ-ONLY (D4): no mutation method exists on this
 * relay. Junk rows (normalizeScheduledEntry null) skip — the shelf
 * renders the ledger's honest subset, never invented rows.
 */
export async function listScheduledTasks(conn: DshConnection): Promise<DsiScheduledTask[]> {
	const raw = (await conn.rpc(DSH_METHODS.scheduleList, DSH_ARGS.scheduleList())) as DshScheduleListResult;
	const items = Array.isArray(raw?.items) ? raw.items : [];
	const out: DsiScheduledTask[] = [];
	for (const entry of items) {
		const row = normalizeScheduledEntry(entry);
		if (row !== null) out.push(row);
	}
	return out;
}

/**
 * schedule/view — one task by id. The host answers the entry OR the
 * body-code miss `{id, code:'schedule_not_found'}` (a 200 with the named
 * discriminator, never an empty 200) — the miss is matched HERE and
 * normalized to null; the consumer gets null, never a guess.
 */
export async function viewScheduledTask(conn: DshConnection, id: string): Promise<DsiScheduledTask | null> {
	const raw = (await conn.rpc(DSH_METHODS.scheduleView, DSH_ARGS.scheduleView(id))) as DshScheduleViewResult;
	if (raw === null || typeof raw !== 'object') return null;
	if ((raw as { code?: unknown }).code === 'schedule_not_found') return null;
	return normalizeScheduledEntry(raw);
}

/**
 * job.kill passthrough — the human's ONLY direct job verb (ADR fact 6:
 * starting is always the owner Agent's tool call). The fence stays
 * server-side: DSI sends the caller's sessionId verbatim and surfaces a
 * refusal (belongs to another session) instead of masking it.
 */
export async function jobKill(conn: DshConnection, sessionId: string, jobId: string): Promise<DsiJobKillResult> {
	return (await conn.rpc(
		DSH_METHODS.jobKill,
		DSH_ARGS.jobKill(sessionId, jobId)
	)) as DsiJobKillResult;
}

/**
 * POC-3 W3 (3.1) — session.rename {sessionId, title}.
 *
 * Appends a session/title event with the `user` source — pins the title
 * against automatic regeneration (sessions.ts rename doc). The host
 * normalizes; a title that normalizes to empty fails `title-invalid` (an
 * RpcError → 502 upstream). Session-backed subagents reject `agent-busy`.
 */
export async function renameSession(conn: DshConnection, sessionId: string, title: string): Promise<RenameResult> {
	return (await conn.rpc(DSH_METHODS.rename, DSH_ARGS.rename({ sessionId, title }))) as RenameResult;
}

/**
 * POC-3 W3 (3.2) — session.models {sessionId} → the model directory.
 *
 * Provider lookups run independently on the host (sessions.ts): `groups`
 * are successfully-loaded catalogs, `failures` are provider-local
 * diagnostics — successful groups remain usable. Garbage-safe normalize
 * below never throws (task 3.2-T: garbage catalog → empty, not an error).
 */
export async function listModels(conn: DshConnection, sessions: SessionDirectory, sessionId: string): Promise<DsiModelDirectory> {
	// SC2 (2026-11-28, ADR-0086 Amendment 1): the catalog is FLOOR-WIDE —
	// the host descriptor refuses any sessionId argument — so the directory
	// (groups/failures/routable) comes from the argless catalog call, and the
	// per-session `current` comes from the session's OWN session/list row
	// (projections.values.modelSelection, `next` first — the routing truth
	// for the coming turn). A session row without a readable selection, or a
	// failed list, keeps the catalog's floor-wide answer (honest fallback).
	const raw = (await conn.rpc(DSH_METHODS.modelCatalog, DSH_ARGS.modelCatalog())) as unknown;
	const directory = normalizeModelDirectory(raw);
	try {
		const row = (await sessions.rawListSessions()).find((r) => r.sessionId === sessionId);
		const current = row === undefined ? null : perSessionSelectionOf(row);
		if (current !== null) return { ...directory, current };
	} catch {
		// list failure never hides the directory — floor-wide current stays.
	}
	return directory;
}

/**
 * POC-3 W3 (3.2) — session.selectModel {sessionId, provider, model,
 * reasoningEffort?} → {selected: ModelSelection}. Catalog membership is
 * advisory on the host — an exact-route selection still validates the
 * effort. Subagents reject `session/agent-busy` (RpcError → 502 upstream).
 */
export async function selectModel(conn: DshConnection, sessionId: string, provider: string, model: string, reasoningEffort?: string): Promise<DsiModelSelection | null> {
	const raw = (await conn.rpc(
		DSH_METHODS.selectModel,
		DSH_ARGS.selectModel({
			sessionId,
			provider,
			model,
			...(reasoningEffort !== undefined ? { reasoningEffort } : {})
		})
	)) as { selected?: unknown };
	// Garbage-safe even on the receipt: a malformed selection normalizes
	// to null — the route passes it through honestly, never invents data.
	return normalizeModelSelection(raw?.selected);
}

/**
 * Authenticated GET of one Host path (Edited-Files Card transport,
 * 2026-09-25 — the changes.summary route's arm; Transport Probe note).
 * Same cookie ladder as rpc(): mint-or-reuse, ONE 401 re-mint retry,
 * then the response object as-is — the caller owns status mapping.
 */
export async function fetchHostPath(conn: DshConnection, path: string, signal?: AbortSignal): Promise<Response> {
	const attempt = async (): Promise<Response> => {
		const cookie = await conn.auth.ensureCookie();
		return conn.fetchFn(`${conn.baseUrl}${path}`, {
			method: 'GET',
			headers: cookie === null ? {} : { cookie },
			...(signal !== undefined ? { signal } : {})
		});
	};
	let response = await attempt();
	if (response.status === 401) {
		conn.auth.invalidate();
		response = await attempt();
	}
	return response;
}
