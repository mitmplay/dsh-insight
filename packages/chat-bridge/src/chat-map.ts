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
			out[key] = {
				sessionId: typeof r.sessionId === 'string' ? r.sessionId : null,
				cwd: typeof r.cwd === 'string' && r.cwd.length > 0 ? r.cwd : DEFAULT_CWD,
				dtime: typeof r.dtime === 'string' && r.dtime.length > 0 ? r.dtime : null,
				crid: typeof r.crid === 'string' ? cleanCrid(r.crid) : null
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
			crid: rec.crid ?? null
		};
	}
	writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf-8');
	renameSync(tmp, path);
}

export function keyOf(chatId: ChatId): string {
	return String(chatId);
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

/** Stamp dtime and crid on an existing or fresh chat record without altering sessionId or cwd (ADR-0123 D1). */
export function touchChat(map: ChatMap, chatId: ChatId, meta?: ChatTouchMeta): ChatRecord {
	const rec = get(map, chatId);
	applyTouchMeta(rec, meta);
	return rec;
}
