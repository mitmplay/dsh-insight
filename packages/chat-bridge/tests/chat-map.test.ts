import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCadence, cleanCrid, clearSession, DEFAULT_CWD, get, loadChatMap, saveChatMap, setCadence, setCwd, setNotebook, setSession, touchChat, type ChatMap } from '../src/chat-map.ts';

let path: string;
const T1 = new Date('2026-12-14T12:00:00.000Z');
const T2 = new Date('2026-12-14T12:05:00.000Z');
const T3 = new Date('2026-12-14T12:10:00.000Z');

beforeEach(() => {
	path = join(mkdtempSync(join(tmpdir(), 'dsi-chat-map-')), 'chats.json');
});

afterEach(() => {
	vi.restoreAllMocks();
});


describe('chat-map (ADR-0090 D4/D8)', () => {
	it('round-trips chatId → {sessionId, cwd, dtime, crid}', () => {
		const map = loadChatMap(path);
		setSession(map, 4242, 's-1', { crid: 'AC86B816', now: () => T1 });
		setCwd(map, 4242, '/work/app', { crid: 'WS99', now: () => T2 });
		saveChatMap(map, path);
		const expected = { sessionId: 's-1', cwd: '/work/app', dtime: T2.toISOString(), crid: 'WS99' };
		expect(loadChatMap(path)).toEqual({ '4242': expected });
		expect(get(map, 4242)).toEqual(expected);
	});

	it('default cwd resolves to <homedir>/agentic-ai', () => {
		expect(DEFAULT_CWD).toBe(join(homedir(), 'agentic-ai'));
		const map = loadChatMap(path);
		expect(get(map, 'x')).toEqual({ sessionId: null, cwd: join(homedir(), 'agentic-ai'), dtime: null, crid: null });
	});

	it('missing file → empty map', () => {
		expect(loadChatMap(path)).toEqual({});
	});

	it('setCwd changes cwd only — never sessionId (D8)', () => {
		const map: ChatMap = {};
		setSession(map, 1, 's-keep', { crid: 'INIT1', now: () => T1 });
		const rec = setCwd(map, 1, '/elsewhere');
		expect(rec).toEqual({ sessionId: 's-keep', cwd: '/elsewhere', dtime: T1.toISOString(), crid: 'INIT1' });
		expect(map).toEqual({ '1': { sessionId: 's-keep', cwd: '/elsewhere', dtime: T1.toISOString(), crid: 'INIT1' } });
		const stamped = setCwd(map, 1, '/second', { crid: 'WS2', now: () => T2 });
		expect(stamped).toEqual({ sessionId: 's-keep', cwd: '/second', dtime: T2.toISOString(), crid: 'WS2' });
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
		const map: ChatMap = {};
		setSession(map, 7, 's-7', { now: () => T1 });
		saveChatMap(map, path);
		const dir = path.slice(0, path.lastIndexOf('/'));
		expect(readdirSync(dir)).toEqual(['chats.json']);
		expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual({
			'7': { sessionId: 's-7', cwd: DEFAULT_CWD, dtime: T1.toISOString(), crid: null }
		});
	});

	it('tolerates partial records: a non-string sessionId reads as null, blank cwd → default', () => {
		writeFileSync(path, JSON.stringify({ a: { sessionId: 5, cwd: '' } }));
		expect(loadChatMap(path)).toEqual({ a: { sessionId: null, cwd: DEFAULT_CWD, dtime: null, crid: null } });
	});
});

describe('chat-map audit keys (ADR-0123 D1)', () => {
	it('loads legacy two-key {sessionId, cwd} JSON cleanly with dtime:null, crid:null and zero warnings', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		writeFileSync(
			path,
			JSON.stringify({
				'51995343855654@lid': {
					sessionId: 'session-1091f20a-7630-4aca-ac79-0210307fa532',
					cwd: '/Users/wharsojo/agentic-ai'
				}
			})
		);
		const loaded = loadChatMap(path, 'whatsapp-bot');
		expect(warn).not.toHaveBeenCalled();
		expect(loaded).toEqual({
			'51995343855654@lid': {
				sessionId: 'session-1091f20a-7630-4aca-ac79-0210307fa532',
				cwd: '/Users/wharsojo/agentic-ai',
				dtime: null,
				crid: null
			}
		});
	});

	it('normalizes non-string or blank dtime/crid on load to null without warning', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		writeFileSync(path, JSON.stringify({ c1: { sessionId: 's-1', cwd: '/w', dtime: 12345, crid: '---' }, c2: { sessionId: 's-2', cwd: '/w', dtime: '', crid: 'AB-12_cd' } }));
		expect(loadChatMap(path)).toEqual({
			c1: { sessionId: 's-1', cwd: '/w', dtime: null, crid: null },
			c2: { sessionId: 's-2', cwd: '/w', dtime: null, crid: 'AB12cd' }
		});
		expect(warn).not.toHaveBeenCalled();
	});

	it('cleanCrid strips punctuation/whitespace/non-ASCII and maps empty/missing to null', () => {
		expect(cleanCrid('AC86B816C1D4')).toBe('AC86B816C1D4');
		expect(cleanCrid(' 3EB0-9a_F! @#\n ')).toBe('3EB09aF');
		expect(cleanCrid('---___')).toBeNull();
		expect(cleanCrid('')).toBeNull();
		expect(cleanCrid(null)).toBeNull();
		expect(cleanCrid(undefined)).toBeNull();
	});

	it('setSession preserves existing crid when meta.crid is omitted and updates it when passed', () => {
		const map: ChatMap = {};
		setSession(map, 'chat-1', 's-1', { crid: 'MSG-1!', now: () => T1 });
		expect(map['chat-1']).toEqual({ sessionId: 's-1', cwd: DEFAULT_CWD, dtime: T1.toISOString(), crid: 'MSG1' });
		setSession(map, 'chat-1', 's-2', { now: () => T2 });
		expect(map['chat-1']).toEqual({ sessionId: 's-2', cwd: DEFAULT_CWD, dtime: T2.toISOString(), crid: 'MSG1' });
		setSession(map, 'chat-1', 's-3', { dtime: '2026-12-14T13:00:00.000Z', crid: null });
		expect(map['chat-1']).toEqual({ sessionId: 's-3', cwd: DEFAULT_CWD, dtime: '2026-12-14T13:00:00.000Z', crid: null });
	});

	it('clearSession resets sessionId to null while keeping cwd and stamping dtime/crid', () => {
		const map: ChatMap = {};
		setSession(map, 99, 's-stale', { crid: 'OLD1', now: () => T1 });
		setCwd(map, 99, '/repo/x');
		const rec = clearSession(map, 99, { crid: 'CANCEL-9', now: () => T2 });
		expect(rec).toEqual({ sessionId: null, cwd: '/repo/x', dtime: T2.toISOString(), crid: 'CANCEL9' });
	});

	it('touchChat stamps dtime and crid without altering sessionId or cwd', () => {
		const map: ChatMap = {};
		setSession(map, 'c', 's-live', { crid: 'A1', now: () => T1 });
		setCwd(map, 'c', '/work');
		const rec = touchChat(map, 'c', { crid: 'B2-msg', now: () => T3 });
		expect(rec).toEqual({ sessionId: 's-live', cwd: '/work', dtime: T3.toISOString(), crid: 'B2msg' });
	});

	it('saveChatMap and get materialize all 4 keys for legacy 2-key in-memory fixtures', () => {
		const map: ChatMap = { legacy: { sessionId: 's-1', cwd: '/w' } };
		saveChatMap(map, path);
		expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual({
			legacy: { sessionId: 's-1', cwd: '/w', dtime: null, crid: null }
		});
		expect(get(map, 'legacy')).toEqual({ sessionId: 's-1', cwd: '/w', dtime: null, crid: null });
	});

	it('notebook flag (ADR-0133 D5): on sets it, off deletes it, the session and cwd stay, and the file round-trips without the key when off', () => {
		const map: ChatMap = {};
		setSession(map, 7, 's-1');
		setCwd(map, 7, '/work');
		expect(get(map, 7).notebook).toBeUndefined();
		setNotebook(map, 7, true, { crid: 'AB1', now: () => T1 });
		expect(get(map, 7)).toMatchObject({ sessionId: 's-1', cwd: '/work', notebook: true, crid: 'AB1', dtime: T1.toISOString() });
		saveChatMap(map, path);
		expect(loadChatMap(path)[7]).toMatchObject({ sessionId: 's-1', notebook: true });
		setNotebook(map, 7, false);
		expect('notebook' in get(map, 7)).toBe(false);
		expect(get(map, 7)).toMatchObject({ sessionId: 's-1', cwd: '/work' });
		saveChatMap(map, path);
		expect(JSON.parse(readFileSync(path, 'utf-8'))[7]).toEqual({ sessionId: 's-1', cwd: '/work', dtime: T1.toISOString(), crid: 'AB1' });
	});

	it('cadence (ADR-0133 Amendment 1): setCadence sets the field and arms the chat; the 2026-12-19 probe — save drops an unlisted key — is now a regression test', () => {
		const map: ChatMap = {};
		setSession(map, 7, 's-1');
		setCadence(map, 7, 3_600_000, 'news watch', T2.getTime());
		expect(get(map, 7)).toMatchObject({ sessionId: 's-1', notebook: true, cadence: { everyMs: 3_600_000, task: 'news watch', nextAt: T2.getTime() } });
		// The probe: saveChatMap used to drop the unlisted key — now both whitelists carry it.
		saveChatMap(map, path);
		const back = loadChatMap(path)[7];
		expect(back?.cadence).toEqual({ everyMs: 3_600_000, task: 'news watch', nextAt: T2.getTime() });
		expect(back?.notebook).toBe(true);
	});

	it('cadence round-trips lastAt and beats; a malformed cadence on disk is dropped without a warning', () => {
		const map: ChatMap = {};
		setCadence(map, 1, 300_000, 't', 5);
		get(map, 1).cadence = { everyMs: 300_000, task: 't', nextAt: 5, lastAt: 1, beats: 4 };
		saveChatMap(map, path);
		expect(loadChatMap(path)[1]?.cadence).toEqual({ everyMs: 300_000, task: 't', nextAt: 5, lastAt: 1, beats: 4 });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		writeFileSync(path, JSON.stringify({ a: { sessionId: 's', cwd: '/w', notebook: true, cadence: { everyMs: 0, task: 'x', nextAt: 1 } }, b: { sessionId: 's', cwd: '/w', cadence: 'nope' } }));
		const loaded = loadChatMap(path);
		expect(loaded.a?.cadence).toBeUndefined();
		expect(loaded.b?.cadence).toBeUndefined();
		expect(warn).not.toHaveBeenCalled();
	});

	it('failStreak (ADR-0133 Amendment 4, D20): round-trips with beats through save + load; a non-finite value is dropped while the cadence is kept; absent stays absent', () => {
		const map: ChatMap = {};
		setCadence(map, 7, 3_600_000, 't', T1.getTime());
		get(map, 7).cadence = { everyMs: 3_600_000, task: 't', nextAt: T1.getTime(), beats: 2, failStreak: 3 };
		saveChatMap(map, path);
		expect(loadChatMap(path)[7]?.cadence).toEqual({ everyMs: 3_600_000, task: 't', nextAt: T1.getTime(), beats: 2, failStreak: 3 });
		// a fresh cadence has no streak key — the shape for a cadence that never failed is unchanged
		expect('failStreak' in setCadence({}, 8, 300_000, 't', 1).cadence!).toBe(false);
		writeFileSync(path, JSON.stringify({
			x: { sessionId: 's', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: 't', nextAt: T1.getTime(), failStreak: 'x' } },
			n: { sessionId: 's', cwd: '/w', notebook: true, cadence: { everyMs: 3_600_000, task: 't', nextAt: T1.getTime(), failStreak: NaN } }
		}));
		const loaded = loadChatMap(path);
		expect(loaded.x?.cadence).toEqual({ everyMs: 3_600_000, task: 't', nextAt: T1.getTime() });
		expect(loaded.n?.cadence).toEqual({ everyMs: 3_600_000, task: 't', nextAt: T1.getTime() });
	});

	it('clearCadence removes the key; setNotebook(off) leaves the cadence untouched (the clear is explicit — D12 in the door)', () => {
		const map: ChatMap = {};
		setCadence(map, 7, 300_000, 't', T1.getTime());
		setNotebook(map, 7, false);
		expect(get(map, 7).cadence).toEqual({ everyMs: 300_000, task: 't', nextAt: T1.getTime() });
		clearCadence(map, 7);
		expect('cadence' in get(map, 7)).toBe(false);
		saveChatMap(map, path);
		expect(JSON.parse(readFileSync(path, 'utf-8'))[7]).toEqual({ sessionId: null, cwd: DEFAULT_CWD, dtime: null, crid: null });
	});
});
