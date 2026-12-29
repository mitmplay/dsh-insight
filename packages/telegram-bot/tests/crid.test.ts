import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { cridTag, cridTagFor, telegramCridId } from '@deepseek-insight/chat-bridge/crid.ts';
import { type ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { DsiClientError, type DsiClient, type DsiEventsResult, type DsiSkillRow } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { NOTEBOOK_HEADER } from '@deepseek-insight/chat-bridge/notebook.ts';
import { routeUpdate, type BotDeps, type BotUpdate } from '../src/index.ts';
import type { streamReply } from '../src/reply-stream.ts';

/** Synthetic ids only (BC-14): from.id 42, chat.id 7 / -100, messageId 4123, botName 'tg-1'. */
function deps(over: Partial<BotDeps> = {}) {
	const client = {
		createSession: vi.fn(async (_cwd: string, _agentPreset?: string, _door?: string) => ({ sessionId: 's-new' })),
		prompt: vi.fn(async (_sid: string, _input?: unknown) => ({ accepted: true })),
		events: vi.fn(async (_sid: string, _since?: number, _opts?: { full?: boolean }): Promise<DsiEventsResult> => ({ ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] })),
		respond: vi.fn(async () => ({ ok: true, accepted: true })),
		cancel: vi.fn(async () => ({ ok: true, accepted: true })),
		file: vi.fn(async (_s: string, _input: { name: string }) => ({ ok: true, path: '/ws/.telegram-inbox/t/a.txt' })),
		turn: vi.fn(async () => ({ ok: true, running: false })),
		catalog: vi.fn(async (_sid: string) => ({ ok: true as const, commands: [], skills: [] as DsiSkillRow[] }))
	};
	const out = { sendMessage: vi.fn(async (_text: string) => ({ messageId: 1 })), editMessage: vi.fn(async () => {}), sendPhoto: vi.fn(async (_png: Uint8Array) => ({ messageId: 2 })) };
	const d: BotDeps = {
		settings: { botToken: 'x', allowUserIds: [42], token: 't' },
		client: client as unknown as DsiClient,
		map: {},
		save: vi.fn(),
		chatId: 7,
		out,
		load: vi.fn(async () => ({ bytes: Buffer.from('jpg'), size: 3 })),
		stream: vi.fn(async (_opts: Parameters<typeof streamReply>[0]) => ({ messageId: 1, chunks: [], diagrams: [] })),
		botName: 'tg-1',
		...over
	};
	return { d, client, out, stream: d.stream };
}

const session = (chatId = 7): ChatMap => ({ [String(chatId)]: { sessionId: 's-old', cwd: '/w' } });
const upd = (o: Partial<BotUpdate> = {}): BotUpdate => ({ from: { id: 42, first_name: 'Wharsojo' }, chat: { id: 7 }, messageId: 4123, ...o });
/** The text of the nth prompt the router sent. */
const promptText = (client: { prompt: { mock: { calls: unknown[][] } } }, n = 0): string => String(client.prompt.mock.calls[n]?.[1] && (client.prompt.mock.calls[n]?.[1] as { text: string }).text);
/** AC24 — the tag occurs exactly once in a prompt text. */
const once = (text: string): string => {
	expect(text.match(/\[crid:/g)).toHaveLength(1);
	return text;
};

const PRIVATE = '[crid:7/4123] via Telegram · tg-1 · private';
const GROUP = '[crid:-100/4123] via Telegram · tg-1 · group';
const NO_IMG = () => new DsiClientError(400, 'session/attachment-invalid', 'no vision', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });

describe('routeUpdate — the crid line on the Telegram door (ADR-0154 D3–D5)', () => {
	it('AC15 — a private text: the prompt begins [crid:7/4123] via Telegram · tg-1 · private, one blank line, then the text', async () => {
		const { d, client } = deps({ map: session() });
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(promptText(client)).toBe(`${PRIVATE}\n\nhello`);
		once(promptText(client));
	});

	it('AC16 — a group @me message: the line, then the From line, then the text', async () => {
		const { d, client } = deps({ chatId: -100, group: { me: 'tg_1', peers: ['tg_2'] }, map: session(-100) });
		await routeUpdate(upd({ chat: { id: -100, title: 'Ops' }, text: '@tg_1 hello' }), d);
		expect(promptText(client)).toBe(`${GROUP}\n\nFrom Wharsojo in the Telegram group "Ops" (sender id 42):\nhello`);
		once(promptText(client));
	});

	it('AC17 — a group plain text (every bot answers): the same shape', async () => {
		const { d, client } = deps({ chatId: -100, group: { me: 'tg_1', peers: ['tg_2'] }, map: session(-100) });
		await routeUpdate(upd({ chat: { id: -100, title: 'Ops' }, text: 'hello' }), d);
		expect(promptText(client)).toBe(`${GROUP}\n\nFrom Wharsojo in the Telegram group "Ops" (sender id 42):\nhello`);
	});

	it('AC18 — a topic message: the topic clause stays INSIDE the From line, under the crid line', async () => {
		const { d, client } = deps({ chatId: -100, group: { me: 'tg_1', peers: [] }, map: session(-100) });
		await routeUpdate(upd({ chat: { id: -100, title: 'Ops' }, text: '@tg_1 hello', topic: { threadId: 77, name: 'Bugs' } }), d);
		expect(promptText(client)).toBe(`${GROUP}\n\nFrom Wharsojo in the Telegram group "Ops", topic "Bugs" (thread 77) (sender id 42):\nhello`);
	});

	it('AC19 — a skill launch: the forwarded /name text is prefixed with the same line', async () => {
		const { d, client, stream } = deps({ map: session() });
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills: [{ name: 'dsi-sync', description: 'x', modelInvocable: true }] });
		await routeUpdate(upd({ text: '/skills dsi-sync push' }), d);
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(promptText(client)).toBe(`${PRIVATE}\n\n/dsi-sync push`);
		expect(stream).toHaveBeenCalledTimes(1);
	});

	it('AC20 — the model-no-images retry carries the same line exactly once; first when no file lands', async () => {
		const { d, client } = deps({ map: session() });
		vi.mocked(client.file).mockRejectedValue(new Error('landing failed'));
		vi.mocked(client.prompt).mockRejectedValueOnce(NO_IMG()).mockResolvedValueOnce({ accepted: true });
		await routeUpdate(upd({ caption: 'describe this', photo: [{ file_id: 'p1' }] }), d);
		expect(client.prompt).toHaveBeenCalledTimes(2);
		expect(promptText(client)).toBe(`${PRIVATE}\n\ndescribe this`);
		const retry = once(promptText(client, 1));
		expect(retry.startsWith(`${PRIVATE}\n\ndescribe this\n\n`)).toBe(true);
		expect(retry).toContain("can't read images");
	});

	it('AC20b — FLIPPED by wave 4 (ruling A): when the photo LANDS as a file, the retry is still crid line → Attached files → text — the line first, exactly once', async () => {
		const { d, client } = deps({ map: session() });
		vi.mocked(client.prompt).mockRejectedValueOnce(NO_IMG()).mockResolvedValueOnce({ accepted: true });
		await routeUpdate(upd({ caption: 'describe this', photo: [{ file_id: 'p1' }] }), d);
		const retry = once(promptText(client, 1));
		expect(retry.startsWith(`${PRIVATE}\n\nAttached files:\n- /ws/.telegram-inbox/t/a.txt\n\ndescribe this\n\n`)).toBe(true);
		expect(retry).toContain("can't read images");
	});

	it('AC31 — the FIRST prompt with a document that lands as a file: Attached files sits UNDER the crid line, the From line under it', async () => {
		const { d, client } = deps({ chatId: -100, group: { me: 'tg_1', peers: [] }, map: session(-100) });
		await routeUpdate(upd({ chat: { id: -100, title: 'Ops' }, text: 'quote this', document: { file_id: 'd1', mime_type: 'text/plain', file_name: 'notes.txt', file_size: 5 } }), d);
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(once(promptText(client))).toBe(`${GROUP}\n\nAttached files:\n- /ws/.telegram-inbox/t/a.txt\n\nFrom Wharsojo in the Telegram group "Ops" (sender id 42):\nquote this`);
	});

	it('AC32 — a notebook-armed chat on the media path (a photo lands on the retry): NOTEBOOK_HEADER is still FIRST, the crid line second, Attached files third', async () => {
		const map: ChatMap = { '7': { sessionId: 's-old', cwd: '/w', notebook: true } };
		const { d, client } = deps({ map });
		vi.mocked(client.prompt).mockRejectedValueOnce(NO_IMG()).mockResolvedValueOnce({ accepted: true });
		await routeUpdate(upd({ caption: 'describe this', photo: [{ file_id: 'p1' }] }), d);
		const header = NOTEBOOK_HEADER(map['7']!.cwd, map['7']!);
		expect(promptText(client)).toBe(`${header}\n\n${PRIVATE}\n\ndescribe this`);
		const retry = once(promptText(client, 1));
		expect(retry.startsWith(`${header}\n\n${PRIVATE}\n\nAttached files:\n- /ws/.telegram-inbox/t/a.txt\n\ndescribe this\n\n`)).toBe(true);
	});

	it('AC33 — the skill launch row (AC19) is unchanged: in a notebook-armed chat the launch carries the crid line and NO header, as before wave 4', async () => {
		const map: ChatMap = { '7': { sessionId: 's-old', cwd: '/w', notebook: true } };
		const { d, client } = deps({ map });
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills: [{ name: 'dsi-sync', description: 'x', modelInvocable: true }] });
		await routeUpdate(upd({ text: '/skills dsi-sync push' }), d);
		expect(promptText(client)).toBe(`${PRIVATE}\n\n/dsi-sync push`);
		expect(promptText(client)).not.toContain(NOTEBOOK_HEADER(map['7']!.cwd, map['7']!).split('\n')[0]!);
	});

	it('AC21 — a router without botName: the text is unchanged, byte for byte', async () => {
		const { d, client } = deps({ map: session() });
		delete d.botName;
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(promptText(client)).toBe('hello');
		const g = deps({ chatId: -100, group: { me: 'tg_1', peers: [] }, map: session(-100) });
		delete g.d.botName;
		await routeUpdate(upd({ chat: { id: -100, title: 'Ops' }, text: '@tg_1 hello' }), g.d);
		expect(promptText(g.client)).toBe('From Wharsojo in the Telegram group "Ops" (sender id 42):\nhello');
	});

	it('AC22 — a named router and an update without a message id: unchanged', async () => {
		const { d, client } = deps({ map: session() });
		const u = upd({ text: 'hello' });
		delete u.messageId;
		await routeUpdate(u, d);
		expect(promptText(client)).toBe('hello');
		expect(telegramCridId(7, undefined)).toBeUndefined();
		expect(cridTag(telegramCridId(7, undefined))).toBe('');
	});

	it('AC23 — a notebook-armed chat: the NOTEBOOK header is FIRST, the crid line second', async () => {
		const map: ChatMap = { '7': { sessionId: 's-old', cwd: '/w', notebook: true } };
		const { d, client } = deps({ map });
		await routeUpdate(upd({ text: 'hello' }), d);
		const header = NOTEBOOK_HEADER(map['7']!.cwd, map['7']!);
		expect(promptText(client)).toBe(`${header}\n\n${PRIVATE}\n\nhello`);
		once(promptText(client));
	});

	it('AC24 — a command (/new) sends no prompt, so no prompt carries a line; a stranger is refused before the line is built', async () => {
		const { d, client } = deps({ map: session() });
		await routeUpdate(upd({ text: '/status' }), d);
		expect(client.prompt).not.toHaveBeenCalled();
		const s = deps({ botName: 'tg-1' });
		await routeUpdate(upd({ from: { id: 999 }, text: '/new' }), s.d);
		expect(s.client.prompt).not.toHaveBeenCalled();
	});
});

describe('src/index.ts — the source pins (BC-6, ADR-0154 D5–D6)', () => {
	const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');

	it('AC25 — cridLine( occurs at exactly ONE place, inside routeUpdate; none inside promptAndStream; main passes botName: ident.name; the beat deps carry no name', () => {
		const hits = [...src.matchAll(/cridLine\(/g)].map((m) => m.index!);
		expect(hits).toHaveLength(1);
		const start = src.indexOf('export async function routeUpdate(');
		const end = src.indexOf('\n}\n', start);
		expect(hits[0]).toBeGreaterThan(start);
		expect(hits[0]).toBeLessThan(end);
		const ps = src.indexOf('async function promptAndStream(');
		const psEnd = src.indexOf('\n}\n', ps);
		expect(src.slice(ps, psEnd)).not.toContain('cridLine(');
		expect(src).toContain('botName: ident.name');
		const beat = src.slice(src.indexOf('const beatDeps'), src.indexOf('const watcher'));
		expect(beat).not.toContain('botName');
		expect(src).toContain("channel: 'Telegram', botName: deps.botName, scope: isGroup ? 'group' : 'private'");
	});

	it('AC36 (replaces AC26, wave 5) — the log line\'s tag IS the prompt\'s tag: a group @me update (tg-1, messageId 4123) → the prompt begins with cridTagFor\'s tag for the same two facts, and the handler builds its suffix with cridTagFor(… channel: Telegram) — never cridTag(', async () => {
		const { d, client } = deps({ chatId: -100, group: { me: 'tg_1', peers: ['tg_2'] }, map: session(-100) });
		const u = upd({ chat: { id: -100, title: 'Ops' }, text: '@tg_1 hello' });
		await routeUpdate(u, d);
		const text = once(promptText(client));
		const promptTag = text.slice(0, text.indexOf(']') + 1);
		expect(promptTag).toBe('[crid:-100/4123]');
		// the suffix the handler stamps: the same two facts the log line reads — update.chat.id and update.messageId
		const logTag = cridTagFor({ id: telegramCridId(u.chat.id, u.messageId), channel: 'Telegram' });
		expect(logTag).toBe(promptTag);
		// what the live gate read on 2026-12-29 — the cleaning tag — is NOT it
		expect(cridTag(telegramCridId(u.chat.id, u.messageId))).not.toBe(promptTag);
		const handler = src.slice(src.indexOf("bot.on('message'"));
		const lines = handler.split('\n');
		const at = lines.findIndex((l) => l.includes('message from'));
		expect(at).toBeGreaterThan(0);
		expect(lines[at - 1]).toContain("cridTagFor({ id: telegramCridId(chatId, update.messageId), channel: 'Telegram' })");
		expect(lines[at]).toContain("'(media)'");
		expect(lines[at]).toContain('${cridSuffix.length > 0 ? \' \' + cridSuffix : \'\'}');
		expect(src).not.toContain('cridTag('); // the cleaning tag never sees a Telegram id in this file
	});

	it('AC25 (wave 4) — promptAndStream takes `lead?:`; withCridLine( occurs inside it only on the stack line; routeUpdate passes the BODY with { header, crid }', () => {
		const ps = src.indexOf('async function promptAndStream(');
		const psEnd = src.indexOf('\n}\n', ps);
		const body = src.slice(ps, psEnd);
		expect(body.slice(0, body.indexOf('): Promise<boolean>'))).toContain('lead?: { header?: string; crid?: string }');
		const stackLines = body.split('\n').filter((l) => l.includes('withCridLine('));
		expect(stackLines).toHaveLength(1);
		expect(stackLines[0]).toContain('const stack = (t: string): string =>');
		expect(body).toContain('await deps.client.prompt(sessionId, { ...input, text: stack(input.text) });');
		expect(body).toContain('const retry = { text: stack(withLandedPaths(input.text, landed) + \'\\n\\n\' + line) };');
		const start = src.indexOf('export async function routeUpdate(');
		const route = src.slice(start, src.indexOf('\n}\n', start));
		expect(route).not.toContain('withCridLine(');
		expect(route).toContain("const notebookLine = rec.notebook === true ? NOTEBOOK_HEADER(rec.cwd, rec) : '';");
		expect(route).toContain('}, { header: notebookLine, crid });');
		expect(src).toContain('}` }, { crid });'); // the skill launch: the line, no header
	});

	it('AC34 — the heartbeat hands promptAndStream NOTHING: the fire call passes no 4th argument and the beat deps carry no name', () => {
		expect(src).toContain('fire: (chatId, sessionId, text) => promptAndStream(beatDeps(chatId), sessionId, { text }),');
		expect(src).not.toMatch(/fire:[^\n]*promptAndStream\([^\n]*\}, \{/); // no lead object on the beat's only path
	});
});
