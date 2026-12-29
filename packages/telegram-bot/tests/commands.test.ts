import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { COMMANDS, menuCommands, START_HEAD, startGreeting, unknownCommandHint } from '../src/commands.ts';
import { CODER_PRESET, createTurnOwnership, NEW_USAGE, foreignTurnStrategy, formatSkillList, groupPromptText, matchSkill, parseNewArg, routeUpdate, senderLabel } from '../src/index.ts';
import { renderTelegramChunks } from '../src/markdown-telegram.ts';
import { MermaidImageError } from '@deepseek-insight/chat-bridge/mermaid-image.ts';
import {
	NOT_AUTHORIZED,
	NOTHING_TO_ANSWER,
	optionAnswerPayload,
	type BotDeps,
	type BotUpdate,
	readTelegramSettings
} from '../src/index.ts';
import { DEFAULT_CWD } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { toBotUpdate } from '../src/index.ts';
import { LEDGER_HEAD } from '@deepseek-insight/chat-bridge/turn-loop.ts';
import type { streamReply } from '../src/reply-stream.ts';
import { DsiClientError, type DsiClient, type DsiEventsResult, type DsiSkillRow } from '@deepseek-insight/chat-bridge/dsi-client.ts';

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
	const save = vi.fn();
	const stream = vi.fn(async (_opts: Parameters<typeof streamReply>[0]) => ({ messageId: 1, chunks: [], diagrams: [] }));
	const load = vi.fn(async () => ({ bytes: Buffer.from('jpg'), size: 3 }));
	const d: BotDeps = {
		settings: { botToken: 'x', allowUserIds: [42], token: 't', agentPreset: 'bot-ops' },
		client: client as unknown as DsiClient,
		map: {},
		save,
		chatId: 7,
		out,
		load,
		stream,
		...over
	};
	return { d, client, out, save, stream, load };
}

/** A router whose settings came from the REAL reader (ADR-0108 D2: the default lives there, so a hand-built fixture cannot show it). */
function readDeps(yaml: string, over: Partial<BotDeps> = {}) {
	const p = join(mkdtempSync(join(tmpdir(), 'tg-cmd-')), 'settings.yaml');
	writeFileSync(p, yaml);
	const s = readTelegramSettings(p);
	const spec = s.bots[0]!;
	return deps({ settings: { botToken: spec.botToken, allowUserIds: spec.allowUserIds, token: s.token, ...(spec.agentPreset === undefined ? {} : { agentPreset: spec.agentPreset }) }, ...over });
}
const BARE_YAML = 'dsitoken: t\ntelegram:\n  bots:\n    - name: main\n      botToken: x\n      allowUserIds: [42]\n'; // NO agentPreset

const upd = (o: Partial<BotUpdate> = {}): BotUpdate => ({ from: { id: 42 }, chat: { id: 7 }, ...o });
const replies = (out: { sendMessage: { mock: { calls: unknown[][] } } }) => out.sendMessage.mock.calls.map((c) => String(c[0]));

const twoPending: Array<{ rpcId: string; sessionId: string; kind: 'approval' | 'question'; receivedAt: number; body: Record<string, unknown> }> = [
	{ rpcId: 'r1', sessionId: 's-old', kind: 'question', receivedAt: 1, body: { questions: [{ id: 'q1', question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }] } },
	{ rpcId: 'r2', sessionId: 's-old', kind: 'question', receivedAt: 2, body: { questions: [{ id: 'q2', question: 'Release?', options: [{ label: 'Today' }, { label: 'Later' }] }] } }
];

describe('routeUpdate — allow-list gate (ADR-0090 D3)', () => {
	it('a stranger gets exactly one fixed reply and zero DSI calls', async () => {
		const { d, client, out, stream } = deps();
		await routeUpdate(upd({ from: { id: 999 }, text: '/new' }), d);
		expect(replies(out)).toEqual([NOT_AUTHORIZED]);
		for (const fn of Object.values(client)) expect(fn).not.toHaveBeenCalled();
		expect(stream).not.toHaveBeenCalled();
	});
});

describe('routeUpdate — commands (ADR-0090 D4/D8)', () => {
	it('/id prints the chat id and the user id', async () => {
		const { d, out } = deps();
		await routeUpdate(upd({ text: '/id' }), d);
		expect(replies(out)).toEqual(['chat id: 7\nuser id: 42']);
	});

	it('/new creates a session in the map cwd, saves it, and tells the chat', async () => {
		const { d, client, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/work/app' } } });
		await routeUpdate(upd({ text: '/new' }), d);
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.createSession).toHaveBeenCalledWith('/work/app', 'bot-ops', 'telegram');
		expect(d.map['7']).toEqual({ sessionId: 's-new', cwd: '/work/app', dtime: expect.any(String), crid: null });
		expect(save).toHaveBeenCalled();
		expect(replies(out)).toEqual(['new session in /work/app']);
	});

	it('/ws sets the cwd for the NEXT /new and never creates or forks a session (D8)', async () => {
		const { d, client, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/work/app' } } });
		await routeUpdate(upd({ text: '/ws /other/project' }), d);
		expect(client.createSession).not.toHaveBeenCalled();
		expect(d.map['7']).toEqual({ sessionId: 's-old', cwd: '/other/project', dtime: expect.any(String), crid: null });
		expect(save).toHaveBeenCalled();
		expect(replies(out)).toEqual(['workspace set to /other/project — applies to /new']);
	});

	it('/ws with no path → usage line, nothing changed', async () => {
		const { d, out, save } = deps();
		await routeUpdate(upd({ text: '/ws' }), d);
		expect(replies(out)[0]).toMatch(/^usage: \/ws <path>/);
		expect(save).not.toHaveBeenCalled();
	});

	it('/3 with two pending questions → nothing to answer', async () => {
		const { d, client, out } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		client.events.mockResolvedValue({ ok: true, entries: [], lastSeq: 1, running: false, pendingAnswers: twoPending });
		await routeUpdate(upd({ text: '/3' }), d);
		expect(replies(out)).toEqual([NOTHING_TO_ANSWER]);
		expect(client.respond).not.toHaveBeenCalled();
	});

	it('/1 with two pending → answers the FIRST question with its option 1 label', async () => {
		const { d, client, out } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		client.events.mockResolvedValue({ ok: true, entries: [], lastSeq: 1, running: false, pendingAnswers: twoPending });
		await routeUpdate(upd({ text: '/1' }), d);
		expect(client.respond).toHaveBeenCalledTimes(1);
		expect(client.respond).toHaveBeenCalledWith('s-old', 'r1', { answers: [{ id: 'q1', selected: ['Yes'] }] });
		expect(replies(out)).toEqual(['answered: Yes']);
		expect(optionAnswerPayload(twoPending, 2)?.payload).toEqual({ answers: [{ id: 'q1', selected: ['No'] }] });
	});

	it('/status and /cancel read and act on the current session', async () => {
		const { d, client, out } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		client.events.mockResolvedValue({ ok: true, entries: [], lastSeq: 1, running: true, pendingAnswers: [] });
		await routeUpdate(upd({ text: '/status' }), d);
		await routeUpdate(upd({ text: '/cancel' }), d);
		expect(replies(out)).toEqual(['running: true', 'cancel sent']);
		expect(client.cancel).toHaveBeenCalledWith('s-old');
	});

	it('an unknown slash command lists the commands', async () => {
		const { d, out } = deps();
		await routeUpdate(upd({ text: '/frobnicate' }), d);
		expect(replies(out)[0]).toMatch(/^unknown command/);
	});
});

describe('routeUpdate — prompts', () => {
	it('plain text → prompt called exactly once, then the reply stream', async () => {
		const { d, client, stream } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ text: '  hello agent  ' }), d);
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(client.prompt).toHaveBeenCalledWith('s-old', { text: 'hello agent' });
		expect(stream).toHaveBeenCalledTimes(1);
		expect(stream.mock.calls[0]?.[0]).toMatchObject({ sessionId: 's-old' });
	});

	it('first message in a chat creates the session in the default cwd first', async () => {
		const { d, client, save } = deps();
		await routeUpdate(upd({ text: 'hi' }), d);
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.createSession.mock.calls[0]?.[0]).toMatch(/agentic-ai$/);
		expect(d.map['7']?.sessionId).toBe('s-new');
		expect(save).toHaveBeenCalled();
		expect(client.prompt).toHaveBeenCalledWith('s-new', { text: 'hi' });
	});

	it('an empty message is refused without touching DSI', async () => {
		const { d, client, out } = deps();
		await routeUpdate(upd({ text: '   ' }), d);
		expect(replies(out)).toEqual(['empty message']);
		expect(client.prompt).not.toHaveBeenCalled();
	});

	it('a busy host (502 session/agent-busy) → one busy line, no stream, no retry', async () => {
		const { d, client, out, stream } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		client.prompt.mockRejectedValue(new DsiClientError(502, 'session/agent-busy', 'busy'));
		await routeUpdate(upd({ text: 'again' }), d);
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(replies(out)[0]).toMatch(/busy/);
		expect(stream).not.toHaveBeenCalled();
	});

	it('a TEXT update refused with session/attachment-invalid (MODEL_DOES_NOT_SUPPORT_IMAGES) → rejects; nothing says busy; no stream; ownership released (ADR-0110 D4)', async () => {
		const { d, client, out, stream } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		const ownership = { claim: vi.fn(), release: vi.fn(), isOwned: () => false };
		d.ownership = ownership;
		const err = new DsiClientError(502, 'session/attachment-invalid', 'Model "m" does not support image input.', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });
		client.prompt.mockRejectedValue(err);
		await expect(routeUpdate(upd({ text: 'again' }), d)).rejects.toBe(err);
		expect(replies(out).some((r) => /busy/i.test(r))).toBe(false);
		expect(stream).not.toHaveBeenCalled();
		expect(ownership.claim).toHaveBeenCalledTimes(1);
		expect(ownership.release).toHaveBeenCalledTimes(1);
	});

	it('session/not-found on prompt → rejects, nothing said', async () => {
		const { d, client, out, stream } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		const err = new DsiClientError(502, 'session/not-found', 'gone');
		client.prompt.mockRejectedValue(err);
		await expect(routeUpdate(upd({ text: 'again' }), d)).rejects.toBe(err);
		expect(replies(out)).toEqual([]);
		expect(stream).not.toHaveBeenCalled();
	});

	it('a photo with a caption → the largest size is loaded and rides in images[]', async () => {
		const { d, client, load } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ caption: 'why?', photo: [{ file_id: 'small' }, { file_id: 'large' }] }), d);
		expect(load).toHaveBeenCalledWith('large');
		expect(client.prompt).toHaveBeenCalledWith('s-old', {
			text: 'why?',
			images: [{ mediaType: 'image/jpeg', data: Buffer.from('jpg').toString('base64'), name: 'photo.jpg' }]
		});
	});

	it('a document → landed through the file route and named in the prompt', async () => {
		const { d, client } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ caption: 'quote this', document: { file_id: 'd1', mime_type: 'text/plain', file_name: 'notes.txt' } }), d);
		expect(client.file).toHaveBeenCalledWith('s-old', { name: 'notes.txt', mediaType: 'text/plain', data: Buffer.from('jpg').toString('base64') });
		expect(client.prompt).toHaveBeenCalledWith('s-old', { text: 'Attached files:\n- /ws/.telegram-inbox/t/a.txt\n\nquote this' });
	});
});

describe('the model cannot read images on Telegram: keep the photo, ask once more (ADR-0110 D5–D7)', () => {
		const LINE1 = "The model can't read images, so I've attached the photo as a file for the agent instead.";
		const LINE_FAIL = "The model can't read images, and saving the photo as a file failed — it could not be passed on.";
		const BUSY = 'The agent is busy — try again shortly, or /cancel.';
		const PATH = '/ws/.telegram-inbox/t/';
		const SESSION = { '7': { sessionId: 's-old', cwd: '/w' } };
		const JPG = Buffer.from('jpg').toString('base64');

		/** A router with a live session whose first prompt is refused with the model refusal; the retry is accepted, or refused with `retryErr`. */
		function fallback(retryErr?: DsiClientError) {
			const h = deps({ map: SESSION });
		const { client } = h;
			const refusal = new DsiClientError(502, 'session/attachment-invalid', 'Model "m" does not support image input.', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });
			const prompt = vi.fn(async () => {
				if (prompt.mock.calls.length === 1) throw refusal;
				if (prompt.mock.calls.length === 2 && retryErr) throw retryErr;
				return { accepted: true };
			});
			h.client.prompt.mockResolvedValue({ accepted: true });
			// the landing route answers with the name it was given (the harness default is a fixed a.txt)
			vi.mocked(client.file).mockImplementation(async (_s: string, input: { name: string }) => ({ ok: true, path: PATH + input.name }));
			Object.assign(h.client, { prompt });
			const ownership = { claim: vi.fn(), release: vi.fn(), isOwned: () => false };
			h.d.ownership = ownership;
			return { ...h, ownership, prompt };
		}
		const promptCalls = (prompt: unknown) => (prompt as { mock: { calls: unknown[][] } }).mock.calls.map((c) => c[1]);

		it('(a) a photo, no caption → load once, file once (photo.jpg), the line, then a text-only retry; stream once; ownership released', async () => {
			const { d, client, out, stream, load, ownership, prompt } = fallback();
			await routeUpdate(upd({ photo: [{ file_id: 'f1' }] }), d);
			expect(load).toHaveBeenCalledTimes(1);
			expect(client.file).toHaveBeenCalledTimes(1);
			expect(client.file).toHaveBeenCalledWith('s-old', { name: 'photo.jpg', mediaType: 'image/jpeg', data: JPG });
			expect(replies(out)[0]).toMatch(/model can't read images/i);
			expect(promptCalls(prompt)[1]).toEqual({ text: 'Attached files:\n- ' + PATH + 'photo.jpg\n\n' + LINE1 });
			expect(promptCalls(prompt)[1]).not.toHaveProperty('images');
			expect(stream).toHaveBeenCalledTimes(1);
			expect(ownership.release).toHaveBeenCalledTimes(1);
		});

		it('(b) a photo AND an image document pic.png → file twice, both paths in the retry, the line says `them`', async () => {
			const { d, client, out, prompt } = fallback();
			await routeUpdate(upd({ photo: [{ file_id: 'f1' }], document: { file_id: 'd1', mime_type: 'image/png', file_name: 'pic.png' } }), d);
			expect(client.file).toHaveBeenCalledTimes(2);
			expect(vi.mocked(client.file).mock.calls.map((c) => c[1]?.name)).toEqual(['photo.jpg', 'pic.png']);
			expect(promptCalls(prompt)[1]).toEqual({ text: 'Attached files:\n- ' + PATH + 'photo.jpg\n- ' + PATH + 'pic.png\n\n' + "The model can't read images, so I've attached them as files for the agent instead." });
			expect(replies(out)[0]).toMatch(/model can't read images/i);
		});

		it('(c) one of two landings fails → `1 of 2`', async () => {
			const { d, client, out, prompt } = fallback();
			vi.mocked(client.file).mockImplementation(async (_s: string, input: { name: string }) => {
				if (input.name === 'pic.png') throw new Error('route down');
				return { ok: true, path: PATH + input.name };
			});
			await routeUpdate(upd({ photo: [{ file_id: 'f1' }], document: { file_id: 'd1', mime_type: 'image/png', file_name: 'pic.png' } }), d);
			expect(replies(out)).toEqual(["The model can't read images, so I've attached 1 of 2 as files for the agent instead."]);
			expect(promptCalls(prompt)[1]).toEqual({ text: 'Attached files:\n- ' + PATH + 'photo.jpg\n\n' + "The model can't read images, so I've attached 1 of 2 as files for the agent instead." });
		});

		it('(d) nothing lands, no caption → prompt once, ONE reply, stream not called', async () => {
			const { d, client, out, stream, prompt } = fallback();
			vi.mocked(client.file).mockRejectedValue(new Error('route down'));
			await routeUpdate(upd({ photo: [{ file_id: 'f1' }] }), d);
			expect(prompt).toHaveBeenCalledTimes(1);
			expect(replies(out)).toEqual([LINE_FAIL]);
			expect(stream).not.toHaveBeenCalled();
		});

		it('(e) caption only + a failed landing → the retry is the caption + the failed-save line', async () => {
			const { d, client, prompt } = fallback();
			vi.mocked(client.file).mockRejectedValue(new Error('route down'));
			await routeUpdate(upd({ caption: 'what is this?', photo: [{ file_id: 'f1' }] }), d);
			expect(prompt).toHaveBeenCalledTimes(2);
			expect(promptCalls(prompt)[1]).toEqual({ text: 'what is this?\n\n' + LINE_FAIL });
		});

		it('(f) the retry is refused busy → two replies (the line, then the busy line), stream not called, ownership released', async () => {
			const { d, client, out, stream, prompt, ownership } = fallback(new DsiClientError(502, 'session/agent-busy', 'busy'));
			await routeUpdate(upd({ photo: [{ file_id: 'f1' }] }), d);
			expect(replies(out)).toEqual([LINE1, BUSY]);
			expect(prompt).toHaveBeenCalledTimes(2);
			expect(stream).not.toHaveBeenCalled();
			expect(ownership.release).toHaveBeenCalledTimes(1);
		});

		it('(g) a text-only prompt refused with the model reason still rejects — file never called', async () => {
			const { d, client, prompt } = fallback();
			const err = new DsiClientError(502, 'session/attachment-invalid', 'Model "m" does not support image input.', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });
			vi.mocked(prompt).mockRejectedValueOnce(err);
			await expect(routeUpdate(upd({ text: 'plain' }), d)).rejects.toBe(err);
			expect(client.file).not.toHaveBeenCalled();
		});

		it('(h) events is asked for LEDGER_HEAD twice — the baseline is re-read after the first prompt, before the stream', async () => {
			const { d, client, stream, prompt } = fallback();
			await routeUpdate(upd({ photo: [{ file_id: 'f1' }] }), d);
			const events = vi.mocked(client.events);
			expect((events.mock.calls as unknown as [string, number][]).filter((c) => c[1] === LEDGER_HEAD)).toHaveLength(2);
			expect(events.mock.invocationCallOrder[0] ?? 0).toBeLessThan((prompt as unknown as { mock: { invocationCallOrder: number[] } }).mock.invocationCallOrder[0] ?? 0);
			expect(events.mock.invocationCallOrder[1] ?? 0).toBeGreaterThan((prompt as unknown as { mock: { invocationCallOrder: number[] } }).mock.invocationCallOrder[0] ?? 0);
			expect(events.mock.invocationCallOrder[1] ?? 0).toBeLessThan(vi.mocked(stream).mock.invocationCallOrder[0] ?? 0);
		});
});

describe('COMMANDS — the one list (ADR-0092 D2/D3)', () => {
	it('/notebook row (ADR-0133 Amendment 1): the every form is in the description, verbatim; the list count and order are unchanged', () => {
		const row = COMMANDS.find((c) => c.command === '/notebook')!;
		expect(row.description).toBe('on/off/every <Nm|Nh> <task>: GOAL.md + STATE.md, rotate at threshold, bot-owned beat');
		expect(COMMANDS.length).toBe(9);
		expect(COMMANDS.map((c) => c.command)).toEqual(['/id', '/new', '/ws', '/status', '/cancel', '/skills', '/ctx', '/notebook', '/1']);
	});

	const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8');

	/** Rows of the README Commands table (| Command | What it does |) up to the next blank line. */
	function readmeTable(): Array<{ name: string; what: string }> {
		const lines = readme.split('\n');
		const header = lines.findIndex((l) => /^\|\s*Command\s*\|\s*What it does\s*\|$/.test(l));
		expect(header, 'README Commands table header').toBeGreaterThan(-1);
		const rows: Array<{ name: string; what: string }> = [];
		for (const line of lines.slice(header + 2)) {
			if (line.trim() === '') break;
			// GFM: `\|` inside a cell is a literal pipe (the /notebook row's <Nm|Nh>), not a cell boundary (ADR-0133 Amendment 1).
			const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim().replace(/\\\|/g, '|'));
			if (cells[0] === 'anything else') continue; // the prose row, not a command
			rows.push({ name: cells[0]!.replace(/`/g, '').split(/\s+/)[0]!, what: cells[1]! });
		}
		return rows;
	}

	it('(a) README pin — the Commands table equals COMMANDS, in order, names and descriptions (/N ↔ /1)', () => {
		const rows = readmeTable();
		expect(rows.map((r) => (r.name === '/N' ? '/1' : r.name))).toEqual(COMMANDS.map((c) => c.command));
		expect(rows.map((r) => r.what)).toEqual(COMMANDS.map((c) => c.description));
	});

	it('(b) Telegram limits — every menu row is a legal BotCommand, ≤100 rows, no slash', () => {
		const menu = menuCommands();
		expect(menu.length).toBe(COMMANDS.length);
		expect(menu.length).toBeLessThanOrEqual(100);
		for (const row of menu) {
			expect(row.command).toMatch(/^[a-z0-9_]{1,32}$/);
			expect(row.description.length).toBeGreaterThanOrEqual(1);
			expect(row.description.length).toBeLessThanOrEqual(256);
		}
		// D3: /N is one menu row, /1; no skill is ever a menu row (D8)
		expect(menu.map((r) => r.command)).toEqual(['id', 'new', 'ws', 'status', 'cancel', 'skills', 'ctx', 'notebook', '1']);
	});

	it('(c) unknownCommandHint() is derived: every COMMANDS name, the literal /N, and /skills', () => {
		const hint = unknownCommandHint();
		for (const c of COMMANDS) if (c.command !== '/1') expect(hint).toContain(c.command);
		expect(hint).toContain('/N');
		expect(hint).toContain('/skills');
		expect(hint).toBe('unknown command — /id /new /ws /status /cancel /skills /ctx /notebook /N');
	});

	it('every COMMANDS row is routed — its name never yields the hint (W2: /skills now has its case)', async () => {
		for (const c of COMMANDS) {
			const { d, out } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
			await routeUpdate(upd({ text: c.command }), d);
			expect(replies(out)[0], c.command).not.toMatch(/^unknown command/);
		}
	});
});
describe('startGreeting() — ADR-0130 D2', () => {
	it('AC-1 — the first line is START_HEAD, exactly', () => {
		expect(startGreeting().split('\n')[0]).toBe(START_HEAD);
	});

	it('AC-2 — every COMMANDS row is present as `/<name> — <description>`, /1 spelled /N', () => {
		const g = startGreeting();
		for (const c of COMMANDS) {
			const name = c.command === '/1' ? '/N' : c.command;
			expect(g, c.command).toContain(`${name} — ${c.description}`);
		}
	});

	it('AC-3 — /start, /help and `unknown` never appear (the greeting does not list itself or the hint)', () => {
		const g = startGreeting();
		expect(g).not.toContain('/start');
		expect(g).not.toContain('/help');
		expect(g).not.toContain('unknown');
		expect(g).not.toContain('/1');
	});

	it('AC-4 — exactly COMMANDS.length + 1 lines: the head, then one row per command, in order', () => {
		const lines = startGreeting().split('\n');
		expect(lines).toHaveLength(COMMANDS.length + 1);
		expect(lines.slice(1).map((l) => l.split(' — ')[0])).toEqual(COMMANDS.map((c) => (c.command === '/1' ? '/N' : c.command)));
	});

	it('AC-5 — the hint string is untouched', () => {
		expect(unknownCommandHint()).toBe('unknown command — /id /new /ws /status /cancel /skills /ctx /notebook /N');
	});
});


describe('routeUpdate — the hint is the list (ADR-0092 D2)', () => {
	it('an unknown slash replies EXACTLY unknownCommandHint()', async () => {
		const { d, out, client } = deps();
		await routeUpdate(upd({ text: '/zzz' }), d);
		expect(replies(out)).toEqual([unknownCommandHint()]);
		for (const fn of Object.values(client)) expect(fn).not.toHaveBeenCalled();
	});

	it("W2 — '/skills' is no longer an unknown command: the hint is NOT the answer (1.2-T pin flipped)", async () => {
		const { d, out, client } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ text: '/skills' }), d);
		expect(replies(out)).not.toContain(unknownCommandHint());
		expect(client.catalog).toHaveBeenCalledTimes(1);
	});
});

/** ADR-0130 D1/D3/D4 — the Start handshake: /start and /help answer startGreeting() locally. */
describe('routeUpdate — the Start handshake (ADR-0130 D1/D3/D4)', () => {
	/** The local-only contract: one plain reply equal to the greeting, zero DSI calls, no map write, the map object untouched. */
	function expectGreetingOnly(r: ReturnType<typeof deps>): void {
		expect(replies(r.out)).toEqual([startGreeting()]);
		expect(r.out.sendMessage.mock.calls[0]).toHaveLength(1); // plain one-argument text (ADR-0097 D5)
		for (const fn of Object.values(r.client)) expect(fn).not.toHaveBeenCalled();
		expect(r.save).not.toHaveBeenCalled();
	}

	it('AC-6 — /start replies exactly startGreeting() with zero client calls and no map write', async () => {
		// The record in its normalized shape (get() at routeUpdate stamps dtime/crid for EVERY update, before the switch — ADR-0123).
		const map = { '7': { sessionId: 's-old', cwd: '/w', dtime: null, crid: null } };
		const before = structuredClone(map);
		const r = deps({ map });
		await routeUpdate(upd({ text: '/start' }), r.d);
		expectGreetingOnly(r);
		expect(r.d.map).toBe(map); // reference-equal: no new map was swapped in
		expect(r.d.map).toEqual(before); // and deep-equal: nothing was written
	});

	it('AC-7 — /help is the same answer', async () => {
		const r = deps();
		await routeUpdate(upd({ text: '/help' }), r.d);
		expectGreetingOnly(r);
	});

	it('AC-8 — a deep-link payload is dropped and @botname is stripped: /start payload123, /start@whezagl-bot, /START', async () => {
		for (const text of ['/start payload123', '/start@whezagl-bot', '/START', '/help@whezagl-bot']) {
			const r = deps();
			await routeUpdate(upd({ text }), r.d);
			expectGreetingOnly(r);
		}
	});

	it('AC-9 — the chat map on disk is never saved for the greeting (save not called even with a live session)', async () => {
		const r = deps({ map: { '7': { sessionId: 's-old', cwd: '/w', dtime: null, crid: null } } });
		await routeUpdate(upd({ text: '/help' }), r.d);
		expect(r.save).not.toHaveBeenCalled();
	});

	it('AC-10 — in a group chat /start still answers the greeting (commands bypass the group rules)', async () => {
		const r = deps({ chatId: -7, group: { me: 'whezagl_bot', peers: ['relaywizard_bot'] } });
		await routeUpdate(upd({ text: '/start' }), r.d);
		expectGreetingOnly(r);
	});

	it('AC-11 — /zzz still replies exactly the hint, and never the greeting', async () => {
		const r = deps();
		await routeUpdate(upd({ text: '/zzz' }), r.d);
		expect(replies(r.out)).toEqual([unknownCommandHint()]);
		expect(replies(r.out)[0]).not.toContain(START_HEAD);
	});
});

describe('routeUpdate — /skills (ADR-0092 D4-D8)', () => {
	const skills: DsiSkillRow[] = [
		{ name: 'dsi-sync', description: 'mirror DSI to GitHub\nsecond line ignored', modelInvocable: true },
		{ name: 'dsi-telegram', description: 'the floor Telegram bot status table', modelInvocable: false },
		{ name: 'long', description: 'x'.repeat(200), whenToUse: 'a paragraph', modelInvocable: true }
	];
	const withSession = (over: Partial<BotDeps> = {}) => deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } }, ...over });

	it('bare /skills with a session → the list in host order, one line per skill, 120-char first-line cut; catalog called once; prompt NOT called', async () => {
		const { d, client, out, stream } = withSession();
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills });
		await routeUpdate(upd({ text: '/skills' }), d);
		expect(replies(out)).toEqual([
			[
				'/dsi-sync — mirror DSI to GitHub',
				'/dsi-telegram — the floor Telegram bot status table',
				`/long — ${'x'.repeat(120)}` // the DESCRIPTION is cut at 120 (D8), not the whole line
			].join('\n')
		]);
		expect(client.catalog).toHaveBeenCalledTimes(1);
		expect(client.catalog).toHaveBeenCalledWith('s-old');
		expect(client.prompt).not.toHaveBeenCalled();
		expect(stream).not.toHaveBeenCalled();
		expect(client.createSession).not.toHaveBeenCalled();
	});

	it('empty catalog → no skills available', async () => {
		const { d, out } = withSession();
		await routeUpdate(upd({ text: '/skills' }), d);
		expect(replies(out)).toEqual(['no skills available']);
	});

	it('catalog rejects DsiClientError(503 host-down) → skills unavailable (DSI 503 host-down), nothing else', async () => {
		const { d, client, out, stream } = withSession();
		client.catalog.mockRejectedValue(new DsiClientError(503, 'host-down', 'down'));
		await routeUpdate(upd({ text: '/skills' }), d);
		expect(replies(out)).toEqual(['skills unavailable (DSI 503 host-down)']);
		expect(client.catalog).toHaveBeenCalledTimes(1); // no retry
		expect(client.prompt).not.toHaveBeenCalled();
		expect(stream).not.toHaveBeenCalled();
	});

	it('no session in the map → createSession(rec.cwd), setSession + save, then catalog with the NEW id', async () => {
		const { d, client, save } = deps({ map: { '7': { sessionId: null, cwd: '/work/app' } } });
		await routeUpdate(upd({ text: '/skills' }), d);
		expect(client.createSession).toHaveBeenCalledWith('/work/app', 'bot-ops', 'telegram');
		expect(d.map['7']?.sessionId).toBe('s-new');
		expect(save).toHaveBeenCalled();
		expect(client.catalog).toHaveBeenCalledWith('s-new');
	});

	it('/skills DSI-SYNC push (case-insensitive) → prompt {text:/dsi-sync push} in the catalog spelling + stream once', async () => {
		const { d, client, stream } = withSession();
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills: [{ name: 'dsi-sync', description: 'x', modelInvocable: true }] });
		await routeUpdate(upd({ text: '/skills DSI-SYNC push' }), d);
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(client.prompt).toHaveBeenCalledWith('s-old', { text: '/dsi-sync push' });
		expect(stream).toHaveBeenCalledTimes(1);
		expect(stream.mock.calls[0]?.[0]).toMatchObject({ sessionId: 's-old' });
	});

	it('/skills dsi-sync without args → text /dsi-sync exactly', async () => {
		const { d, client } = withSession();
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills: [{ name: 'dsi-sync', description: 'x', modelInvocable: true }] });
		await routeUpdate(upd({ text: '/skills dsi-sync' }), d);
		expect(client.prompt).toHaveBeenCalledWith('s-old', { text: '/dsi-sync' });
	});

	it('/skills nope → unknown skill — /skills to list; prompt/stream not called; the catalog was the only host call', async () => {
		const { d, client, out, stream } = withSession();
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills });
		await routeUpdate(upd({ text: '/skills nope' }), d);
		expect(replies(out)).toEqual(['unknown skill — /skills to list']);
		expect(client.prompt).not.toHaveBeenCalled();
		expect(stream).not.toHaveBeenCalled();
		expect(client.catalog).toHaveBeenCalledTimes(1);
	});

	it("a bare '/dsi-sync push' (no /skills) → STILL unknownCommandHint() with ZERO client calls (D4)", async () => {
		const { d, client, out, stream } = withSession();
		await routeUpdate(upd({ text: '/dsi-sync push' }), d);
		expect(replies(out)).toEqual([unknownCommandHint()]);
		for (const fn of Object.values(client)) expect(fn).not.toHaveBeenCalled();
		expect(stream).not.toHaveBeenCalled();
	});

	it('a modelInvocable:false row is listed and runnable', async () => {
		const { d, client, out } = withSession();
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills });
		await routeUpdate(upd({ text: '/skills' }), d);
		expect(replies(out)[0]).toContain('/dsi-telegram — the floor Telegram bot status table');
		await routeUpdate(upd({ text: '/skills dsi-telegram' }), d);
		expect(client.prompt).toHaveBeenCalledWith('s-old', { text: '/dsi-telegram' });
	});

	it('a list longer than 4096 chars → sendMessage once per splitMessage part, in order', async () => {
		const { d, client, out } = withSession();
		const many = Array.from({ length: 80 }, (_, i) => ({ name: `skill-${i}`, description: 'd'.repeat(100), modelInvocable: true }));
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills: many });
		await routeUpdate(upd({ text: '/skills' }), d);
		const sent = replies(out);
		const whole = formatSkillList(many);
		expect(whole.length).toBeGreaterThan(4096);
		expect(sent.length).toBeGreaterThan(1);
		expect(sent.join('')).toBe(whole);
		for (const part of sent) expect(part.length).toBeLessThanOrEqual(4096);
	});

	it('a 502 from prompt → the busy line, stream not called', async () => {
		const { d, client, out, stream } = withSession();
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills });
		client.prompt.mockRejectedValue(new DsiClientError(502, 'session/agent-busy', 'busy'));
		await routeUpdate(upd({ text: '/skills dsi-sync' }), d);
		expect(replies(out)).toEqual(['The agent is busy — try again shortly, or /cancel.']);
		expect(stream).not.toHaveBeenCalled();
	});

	it('formatSkillList / matchSkill — first-line cut, whenToUse ignored, exact case-insensitive only', () => {
		expect(formatSkillList([{ name: 'a', description: 'one\ntwo', modelInvocable: true }])).toBe('/a — one');
		expect(formatSkillList([{ name: 'a', description: 'y'.repeat(130), modelInvocable: true }])).toBe(`/a — ${'y'.repeat(120)}`);
		expect(formatSkillList([{ name: 'a', description: 'z', whenToUse: 'hidden', modelInvocable: true }])).not.toContain('hidden');
		expect(matchSkill(skills, 'DSI-Sync')?.name).toBe('dsi-sync');
		expect(matchSkill(skills, 'dsi')).toBeUndefined(); // 'dsi' does not match 'dsi-sync'
		expect(matchSkill(skills, 'sync')).toBeUndefined();
	});
});

describe('command replies stay plain (ADR-0097 D5)', () => {
	/** Every sendMessage of a command reply carries ONE argument: the text, no formatted payload. */
	const plainOnly = (out: { sendMessage: { mock: { calls: unknown[][] } } }, label: string): void => {
		const calls = out.sendMessage.mock.calls;
		expect(calls.length, label).toBeGreaterThan(0);
		for (const c of calls) expect(c, label).toHaveLength(1);
	};
	const withSession = (over: Partial<BotDeps> = {}) => deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } }, ...over });

	it('/id', async () => {
		const { d, out } = deps();
		await routeUpdate(upd({ text: '/id' }), d);
		expect(replies(out)).toEqual(['chat id: 7\nuser id: 42']);
		plainOnly(out, '/id');
	});

	it('/new', async () => {
		const { d, out } = withSession();
		await routeUpdate(upd({ text: '/new' }), d);
		expect(replies(out)).toEqual(['new session in /w']);
		plainOnly(out, '/new');
	});

	it('/status', async () => {
		const { d, client, out } = withSession();
		await routeUpdate(upd({ text: '/status' }), d);
		expect(replies(out)).toEqual(['running: false']);
		plainOnly(out, '/status');
	});

	it('/skills (the list)', async () => {
		const { d, client, out } = withSession();
		client.catalog.mockResolvedValue({ ok: true, commands: [], skills: [{ name: 'dsi-sync', description: 'mirror', modelInvocable: true }] });
		await routeUpdate(upd({ text: '/skills' }), d);
		expect(replies(out)).toEqual(['/dsi-sync — mirror']);
		plainOnly(out, '/skills');
	});

	it('an unknown slash command (the hint)', async () => {
		const { d, out } = deps();
		await routeUpdate(upd({ text: '/frobnicate' }), d);
		expect(replies(out)).toEqual([unknownCommandHint()]);
		plainOnly(out, 'hint');
	});

	it('the busy line', async () => {
		const { d, client, out } = withSession();
		client.prompt.mockRejectedValue(new DsiClientError(502, 'session/agent-busy', 'busy'));
		await routeUpdate(upd({ text: 'again' }), d);
		expect(replies(out)[0]).toMatch(/busy/);
		plainOnly(out, 'busy');
	});
});
// ADR-0100 D3 as amended by ADR-0108 D2: a bot that names a preset builds every session from it; a bot
// that does not builds every session from the sealed `bot-std` — never the host default.
describe('agentPreset on create (ADR-0100 D3)', () => {
	const withPreset = () => deps({ settings: { botToken: 'x', allowUserIds: [42], token: 't', agentPreset: 'telegram-ops' } });


	it('/new under a spec with agentPreset sends it; without one the preset argument is bot-std — both say the telegram door', async () => {
		const ops = withPreset();
		await routeUpdate(upd({ text: '/new' }), ops.d);
		expect(ops.client.createSession).toHaveBeenCalledTimes(1);
		expect(ops.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'telegram-ops', 'telegram');
		const plain = readDeps(BARE_YAML); // no agentPreset in the file
		await routeUpdate(upd({ text: '/new' }), plain.d);
		expect(plain.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'bot-std', 'telegram');
	});

	it('first touch (a plain message) and the lazy /skills create both carry the preset', async () => {
		const hello = withPreset();
		await routeUpdate(upd({ chat: { id: 8 }, text: 'hello' }), hello.d);
		expect(hello.client.createSession).toHaveBeenCalledTimes(1);
		expect(hello.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'telegram-ops', 'telegram');
		const skills = withPreset();
		await routeUpdate(upd({ chat: { id: 9 }, text: '/skills' }), skills.d); // no session yet → the lazy create
		expect(skills.client.createSession).toHaveBeenCalledTimes(1);
		expect(skills.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'telegram-ops', 'telegram');
	});

	// ADR-0104 D5: --coder is for the one session; the chat map never learns a preset.
	it('/new --coder → createSession(cwd, bot-coder, telegram); the chat map record carries no preset; the next /new is the configured one again', async () => {
		const coder = withPreset();
		await routeUpdate(upd({ text: '/new --coder' }), coder.d);
		expect(coder.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'bot-coder', 'telegram');
		expect(coder.d.map['7']).toEqual({ sessionId: 's-new', cwd: DEFAULT_CWD, dtime: expect.any(String), crid: null });
		expect('agentPreset' in (coder.d.map['7'] ?? {})).toBe(false);
		await routeUpdate(upd({ text: '/new' }), coder.d);
		expect(coder.client.createSession).toHaveBeenLastCalledWith(DEFAULT_CWD, 'telegram-ops', 'telegram');
	});

	it.each(['foo', '--coder now', 'coder', '--Coder'])('/new %j → the usage line, no create, no chat-map write', async (arg) => {
		const { d, client, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ text: '/new ' + arg }), d);
		expect(replies(out)).toEqual([NEW_USAGE]);
		expect(client.createSession).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(d.map['7']).toEqual({ sessionId: 's-old', cwd: '/w', dtime: null, crid: null });
	});

	it('parseNewArg: empty → the configured preset, --coder → bot-coder', () => {
		expect(parseNewArg('')).toEqual({ preset: undefined });
		expect(parseNewArg('--coder')).toEqual({ preset: CODER_PRESET });
		expect(parseNewArg('--coder ')).toEqual({ usage: NEW_USAGE });
	});

	// ADR-0108 D2/D3 (W1 1.2-T): the reader's default never shadows a flag.
	it('a bot with NO agentPreset (read from a settings file): /new --coder creates with bot-coder; the chat map record stores no preset', async () => {
		const { d, client } = readDeps(BARE_YAML, { map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ text: '/new --coder' }), d);
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.createSession).toHaveBeenCalledWith('/w', 'bot-coder', 'telegram');
		expect(d.map['7']).toEqual({ sessionId: 's-new', cwd: '/w', dtime: expect.any(String), crid: null });
	});

	it('a bot with NO agentPreset (read from a settings file): a bare /new creates with bot-std (the sealed default), never an empty preset', async () => {
		const { d, client } = readDeps(BARE_YAML, { map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ text: '/new' }), d);
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.createSession).toHaveBeenCalledWith('/w', 'bot-std', 'telegram');
	});

	it('a bot with NO agentPreset: /new foo answers NEW_USAGE and creates nothing', async () => {
		const { d, client, out, save } = readDeps(BARE_YAML, { map: { '7': { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(upd({ text: '/new foo' }), d);
		expect(replies(out)).toEqual([NEW_USAGE]);
		expect(client.createSession).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(d.map['7']).toEqual({ sessionId: 's-old', cwd: '/w', dtime: null, crid: null });
	});

	it('a bot with agentPreset bot-ops: a bare /new creates with bot-ops', async () => {
		const ops = deps({ settings: { botToken: 'x', allowUserIds: [42], token: 't', agentPreset: 'bot-ops' } });
		await routeUpdate(upd({ text: '/new' }), ops.d);
		expect(ops.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'bot-ops', 'telegram');
	});

	it('the per-bot allow-list gates /id: a user on ops but not on default is answered only by ops (ADR-0100 D1)', async () => {
		const ops = deps({ settings: { botToken: 'x', allowUserIds: [7], token: 't', agentPreset: 'bot-ops' } });
		await routeUpdate(upd({ from: { id: 7 }, text: '/id' }), ops.d);
		expect(ops.out.sendMessage).toHaveBeenLastCalledWith('chat id: 7\nuser id: 7');
		await routeUpdate(upd({ text: '/id' }), ops.d); // 42 is on default, not on ops
		expect(ops.out.sendMessage).toHaveBeenLastCalledWith(NOT_AUTHORIZED);
	});
});

describe('group chats — @mention routing (ADR-0100 D5)', () => {
	const GROUP = { id: -1001234567890, title: 'Dsi' };
	const DEF = { me: 'whezagl_bot', peers: ['Relaywizard_bot'] };
	const OPS = { me: 'Relaywizard_bot', peers: ['whezagl_bot'] };
	/** routeUpdate reads the chat from the bot's deps (main() sets it from the update). */
	const g = (group: typeof DEF) => deps({ group, chatId: GROUP.id });
	const HUMAN = { id: 42, username: 'wharsojo', first_name: 'Wharsojo' };
	const gmsg = (o: Partial<BotUpdate> = {}) => upd({ from: HUMAN, chat: GROUP, ...o });
	const FROM = 'From Wharsojo (@wharsojo) in the Telegram group "Dsi" (sender id 42):\n';

	it('RULE 1 — a message with no @ is answered by EVERY bot, and each session sees who sent it and from where', async () => {
		for (const group of [DEF, OPS]) {
			const { d, client } = g(group);
			await routeUpdate(gmsg({ text: 'hello team' }), d);
			expect(client.prompt, group.me).toHaveBeenCalledTimes(1);
			expect(client.prompt).toHaveBeenCalledWith('s-new', { text: FROM + 'hello team' });
		}
	});

	it('RULE 2 — "@Relaywizard_bot reply with pong": Relaywizard answers (prompt without the mention); whezagl says nothing', async () => {
		const ops = g(OPS);
		await routeUpdate(gmsg({ text: '@Relaywizard_bot reply with pong' }), ops.d);
		expect(ops.client.prompt).toHaveBeenCalledWith('s-new', { text: FROM + 'reply with pong' });
		const def = g(DEF);
		await routeUpdate(gmsg({ text: '@Relaywizard_bot reply with pong' }), def.d);
		expect(replies(def.out)).toEqual([]);
		for (const fn of Object.values(def.client)) expect(fn).not.toHaveBeenCalled();
		expect(def.stream).not.toHaveBeenCalled();
	});

	it('RULE 3 — "@whezagl_bot who are you": whezagl answers; Relaywizard says nothing', async () => {
		const def = g(DEF);
		await routeUpdate(gmsg({ text: '@whezagl_bot who are you' }), def.d);
		expect(def.client.prompt).toHaveBeenCalledWith('s-new', { text: FROM + 'who are you' });
		const ops = g(OPS);
		await routeUpdate(gmsg({ text: '@whezagl_bot who are you' }), ops.d);
		for (const fn of Object.values(ops.client)) expect(fn).not.toHaveBeenCalled();
		expect(replies(ops.out)).toEqual([]);
	});

	it('a leading @name that is neither bot (a human, unknown) → nobody answers', async () => {
		for (const group of [DEF, OPS]) {
			const { d, client, out } = g(group);
			await routeUpdate(gmsg({ text: '@some_human coffee?' }), d);
			await routeUpdate(gmsg({ text: '@some_other_bot status' }), d);
			for (const fn of Object.values(client)) expect(fn).not.toHaveBeenCalled();
			expect(replies(out)).toEqual([]);
		}
	});

	it('@me with nothing after it gets one hint and no DSI call', async () => {
		const { d, client, out } = g(OPS);
		await routeUpdate(gmsg({ text: '@Relaywizard_bot' }), d);
		expect(replies(out)).toEqual(['say something after @Relaywizard_bot']);
		for (const fn of Object.values(client)) expect(fn).not.toHaveBeenCalled();
	});

	it('a stranger: a plain group message gets SILENCE; @me and /id keep the one fixed reply', async () => {
		const { d, client, out } = g(DEF);
		await routeUpdate(gmsg({ from: { id: 999 }, text: 'hello team' }), d);
		expect(replies(out)).toEqual([]);
		await routeUpdate(gmsg({ from: { id: 999 }, text: '@whezagl_bot do it' }), d);
		await routeUpdate(gmsg({ from: { id: 999 }, text: '/id' }), d);
		expect(replies(out)).toEqual([NOT_AUTHORIZED, NOT_AUTHORIZED]);
		for (const fn of Object.values(client)) expect(fn).not.toHaveBeenCalled();
	});

	it('an empty message in a GROUP (a sticker) gets no reply; in a private chat it keeps today\'s line', async () => {
		const { d, out } = g(DEF);
		await routeUpdate(gmsg({}), d);
		expect(replies(out)).toEqual([]);
	});

	it('/id in the group answers with the group id; commands are never treated as mentions', async () => {
		const { d } = g(OPS);
		await routeUpdate(gmsg({ text: '/id' }), d);
		expect(d.out.sendMessage).toHaveBeenCalledWith(`chat id: ${GROUP.id}\nuser id: 42`);
	});

	it('private chats are unchanged: no "From" line, the whole text is the prompt (BC-4)', async () => {
		const { d, client } = deps({ group: OPS, chatId: 7 });
		await routeUpdate(upd({ text: 'hello' }), d);
		expect(client.prompt).toHaveBeenCalledWith('s-new', { text: 'hello' });
	});

	it('no group info (Telegram did not name this bot) → a group message behaves exactly as before', async () => {
		const { d, client } = deps({ chatId: GROUP.id });
		await routeUpdate(gmsg({ text: '@Relaywizard_bot x' }), d);
		expect(client.prompt).toHaveBeenCalledWith('s-new', { text: '@Relaywizard_bot x' });
	});

	it('a photo whose caption is "@Relaywizard_bot what is this" keeps the image and prompts with the rest', async () => {
		const { d, client } = g(OPS);
		await routeUpdate(gmsg({ caption: '@Relaywizard_bot what is this', photo: [{ file_id: 'f1' }] }), d);
		const body = (client.prompt.mock.calls[0] as unknown[])[1] as { text: string; images?: unknown[] };
		expect(body.text).toBe(FROM + 'what is this');
		expect(body.images).toHaveLength(1);
	});
});

describe('senderLabel / groupPromptText — the one line a session sees above a group message', () => {
	it('name + username, name only, username only, neither', () => {
		expect(senderLabel({ from: { id: 42, username: 'wharsojo', first_name: 'Wharsojo' } })).toBe('Wharsojo (@wharsojo)');
		expect(senderLabel({ from: { id: 42, first_name: 'Wharsojo' } })).toBe('Wharsojo');
		expect(senderLabel({ from: { id: 42, username: 'wharsojo' } })).toBe(' (@wharsojo)');
		expect(senderLabel({ from: { id: 42 } })).toBe('Telegram user 42');
	});

	it('the line names the sender, the group title (or the chat id) and the sender id', () => {
		const u = { from: { id: 42, username: 'wharsojo', first_name: 'Wharsojo' }, chat: { id: -100, title: 'Dsi' } };
		expect(groupPromptText(u, 'hi')).toBe('From Wharsojo (@wharsojo) in the Telegram group "Dsi" (sender id 42):\nhi');
		expect(groupPromptText({ ...u, chat: { id: -100 } }, 'hi')).toBe('From Wharsojo (@wharsojo) in the Telegram group "chat -100" (sender id 42):\nhi');
	});
});
describe('diagram pictures — detect → render on the final text → send after (ADR-0103 D5/D6/D7)', () => {
	const FINAL = ['Steps:', '1. **One** — diagram:', '   ```mermaid', '   graph TD', '     A-->B', '   ```', '2. **Two** — diagram:', '   ```mermaid', '   sequenceDiagram', '     A->>B: hi', '   ```', '3. **Done**'].join('\n');
	const A = new Uint8Array([1, 1, 1]);
	const B = new Uint8Array([2, 2, 2]);
	/** A faithful stream stand-in: runs the hook, then builds the final chunk the way reply-stream does. */
	function streamOver(finalText: string) {
		return vi.fn(async (opts: Parameters<typeof streamReply>[0]) => {
			const verdict = opts.beforeFinal ? await opts.beforeFinal(finalText) : { picturePointers: false };
			return { messageId: 1, chunks: [renderTelegramChunks(finalText, 4_000, { picturePointers: verdict.picturePointers })[0]!.html], diagrams: [] };
		});
	}

	it('all diagrams render → the text carries N-of-M pointers and out.sendPhoto runs once per diagram, in order', async () => {
		const renderImage = vi.fn(async (source: string) => (source.startsWith('graph') ? A : B));
		const { d, out } = deps({ renderImage, stream: streamOver(FINAL) });
		await routeUpdate(upd({ text: 'hi' }), d);
		expect(renderImage.mock.calls.map((c) => c[0].startsWith('graph') ? 'flow' : 'seq')).toEqual(['flow', 'seq']);
		expect(out.sendPhoto.mock.calls.map((c) => Array.from(c[0] as Uint8Array))).toEqual([[1, 1, 1], [2, 2, 2]]);
	});

	it('one diagram fails → NO pointers (the source stays as text), zero photos for it, exactly one log line, the turn resolves', async () => {
		const renderImage = vi.fn(async (source: string) => {
			if (source.startsWith('sequence')) throw new MermaidImageError('no-chrome', 'Executable does not exist');
			return A;
		});
		const log = vi.fn();
		const stream = streamOver(FINAL);
		const { d, out } = deps({ renderImage, stream, log });
		await expect(routeUpdate(upd({ text: 'hi' }), d)).resolves.toBeUndefined();
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]![0])).toMatch(/^\[telegram-bot\] diagram not rendered, source sent as text \(Executable does not exist\)$/);
		expect(stream.mock.calls[0]![0].beforeFinal).toBeTypeOf('function');
		expect(out.sendPhoto).toHaveBeenCalledTimes(1); // the one that rendered still goes out
	});

	it('the pointer decision is all-or-nothing — verified through the real reply-stream, end to end', async () => {
		const { d, out } = deps({ renderImage: vi.fn(async (source: string) => {
			if (source.startsWith('sequence')) throw new MermaidImageError('parse', 'bad');
			return A;
		}) });
		// The real streamReply against the harness client: one final entry, not running.
		const client = { ...d.client, turn: vi.fn(async () => ({ ok: true, running: false })), events: vi.fn(async () => ({ ok: true as const, entries: [{ kind: 'assistant-message', text: FINAL, reasoning: '', streaming: false }], lastSeq: 1, running: false, liveStream: null, pendingAnswers: [] })) };
		const { stream: _laneStream, ...realStream } = d; // no stream stand-in: the real reply-stream runs
		await routeUpdate(upd({ text: 'hi' }), { ...realStream, client: client as unknown as DsiClient, log: vi.fn() });
		const finalEdit = (out.editMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(-1)!;
		expect(String(finalEdit[2] && (finalEdit[2] as { html: string }).html)).toContain('language-mermaid'); // source, no pointer
		expect(out.sendPhoto).toHaveBeenCalledTimes(1);
	});

	it('a reply without diagrams never calls the renderer and sends no photo', async () => {
		const renderImage = vi.fn();
		const { d, out } = deps({ renderImage, stream: streamOver('plain **reply**') });
		await routeUpdate(upd({ text: 'hi' }), d);
		expect(renderImage).not.toHaveBeenCalled();
		expect(out.sendPhoto).not.toHaveBeenCalled();
	});

	it('a photo that fails to send is logged once and never fails the turn (ADR-0097)', async () => {
		const log = vi.fn();
		const ONE = '1. **One** — diagram:\n   ```mermaid\n   graph TD\n     A-->B\n   ```';
		const { d, out } = deps({ renderImage: vi.fn(async () => A), stream: streamOver(ONE), log });
		out.sendPhoto = vi.fn(async () => { throw new Error('network down'); });
		await expect(routeUpdate(upd({ text: 'hi' }), d)).resolves.toBeUndefined();
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]![0])).toBe('[telegram-bot] diagram picture not sent (network down)');
	});

	it('the foreign-turn watcher path wires the same hook and sends the pictures', async () => {
		const { client, d } = deps({ map: { '7': { sessionId: 's-old', cwd: '/work/app' } } });
		const map = d.map;
		const out = { sendMessage: vi.fn(async () => ({ messageId: 1 })), editMessage: vi.fn(async () => {}), sendPhoto: vi.fn(async () => ({ messageId: 2 })) };
		const stream = streamOver(FINAL);
		const renderImage = vi.fn(async () => A);
		const strategy = foreignTurnStrategy({ client, map, stream, makeOut: () => out, renderImage });
		await strategy('s-old');
		expect(renderImage).toHaveBeenCalledTimes(2);
		expect(stream.mock.calls[0]![0].beforeFinal).toBeTypeOf('function');
		expect(out.sendPhoto).toHaveBeenCalledTimes(2);
	});
});

// ADR-0100 D5, amendment 2026-12-11 — the who-and-where line also names the forum TOPIC.
describe('the topic line — a group message in a forum topic says which topic (ADR-0100 D5-T1/T2/T3)', () => {
	const GROUP = { id: -1001234567890, title: 'Dsi' };
	const HUMAN = { id: 42, username: 'wharsojo', first_name: 'Wharsojo' };
	const DEF = { me: 'whezagl_bot', peers: ['Relaywizard_bot'] };
	const TOPIC = { threadId: 77 };
	const LINE = 'From Wharsojo (@wharsojo) in the Telegram group "Dsi"';
	const IN_TOPIC = `${LINE}, topic "Bugs" (thread 77) (sender id 42):\n`;
	const THREAD_ONLY = `${LINE}, topic thread 77 (sender id 42):\n`;
	const TODAY = `${LINE} (sender id 42):\n`;
	/** A group router whose topic seam is a spy with the given answers (one per call). */
	const tg = (answers: Array<string | undefined | Error>, over: Partial<BotDeps> = {}) => {
		const topicName = vi.fn(async (_chatId: number, _threadId: number): Promise<string | undefined> => {
			const a = answers[Math.min(topicName.mock.calls.length - 1, answers.length - 1)];
			if (a instanceof Error) throw a;
			return a;
		});
		return deps({ group: DEF, chatId: GROUP.id, topicName, ...over });
	};
	const gmsg = (o: Partial<BotUpdate> = {}) => upd({ from: HUMAN, chat: GROUP, ...o });
	const prompted = (client: { prompt: { mock: { calls: unknown[][] } } }) => (client.prompt.mock.calls[0] as unknown[])[1];
	/** A grammY-shaped ctx around one Telegram message. */
	const ctx = (msg: Record<string, unknown>) => ({ msg: { from: HUMAN, chat: GROUP, ...msg } });
	const idx = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');

	it('AC1 — a topic message whose seam names it: the line carries `topic "<name>" (thread N)`; the seam is asked once for chat and thread', async () => {
		const { d, client } = tg(['Bugs']);
		await routeUpdate(gmsg({ text: 'which topic am I in?', topic: TOPIC }), d);
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(prompted(client)).toEqual({ text: IN_TOPIC + 'which topic am I in?' });
		expect(d.topicName).toHaveBeenCalledTimes(1);
		expect(d.topicName).toHaveBeenCalledWith(GROUP.id, 77);
	});

	it('AC2 — no seam, or a seam with no name: the line keeps the thread number and names no topic', async () => {
		const noSeam = deps({ group: DEF, chatId: GROUP.id });
		await routeUpdate(gmsg({ text: 'hi', topic: TOPIC }), noSeam.d);
		expect(prompted(noSeam.client)).toEqual({ text: THREAD_ONLY + 'hi' });
		const unnamed = tg([undefined]);
		await routeUpdate(gmsg({ text: 'hi', topic: TOPIC }), unnamed.d);
		expect(prompted(unnamed.client)).toEqual({ text: THREAD_ONLY + 'hi' });
		expect(unnamed.d.topicName).toHaveBeenCalledTimes(1);
	});

	it('AC3 — a message that is not in a topic keeps today\'s line byte for byte, and the seam is never asked', async () => {
		// flag false / absent × thread id present / absent — incl. General's `1` and a reply thread in a non-forum group
		const msgs = [
			{ text: 'hello team' },
			{ text: 'hello team', message_thread_id: 1 },
			{ text: 'hello team', message_thread_id: 913 },
			{ text: 'hello team', is_topic_message: false },
			{ text: 'hello team', is_topic_message: false, message_thread_id: 1 },
			{ text: 'hello team', is_topic_message: false, message_thread_id: 913 }
		];
		for (const m of msgs) {
			const { d, client } = tg(['Bugs']);
			const update = toBotUpdate(ctx(m) as unknown as Parameters<typeof toBotUpdate>[0])!;
			expect(update.topic).toBeUndefined();
			await routeUpdate(update, d);
			expect(client.prompt).toHaveBeenCalledTimes(1);
			expect(prompted(client)).toEqual({ text: TODAY + 'hello team' });
			expect(d.topicName).not.toHaveBeenCalled();
		}
	});

	it('AC4 — a private chat message flagged as a topic message gets the bare text: no line, no lookup', async () => {
		const { d, client } = deps({ group: DEF, chatId: 7, topicName: vi.fn(async () => 'Bugs') });
		const update = toBotUpdate(ctx({ text: 'hello', chat: { id: 7 }, is_topic_message: true, message_thread_id: 5 }) as unknown as Parameters<typeof toBotUpdate>[0])!;
		expect(update.topic).toEqual({ threadId: 5 }); // kept on the update…
		await routeUpdate(update, d);
		expect(client.prompt).toHaveBeenCalledWith('s-new', { text: 'hello' }); // …and never shown: a private chat has no line
		expect(d.topicName).not.toHaveBeenCalled();
	});

	it('AC5 — a seam that throws leaves the number-only line, and the prompt is still sent exactly once', async () => {
		const { d, client, out } = tg([new Error('Telegram is down')]);
		await expect(routeUpdate(gmsg({ text: 'hi', topic: TOPIC }), d)).resolves.toBeUndefined();
		expect(client.prompt).toHaveBeenCalledTimes(1);
		expect(prompted(client)).toEqual({ text: THREAD_ONLY + 'hi' });
		expect(replies(out)).toEqual([]); // no "Something went wrong" — the router never saw a failure
	});

	it('no group info (Telegram did not name this bot) → still the raw text, and no lookup', async () => {
		const { d, client } = deps({ chatId: GROUP.id, topicName: vi.fn(async () => 'Bugs') });
		await routeUpdate(gmsg({ text: 'hi', topic: TOPIC }), d);
		expect(client.prompt).toHaveBeenCalledWith('s-new', { text: 'hi' });
		expect(d.topicName).not.toHaveBeenCalled();
	});

	it('a photo caption in a topic keeps the image and carries the clause', async () => {
		const { d, client } = tg(['Bugs']);
		await routeUpdate(gmsg({ caption: 'what is this', photo: [{ file_id: 'f1' }], topic: TOPIC }), d);
		const body = prompted(client) as { text: string; images?: unknown[] };
		expect(body.text).toBe(IN_TOPIC + 'what is this');
		expect(body.images).toHaveLength(1);
	});

	it('AC9 — toBotUpdate keeps `topic` iff Telegram flagged the message, and copies nothing else about it', () => {
		const inTopic = toBotUpdate(ctx({ text: 'hi', is_topic_message: true, message_thread_id: 77 }) as unknown as Parameters<typeof toBotUpdate>[0])!;
		expect(inTopic.topic).toEqual({ threadId: 77 });
		expect('name' in inTopic.topic!).toBe(false);
		const flagWithoutId = toBotUpdate(ctx({ text: 'hi', is_topic_message: true }) as unknown as Parameters<typeof toBotUpdate>[0])!;
		expect(flagWithoutId.topic).toBeUndefined();
		const notInTopic = toBotUpdate(ctx({ text: 'hi', is_topic_message: true, message_thread_id: '77' }) as unknown as Parameters<typeof toBotUpdate>[0])!;
		expect(notInTopic.topic).toBeUndefined();
	});

	it('groupPromptText — the clause sits right after the group clause; no topic = today\'s string', () => {
		const u = { from: HUMAN, chat: GROUP };
		expect(groupPromptText({ ...u, topic: { threadId: 77, name: 'Bugs' } }, 'hi')).toBe(IN_TOPIC + 'hi');
		expect(groupPromptText({ ...u, topic: TOPIC }, 'hi')).toBe(THREAD_ONLY + 'hi');
		expect(groupPromptText(u, 'hi')).toBe(TODAY + 'hi'); // "no topic" is the key's absence
	});

	// ADR-0100 D5-R4, amendment 2026-12-11 — the reply's return address is remembered where the clause is built.
	describe('the return address — only a message that gets the topic clause is remembered (ADR-0100 D5-R4)', () => {
		it('AC9 — a group message in topic 77 goes through routeUpdate → rememberTopic called ONCE with { threadId: 77 }', async () => {
			const rememberTopic = vi.fn();
			const { d, client } = tg(['Bugs'], { rememberTopic });
			await routeUpdate(gmsg({ text: 'which topic am I in?', topic: TOPIC }), d);
			expect(client.prompt).toHaveBeenCalledTimes(1);
			expect(rememberTopic).toHaveBeenCalledTimes(1);
			expect(rememberTopic).toHaveBeenCalledWith({ threadId: 77 });
		});

		it('AC9 — a photo caption in a topic is remembered like text', async () => {
			const rememberTopic = vi.fn();
			const { d } = tg(['Bugs'], { rememberTopic });
			await routeUpdate(gmsg({ caption: 'what is this', photo: [{ file_id: 'f1' }], topic: TOPIC }), d);
			expect(rememberTopic).toHaveBeenCalledWith({ threadId: 77 });
		});

		it('AC9 — the thread id is remembered even when the name seam has no name', async () => {
			const rememberTopic = vi.fn();
			const { d } = tg([undefined], { rememberTopic });
			await routeUpdate(gmsg({ text: 'hi', topic: TOPIC }), d);
			expect(rememberTopic).toHaveBeenCalledWith({ threadId: 77 });
		});

		it('AC10 — a private chat flagged as a topic message never calls rememberTopic', async () => {
			const rememberTopic = vi.fn();
			const { d, client } = deps({ chatId: 7, topicName: vi.fn(async () => 'Bugs'), rememberTopic });
			const update = toBotUpdate(ctx({ text: 'hello', chat: { id: 7 }, is_topic_message: true, message_thread_id: 5 }) as unknown as Parameters<typeof toBotUpdate>[0])!;
			await routeUpdate(update, d);
			expect(client.prompt).toHaveBeenCalledTimes(1); // the message was answered…
			expect(rememberTopic).not.toHaveBeenCalled(); // …but its reply thread is no forum topic
		});

		it('AC10 — a plain group message outside any topic never calls rememberTopic', async () => {
			const rememberTopic = vi.fn();
			for (const m of [{ text: 'hello team' }, { text: 'hello team', message_thread_id: 1 }, { text: 'hello team', is_topic_message: false, message_thread_id: 913 }]) {
				const { d, client } = tg(['Bugs'], { rememberTopic });
				await routeUpdate(toBotUpdate(ctx(m) as unknown as Parameters<typeof toBotUpdate>[0])!, d);
				expect(client.prompt).toHaveBeenCalledTimes(1);
			}
			expect(rememberTopic).not.toHaveBeenCalled();
		});

		it('AC10 — a command sent inside a topic is answered but never calls rememberTopic', async () => {
			const rememberTopic = vi.fn();
			for (const command of ['/id', '/status']) {
				const remember = vi.fn();
				const { d, out } = tg(['Bugs'], { rememberTopic: remember, map: { [String(GROUP.id)]: { sessionId: 's-old', cwd: '/w' } } });
				await routeUpdate(gmsg({ text: command, topic: TOPIC }), d);
				expect(replies(out)).toHaveLength(1);
				expect(remember).not.toHaveBeenCalled();
			}
			expect(rememberTopic).not.toHaveBeenCalled();
		});

		it('no group info (Telegram did not name this bot) → no clause → nothing remembered', async () => {
			const rememberTopic = vi.fn();
			const { d } = deps({ chatId: GROUP.id, topicName: vi.fn(async () => 'Bugs'), rememberTopic });
			await routeUpdate(gmsg({ text: 'hi', topic: TOPIC }), d);
			expect(rememberTopic).not.toHaveBeenCalled();
		});

		it('deps.rememberTopic absent → the router still runs (a router test without the memory)', async () => {
			const { d, client } = tg(['Bugs']);
			expect(d.rememberTopic).toBeUndefined();
			await expect(routeUpdate(gmsg({ text: 'hi', topic: TOPIC }), d)).resolves.toBeUndefined();
			expect(client.prompt).toHaveBeenCalledTimes(1);
		});

		it('BC-7 source gate — the seam is called in the router only, right after the line is built; the router names no Telegram option', () => {
			expect(idx.match(/rememberTopic\?\.\(/g)).toHaveLength(1);
			const at = idx.indexOf('deps.rememberTopic?.(update.topic)');
			expect(at).toBeGreaterThan(idx.indexOf('const topic = groupText === undefined ? update.topic : await withTopicName(update, deps);'));
			expect(at).toBeLessThan(idx.indexOf('groupPromptText({ ...update'));
		});
	});

	it('BC-6 source gate — the router, the update shaper and the line builder name no Telegram call and no network', () => {
		const body = (head: string): string => {
			const at = idx.indexOf(head);
			expect(at, head).toBeGreaterThan(-1);
			return idx.slice(at, idx.indexOf('\n}\n', at) + 3);
		};
		for (const src of [body('export function groupPromptText('), body('async function withTopicName('), body('export async function routeUpdate('), body('export function toBotUpdate(')]) {
			expect(src).not.toMatch(/fetch\(|api\.telegram\.org|\bapi\b|grammy|getForumTopicInfo|bot\.api/);
		}
		// topic.ts is the pure module: no Telegram word at all outside its header comment
		const topic = readFileSync(new URL('../src/topic.ts', import.meta.url), 'utf8').replace(/^\/\*\*[\s\S]*?\*\//, '');
		expect(topic).not.toMatch(/fetch\(|api\.telegram\.org|\bapi\b|grammy|import /);
	});
});

// ─── ADR-0123 The Self-Healing Notebook — Wave 2 Task 2.2-T ───────────────────
describe('stale-session verified one-shot recovery & dtime/crid stamping on Telegram (ADR-0123)', () => {
	it('plain prompt heals once on confirmed session/not-found, releases stale ownership, claims healed ownership cleanly, and stamps 4-key record', async () => {
		const staleId = 'session-stale-tg';
		const freshId = 'session-fresh-tg';
		const ownership = createTurnOwnership();
		const claimSpy = vi.spyOn(ownership, 'claim');
		const releaseSpy = vi.spyOn(ownership, 'release');
		const ownedDuringStream: Array<{ sid: string; staleOwned: boolean; freshOwned: boolean }> = [];
		const log = vi.fn();
		const { d, client, save } = deps({ map: { '7': { sessionId: staleId, cwd: '/ws' } } });
		d.ownership = ownership;
		d.log = log;
		d.stream = vi.fn(async (opts) => {
			ownedDuringStream.push({
				sid: opts.sessionId,
				staleOwned: ownership.isOwned(staleId),
				freshOwned: ownership.isOwned(freshId)
			});
			return { messageId: 1, chunks: [], diagrams: [] };
		});
		client.createSession.mockResolvedValueOnce({ sessionId: freshId });
		client.events.mockImplementation(async (sid, _since, opts) => {
			if (sid === staleId && opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		client.prompt.mockImplementation(async (sid) => {
			if (sid === staleId) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { accepted: true };
		});

		await routeUpdate(upd({ text: 'hello vm', messageId: 9087 }), d);

		expect(client.events).toHaveBeenCalledWith(staleId, -1, { full: true });
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.createSession).toHaveBeenCalledWith('/ws', 'bot-ops', 'telegram');
		expect(client.prompt).toHaveBeenCalledTimes(2);
		expect(claimSpy.mock.calls).toEqual([[staleId], [freshId]]);
		expect(releaseSpy.mock.calls).toEqual([[staleId], [freshId]]);
		expect(ownedDuringStream).toEqual([{ sid: freshId, staleOwned: false, freshOwned: true }]);
		expect(ownership.isOwned(staleId)).toBe(false);
		expect(ownership.isOwned(freshId)).toBe(false);
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map['7']).toEqual({
			sessionId: freshId,
			cwd: '/ws',
			dtime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			crid: '9087'
		});
		expect(log.mock.calls.some((c) => String(c[0]).includes(staleId) && String(c[0]).includes(freshId))).toBe(true);
	});

	it('document upload hitting 404 session-not-found heals without calling deps.load a second time', async () => {
		const staleId = 'session-stale-doc';
		const freshId = 'session-fresh-doc';
		const { d, client, load, save, stream } = deps({ map: { '7': { sessionId: staleId, cwd: '/ws' } } });
		d.log = vi.fn();
		client.createSession.mockResolvedValueOnce({ sessionId: freshId });
		client.events.mockImplementation(async (sid, _since, opts) => {
			if (sid === staleId && opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		client.file.mockImplementation(async (sid) => {
			if (sid === staleId) throw new DsiClientError(404, 'session-not-found', 'no such session');
			return { ok: true, path: '/ws/.telegram-inbox/t/spec.pdf' };
		});

		await routeUpdate(upd({ caption: 'summarize', messageId: 331, document: { file_id: 'd1', mime_type: 'application/pdf', file_name: 'spec.pdf' } }), d);

		expect(load).toHaveBeenCalledTimes(1); // downloaded ONCE, never re-downloaded
		expect(client.file).toHaveBeenCalledTimes(2);
		expect(client.file).toHaveBeenNthCalledWith(1, staleId, expect.objectContaining({ name: 'spec.pdf' }));
		expect(client.file).toHaveBeenNthCalledWith(2, freshId, expect.objectContaining({ name: 'spec.pdf' }));
		expect(client.prompt).toHaveBeenCalledWith(freshId, { text: 'Attached files:\n- /ws/.telegram-inbox/t/spec.pdf\n\nsummarize' });
		expect(stream).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map['7']).toMatchObject({ sessionId: freshId, crid: '331' });
	});

	it('/skills heals on confirmed stale session for both listing and skill execution', async () => {
		const staleId = 'session-stale-sk';
		const freshId = 'session-fresh-sk';
		const a = deps({ map: { '7': { sessionId: staleId, cwd: '/ws' } } });
		a.d.log = vi.fn();
		a.client.createSession.mockResolvedValueOnce({ sessionId: freshId });
		a.client.events.mockImplementation(async (sid, _since, opts) => {
			if (sid === staleId && opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		a.client.catalog.mockImplementation(async (sid) => {
			if (sid === staleId) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true as const, commands: [], skills: [{ name: 'dsi-ports', description: 'Ports', modelInvocable: true }] };
		});
		await routeUpdate(upd({ text: '/skills', messageId: 501 }), a.d);
		expect(replies(a.out)).toEqual(['/dsi-ports — Ports']);
		expect(a.d.map['7']).toMatchObject({ sessionId: freshId, crid: '501' });

		// Running a skill also prompts the healed sessionId
		const b = deps({ map: { '7': { sessionId: staleId, cwd: '/ws' } } });
		b.d.log = vi.fn();
		b.client.createSession.mockResolvedValueOnce({ sessionId: freshId });
		b.client.events.mockImplementation(async (sid, _since, opts) => {
			if (sid === staleId && opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		b.client.catalog.mockImplementation(async (sid) => {
			if (sid === staleId) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true as const, commands: [], skills: [{ name: 'dsi-ports', description: 'Ports', modelInvocable: true }] };
		});
		await routeUpdate(upd({ text: '/skills dsi-ports', messageId: 502 }), b.d);
		expect(b.client.prompt).toHaveBeenCalledWith(freshId, { text: '/dsi-ports' });
		expect(b.stream).toHaveBeenCalledTimes(1);
	});

	it('/cancel clears confirmed stale pointer and replies nothing to cancel without creating a session', async () => {
		const staleId = 'session-stale-cancel';
		const { d, client, out, save } = deps({ map: { '7': { sessionId: staleId, cwd: '/ws' } } });
		client.cancel.mockRejectedValueOnce(new DsiClientError(502, 'session/not-found', 'gone'));
		client.events.mockImplementation(async (_sid, _since, opts) => {
			if (opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		await routeUpdate(upd({ text: '/cancel', messageId: 604 }), d);
		expect(replies(out)).toEqual(['nothing to cancel']);
		expect(client.createSession).not.toHaveBeenCalled();
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map['7']).toEqual({ sessionId: null, cwd: '/ws', dtime: expect.any(String), crid: '604' });
	});

	it('unconfirmed session/not-found (200 or 503 on full=1) and double session/not-found reject without wiping or looping', async () => {
		const staleId = 'session-keep';
		const notFound = new DsiClientError(502, 'session/not-found', 'gone');
		for (const mode of ['200', '503'] as const) {
			const { d, client, save } = deps({
				map: { '7': { sessionId: staleId, cwd: '/ws', dtime: '2026-12-10T00:00:00.000Z', crid: '11' } }
			});
			client.prompt.mockRejectedValue(notFound);
			client.events.mockImplementation(async (_sid, _since, opts) => {
				if (opts?.full && mode === '503') throw new DsiClientError(503, 'host-unreachable', 'down');
				return { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
			});
			await expect(routeUpdate(upd({ text: 'hi', messageId: 77 }), d)).rejects.toBe(notFound);
			expect(client.createSession).not.toHaveBeenCalled();
			expect(save).not.toHaveBeenCalled();
			expect(d.map['7']).toEqual({ sessionId: staleId, cwd: '/ws', dtime: '2026-12-10T00:00:00.000Z', crid: '11' });
		}

		// Double session/not-found: strictly one-shot
		const secondNotFound = new DsiClientError(502, 'session/not-found', 'still gone');
		const dbl = deps({ map: { '7': { sessionId: staleId, cwd: '/ws' } } });
		dbl.d.log = vi.fn();
		dbl.client.createSession.mockResolvedValueOnce({ sessionId: 's-fresh' });
		dbl.client.events.mockImplementation(async (_sid, _since, opts) => {
			if (opts?.full) throw notFound;
			return { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		dbl.client.prompt.mockImplementation(async (sid) => { throw sid === staleId ? notFound : secondNotFound; });
		await expect(routeUpdate(upd({ text: 'hi', messageId: 78 }), dbl.d)).rejects.toBe(secondNotFound);
		expect(dbl.client.createSession).toHaveBeenCalledTimes(1);
		expect(dbl.client.prompt).toHaveBeenCalledTimes(2);
	});

	it('toBotUpdate populates messageId and normal healthy prompts stamp dtime + crid on disk', async () => {
		const update = toBotUpdate({
			msg: { from: { id: 42 }, chat: { id: 7 }, message_id: 8821, text: 'hello' }
		} as unknown as Parameters<typeof toBotUpdate>[0]);
		expect(update).toMatchObject({ messageId: 8821, text: 'hello' });
		const { d, save } = deps({ map: { '7': { sessionId: 's-live', cwd: '/ws', dtime: null, crid: null } } });
		await routeUpdate(update!, d);
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map['7']).toEqual({
			sessionId: 's-live',
			cwd: '/ws',
			dtime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			crid: '8821'
		});
	});
});
// ─── ADR-0126 The Heard Voice Note (task 2.4-T): the Telegram door hears ───
describe('router — voice notes (ADR-0126 D3/D4/D5/D6)', () => {
	it('/voice replies the two strings and runs before session resolution (no session created)', async () => {
		const on = deps({ voiceStatus: () => ({ on: true, detail: 'on (whisper-cli, model ggml-base.bin)' }) });
		await routeUpdate(upd({ text: '/voice' }), on.d);
		expect(replies(on.out)).toEqual(['voice notes: on (whisper-cli, model ggml-base.bin)']);
		expect(on.client.createSession).not.toHaveBeenCalled();
		const off = deps({ voiceStatus: () => ({ on: false, detail: 'whisper-cli not found on PATH' }) });
		await routeUpdate(upd({ text: '/voice@mybot' }), off.d);
		expect(replies(off.out)).toEqual(['voice notes: off — whisper-cli not found on PATH. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)']);
		expect(off.client.createSession).not.toHaveBeenCalled();
	});

	// ADR-0156 D5: the text is the bridge's (voiceReplyText), the status is the seam's — the door spells neither.
	it('/voice off (model missing) → the bridge text names the flag (AC8); on → unchanged (AC9)', async () => {
		const off = deps({ voiceStatus: () => ({ on: false, detail: 'model missing at /x/y.bin' }) });
		await routeUpdate(upd({ text: '/voice' }), off.d);
		expect(replies(off.out)).toEqual(['voice notes: off — model missing at /x/y.bin. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)']);
		const on = deps({ voiceStatus: () => ({ on: true, detail: 'on (whisper-cli, model ggml-base.bin)' }) });
		await routeUpdate(upd({ text: '/voice' }), on.d);
		expect(replies(on.out)).toEqual(['voice notes: on (whisper-cli, model ggml-base.bin)']);
	});

	it('a routed note whose transcriber says model-missing → the prompt carries the AC1 line with the enable hint (AC10)', async () => {
		const h = deps({ transcribeVoice: async () => ({ ok: false as const, seconds: 3, reason: 'model-missing' }) });
		await routeUpdate(upd({ voice: { file_id: 'v1', duration: 3 } }), h.d);
		expect(h.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'Voice note (3 s) could not be transcribed (model-missing) — send /voice to enable voice' });
	});

	it('(1) a voice note + a transcriber seam returning ok → the prompt carries the voice line; the file route is never called', async () => {
		const transcribeVoice = vi.fn(async () => ({ ok: true as const, seconds: 9, text: 'open slack' }));
		const h = deps({ transcribeVoice });
		await routeUpdate(upd({ voice: { file_id: 'v1', duration: 9 } }), h.d);
		expect(h.load).toHaveBeenCalledWith('v1');
		expect(transcribeVoice).toHaveBeenCalledWith(Buffer.from('jpg'), { settings: expect.objectContaining({ model: expect.stringMatching(/ggml-base\.bin$/) }), seconds: 9 });
		expect(h.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'Voice note (9 s): "open slack"' });
		expect(h.client.file).not.toHaveBeenCalled();
	});

	it('(2) a failing transcriber → the prompt carries the could-not-be-transcribed line and log got exactly ONE voice: line', async () => {
		const log = vi.fn();
		const h = deps({ log, transcribeVoice: async () => ({ ok: false as const, seconds: 9, reason: 'model-missing', detail: '/m.bin' }) });
		await routeUpdate(upd({ voice: { file_id: 'v1', duration: 9 } }), h.d);
		expect(h.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'Voice note (9 s) could not be transcribed (model-missing) — send /voice to enable voice' });
		expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('voice:'))).toEqual(['[telegram-bot] voice: model-missing — /m.bin']);
	});

	it('(2b) production shape — deps WITHOUT a log function: the D5 voice line still reaches console.error (the 2026-12-16 RCA, Bug 3)', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const h = deps({ transcribeVoice: async () => ({ ok: false as const, seconds: 6, reason: 'empty' }) });
			expect(h.d.log).toBeUndefined();
			await routeUpdate(upd({ voice: { file_id: 'v1', duration: 6 } }), h.d);
			expect(h.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'Voice note (6 s) could not be transcribed (empty)' });
			expect(err.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('voice:'))).toEqual(['[telegram-bot] voice: empty']);
		} finally {
			err.mockRestore();
		}
	});
	it('toBotUpdate carries msg.voice (file_id + duration), and a voice note in a group needs the bot named like any media', () => {
		const u = toBotUpdate({ msg: { message_id: 5, from: { id: 42 }, chat: { id: 7 }, voice: { file_id: 'v1', duration: 3, mime_type: 'audio/ogg' } } } as never);
		expect(u).toMatchObject({ voice: { file_id: 'v1', duration: 3 } });
		expect(toBotUpdate({ msg: { message_id: 5, from: { id: 42 }, chat: { id: 7 }, text: 'hi' } } as never)).not.toHaveProperty('voice');
	});
});
