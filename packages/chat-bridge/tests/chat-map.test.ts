import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_CWD, get, loadChatMap, saveChatMap, setCwd, setSession } from '../src/chat-map.ts';

let path: string;

beforeEach(() => {
	path = join(mkdtempSync(join(tmpdir(), 'dsi-chat-map-')), 'chats.json');
});

afterEach(() => {
	vi.restoreAllMocks();
});


describe('chat-map (ADR-0090 D4/D8)', () => {
	it('round-trips chatId → {sessionId, cwd}', () => {
		const map = loadChatMap(path);
		setSession(map, 4242, 's-1');
		setCwd(map, 4242, '/work/app');
		saveChatMap(map, path);
		expect(loadChatMap(path)).toEqual({ '4242': { sessionId: 's-1', cwd: '/work/app' } });
		expect(get(map, 4242)).toEqual({ sessionId: 's-1', cwd: '/work/app' });
	});

	it('default cwd resolves to <homedir>/agentic-ai', () => {
		expect(DEFAULT_CWD).toBe(join(homedir(), 'agentic-ai'));
		const map = loadChatMap(path);
		expect(get(map, 'x')).toEqual({ sessionId: null, cwd: join(homedir(), 'agentic-ai') });
	});

	it('missing file → empty map', () => {
		expect(loadChatMap(path)).toEqual({});
	});

	it('setCwd changes cwd only — never sessionId (D8)', () => {
		const map = {};
		setSession(map, 1, 's-keep');
		const rec = setCwd(map, 1, '/elsewhere');
		expect(rec).toEqual({ sessionId: 's-keep', cwd: '/elsewhere' });
		expect(map).toEqual({ '1': { sessionId: 's-keep', cwd: '/elsewhere' } });
	});

	it('corrupt JSON → empty map + exactly one console line', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		writeFileSync(path, '{not json');
		expect(loadChatMap(path)).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]?.[0])).toMatch(/corrupt/);
	});

	it('the corrupt-file line carries the label (default chat-map; the bot name when given)', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		writeFileSync(path, '{not json');
		loadChatMap(path);
		expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[chat-map\] chat map at .*chats\.json is corrupt /);
		loadChatMap(path, 'whatsapp-bot');
		expect(String(warn.mock.calls[1]?.[0])).toMatch(/^\[whatsapp-bot\] chat map at .*chats\.json is corrupt /);
	});

	it('non-object JSON (array) → empty map', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		writeFileSync(path, '[1,2]');
		expect(loadChatMap(path)).toEqual({});
	});

	it('save is atomic — no tmp siblings left behind, readable content', () => {
		const map = {};
		setSession(map, 7, 's-7');
		saveChatMap(map, path);
		const dir = path.slice(0, path.lastIndexOf('/'));
		expect(readdirSync(dir)).toEqual(['chats.json']);
		expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual({ '7': { sessionId: 's-7', cwd: DEFAULT_CWD } });
	});

	it('tolerates partial records: a non-string sessionId reads as null, blank cwd → default', () => {
		writeFileSync(path, JSON.stringify({ a: { sessionId: 5, cwd: '' } }));
		expect(loadChatMap(path)).toEqual({ a: { sessionId: null, cwd: DEFAULT_CWD } });
	});
});
