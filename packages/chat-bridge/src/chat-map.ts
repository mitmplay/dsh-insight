/**
 * chat-map — the ONLY reader/writer of a bot's chat map (~/.dsi/<bot>-chats.json;
 * ADR-0090 D4, shared by both faces since ADR-0098 D1). The caller names the path
 * and the log label — nothing here knows a face.
 * chatId → {sessionId, cwd, dtime, crid} (ADR-0123 D1). `cwd` is the NEXT /new's
 * argument (D8): /ws updates it and never touches a live session. Atomic write (tmp + rename).
 * A corrupt file starts empty with one console line — never a crash loop.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Operator decision 2026-12-02: default workspace is ~/agentic-ai. */
export const DEFAULT_CWD = join(homedir(), 'agentic-ai');

export interface ChatRecord {
	/** null until the chat's first /new or first prompt. */
	sessionId: string | null;
	/** cwd for the NEXT session create — never retroactive (D8). */
	cwd: string;
	/** ISO-8601 UTC timestamp of the last bind, cwd change, heal, or prompt touch (ADR-0123 D1). */
	dtime?: string | null;
	/** Sanitized alphanumeric correlation id of the inbound message that last touched this record (ADR-0123 D1, ADR-0115). */
	crid?: string | null;
	/** ADR-0133 D5: present (`true`) when the chat ran `/notebook on` — header on every prompt, load measured after every reply. Absent = off. */
	notebook?: true;
	/** ADR-0133 Amendment 1 (D9–D12): the bot-owned beat. Present only on an armed chat; `/notebook off` and `/notebook every off` remove it. */
	cadence?: ChatCadence;
}
/** The bot-owned beat's durable state (ADR-0133 Amendment 1). */
export interface ChatCadence {
	/** The interval in milliseconds (`5m` → 300000). */
	everyMs: number;
	/** The task the beat asks for, verbatim. */
	task: string;
	/** Epoch ms of the next due; ≤ now means due. */
	nextAt: number;
	/** Epoch ms of the last beat or beat-skip handled. */
	lastAt?: number;
	/** Beats sent so far (the `/ctx` suffix and the report read it). */
	beats?: number;
	/** ADR-0133 Amendment 4 (D20): consecutive failed beats; absent = none. Read by `cadenceOf` on load, carried by the settle, reset by the next sent beat. */
	failStreak?: number;
}
export interface ChatTouchMeta {
	dtime?: string;
	crid?: string | null;
	now?: () => Date;
}
export type ChatMap = Record<string, ChatRecord>;
export type ChatId = number | string;

const defaultNow = (): Date => new Date();

/** Pure CRID sanitizer keeping ASCII letters and digits only (parity with ADR-0115 crid.ts); empty/missing → null. */
export function cleanCrid(id: string | null | undefined): string | null {
	if (typeof id !== 'string' || id.length === 0) return null;
	let out = '';
	for (const ch of id) {
		const c = ch.codePointAt(0) ?? 0;
		const kept = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
		if (kept) out += ch;
	}
	return out.length > 0 ? out : null;
}

function applyTouchMeta(rec: ChatRecord, meta?: ChatTouchMeta): void {
	rec.dtime = typeof meta?.dtime === 'string' && meta.dtime.length > 0 ? meta.dtime : (meta?.now ?? defaultNow)().toISOString();
	if (meta?.crid !== undefined) rec.crid = cleanCrid(meta.crid);
	else if (rec.crid === undefined) rec.crid = null;
}

/** `label` prefixes the one corrupt-file console line. */
export function loadChatMap(path: string, label = 'chat-map'): ChatMap {
	let text: string;
	try {
		text = readFileSync(path, 'utf-8');
	} catch {
		return {}; // missing → empty
	}
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error('not an object');
		}
		const out: ChatMap = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			const r = (value ?? {}) as Partial<ChatRecord>;
			const cadence = cadenceOf(r.cadence);
			out[key] = {
				sessionId: typeof r.sessionId === 'string' ? r.sessionId : null,
				cwd: typeof r.cwd === 'string' && r.cwd.length > 0 ? r.cwd : DEFAULT_CWD,
				dtime: typeof r.dtime === 'string' && r.dtime.length > 0 ? r.dtime : null,
				crid: typeof r.crid === 'string' ? cleanCrid(r.crid) : null,
				...(r.notebook === true ? { notebook: true as const } : {}),
				...(cadence === undefined ? {} : { cadence })
			};
		}
		return out;
	} catch (err) {
		console.warn(
			`[${label}] chat map at ${path} is corrupt (${err instanceof Error ? err.message : String(err)}) — starting empty`
		);
		return {};
	}
}

/** Atomic: write a sibling tmp file, then rename over the target. */
export function saveChatMap(map: ChatMap, path: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
	const normalized: ChatMap = {};
	for (const [key, rec] of Object.entries(map)) {
		normalized[key] = {
			sessionId: rec.sessionId,
			cwd: rec.cwd,
			dtime: rec.dtime ?? null,
			crid: rec.crid ?? null,
			...(rec.notebook === true ? { notebook: true } : {}),
			...(rec.cadence === undefined ? {} : { cadence: rec.cadence })
		};
	}
	writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf-8');
	renameSync(tmp, path);
}

export function keyOf(chatId: ChatId): string {
	return String(chatId);
}

/** A cadence read from disk is kept only when well-formed (everyMs > 0, non-empty task, finite nextAt); optional numbers must be finite. */
function cadenceOf(c: unknown): ChatCadence | undefined {
	if (typeof c !== 'object' || c === null || Array.isArray(c)) return undefined;
	const o = c as Record<string, unknown>;
	if (typeof o['everyMs'] !== 'number' || !Number.isFinite(o['everyMs']) || o['everyMs'] <= 0) return undefined;
	if (typeof o['task'] !== 'string' || o['task'].length === 0) return undefined;
	if (typeof o['nextAt'] !== 'number' || !Number.isFinite(o['nextAt'])) return undefined;
	const opt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
	const lastAt = opt(o['lastAt']);
	const beats = opt(o['beats']);
	const failStreak = opt(o['failStreak']);
	return { everyMs: o['everyMs'], task: o['task'], nextAt: o['nextAt'], ...(lastAt === undefined ? {} : { lastAt }), ...(beats === undefined ? {} : { beats }), ...(failStreak === undefined ? {} : { failStreak }) };
}

/** The chat's record, created with defaults ({sessionId:null, cwd:DEFAULT_CWD, dtime:null, crid:null}) on first touch. */
export function get(map: ChatMap, chatId: ChatId): ChatRecord {
	const key = keyOf(chatId);
	const existing = map[key];
	if (existing) {
		if (existing.dtime === undefined) existing.dtime = null;
		if (existing.crid === undefined) existing.crid = null;
		return existing;
	}
	const fresh: ChatRecord = { sessionId: null, cwd: DEFAULT_CWD, dtime: null, crid: null };
	map[key] = fresh;
	return fresh;
}

export function setSession(map: ChatMap, chatId: ChatId, sessionId: string, meta?: ChatTouchMeta): ChatRecord {
	const rec = get(map, chatId);
	rec.sessionId = sessionId;
	applyTouchMeta(rec, meta);
	return rec;
}

/** Clear a dead session pointer while stamping dtime/crid (ADR-0123 D1/D3 — /cancel cleanup). */
export function clearSession(map: ChatMap, chatId: ChatId, meta?: ChatTouchMeta): ChatRecord {
	const rec = get(map, chatId);
	rec.sessionId = null;
	applyTouchMeta(rec, meta);
	return rec;
}

/** D8 — cwd only. The record's sessionId is left exactly as it was; updates dtime/crid when meta is passed. */
export function setCwd(map: ChatMap, chatId: ChatId, cwd: string, meta?: ChatTouchMeta): ChatRecord {
	const rec = get(map, chatId);
	rec.cwd = cwd;
	if (meta) applyTouchMeta(rec, meta);
	return rec;
}

/** ADR-0133 D5 — arm or disarm the notebook for this chat; the session and cwd are untouched. */
export function setNotebook(map: ChatMap, chatId: ChatId, on: boolean, meta?: ChatTouchMeta): ChatRecord {
	const rec = get(map, chatId);
	if (on) rec.notebook = true;
	else delete rec.notebook;
	if (meta) applyTouchMeta(rec, meta);
	return rec;
}

/** ADR-0133 Amendment 1 (D12) — set the beat for this chat and arm the notebook; `nextAt` is the caller's (epoch ms). */
export function setCadence(map: ChatMap, chatId: ChatId, everyMs: number, task: string, nextAt: number): ChatRecord {
	const rec = get(map, chatId);
	rec.notebook = true;
	rec.cadence = { everyMs, task, nextAt };
	return rec;
}

/** ADR-0133 Amendment 1 (D12) — remove the beat; the notebook stays as it was (the door disarms on `/notebook off`). */
export function clearCadence(map: ChatMap, chatId: ChatId): ChatRecord {
	const rec = get(map, chatId);
	delete rec.cadence;
	return rec;
}

/** Stamp dtime and crid on an existing or fresh chat record without altering sessionId or cwd (ADR-0123 D1). */
export function touchChat(map: ChatMap, chatId: ChatId, meta?: ChatTouchMeta): ChatRecord {
	const rec = get(map, chatId);
	applyTouchMeta(rec, meta);
	return rec;
}
