/**
 * chat-map — the ONLY reader/writer of ~/.dsi/telegram-chats.json (ADR-0090 D4).
 * chatId → {sessionId, cwd}. `cwd` is the NEXT /new's argument (D8): /ws
 * updates it and never touches a live session. Atomic write (tmp + rename).
 * A corrupt file starts empty with one console line — never a crash loop.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Operator decision 2026-12-02: default workspace is ~/agentic-ai. */
export const DEFAULT_CWD = join(homedir(), 'agentic-ai');
export const CHAT_MAP_PATH = join(homedir(), '.dsi', 'telegram-chats.json');

export interface ChatRecord {
	/** null until the chat's first /new or first prompt. */
	sessionId: string | null;
	/** cwd for the NEXT session create — never retroactive (D8). */
	cwd: string;
}
export type ChatMap = Record<string, ChatRecord>;
export type ChatId = number | string;

export function loadChatMap(path = CHAT_MAP_PATH): ChatMap {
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
				cwd: typeof r.cwd === 'string' && r.cwd.length > 0 ? r.cwd : DEFAULT_CWD
			};
		}
		return out;
	} catch (err) {
		console.warn(
			`[telegram-bot] chat map at ${path} is corrupt (${err instanceof Error ? err.message : String(err)}) — starting empty`
		);
		return {};
	}
}

/** Atomic: write a sibling tmp file, then rename over the target. */
export function saveChatMap(map: ChatMap, path = CHAT_MAP_PATH): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
	writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n', 'utf-8');
	renameSync(tmp, path);
}

export function keyOf(chatId: ChatId): string {
	return String(chatId);
}

/** The chat's record, created with defaults ({sessionId:null}, DEFAULT_CWD) on first touch. */
export function get(map: ChatMap, chatId: ChatId): ChatRecord {
	const key = keyOf(chatId);
	const existing = map[key];
	if (existing) return existing;
	const fresh: ChatRecord = { sessionId: null, cwd: DEFAULT_CWD };
	map[key] = fresh;
	return fresh;
}

export function setSession(map: ChatMap, chatId: ChatId, sessionId: string): ChatRecord {
	const rec = get(map, chatId);
	rec.sessionId = sessionId;
	return rec;
}

/** D8 — cwd only. The record's sessionId is left exactly as it was. */
export function setCwd(map: ChatMap, chatId: ChatId, cwd: string): ChatRecord {
	const rec = get(map, chatId);
	rec.cwd = cwd;
	return rec;
}
