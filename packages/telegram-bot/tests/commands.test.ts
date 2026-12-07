import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { COMMANDS, menuCommands, unknownCommandHint } from '../src/commands.ts';
import { formatSkillList, groupPromptText, matchSkill, routeUpdate, senderLabel } from '../src/index.ts';
import {
	NOT_AUTHORIZED,
	NOTHING_TO_ANSWER,
	optionAnswerPayload,
	type BotDeps,
	type BotUpdate,
	readTelegramSettings
} from '../src/index.ts';
import { DEFAULT_CWD } from '@deepseek-insight/chat-bridge/chat-map.ts';
import type { streamReply } from '../src/reply-stream.ts';
import { DsiClientError, type DsiClient, type DsiEventsResult, type DsiSkillRow } from '@deepseek-insight/chat-bridge/dsi-client.ts';

function deps(over: Partial<BotDeps> = {}) {
	const client = {
		createSession: vi.fn(async (_cwd: string, _agentPreset?: string) => ({ sessionId: 's-new' })),
		prompt: vi.fn(async () => ({ accepted: true })),
		events: vi.fn(async (): Promise<DsiEventsResult> => ({ ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] })),
		respond: vi.fn(async () => ({ ok: true, accepted: true })),
		cancel: vi.fn(async () => ({ ok: true, accepted: true })),
		file: vi.fn(async () => ({ ok: true, path: '/ws/.telegram-inbox/t/a.txt' })),
		turn: vi.fn(async () => ({ ok: true, running: false })),
		catalog: vi.fn(async () => ({ ok: true as const, commands: [], skills: [] as DsiSkillRow[] }))
	};
	const out = { sendMessage: vi.fn(async (_text: string) => ({ messageId: 1 })), editMessage: vi.fn(async () => {}) };
	const save = vi.fn();
	const stream = vi.fn(async (_opts: Parameters<typeof streamReply>[0]) => ({ messageId: 1, chunks: [] }));
	const load = vi.fn(async () => ({ bytes: Buffer.from('jpg'), size: 3 }));
	const d: BotDeps = {
		settings: { botToken: 'x', allowUserIds: [42], token: 't' },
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
		expect(client.createSession).toHaveBeenCalledWith('/work/app');
		expect(d.map['7']).toEqual({ sessionId: 's-new', cwd: '/work/app' });
		expect(save).toHaveBeenCalled();
		expect(replies(out)).toEqual(['new session in /work/app']);
	});

	it('/ws sets the cwd for the NEXT /new and never creates or forks a session (D8)', async () => {
		const { d, client, out, save } = deps({ map: { '7': { sessionId: 's-old', cwd: '/work/app' } } });
		await routeUpdate(upd({ text: '/ws /other/project' }), d);
		expect(client.createSession).not.toHaveBeenCalled();
		expect(d.map['7']).toEqual({ sessionId: 's-old', cwd: '/other/project' });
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

describe('COMMANDS — the one list (ADR-0092 D2/D3)', () => {
	const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8');

	/** Rows of the README Commands table (| Command | What it does |) up to the next blank line. */
	function readmeTable(): Array<{ name: string; what: string }> {
		const lines = readme.split('\n');
		const header = lines.findIndex((l) => /^\|\s*Command\s*\|\s*What it does\s*\|$/.test(l));
		expect(header, 'README Commands table header').toBeGreaterThan(-1);
		const rows: Array<{ name: string; what: string }> = [];
		for (const line of lines.slice(header + 2)) {
			if (line.trim() === '') break;
			const cells = line.split('|').slice(1, -1).map((c) => c.trim());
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
		expect(menu.map((r) => r.command)).toEqual(['id', 'new', 'ws', 'status', 'cancel', '1', 'skills']);
	});

	it('(c) unknownCommandHint() is derived: every COMMANDS name, the literal /N, and /skills', () => {
		const hint = unknownCommandHint();
		for (const c of COMMANDS) if (c.command !== '/1') expect(hint).toContain(c.command);
		expect(hint).toContain('/N');
		expect(hint).toContain('/skills');
		expect(hint).toBe('unknown command — /id /new /ws /status /cancel /N /skills');
	});

	it('every COMMANDS row is routed — its name never yields the hint (W2: /skills now has its case)', async () => {
		for (const c of COMMANDS) {
			const { d, out } = deps({ map: { '7': { sessionId: 's-old', cwd: '/w' } } });
			await routeUpdate(upd({ text: c.command }), d);
			expect(replies(out)[0], c.command).not.toMatch(/^unknown command/);
		}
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
		expect(client.createSession).toHaveBeenCalledWith('/work/app');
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

// ADR-0100 D3: a bot that names a preset builds every session from it; a bot that does not sends the
// one-argument create — byte-identical to before.
describe('agentPreset on create (ADR-0100 D3)', () => {
	const withPreset = () => deps({ settings: { botToken: 'x', allowUserIds: [42], token: 't', agentPreset: 'telegram-ops' } });

	it('/new under a spec with agentPreset sends it; without one, createSession is the one-argument call', async () => {
		const ops = withPreset();
		await routeUpdate(upd({ text: '/new' }), ops.d);
		expect(ops.client.createSession).toHaveBeenCalledTimes(1);
		expect(ops.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'telegram-ops');
		const plain = deps();
		await routeUpdate(upd({ text: '/new' }), plain.d);
		expect(plain.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD);
		expect(plain.client.createSession.mock.calls[0]).toHaveLength(1); // one argument — no undefined preset
	});

	it('first touch (a plain message) and the lazy /skills create both carry the preset', async () => {
		const hello = withPreset();
		await routeUpdate(upd({ chat: { id: 8 }, text: 'hello' }), hello.d);
		expect(hello.client.createSession).toHaveBeenCalledTimes(1);
		expect(hello.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'telegram-ops');
		const skills = withPreset();
		await routeUpdate(upd({ chat: { id: 9 }, text: '/skills' }), skills.d); // no session yet → the lazy create
		expect(skills.client.createSession).toHaveBeenCalledTimes(1);
		expect(skills.client.createSession).toHaveBeenCalledWith(DEFAULT_CWD, 'telegram-ops');
	});

	it('the per-bot allow-list gates /id: a user on ops but not on default is answered only by ops (ADR-0100 D1)', async () => {
		const ops = deps({ settings: { botToken: 'x', allowUserIds: [7], token: 't' } });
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