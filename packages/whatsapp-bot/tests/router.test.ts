import { describe, expect, it, vi } from 'vitest';

import { NOTHING_TO_ANSWER, NOT_AUTHORIZED, botSettingsOf, isAllowedSender, normaliseAllowJids, normaliseJidEntry, privateRefusalLine, readWhatsAppSettings, routeUpdate, selectWhatsAppBot, type RouterClient, type BotSettings, type WaMessage } from '../src/index.ts';
import { unknownCommandHint } from '../src/commands.ts';
import { readEnvelope } from '../src/envelope.ts';
import type { InboundMedia } from '../src/attachments.ts';
import { keyOf, type ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { DsiClientError } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import { ARM_TIMEOUT_MS, LEDGER_HEAD } from '@deepseek-insight/chat-bridge/turn-loop.ts';
import { voiceStatus } from '@deepseek-insight/chat-bridge/voice-note.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ME = 'me@s.whatsapp.net';
const OP = '1@s.whatsapp.net';
const settings: BotSettings = { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops', privateMessage: 'allow', strangers: 'silent' }; // a configured bot (explicit allow for pre-ADR-0113 bare-DM suite; strangers = the ADR-0153 default, spelled out)
/** A configured bot that kept today's reply for strangers (ADR-0153 D1) — the pre-ADR-0153 behavior, opt-in. */
const OLD_REPLY: BotSettings = { ...settings, strangers: 'notAuthorized' };

/** A router whose settings came from the REAL reader, the way main() builds them (ADR-0108 D2: the default lives in the reader, so a hand-built fixture cannot show it). */
function readDeps(yaml: string, over: Partial<Parameters<typeof routeUpdate>[1]> = {}) {
	const p = join(mkdtempSync(join(tmpdir(), 'wa-router-')), 'settings.yaml');
	writeFileSync(p, yaml);
	return deps({ settings: botSettingsOf(selectWhatsAppBot(readWhatsAppSettings(p).bots, 'whatsapp').spec), ...over });
}
const BARE_YAML = 'whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  allowGroups: false\n  privateMessage: allow\n'; // NO agentPreset

const KEY = { remoteJid: OP, fromMe: false, id: 'm1' };

/** The default message and its envelope — `full` is the Baileys message as received (`key` + `message`), ADR-0110 D1. */
function msg(partial: Partial<WaMessage> = {}): WaMessage {
	const merged = { key: KEY, text: 'hi', message: { conversation: 'hi' }, ...partial };
	return { ...merged, full: partial.full ?? { key: merged.key, message: merged.message } };
}

/** Everything the router touches, as spies — `run` drives `onFinal` itself so no turn loop runs. */
function deps(over: Partial<Parameters<typeof routeUpdate>[1]> & { final?: string; outcome?: 'answered' | 'no-reply' | 'never-started' } = {}) {
	const { final, outcome, ...rest } = over;
	const send = vi.fn(async (_chunk: unknown, _options?: unknown) => {});
	const sendPlain = vi.fn(async (_text: string, _options?: unknown) => {});
	const sendPhoto = vi.fn(async (_photo: Uint8Array) => {}); // ADR-0125 D2 lockstep: WhatsAppOut gained its media seam
	const map: ChatMap = {};
	const save = vi.fn();
	const client = {
		createSession: vi.fn(async (cwd: string, _agentPreset?: string, _door?: string) => ({ sessionId: 's-' + cwd })),
		prompt: vi.fn(async () => ({ accepted: true })),
		events: vi.fn(async () => ({ entries: [], lastSeq: 0, running: false, pendingAnswers: [] })),
		respond: vi.fn(async () => ({ ok: true, accepted: true })),
		cancel: vi.fn(async () => ({ ok: true, accepted: true })),
		catalog: vi.fn(async () => ({ ok: true as const, commands: [], skills: [] })),
		turn: vi.fn(async () => ({ ok: true, running: false })),
		file: vi.fn(async (_s: string, input: { name: string }) => ({ ok: true, path: `/ws/.telegram-inbox/2026-12-05T01-00-00-000Z/${input.name}` }))
	};
	const merged = { ...client, ...(rest.client as Record<string, unknown> | undefined) };
	delete rest['client'];
	const stop = vi.fn();
	const startPresence = vi.fn(() => ({ stop }));
	const log = vi.fn();
	const run = vi.fn(async (opts: { sessionId: string; strategy: { onFinal(t: string): Promise<void> } }) => {
		await opts.strategy.onFinal(outcome === 'never-started' ? '' : (final ?? ''));
		return { outcome: outcome ?? ((final ?? '').length > 0 ? ('answered' as const) : ('no-reply' as const)) };
	});
	const d = { settings, client: merged as unknown as RouterClient, map, save, chatId: OP, out: { send, sendPlain, sendPhoto }, me: ME, startPresence, log, run: run as never, ...rest };
	return { d, send, sendPlain, sendPhoto, map, save, client: merged, stop, startPresence, run, log };
}

// ADR-0125 D4 (task 2.3-T): the picture hook in the WhatsApp strategy — chunks first, then the PNGs; a render or
// send failure logs ONE line and never reaches the router.
describe('promptAndTurn — diagram pictures (ADR-0125 D4)', () => {
	const A = '```mermaid\ngraph TD\n  A-->B\n```';
	const PNG = (n: number): Uint8Array => new Uint8Array([0x89, 0x50, 0x4e, 0x47, n]);
	it('(1) one diagram, render ok → the chunk (with the pointer line) is sent BEFORE the photo; the result keeps its shape', async () => {
		const order: string[] = [];
		const { d, send, sendPhoto } = deps({ final: 'Here:\n\n' + A });
		d.out = {
			send: vi.fn(async (c: { text: string }) => { order.push('chunk:' + c.text); }),
			sendPlain: vi.fn(async () => {}),
			sendPhoto: vi.fn(async (p: Uint8Array) => { order.push('photo:' + p[4]); })
		};
		d.renderImage = vi.fn(async () => PNG(7));
		const r = await routeUpdate(msg({ text: 'draw it' }), d);
		expect(order).toEqual(['chunk:Here:\n\n📊 diagram — sent as a picture', 'photo:7']);
		expect(r).toMatchObject({ action: 'turn' });
		expect((r as { chunks: string[] }).chunks).toEqual(['Here:\n\n📊 diagram — sent as a picture']);
		expect(send).not.toHaveBeenCalled(); // only the recording seam was used
		expect(sendPhoto).not.toHaveBeenCalled();
	});
	it('(2) render throws → the chunk carries the SOURCE (no pointer), sendPhoto is never called, exactly one “diagram not rendered” line', async () => {
		const sent: string[] = [];
		const photos: Uint8Array[] = [];
		const { d, log } = deps({ final: 'Here:\n\n' + A });
		d.out = { send: vi.fn(async (c: { text: string }) => { sent.push(c.text); }), sendPlain: vi.fn(async () => {}), sendPhoto: vi.fn(async (p: Uint8Array) => { photos.push(p); }) };
		d.renderImage = vi.fn(async () => { throw new Error('Chrome could not be launched: no chrome'); });
		const r = await routeUpdate(msg({ text: 'draw it' }), d);
		expect(r).toMatchObject({ action: 'turn' });
		expect(sent).toEqual(['Here:\n\n```\ngraph TD\n  A-->B\n```']);
		expect(photos).toEqual([]);
		const lines = log.mock.calls.map((c) => String(c[0]));
		expect(lines.filter((l) => l.includes('diagram not rendered'))).toEqual(['[whatsapp-bot] diagram not rendered, source sent as text (Chrome could not be launched: no chrome)']);
	});
	it('(3) sendPhoto rejects → one “diagram picture not sent” line, the function still resolves with action turn', async () => {
		const { d, log } = deps({ final: A });
		d.out = { send: vi.fn(async () => {}), sendPlain: vi.fn(async () => {}), sendPhoto: vi.fn(async () => { throw new Error('connection closed'); }) };
		d.renderImage = vi.fn(async () => PNG(1));
		await expect(routeUpdate(msg({ text: 'draw it' }), d)).resolves.toMatchObject({ action: 'turn' });
		const lines = log.mock.calls.map((c) => String(c[0]));
		expect(lines.filter((l) => l.includes('not sent'))).toEqual(['[whatsapp-bot] diagram picture not sent (connection closed)']);
	});
	it('(4) empty final text → no sources → nothing rendered, nothing sent, picturePointers false path', async () => {
		const { d, sendPhoto, send } = deps({ final: '' });
		d.renderImage = vi.fn(async () => PNG(1));
		const r = await routeUpdate(msg({ text: 'go' }), d);
		expect(r).toMatchObject({ action: 'turn', chunks: [] });
		expect(d.renderImage).not.toHaveBeenCalled();
		expect(sendPhoto).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});
	it('(5) a reply with no diagram → chunks only, no render, no photo (byte-identical to before)', async () => {
		const { d, send, sendPhoto } = deps({ final: 'plain **reply**' });
		d.renderImage = vi.fn(async () => PNG(1));
		const r = await routeUpdate(msg({ text: 'hi' }), d);
		expect(r).toMatchObject({ action: 'turn', chunks: ['plain *reply*'] });
		expect(send).toHaveBeenCalledTimes(1);
		expect(sendPhoto).not.toHaveBeenCalled();
		expect(d.renderImage).not.toHaveBeenCalled();
	});
	it('(6) every new log line carries the WhatsApp prefix', async () => {
		const { d, log } = deps({ final: A });
		d.out = { send: vi.fn(async () => {}), sendPlain: vi.fn(async () => {}), sendPhoto: vi.fn(async () => { throw new Error('x'); }) };
		d.renderImage = vi.fn(async () => { throw new Error('y'); });
		await routeUpdate(msg({ text: 'draw' }), d);
		for (const l of log.mock.calls) expect(String(l[0])).toMatch(/^\[whatsapp-bot\] /);
	});
});

describe('router — the gate (W2 2.5-T, kept)', () => {
	it('fromMe echoes are ignored — nothing sent', async () => {
		const { d, send, sendPlain } = deps();
		expect(await routeUpdate(msg({ key: { remoteJid: OP, fromMe: true, id: 'm1' } }), d)).toEqual({ action: 'ignored' });
		expect(send).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
	});

	it('an unknown JID gets Not authorized. — and no DSI call — ONLY on a bot that says strangers: notAuthorized (ADR-0153 D1); the refusal is logged too', async () => {
		const { d, sendPlain, client, log } = deps({ settings: OLD_REPLY, chatId: '999@s.whatsapp.net' });
		const r = await routeUpdate(msg({ key: { remoteJid: '999@s.whatsapp.net', fromMe: false, id: 'm2' } }), d);
		expect(r).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(sendPlain).toHaveBeenCalledTimes(1);
		expect(sendPlain).toHaveBeenCalledWith(NOT_AUTHORIZED, { quote: { key: expect.objectContaining({ remoteJid: '999@s.whatsapp.net' }), message: { conversation: 'hi' } } });
		expect(log.mock.calls).toEqual([['[whatsapp-bot] private message ignored — sender not allowed (chat 999@s.whatsapp.net, sender 999@s.whatsapp.net, phone unknown)']]);
		expect(Object.values(client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	});

	it('PAIRING MODE (ADR-0153 D3): /id from a JID that is NOT on the allow-list is NOT answered on a silent bot — one log line names the sender instead, nothing sent, no DSI call', async () => {
		const { d, sendPlain, client, log } = deps({ chatId: '999@s.whatsapp.net' });
		const stranger = '999@s.whatsapp.net';
		const r = await routeUpdate(msg({ text: '/id', key: { remoteJid: stranger, fromMe: false, id: 'm3' } }), d);
		expect(r).toEqual({ action: 'ignored' });
		expect(sendPlain).not.toHaveBeenCalled();
		expect(log.mock.calls).toEqual([[privateRefusalLine(stranger, stranger, undefined)]]);
		expect(Object.values(client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	});

	it('PAIRING MODE: with an EMPTY allow-list nothing is answered — a prompt and /id are both silent on a silent bot; with strangers: notAuthorized both get the reply, never the ids', async () => {
		const pairing = { ...settings, allowJids: [] as string[] };
		const prompt = deps({ settings: pairing, chatId: OP });
		expect(await routeUpdate(msg({ text: 'do something' }), prompt.d)).toEqual({ action: 'ignored' });
		expect(prompt.sendPlain).not.toHaveBeenCalled();
		expect(prompt.log.mock.calls).toEqual([[privateRefusalLine(OP, OP, undefined)]]);
		const id = deps({ settings: pairing, chatId: OP });
		expect(await routeUpdate(msg({ text: '/id' }), id.d)).toEqual({ action: 'ignored' });
		expect(id.sendPlain).not.toHaveBeenCalled();
		const old = { ...pairing, strangers: 'notAuthorized' as const };
		const promptOld = deps({ settings: old, chatId: OP });
		expect(await routeUpdate(msg({ text: 'do something' }), promptOld.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(prompt.client.prompt).not.toHaveBeenCalled();
		const idOld = deps({ settings: old, chatId: OP }); // on a notAuthorized bot a stranger's /id gets the same reply, never the ids
		expect(await routeUpdate(msg({ text: '/id' }), idOld.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(idOld.sendPlain).toHaveBeenCalledWith(NOT_AUTHORIZED, expect.anything());
	});

	it('LID addressing (Live-Verify 2026-12-05): a DM whose remoteJid is <lid>@lid is admitted when the allow-list holds its remoteJidAlt (the phone-number JID) — and vice versa', async () => {
		const { d, sendPlain, client } = deps();
		const lid = '234436595560604@lid';
		const pn = OP; // '1@s.whatsapp.net' is on the list
		// allow-list holds the PN form; the wire carries the LID form + the PN in remoteJidAlt
		const r = await routeUpdate(msg({ text: '/status', key: { remoteJid: lid, remoteJidAlt: pn, fromMe: false, id: 'm9' } }), d);
		expect(r.action).toBe('reply');
		expect(r.action === 'reply' && r.text).not.toBe(NOT_AUTHORIZED);
		expect(sendPlain).toHaveBeenCalledWith(expect.not.stringContaining('Not authorized'), expect.anything());
		// and a LID that is on nobody's list is still refused
		const { d: d2, sendPlain: sp2 } = deps({ settings: OLD_REPLY }); // the old reply, opt-in (ADR-0153 D1)
		const r2 = await routeUpdate(msg({ text: '/status', key: { remoteJid: '999@lid', remoteJidAlt: '999@s.whatsapp.net', fromMe: false, id: 'm10' } }), d2);
		expect(r2).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(sp2).toHaveBeenCalledTimes(1);
		expect(client.createSession).not.toHaveBeenCalled();
	});

	it('LID self-DM (Live-Verify 2026-12-05): remoteJid EMPTY, the JID only in remoteJidAlt → the alt is the sender; admitted when listed', async () => {
		const { d, sendPlain } = deps();
		const r = await routeUpdate(msg({ text: '/status', key: { remoteJid: '', remoteJidAlt: OP, fromMe: false, id: 'm11' } }), d);
		expect(r.action).toBe('reply');
		expect(r.action === 'reply' && r.text).not.toBe(NOT_AUTHORIZED);
		expect(sendPlain).toHaveBeenCalledTimes(1);
	});

describe('allowJids accepts a bare phone number (operator decision 2026-12-05; ADR-0098 D3 amendment)', () => {
	it('normaliseJidEntry: bare digits (with +, spaces, dashes) → the PN JID; JIDs and junk pass through', () => {
		expect(normaliseJidEntry('6281211168915')).toBe('6281211168915@s.whatsapp.net');
		expect(normaliseJidEntry('+62 812-1116-8915')).toBe('6281211168915@s.whatsapp.net');
		expect(normaliseJidEntry('234436595560604@lid')).toBe('234436595560604@lid');
		expect(normaliseJidEntry('6289528015767:13@s.whatsapp.net')).toBe('6289528015767:13@s.whatsapp.net');
		expect(normaliseJidEntry('not a jid')).toBe('not a jid');
		expect(normaliseAllowJids(['6281211168915', '6281211168915@s.whatsapp.net', '6281211168915'])).toEqual(['6281211168915@s.whatsapp.net']);
	});

	it('isAllowedSender: one bare number admits the PN JID, the LID JID, and the empty-primary self-DM shape', () => {
		const list = normaliseAllowJids(['6281211168915']);
		expect(isAllowedSender('6281211168915@s.whatsapp.net', list)).toBe(true); // PN form
		expect(isAllowedSender('30159461683225@lid', list)).toBe(false); // an UNMAPPED lid is still refused — numbers only match numbers
		expect(isAllowedSender(undefined, list)).toBe(false);
		expect(isAllowedSender('6289528015767:13@s.whatsapp.net', list)).toBe(false); // the bot's own device id is not the operator
	});

	it('router: a self-DM with remoteJid empty and remoteJidAlt = the bare-number operator is admitted, no DSI prompt for /status', async () => {
		const { d, sendPlain, client } = deps({ settings: { ...settings, allowJids: normaliseAllowJids(['1']) } });
		const r = await routeUpdate(msg({ text: '/status', key: { remoteJid: '', remoteJidAlt: OP, fromMe: false, id: 'm12' } }), d);
		expect(r.action).toBe('reply');
		expect(r.action === 'reply' && r.text).not.toBe(NOT_AUTHORIZED);
		expect(sendPlain).toHaveBeenCalledTimes(1);
		expect(client.prompt).not.toHaveBeenCalled();
	});
});

	it('/id echoes the chat id and the sender JID, quoted to the message', async () => {
		const { d, sendPlain } = deps();
		const r = await routeUpdate(msg({ text: '/id' }), d);
		expect(r).toEqual({ action: 'reply', text: 'chat id: ' + OP + '\nyour id: ' + OP });
		expect(sendPlain).toHaveBeenCalledWith('chat id: ' + OP + '\nyour id: ' + OP, { quote: { key: expect.objectContaining({ id: 'm1' }), message: { conversation: 'hi' } } });
	});

	it('group with allowGroups=false is ignored; group on + no mention → ignored; group on + mention + a non-allow-listed sender → ignored silently', async () => {
		const g = (participant: string, mentions?: string[]) => msg({ key: { remoteJid: 'g@g.us', participant, fromMe: false, id: 'm3' }, ...(mentions ? { mentions } : {}) });
		const a = deps();
		expect(await routeUpdate(g(OP, [ME]), a.d)).toEqual({ action: 'ignored' });
		const b = deps({ settings: { ...settings, allowGroups: true } });
		expect(await routeUpdate(g(OP), b.d)).toEqual({ action: 'ignored' });
		const c = deps({ settings: { ...settings, allowGroups: true } });
		expect(await routeUpdate(g('999@s.whatsapp.net', [ME]), c.d)).toEqual({ action: 'ignored' });
		for (const x of [a, b, c]) {
			expect(x.send).not.toHaveBeenCalled();
			expect(x.sendPlain).not.toHaveBeenCalled();
		}
	});

	it('group on + mention + allow-listed sender → admitted: /id answers with the participant JID, to the group', async () => {
		const { d, sendPlain } = deps({ settings: { ...settings, allowGroups: true } });
		const key = { remoteJid: 'g@g.us', participant: OP, fromMe: false, id: 'm6' };
		expect(await routeUpdate(msg({ key, text: '/id', mentions: [ME] }), d)).toEqual({ action: 'reply', text: 'chat id: g@g.us\nyour id: ' + OP });
		expect(sendPlain).toHaveBeenCalledWith(expect.stringContaining(OP), { quote: { key, message: { conversation: 'hi' } } });
	});
});

describe('router — the turn (W3 3.3-T)', () => {
	it('a prompt with no session → createSession (in the chat cwd), then prompt, then the turn; the final text goes as chunks, the FIRST quoted, presence started and stopped', async () => {
		const { d, send, client, save, startPresence, stop, log } = deps({ final: '# Head\n\nBody *b*' });
		const r = await routeUpdate(msg({ text: 'what is the floor?' }), d);
		expect(client.createSession).toHaveBeenCalledWith(
			'~/agentic-ai'.replace('~', process.env['HOME'] ?? '~'),
			'bot-ops',
			'whatsapp'
		); // the whatsapp door, no preset configured (ADR-0104 D1/D3)
		expect(save).toHaveBeenCalledTimes(1);
		const prompt = vi.mocked(d.client.prompt);
		expect(prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'what is the floor?' });
		expect(startPresence).toHaveBeenCalledTimes(1);
		expect(r).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: ['*Head*\n\nBody _b_'] }); // *b* is Markdown italic → _b_
		expect(send).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[whatsapp-bot\] turn done: 1 chunk\(s\), \d+ chars from s-/));
		expect(send).toHaveBeenCalledWith({ text: '*Head*\n\nBody _b_' }, { quote: { key: expect.objectContaining({ id: 'm1' }), message: { conversation: 'hi' } } });
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it('an existing session is reused — no createSession', async () => {
		const { d, client } = deps({ map: { [keyOf(OP)]: { sessionId: 's-77', cwd: '/x' } } });
		await routeUpdate(msg({ text: 'again' }), d);
		expect(client.createSession).not.toHaveBeenCalled();
		expect(d.run).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's-77' }));
	});

	it('a long final splits into N chunks: every chunk sent, only the first quoted', async () => {
		const { d, send } = deps({ final: '**' + 'x'.repeat(4_500) + '**' });
		const r = await routeUpdate(msg({ text: 'go' }), d);
		expect(r.action).toBe('turn');
		if (r.action !== 'turn') return;
		expect(r.chunks.length).toBeGreaterThan(1);
		expect(send).toHaveBeenCalledTimes(r.chunks.length);
		expect(send.mock.calls[0]?.[1]).toHaveProperty('quote');
		for (const c of send.mock.calls.slice(1)) expect(c[1]).toEqual({});
	});

	it('onFinal with nothing (NO_REPLY case) sends NOTHING', async () => {
		const { d, send, sendPlain, stop, log } = deps({ final: '' });
		expect(await routeUpdate(msg({ text: 'silent' }), d)).toEqual({ action: 'turn', sessionId: expect.any(String), chunks: [] });
		expect(send).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
		expect(stop).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith(expect.stringMatching(/turn done: no reply text/));
	});

	it('ADR-0106 D1 — the baseline is read BEFORE the prompt: events(sessionId, LEDGER_HEAD) first, then prompt, then the turn with that since', async () => {
		const { d, client, run } = deps({ map: { [keyOf(OP)]: { sessionId: 's-77', cwd: '/x' } }, client: { events: vi.fn(async () => ({ ok: true as const, entries: [], lastSeq: 41, running: false, liveStream: null, pendingAnswers: [] })) } as unknown as RouterClient });
		await routeUpdate(msg({ text: 'again' }), d);
		const events = vi.mocked(d.client.events);
		const prompt = vi.mocked(d.client.prompt);
		expect(events).toHaveBeenCalledTimes(1);
		expect(events).toHaveBeenCalledWith('s-77', LEDGER_HEAD);
		expect(events.mock.invocationCallOrder[0]!).toBeLessThan(prompt.mock.invocationCallOrder[0]!); // the baseline precedes the receipt
		expect(prompt.mock.invocationCallOrder[0]!).toBeLessThan(run.mock.invocationCallOrder[0]!);
		expect(run).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's-77', since: 41 })); // the loop reads only the delta above it
	});

	it('ADR-0106 D2 — the turn never started: ONE line naming it (never "no reply text"), nothing sent, presence stopped', async () => {
		const { d, send, sendPlain, stop, log } = deps({ map: { [keyOf(OP)]: { sessionId: 's-77', cwd: '/x' } }, outcome: 'never-started' });
		expect(await routeUpdate(msg({ text: 'anyone?' }), d)).toEqual({ action: 'turn', sessionId: 's-77', chunks: [] });
		expect(send).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
		expect(stop).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith(`[whatsapp-bot] the agent did not start within ${ARM_TIMEOUT_MS / 1000} s — nothing was sent from s-77`);
		expect(log).not.toHaveBeenCalledWith(expect.stringMatching(/no reply text/));
	});

	it('presence stops even when the turn throws', async () => {
		const { d, stop } = deps();
		d.run = vi.fn(async () => { throw new Error('socket died'); });
		await expect(routeUpdate(msg({ text: 'x' }), d)).rejects.toThrow('socket died');
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it('a TEXT prompt refused with session/attachment-invalid (MODEL_DOES_NOT_SUPPORT_IMAGES) → REJECTS with that error; nothing says busy; no presence, no run (ADR-0110 D4)', async () => {
		const { err } = await refusedPrompt(new DsiClientError(502, 'session/attachment-invalid', 'Model "m" does not support image input.', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' }));
		expect(err).toMatchObject({ status: 502, code: 'session/attachment-invalid' });
	});

	it('session/not-found on prompt → rejects, nothing said', async () => {
		const { err } = await refusedPrompt(new DsiClientError(502, 'session/not-found', 'gone'));
		expect(err.message).toBe('DSI 502 session/not-found: gone');
	});

	it('host-unreachable on 503 → rejects, nothing said (a non-2xx status alone is not busy)', async () => {
		const { err } = await refusedPrompt(new DsiClientError(503, 'host-unreachable', 'down'));
		expect(err.message).toBe('DSI 503 host-unreachable: down');
	});

/** Drives a text prompt whose `prompt` rejects with `err`; asserts nothing was said and no turn began; returns the spies. */
async function refusedPrompt(err: DsiClientError) {
	const { d, send, sendPlain, startPresence, run, client } = deps();
	Object.assign(client, { prompt: vi.fn(async () => { throw err; }) });
	d.client = client as unknown as RouterClient;
	const p = routeUpdate(msg({ text: 'x' }), d);
	await expect(p).rejects.toBe(err);
	expect(send).not.toHaveBeenCalled();
	expect(sendPlain).not.toHaveBeenCalledWith(expect.stringMatching(/busy/));
	expect(sendPlain).not.toHaveBeenCalled();
	expect(startPresence).not.toHaveBeenCalled();
	expect(run).not.toHaveBeenCalled();
	return { send, sendPlain, startPresence, run, err };
}

	it('session/agent-busy on prompt → one honest line, no turn, no presence', async () => {
		const { d, sendPlain, startPresence, client } = deps();
		const { DsiClientError } = await import('@deepseek-insight/chat-bridge/dsi-client.ts');
		Object.assign(client, { prompt: vi.fn(async () => { throw new DsiClientError(502, 'session/agent-busy', 'busy'); }) });
		d.client = client as unknown as RouterClient;
		const r = await routeUpdate(msg({ text: 'x' }), d);
		expect(r).toEqual({ action: 'reply', text: 'The agent is busy — try again shortly, or /cancel.' });
		expect(sendPlain).toHaveBeenCalledTimes(1);
		expect(startPresence).not.toHaveBeenCalled();
	});
});

describe('router — media (W4 4.1-T, ADR-0098 D7)', () => {
	const mediaMsg = (message: Record<string, unknown>, text = '') => msg({ text, message });

	it('a photo with a caption → prompt.images[0] (base64) + the caption; nothing landed', async () => {
		const dl = vi.fn(async () => Buffer.from('abcd'));
		const { d } = deps({ downloadMediaMessage: dl });
		await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg', caption: 'what is this?' } }), d);
		expect(dl).toHaveBeenCalledTimes(1);
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'what is this?', images: [{ mediaType: 'image/jpeg', data: Buffer.from('abcd').toString('base64'), name: expect.stringMatching(/^image-/) }] });
		expect(d.client.file).not.toHaveBeenCalled();
	});

	it('a PDF → landed through the file route, and the prompt is prefixed Attached files: (R3: the shared .telegram-inbox)', async () => {
		const { d } = deps({ downloadMediaMessage: async () => Buffer.from('%PDF') });
		await routeUpdate(mediaMsg({ documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf' } }, 'review'), d);
		expect(d.client.file).toHaveBeenCalledWith(expect.any(String), { name: 'spec.pdf', mediaType: 'application/pdf', data: Buffer.from('%PDF').toString('base64') });
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'Attached files:\n- /ws/.telegram-inbox/2026-12-05T01-00-00-000Z/spec.pdf\n\nreview' });
	});

	it('a document too large → not downloaded, and the agent is told in the prompt', async () => {
		const dl = vi.fn(async () => Buffer.from('x'));
		const { d } = deps({ downloadMediaMessage: dl });
		await routeUpdate(mediaMsg({ documentMessage: { fileName: 'big.zip', fileLength: 21 * 1024 * 1024 } }, ''), d);
		expect(dl).not.toHaveBeenCalled();
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: expect.stringMatching(/^"big\.zip" is too large \(21 MB, cap 20 MB\) — not attached$/) });
	});

	it('the downloader is handed the WHOLE message: .key equal to the message key, .message the identical content object (ADR-0110 D1)', async () => {
		const dl = vi.fn(async (_media: InboundMedia, _full: Record<string, unknown>) => Buffer.from('abcd'));
		const content = { imageMessage: { mimetype: 'image/jpeg', caption: 'what is this?' } };
		const { d } = deps({ downloadMediaMessage: dl });
		await routeUpdate(mediaMsg(content), d);
		expect(dl).toHaveBeenCalledTimes(1);
		const full = dl.mock.calls[0]?.[1] as unknown;
		expect(full).toEqual({ key: KEY, message: content });
		expect((full as { message: unknown }).message).toBe(content);
	});

	it('a failed download (Boom: output.statusCode 400, data.message = { imageMessage }) → the prompt note is byte-identical to today, and ONE log line carries status, message and keys (ADR-0110 D8)', async () => {
		const err = Object.assign(new Error('No message present'), { output: { statusCode: 400 }, data: { message: { imageMessage: {} } } });
		const { d, log } = deps({ downloadMediaMessage: async () => { throw err; } });
		const r = await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }, 'look'), d);
		expect(r.action).toBe('turn');
		const promptMock = d.client.prompt as unknown as { mock: { calls: unknown[][] } };
		expect(promptMock.mock.calls[0]?.[1]).toEqual({ text: expect.stringMatching(/^look\n\n"image-\d{4}-[^"]+" could not be downloaded \(No message present\)$/) });
		const text = (promptMock.mock.calls[0]?.[1] as { text: string }).text;
		expect(text).toMatch(/^look\n\n"image-\d{4}-[^"]+" could not be downloaded \(No message present\)$/);
		const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('media:'));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/^\[whatsapp-bot\] media: image-\d{4}-\S+ — 400 No message present keys=imageMessage$/);
	});

	it('a successful download → log is never called with a media: line', async () => {
		const { d, log } = deps({ downloadMediaMessage: async () => Buffer.from('abcd') });
		await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }, 'see'), d);
		expect(d.client.prompt).toHaveBeenCalledTimes(1);
		expect(log.mock.calls.some((c) => String(c[0]).includes('media:'))).toBe(false);
	});

	it('no downloader configured → media is noted, never fetched, and the turn still runs', async () => {
		const { d } = deps();
		await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }), d);
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'media is not supported on this bot' });
	});
});

describe('router — the model cannot read images: keep the photo, ask once more (ADR-0110 D5–D7)', () => {
		const mediaMsg = (message: Record<string, unknown>, text = '') => msg({ text, message });
		const INK = Buffer.from('abcd');
		const PATH = "/ws/.telegram-inbox/2026-12-05T01-00-00-000Z/";
		const BUSY = 'The agent is busy — try again shortly, or /cancel.';

		/** A router whose first prompt is refused with the model refusal; the retry is accepted, or refused with `retryErr`. */
		function fallback(over: Parameters<typeof deps>[0] = {}, retryErr?: DsiClientError) {
			const h = deps({ downloadMediaMessage: async () => INK, ...over });
			const refusal = new DsiClientError(502, 'session/attachment-invalid', 'Model "m" does not support image input.', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });
			const prompt = vi.fn(async () => {
				if (prompt.mock.calls.length === 1) throw refusal;
				if (prompt.mock.calls.length === 2 && retryErr) throw retryErr;
				return { accepted: true };
			});
			Object.assign(h.client, { prompt });
			h.d.client = h.client as unknown as RouterClient;
			return h;
		}
		const said = (sendPlain: { mock: { calls: unknown[][] } }) => sendPlain.mock.calls.map((c) => String(c[0]));
		type PromptCalls = { mock: { calls: [string, { text: string } & Record<string, unknown>][]; invocationCallOrder: number[] } };
		type FileMock = { mock: { calls: [string, { name: string }][]; invocationCallOrder: number[] } };
		const LINE1 = "The model can't read images, so I've attached the photo as a file for the agent instead.";
		const LINE_FAIL = "The model can't read images, and saving the photo as a file failed — it could not be passed on.";
		const second = (client: unknown) => (client as PromptCalls).mock.calls[1]?.[1];

		it('(a) a photo, NO caption → one file call, the line, and the second prompt is paths + line with NO images key', async () => {
			const { d, sendPlain, client } = fallback();
			const r = await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }), d);
			expect(r.action).toBe('turn');
			expect(client.file).toHaveBeenCalledTimes(1);
			expect(client.file).toHaveBeenCalledWith(expect.any(String), { name: expect.stringMatching(/^image-\d{4}-.*\.bin$/), mediaType: 'image/jpeg', data: INK.toString('base64') });
			expect(said(sendPlain)).toEqual([LINE1]);
			expect(said(sendPlain)[0]).toMatch(/model can't read images/i);
			expect(said(sendPlain)[0]).toContain('the photo');
			const name = (client.file as unknown as FileMock).mock.calls[0]?.[1].name;
			expect(second(client.prompt)).toEqual({ text: 'Attached files:\n- ' + PATH + name + '\n\n' + LINE1 });
			expect(client.prompt).toHaveBeenCalledTimes(2);
		});

		it('(b) a photo with the caption `what is this?` → block, then the caption, then the line', async () => {
			const { d, client } = fallback();
			// on the wire a captioned photo carries its caption on the media only (the message text is empty)
			await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg', caption: 'what is this?' } }), d);
			const name = (client.file as unknown as FileMock).mock.calls[0]?.[1].name;
			expect(second(client.prompt)).toEqual({ text: 'Attached files:\n- ' + PATH + name + '\n\nwhat is this?\n\n' + LINE1 });
		});

		it('(c) photo + a PDF in one message → file called exactly TWICE in total (PDF before, image after) and ONE block, PDF then image', async () => {
			const { d, client, log } = fallback();
			await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' }, documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf' } }, 'review'), d);
			const files = (client.file as unknown as FileMock).mock;
			const prompts = (client.prompt as unknown as PromptCalls).mock;
			expect(files.calls).toHaveLength(2);
			expect(files.calls.map((c) => c[1].name)[0]).toBe('spec.pdf');
			expect(files.calls.map((c) => c[1].name)[1]).toMatch(/^image-/);
			expect(files.invocationCallOrder[0] ?? 0).toBeLessThan(prompts.invocationCallOrder[0] ?? 0);
			expect(files.invocationCallOrder[1] ?? 0).toBeGreaterThan(prompts.invocationCallOrder[0] ?? 0);
			expect(second(client.prompt)).toEqual({ text: 'Attached files:\n- ' + PATH + 'spec.pdf\n- ' + PATH + files.calls[1]?.[1].name + '\n\nreview\n\n' + LINE1 });
			expect(log.mock.calls.some((c) => String(c[0]).includes('media:'))).toBe(false);
		});

		it('(d) a photo AND an image-typed document (a.png) — the most one message carries — with one landing refused → `1 of 2`, one path in the retry', async () => {
			const { d, client, sendPlain } = fallback();
			const file = vi.fn(async (_s: string, input: { name: string }) => {
				if (input.name === 'a.png') throw new Error('route down');
				return { ok: true, path: PATH + input.name };
			});
			Object.assign(client, { file });
			await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' }, documentMessage: { mimetype: 'image/png', fileName: 'a.png' } }), d);
			expect(file).toHaveBeenCalledTimes(2);
			expect(said(sendPlain)).toEqual(["The model can't read images, so I've attached 1 of 2 as files for the agent instead."]);
			const text = second(client.prompt)?.text ?? '';
			expect(text.match(/^- .+$/gm)).toHaveLength(1);
			expect(text).toContain(PATH + 'image-');
		});

		it('(e) file rejects, no caption → prompt called exactly ONCE, ONE reply, the line says the save failed', async () => {
			const { d, client, sendPlain, run } = fallback();
			const file = vi.fn(async () => { throw new Error('route down'); });
			Object.assign(client, { file });
			const r = await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }), d);
			expect(client.prompt).toHaveBeenCalledTimes(1);
			expect(r).toEqual({ action: 'reply', text: LINE_FAIL });
			expect(said(sendPlain)).toEqual([LINE_FAIL]);
			expect(run).not.toHaveBeenCalled();
		});

		it('(f) file rejects, caption present → the retry is the caption + the failed-save line', async () => {
			const { d, client } = fallback();
			const file = vi.fn(async () => { throw new Error('route down'); });
			Object.assign(client, { file });
			await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }, 'what is this?'), d);
			expect(client.prompt).toHaveBeenCalledTimes(2);
			expect(second(client.prompt)).toEqual({ text: 'what is this?\n\n' + LINE_FAIL });
		});

		it('(g) the retry is refused busy → TWO replies (the line, then the busy line); run not called', async () => {
			const { d, client, sendPlain, run, stop } = fallback({}, new DsiClientError(502, 'session/agent-busy', 'busy'));
			const r = await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }, 'see'), d);
			expect(r).toEqual({ action: 'reply', text: BUSY });
			expect(said(sendPlain)).toEqual([LINE1, BUSY]);
			expect(client.prompt).toHaveBeenCalledTimes(2);
			expect(run).not.toHaveBeenCalled();
			expect(stop).not.toHaveBeenCalled();
		});

		it('(h) the retry is refused session/not-found → rejects with that error (after the line)', async () => {
			const { d, sendPlain, run } = fallback({}, new DsiClientError(502, 'session/not-found', 'gone'));
			await expect(routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }), d)).rejects.toThrow('DSI 502 session/not-found: gone');
			expect(said(sendPlain)).toEqual([LINE1]);
			expect(run).not.toHaveBeenCalled();
		});

		it('(i) the ledger baseline is RE-READ: events is asked for LEDGER_HEAD TWICE before run (ADR-0106 D1)', async () => {
			const { d, client, run } = fallback();
			await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }, 'see'), d);
			const events = client.events as unknown as { mock: { calls: [string, number][]; invocationCallOrder: number[] } };
			expect(events.mock.calls.filter((c) => c[1] === LEDGER_HEAD)).toHaveLength(2);
			expect(events.mock.invocationCallOrder[1] ?? 0).toBeGreaterThan((client.prompt as unknown as PromptCalls).mock.invocationCallOrder[0] ?? 0);
			expect(events.mock.invocationCallOrder[1] ?? 0).toBeLessThan(run.mock.invocationCallOrder[0] ?? 0);
		});

		it('(j) a TEXT-only prompt refused with the model reason still rejects — file is never called, the fallback is not entered', async () => {
			const { d, client } = fallback();
			await expect(routeUpdate(msg({ text: 'plain' }), d)).rejects.toThrow('does not support image input');
			expect(client.file).not.toHaveBeenCalled();
			expect(client.prompt).toHaveBeenCalledTimes(1);
		});

		it('(k) order: file runs BEFORE the line is sent — the line reports the landing result', async () => {
			const { d, client, sendPlain } = fallback();
			await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }), d);
			const fileAt = (client.file as unknown as FileMock).mock.invocationCallOrder[0];
			expect(fileAt).toBeDefined();
			expect(fileAt).toBeLessThan(sendPlain.mock.invocationCallOrder[0] ?? 0);
		});
});

describe('router — the commands (W3 3.3-T, ADR-0090 D4/D8 + ADR-0092 D4)', () => {
	it('/new creates a session in the current cwd, saves the map, replies', async () => {
		const { d, client, save, sendPlain, map } = deps({ map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(msg({ text: '/new' }), d)).toEqual({ action: 'reply', text: 'new session in /w' });
		expect(client.createSession).toHaveBeenCalledWith('/w', 'bot-ops', 'whatsapp');
		expect(save).toHaveBeenCalled();
		expect(d.map[keyOf(OP)]?.sessionId).toBe('s-/w');
	});

	it('/ws sets the cwd only (never moves a live session); bare /ws prints usage', async () => {
		const { d, map, sendPlain } = deps({ map: { [keyOf(OP)]: { sessionId: 's-live', cwd: '/old' } } });
		expect(await routeUpdate(msg({ text: '/ws /new/dir' }), d)).toEqual({ action: 'reply', text: 'workspace set to /new/dir — applies to /new' });
		expect(d.map[keyOf(OP)]).toEqual({ sessionId: 's-live', cwd: '/new/dir', dtime: expect.any(String), crid: 'm1' });
		await routeUpdate(msg({ text: '/ws' }), d);
		expect(sendPlain).toHaveBeenLastCalledWith('usage: /ws <path>  (current: /new/dir)', expect.anything());
	});

	it('/status: no session → say so; with a session → running: <bool>', async () => {
		const { d, sendPlain, client } = deps();
		await routeUpdate(msg({ text: '/status' }), d);
		expect(sendPlain).toHaveBeenLastCalledWith('no session yet — send a message or /new', expect.anything());
		Object.assign(client, { events: vi.fn(async () => ({ entries: [], lastSeq: 0, running: true, pendingAnswers: [] })) });
		const e = deps({ map: { [keyOf(OP)]: { sessionId: 's-1', cwd: '/w' } }, client: client as unknown as RouterClient });
		await routeUpdate(msg({ text: '/status' }), e.d);
		expect(e.sendPlain).toHaveBeenLastCalledWith('running: true', expect.anything());
		expect(client.events).toHaveBeenCalledWith('s-1', -1);
	});

	it('/cancel calls cancel and reports accepted / nothing to cancel; no session → say so', async () => {
		const cancel = vi.fn(async () => ({ ok: true, accepted: true }));
		const a = deps({ map: { [keyOf(OP)]: { sessionId: 's-1', cwd: '/w' } }, client: { cancel } as unknown as RouterClient });
		expect(await routeUpdate(msg({ text: '/cancel' }), a.d)).toEqual({ action: 'reply', text: 'cancel sent' });
		expect(cancel).toHaveBeenCalledWith('s-1');
		const b = deps({ map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(msg({ text: '/cancel' }), b.d)).toEqual({ action: 'reply', text: 'no session yet' });
	});

	it('/skills bare → the catalog list (a lazy session first); an unknown skill → one line', async () => {
		const catalog = vi.fn(async () => ({ ok: true as const, commands: [], skills: [{ name: 'dsi-ports', description: 'Ports.\nmore', whenToUse: 'x', modelInvocable: true }] }));
		const { d, sendPlain, client } = deps({ client: { catalog } as unknown as RouterClient });
		await routeUpdate(msg({ text: '/skills' }), d);
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(catalog).toHaveBeenCalledWith('s-' + join(process.env['HOME'] ?? '', 'agentic-ai'));
		expect(client.createSession).toHaveBeenCalledWith(join(process.env['HOME'] ?? '', 'agentic-ai'), 'bot-ops', 'whatsapp'); // the lazy /skills create says its door too
		expect(sendPlain).toHaveBeenLastCalledWith('/dsi-ports — Ports.', expect.anything());
		await routeUpdate(msg({ text: '/skills nope' }), d);
		expect(sendPlain).toHaveBeenLastCalledWith('unknown skill — /skills to list', expect.anything());
	});

	// ADR-0104 D3: with `whatsapp.agentPreset` set, every create (first prompt, /new, lazy /skills) carries it AND the door.
	it('with agentPreset in the settings fixture all three create sites send (cwd, bot-ops, whatsapp)', async () => {
		const a = deps({ settings: { ...settings, agentPreset: 'bot-ops' } });
		await routeUpdate(msg({ text: 'hello' }), a.d);
		expect(a.client.createSession).toHaveBeenCalledWith(join(process.env['HOME'] ?? '', 'agentic-ai'), 'bot-ops', 'whatsapp');
		const b = deps({ settings: { ...settings, agentPreset: 'bot-ops' }, map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(msg({ text: '/new' }), b.d)).toEqual({ action: 'reply', text: 'new session in /w' });
		expect(b.client.createSession).toHaveBeenCalledWith('/w', 'bot-ops', 'whatsapp');
		const c = deps({ settings: { ...settings, agentPreset: 'bot-ops' }, client: { catalog: vi.fn(async () => ({ ok: true as const, commands: [], skills: [] })) } as unknown as RouterClient });
		await routeUpdate(msg({ text: '/skills' }), c.d);
		expect(c.client.createSession).toHaveBeenCalledWith(join(process.env['HOME'] ?? '', 'agentic-ai'), 'bot-ops', 'whatsapp');
	});

	it('/skills dsi-ports → a prompt with /dsi-ports and a turn; a bare /dsi-ports is the unknown-command hint, NOT a prompt (ADR-0092 D4)', async () => {
		const catalog = vi.fn(async () => ({ ok: true as const, commands: [], skills: [{ name: 'dsi-ports', description: 'Ports', modelInvocable: true }] }));
		const { d, run, sendPlain } = deps({ map: { [keyOf(OP)]: { sessionId: 's-9', cwd: '/w' } }, client: { catalog } as unknown as RouterClient, final: 'ports!' });
		expect(await routeUpdate(msg({ text: '/skills dsi-ports' }), d)).toMatchObject({ action: 'turn' });
		expect(vi.mocked(d.client.prompt)).toHaveBeenCalledWith('s-9', { text: '/dsi-ports' });
		expect(run).toHaveBeenCalledTimes(1);
		await routeUpdate(msg({ text: '/dsi-ports' }), d);
		expect(sendPlain).toHaveBeenLastCalledWith(unknownCommandHint(), expect.anything());
		expect(run).toHaveBeenCalledTimes(1);
	});

	it('/N answers the first pending question; nothing pending → nothing to answer', async () => {
		const respond = vi.fn(async () => ({ ok: true, accepted: true }));
		const pending = [{ rpcId: 'r1', kind: 'question', body: { questions: [{ id: 'q', options: [{ label: 'Yes' }, { label: 'No' }] }] } }];
		const events = vi.fn(async () => ({ entries: [], lastSeq: 0, running: false, pendingAnswers: pending }));
		const { d, sendPlain } = deps({ map: { [keyOf(OP)]: { sessionId: 's-1', cwd: '/w' } }, client: { respond, events } as unknown as RouterClient });
		expect(await routeUpdate(msg({ text: '/2' }), d)).toEqual({ action: 'reply', text: 'answered: No' });
		expect(respond).toHaveBeenCalledWith('s-1', 'r1', { answers: [{ id: 'q', selected: ['No'] }] });
		await routeUpdate(msg({ text: '/5' }), d);
		expect(sendPlain).toHaveBeenLastCalledWith(NOTHING_TO_ANSWER, expect.anything());
	});
});

// ─── ADR-0105 The Second Number — W2 2.2-T / 2.4-T ───────────────────────────
describe('/new [--coder] on WhatsApp (ADR-0104 D5 → ADR-0105 D10)', () => {
	it('/new → createSession once with the chat\'s cwd, the bot\'s preset and the whatsapp door; the reply names the cwd', async () => {
		const { d, client, map } = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops', privateMessage: 'allow', strangers: 'silent' }, map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(msg({ text: '/new' }), d)).toEqual({ action: 'reply', text: 'new session in /w' });
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.createSession).toHaveBeenCalledWith('/w', 'bot-ops', 'whatsapp');
		expect(d.map[keyOf(OP)]).toEqual({ sessionId: 's-/w', cwd: '/w', dtime: expect.any(String), crid: 'm1' }); // the record stores no preset
	});

	it('/new --coder → the preset argument is bot-coder; the map record has no preset field', async () => {
		const { d, client, map } = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops', privateMessage: 'allow', strangers: 'silent' }, map: { [keyOf(OP)]: { sessionId: 's-old', cwd: '/w' } } });
		await routeUpdate(msg({ text: '/new --coder' }), d);
		expect(client.createSession).toHaveBeenCalledWith('/w', 'bot-coder', 'whatsapp');
		expect(JSON.stringify(d.map[keyOf(OP)])).not.toMatch(/preset/);
		void map;
	});

	it('/new foo → the reply is "usage: /new [--coder]"; no create, the map unchanged', async () => {
		const { d, client, sendPlain, save, map } = deps({ map: { [keyOf(OP)]: { sessionId: 's-keep', cwd: '/w' } } });
		expect(await routeUpdate(msg({ text: '/new foo' }), d)).toEqual({ action: 'reply', text: 'usage: /new [--coder]' });
		expect(sendPlain).toHaveBeenLastCalledWith('usage: /new [--coder]', expect.anything());
		expect(client.createSession).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(d.map[keyOf(OP)]).toEqual({ sessionId: 's-keep', cwd: '/w', dtime: null, crid: null });
	});

	// ADR-0108 D2/D3 (W1 1.3-T): the reader's default never shadows a flag, and is never an empty preset.
	it('a bot with NO agentPreset (read from a settings file): a bare /new creates with (cwd, bot-std, whatsapp); the chat map stores no preset', async () => {
		const a = readDeps(BARE_YAML, { map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		await routeUpdate(msg({ text: '/new' }), a.d);
		expect(a.client.createSession).toHaveBeenCalledTimes(1);
		expect(a.client.createSession).toHaveBeenCalledWith('/w', 'bot-std', 'whatsapp');
		expect(a.d.map[keyOf(OP)]).toEqual({ sessionId: 's-/w', cwd: '/w', dtime: expect.any(String), crid: 'm1' });
		expect(JSON.stringify(a.d.map[keyOf(OP)])).not.toMatch(/preset/);
	});

	it('a bot with NO agentPreset (read from a settings file): /new --coder creates with (cwd, bot-coder, whatsapp)', async () => {
		const b = readDeps(BARE_YAML, { map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		await routeUpdate(msg({ text: '/new --coder' }), b.d);
		expect(b.client.createSession).toHaveBeenCalledTimes(1);
		expect(b.client.createSession).toHaveBeenCalledWith('/w', 'bot-coder', 'whatsapp');
	});

	it('a bot with NO agentPreset (read from a settings file): /new foo answers the usage line and creates nothing', async () => {
		const c = readDeps(BARE_YAML, { map: { [keyOf(OP)]: { sessionId: 's-keep', cwd: '/w' } } });
		expect(await routeUpdate(msg({ text: '/new foo' }), c.d)).toEqual({ action: 'reply', text: 'usage: /new [--coder]' });
		expect(c.client.createSession).not.toHaveBeenCalled();
		expect(c.save).not.toHaveBeenCalled();
		expect(c.d.map[keyOf(OP)]).toEqual({ sessionId: 's-keep', cwd: '/w', dtime: null, crid: null });
	});

	it('the first-message create on a bot with NO agentPreset carries bot-std too (three sites, one reader)', async () => {
		const f = readDeps(BARE_YAML);
		await routeUpdate(msg({ text: 'hello' }), f.d);
		expect(f.client.createSession).toHaveBeenCalledWith(join(process.env['HOME'] ?? '', 'agentic-ai'), 'bot-std', 'whatsapp');
	});

	it('a bot with a configured cwd → every create uses it, not the chat map\'s (ADR-0105 A6)', async () => {
		const { d, client } = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops', cwd: '/srv/sales', privateMessage: 'allow', strangers: 'silent' }, map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		await routeUpdate(msg({ text: '/new' }), d);
		expect(client.createSession).toHaveBeenCalledWith('/srv/sales', 'bot-ops', 'whatsapp');
		await routeUpdate(msg({ text: 'hello' }), d); // the first-message create too
		expect(client.createSession).toHaveBeenLastCalledWith('/srv/sales', 'bot-ops', 'whatsapp');
	});
});

describe('one bot per number: each bot answers only its OWN allow-list (ADR-0105 D3/A6)', () => {
	it('a sender on bot A\'s list and not bot B\'s is refused under B and answered under A', async () => {
		const a = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops', privateMessage: 'allow', strangers: 'silent' } });
		const b = deps({ settings: { allowJids: ['9@s.whatsapp.net'], allowGroups: false, agentPreset: 'bot-ops', privateMessage: 'allow', strangers: 'notAuthorized' } }); // the old reply, opt-in
		expect(await routeUpdate(msg({ text: 'hello' }), b.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(b.client.createSession).not.toHaveBeenCalled();
		expect(b.client.prompt).not.toHaveBeenCalled();
		expect((await routeUpdate(msg({ text: 'hello' }), a.d)).action).toBe('turn');
		expect(a.client.createSession).toHaveBeenCalledTimes(1);
		// /id answers a LISTED sender on every bot, and nobody else under B (ADR-0153 D3)
		expect((await routeUpdate(msg({ text: '/id' }), a.d)).action).toBe('reply');
		expect(await routeUpdate(msg({ text: '/id' }), b.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED }); // the old reply, never the ids
		expect(b.sendPlain).toHaveBeenCalledTimes(2); // hello's and /id's Not authorized. — the ids were never sent
	});
});

// ─── ADR-0112 The Second Name — W1 1.1-T: the gate answers to either of the bot's names ────
// Synthetic names only (BC-12): this bot's LID is '999:2@lid' as the pairing file writes it, bare '999@lid' as a mention arrives; another bot is '888@lid'.
import { isMentioned } from '../src/index.ts';

const PHONE = '777:5@s.whatsapp.net'; // this bot's phone identity, device suffix as the socket reports it
const MY_LID = '999:2@lid';
const OTHER_BOT_LID = '888@lid';

describe('router — ADR-0112 The Second Name (W1 1.1-T)', () => {
	const g = (mentions: string[] | undefined, participant = OP) => msg({ text: 'woi', key: { remoteJid: 'g@g.us', participant, fromMe: false, id: 'm-s' }, ...(mentions ? { mentions } : {}) });
	/** A group-enabled bot that knows both of its names; `over` replaces one fact per case. */
	const named = (over: Partial<Parameters<typeof routeUpdate>[1]> = {}) => deps({ settings: { ...settings, allowGroups: true }, chatId: 'g@g.us', me: PHONE, meLid: MY_LID, ...over }); // chatId is remoteJid, as main() passes it

	it('AC1 — a mention of the bare LID (999@lid) against meLid 999:2@lid admits: the session is created', async () => {
		const { d, client } = named();
		expect(await routeUpdate(g(['999@lid']), d)).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: [] });
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.prompt).toHaveBeenCalledTimes(1);
	});

	it('AC2 — the same, with the file\'s own spelling of the LID (999:2@lid) in the mention: admitted', async () => {
		const { d, client } = named();
		expect((await routeUpdate(g([MY_LID]), d)).action).toBe('turn');
		expect(client.createSession).toHaveBeenCalledTimes(1);
	});

	it('AC3 — the same, with the phone identity in the mention (with or without its device suffix): admitted, as today', async () => {
		for (const spelling of ['777@s.whatsapp.net', PHONE]) {
			const { d, client } = named();
			expect((await routeUpdate(g([spelling]), d)).action).toBe('turn');
			expect(client.createSession).toHaveBeenCalledTimes(1);
		}
	});

	it('several names mentioned, one of them this bot by its LID: admitted', async () => {
		const { d, client } = named();
		expect((await routeUpdate(g([OTHER_BOT_LID, '999@lid', '555@lid']), d)).action).toBe('turn');
		expect(client.createSession).toHaveBeenCalledTimes(1);
	});

	it('AC4 — a mention of ANOTHER bot\'s LID (888@lid): ignored, exactly one log line saying not mentioned, nothing sent, no DSI call', async () => {
		const { d, send, sendPlain, log, client } = named();
		expect(await routeUpdate(g([OTHER_BOT_LID]), d)).toEqual({ action: 'ignored' });
		expect(log.mock.calls).toEqual([['[whatsapp-bot] group message ignored — not mentioned (chat g@g.us, sender ' + OP + ')']]);
		expect(send).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
		expect(Object.values(client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	});

	it('AC5 — meLid undefined: a LID mention is ignored with not mentioned; a phone-identity mention is still admitted (D5)', async () => {
		const a = named({ meLid: undefined });
		expect(await routeUpdate(g(['999@lid']), a.d)).toEqual({ action: 'ignored' });
		expect(a.log.mock.calls).toEqual([['[whatsapp-bot] group message ignored — not mentioned (chat g@g.us, sender ' + OP + ')']]);
		expect(a.send).not.toHaveBeenCalled();
		expect(a.sendPlain).not.toHaveBeenCalled();
		const b = named({ meLid: undefined });
		expect((await routeUpdate(g(['777@s.whatsapp.net']), b.d)).action).toBe('turn');
		expect(b.client.createSession).toHaveBeenCalledTimes(1);
	});

	it('AC6 — allowGroups off with a valid mention: ignored with groups off (the first failed question wins)', async () => {
		const { d, send, sendPlain, log, client } = named({ settings: { ...settings, allowGroups: false } });
		expect(await routeUpdate(g(['999@lid'], '999@s.whatsapp.net'), d)).toEqual({ action: 'ignored' });
		expect(log.mock.calls).toEqual([['[whatsapp-bot] group message ignored — groups off (chat g@g.us, sender 999@s.whatsapp.net)']]);
		expect(send).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
		expect(Object.values(client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	});

	it('AC7 — a valid mention from a sender NOT on the allow-list: ignored with sender not allowed; the chat stays silent', async () => {
		const { d, send, sendPlain, log, client } = named();
		expect(await routeUpdate(g(['999@lid'], '999@s.whatsapp.net'), d)).toEqual({ action: 'ignored' });
		expect(log.mock.calls).toEqual([['[whatsapp-bot] group message ignored — sender not allowed (chat g@g.us, sender 999@s.whatsapp.net)']]);
		expect(send).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
		expect(Object.values(client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	});

	it('AC8 — every refusal of AC4, AC5, AC6 and AC7: exactly ONE deps.log call, carrying the chat id and the sender; send and sendPlain never called', async () => {
		const cases: Array<[string, ReturnType<typeof named>, Parameters<typeof g>[0], string]> = [
			['AC4', named(), [OTHER_BOT_LID], 'not mentioned'],
			['AC5', named({ meLid: undefined }), ['999@lid'], 'not mentioned'],
			['AC6', named({ settings: { ...settings, allowGroups: false } }), ['999@lid'], 'groups off'],
			['AC7', named(), ['999@lid'], 'sender not allowed']
		];
		for (const [ac, x, mentions, reason] of cases) {
			const sender = ac === 'AC7' ? '999@s.whatsapp.net' : OP;
			expect(await routeUpdate(g(mentions, sender), x.d), ac).toEqual({ action: 'ignored' });
			expect(x.log, ac).toHaveBeenCalledTimes(1);
			expect(x.log, ac).toHaveBeenCalledWith(`[whatsapp-bot] group message ignored — ${reason} (chat g@g.us, sender ${sender})`);
			expect(x.send, ac).not.toHaveBeenCalled();
			expect(x.sendPlain, ac).not.toHaveBeenCalled();
		}
		// a plain group message with no mention at all is a refusal of the same shape
		const plain = named();
		expect(await routeUpdate(g(undefined), plain.d)).toEqual({ action: 'ignored' });
		expect(plain.log.mock.calls).toEqual([['[whatsapp-bot] group message ignored — not mentioned (chat g@g.us, sender ' + OP + ')']]);
		expect(plain.send).not.toHaveBeenCalled();
		expect(plain.sendPlain).not.toHaveBeenCalled();
	});

	it('AC9 — isMentioned never throws and says false: an undefined list, an empty list, a string with no digits, no names at all', () => {
		expect(isMentioned(undefined, PHONE, MY_LID)).toBe(false);
		expect(isMentioned([], PHONE, MY_LID)).toBe(false);
		expect(isMentioned(['not a jid', '@lid', 'abc:2@lid'], PHONE, MY_LID)).toBe(false);
		expect(isMentioned(undefined, undefined, undefined)).toBe(false);
		expect(isMentioned(['999@lid'], undefined, undefined)).toBe(false);
		// and the truth table behind AC1–AC3
		expect(isMentioned(['999@lid'], PHONE, MY_LID)).toBe(true);
		expect(isMentioned(['999:2@lid'], PHONE, MY_LID)).toBe(true);
		expect(isMentioned(['777@s.whatsapp.net'], PHONE, MY_LID)).toBe(true);
		expect(isMentioned([OTHER_BOT_LID], PHONE, MY_LID)).toBe(false);
		expect(isMentioned(['999@lid'], PHONE, undefined)).toBe(false); // D5: with no LID known, the phone identity alone decides
	});
});

// ─── ADR-0113 The Shared Inbox — a private message wakes the bot only when it starts with the wake word (1.3-T) ──
describe('router — the private gate (ADR-0113 D1–D7): the §6 control matrix, row by row', () => {
	const STRANGER = '999@s.whatsapp.net';
	const PREFIX = '[whatsapp-bot] private message ignored — ';
	type Over = Partial<Parameters<typeof routeUpdate>[1]>;
	/** A router whose bot declares a mode and a wake character (the fixture at the top of this file stays as it is). */
	const withMode = (privateMessage: 'allow' | 'mention' | 'disabled', over: Over = {}) => deps({ settings: { ...settings, privateMessage, wakeupBot: '@' }, ...over });
	const mention = (over: Over = {}) => withMode('mention', over);
	const stranger = (text: string) => msg({ text, key: { remoteJid: STRANGER, fromMe: false, id: 'm-wa' } });
	/** No DSI call at all: every spy on the client is still untouched. */
	const noDsi = (x: ReturnType<typeof deps>) => expect(Object.values(x.client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	/** The prompt text of every prompt call, in order. */
	const promptTexts = (x: ReturnType<typeof deps>) => (x.d.client.prompt as unknown as { mock: { calls: Array<[string, { text: string }]> } }).mock.calls.map((c) => c[1].text);
	const silent = (x: { send: unknown; sendPlain: unknown }) => {
		expect(x.send).not.toHaveBeenCalled();
		expect(x.sendPlain).not.toHaveBeenCalled();
	};

	it('AC11 — mention, allow-listed sender, a bare woi → ignored; exactly ONE log line naming no wake word, the chat and the sender; nothing sent, no DSI call', async () => {
		const x = mention();
		expect(await routeUpdate(msg({ text: 'woi' }), x.d)).toEqual({ action: 'ignored' });
		expect(x.log.mock.calls).toEqual([[PREFIX + 'no wake word (chat ' + OP + ', sender ' + OP + ')']]);
		silent(x);
		noDsi(x);
	});

	it('AC11b — the log line is written even when the log seam is absent (nothing throws)', async () => {
		const x = mention();
		delete (x.d as { log?: unknown }).log;
		expect(await routeUpdate(msg({ text: 'woi' }), x.d)).toEqual({ action: 'ignored' });
	});

	it('AC12 — mention, allow-listed sender, @Widi woi → a turn whose prompt text is woi (the wake word is stripped, D4)', async () => {
		const x = mention();
		const r = await routeUpdate(msg({ text: '@Widi woi' }), x.d);
		expect(r).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: [] });
		expect(x.client.prompt).toHaveBeenCalledTimes(1);
		expect(x.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'woi' });
		expect(x.log).not.toHaveBeenCalledWith(expect.stringContaining('private message ignored'));
	});

	it('AC13 — mention, allow-listed sender, @Widi /status → the command\'s reply, as the bare command would give it', async () => {
		const x = mention();
		const expected = { action: 'reply', text: 'no session yet — send a message or /new' };
		expect(await routeUpdate(msg({ text: '@Widi /status' }), x.d)).toEqual(expected);
		expect(x.sendPlain).toHaveBeenCalledTimes(1);
		expect(x.client.prompt).not.toHaveBeenCalled();
		// … while the BARE command is a message for the human (ADR D4, rejected alternative 3)
		const bare = mention();
		expect(await routeUpdate(msg({ text: '/status' }), bare.d)).toEqual({ action: 'ignored' });
		expect(bare.sendPlain).not.toHaveBeenCalled();
	});

	it('AC14 — mention, a STRANGER writing @Widi woi on a bot that kept the reply (strangers: notAuthorized) → Not authorized., and the refusal line — no gate log line', async () => {
		const x = deps({ settings: { ...settings, privateMessage: 'mention', wakeupBot: '@', strangers: 'notAuthorized' }, chatId: STRANGER });
		expect(await routeUpdate(stranger('@Widi woi'), x.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(x.sendPlain).toHaveBeenCalledWith(NOT_AUTHORIZED, expect.anything());
		expect(x.log.mock.calls).toEqual([[privateRefusalLine(STRANGER, STRANGER, undefined)]]);
		noDsi(x);
	});

	it('AC15 — disabled: a stranger AND an allow-listed sender are both ignored — one disabled line each, nothing sent, no DSI call (D5)', async () => {
		for (const [who, remoteJid] of [['stranger', STRANGER], ['allowed', OP]] as const) {
			const x = withMode('disabled', { chatId: remoteJid });
			expect(await routeUpdate(msg({ text: '@Widi woi', key: { remoteJid, fromMe: false, id: 'm-wa' } }), x.d), who).toEqual({ action: 'ignored' });
			expect(x.log.mock.calls, who).toEqual([[PREFIX + 'disabled']]);
			silent(x);
			noDsi(x);
		}
	});

	it('AC16 — disabled: /id still answers, before the gate (D5)', async () => {
		const x = withMode('disabled');
		const ids = 'chat id: ' + OP + '\nyour id: ' + OP;
		expect(await routeUpdate(msg({ text: '/id' }), x.d)).toEqual({ action: 'reply', text: ids });
		expect(x.sendPlain).toHaveBeenCalledWith(ids, expect.anything());
		expect(x.log).not.toHaveBeenCalled();
	});

	// ─── ADR-0153 The Silent Stranger — a private sender not on the list gets nothing, unless the bot says otherwise (2.1-T / 2.2-T) ───
	it('ADR-0153 D1 — silent bot, a stranger writing text → ignored; nothing sent, exactly ONE refusal line, no DSI call', async () => {
		const x = withMode('allow', { chatId: STRANGER });
		expect(x.d.settings.strangers).toBe('silent');
		expect(await routeUpdate(stranger('hello'), x.d)).toEqual({ action: 'ignored' });
		silent(x);
		expect(x.log.mock.calls).toEqual([['[whatsapp-bot] private message ignored — sender not allowed (chat 999@s.whatsapp.net, sender 999@s.whatsapp.net, phone unknown)']]);
		noDsi(x);
	});

	it('ADR-0153 D1 — silent bot, a stranger /id → the same: ignored, nothing sent, the same line, no DSI call, in allow and mention (disabled is the D6 rows below)', async () => {
		for (const mode of ['allow', 'mention'] as const) {
			const x = withMode(mode, { chatId: STRANGER });
			expect(await routeUpdate(stranger('/id'), x.d), mode).toEqual({ action: 'ignored' });
			silent(x);
			expect(x.log.mock.calls, mode).toEqual([[privateRefusalLine(STRANGER, STRANGER, undefined)]]);
			noDsi(x);
		}
	});

	it('ADR-0153 D3 — /id from an ALLOW-LISTED sender is answered on every bot: silent and notAuthorized, allow and mention', async () => {
		const ids = 'chat id: ' + OP + '\nyour id: ' + OP;
		for (const strangers of ['silent', 'notAuthorized'] as const) {
			for (const mode of ['allow', 'mention'] as const) {
				const x = deps({ settings: { ...settings, privateMessage: mode, wakeupBot: '@', strangers }, chatId: OP });
				expect(await routeUpdate(msg({ text: '/id' }), x.d), strangers + '/' + mode).toEqual({ action: 'reply', text: ids });
				expect(x.sendPlain, strangers + '/' + mode).toHaveBeenCalledWith(ids, expect.anything());
				expect(x.log).not.toHaveBeenCalled();
			}
		}
	});

	it('ADR-0153 D1 — notAuthorized bot, a stranger writing text → Not authorized. AND the refusal line', async () => {
		const x = deps({ settings: { ...settings, privateMessage: 'allow', wakeupBot: '@', strangers: 'notAuthorized' }, chatId: STRANGER });
		expect(await routeUpdate(stranger('hello'), x.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(x.sendPlain).toHaveBeenCalledTimes(1);
		expect(x.sendPlain).toHaveBeenCalledWith(NOT_AUTHORIZED, expect.anything());
		expect(x.log.mock.calls).toEqual([[privateRefusalLine(STRANGER, STRANGER, undefined)]]);
		noDsi(x);
	});

	it('ADR-0153 D4 — LID: sender <lid>@lid with the phone in remoteJidAlt → the line prints both', async () => {
		const lid = '234436595560604@lid';
		const x = withMode('allow', { chatId: lid });
		const r = await routeUpdate(msg({ text: 'hi', key: { remoteJid: lid, remoteJidAlt: '628111222333@s.whatsapp.net', fromMe: false, id: 'm-lid' } }), x.d);
		expect(r).toEqual({ action: 'ignored' });
		silent(x);
		expect(x.log.mock.calls).toEqual([['[whatsapp-bot] private message ignored — sender not allowed (chat ' + lid + ', sender ' + lid + ', phone 628111222333@s.whatsapp.net)']]);
		noDsi(x);
	});

	it('ADR-0153 — a media-only message from a stranger (no text, no caption) → ignored silently, the same line', async () => {
		const x = withMode('allow', { chatId: STRANGER, downloadMediaMessage: async () => Buffer.from('abcd') });
		expect(await routeUpdate(msg({ text: '', message: { imageMessage: { mimetype: 'image/jpeg' } }, key: { remoteJid: STRANGER, fromMe: false, id: 'm-img' } }), x.d)).toEqual({ action: 'ignored' });
		silent(x);
		expect(x.log.mock.calls).toEqual([[privateRefusalLine(STRANGER, STRANGER, undefined)]]);
		noDsi(x);
	});

	it('ADR-0153 D1 — the DEFAULT, through the REAL reader: a file with no strangers key → silent; with the key → notAuthorized', async () => {
		const x = readDeps('whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: allow\n', { chatId: STRANGER });
		expect(x.d.settings.strangers).toBe('silent');
		expect(await routeUpdate(stranger('hello'), x.d)).toEqual({ action: 'ignored' });
		silent(x);
		expect(x.log.mock.calls).toEqual([[privateRefusalLine(STRANGER, STRANGER, undefined)]]);
		noDsi(x);
		const old = readDeps('whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: allow\n  strangers: notAuthorized\n', { chatId: STRANGER });
		expect(old.d.settings.strangers).toBe('notAuthorized');
		expect(await routeUpdate(stranger('hello'), old.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
	});

	it('ADR-0153 D6 — disabled precedence: disabled + stranger → the disabled line ONLY, nothing sent, whatever strangers says', async () => {
		for (const strangers of ['silent', 'notAuthorized'] as const) {
			for (const text of ['hello', '/id']) {
				const x = deps({ settings: { ...settings, privateMessage: 'disabled', wakeupBot: '@', strangers }, chatId: STRANGER });
				expect(await routeUpdate(stranger(text), x.d), strangers + ' ' + text).toEqual({ action: 'ignored' });
				silent(x);
				expect(x.log.mock.calls, strangers + ' ' + text).toEqual([[PREFIX + 'disabled']]);
				noDsi(x);
			}
		}
	});

	it('ADR-0153 D6 — disabled + an allow-listed /id → answered on a silent bot (AC16 stays green)', async () => {
		const x = withMode('disabled'); // the fixture is silent
		expect(x.d.settings.strangers).toBe('silent');
		expect(await routeUpdate(msg({ text: '/id' }), x.d)).toEqual({ action: 'reply', text: 'chat id: ' + OP + '\nyour id: ' + OP });
		expect(x.log).not.toHaveBeenCalled();
	});

	it('AC17 — allow: a bare woi, @Widi woi and a no-caption photo are all answered as today — the text as written, no log line', async () => {
		for (const text of ['woi', '@Widi woi', '@Widi /status']) {
			const x = withMode('allow');
			const r = await routeUpdate(msg({ text }), x.d);
			expect(r.action, text).toBe('turn'); // as written: `@Widi /status` is not a command here — the whole text is the prompt (the matrix's allow column)
			expect(x.log).not.toHaveBeenCalledWith(expect.stringContaining('private message ignored')); // a finished turn still logs its own `turn done` line
		}
		const bare = withMode('allow');
		await routeUpdate(msg({ text: 'woi' }), bare.d);
		const addressed = withMode('allow');
		await routeUpdate(msg({ text: '@Widi woi' }), addressed.d);
		expect([...promptTexts(bare), ...promptTexts(addressed)]).toEqual(['woi', '@Widi woi']); // a wake word is NOT stripped in allow (BC-4: byte for byte today)
		const photo = withMode('allow', { downloadMediaMessage: async () => Buffer.from('abcd') });
		const r = await routeUpdate(msg({ text: '', message: { imageMessage: { mimetype: 'image/jpeg' } } }), photo.d);
		expect(r.action).toBe('turn');
		expect(photo.client.prompt).toHaveBeenCalledTimes(1);
	});

	it('AC17b — a bot whose file declares NO privateMessage key, read through the REAL reader → mode mention, wake @ (ADR-0117 D6)', async () => {
		const yaml = 'whatsapp:\n  wakeupBot: "@"\n  allowJids: ["1@s.whatsapp.net"]\n  allowGroups: false\n';
		const bare = readDeps(yaml);
		expect(bare.d.settings.privateMessage).toBe('mention');
		expect(bare.d.settings.wakeupBot).toBe('@');
		expect(await routeUpdate(msg({ text: 'woi' }), bare.d)).toEqual({ action: 'ignored' });
		expect(bare.client.prompt).not.toHaveBeenCalled();

		const woken = readDeps(yaml);
		expect(await routeUpdate(msg({ text: '@bot woi' }), woken.d)).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: [] });
		expect(woken.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'woi' });
	});

	it('AC17c — a bot whose file declares a value that is not one of the three (read through the REAL reader) → mention (ADR-0117 D6)', async () => {
		const bare = readDeps('whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: "alow"\n', {});
		expect(bare.d.settings.privateMessage).toBe('mention');
		expect(await routeUpdate(msg({ text: 'woi' }), bare.d)).toEqual({ action: 'ignored' });

		const woken = readDeps('whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: "alow"\n', {});
		expect(await routeUpdate(msg({ text: '@bot woi' }), woken.d)).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: [] });
		expect(woken.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'woi' });
	});

	it('AC18 — mention: a photo with NO caption is left for the human (no wake word); the same photo captioned @Widi look is admitted with look', async () => {
		const bare = mention({ downloadMediaMessage: async () => Buffer.from('abcd') });
		expect(await routeUpdate(msg({ text: '', message: { imageMessage: { mimetype: 'image/jpeg' } } }), bare.d)).toEqual({ action: 'ignored' });
		expect(bare.log.mock.calls).toEqual([[PREFIX + 'no wake word (chat ' + OP + ', sender ' + OP + ')']]);
		silent(bare);
		noDsi(bare);
		// on the wire a captioned photo carries its caption on the media only (the message text is empty) — the gate reads it (D7)
		const captioned = mention({ downloadMediaMessage: async () => Buffer.from('abcd') });
		const r = await routeUpdate(msg({ text: '', message: { imageMessage: { mimetype: 'image/jpeg', caption: '@Widi look' } } }), captioned.d);
		expect(r).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: [] });
		expect(captioned.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'look', images: [expect.objectContaining({ mediaType: 'image/jpeg' })] });
		expect(captioned.log).not.toHaveBeenCalledWith(expect.stringContaining('private message ignored')); // the turn's own `turn done` line is not a refusal
		// and when the caption rides as the message text too, the prompt still never carries the wake word (D4)
		const twice = mention({ downloadMediaMessage: async () => Buffer.from('abcd') });
		await routeUpdate(msg({ text: '@Widi look', message: { imageMessage: { mimetype: 'image/jpeg', caption: '@Widi look' } } }), twice.d);
		expect(promptTexts(twice).join()).not.toContain('@Widi'); // the join rule of a caption read twice is today's; the wake word is gone either way
	});

	it('the matrix\'s small rows: @Widi alone is answered as written; woi @Widi and @ alone are left for the human; leading spaces before the wake word still wake', async () => {
		const lone = mention();
		expect(await routeUpdate(msg({ text: '@Widi' }), lone.d)).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: [] });
		expect(lone.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: '@Widi' });
		for (const text of ['woi @Widi', '@']) {
			const x = mention();
			expect(await routeUpdate(msg({ text }), x.d), text).toEqual({ action: 'ignored' });
			expect(x.log.mock.calls, text).toEqual([[PREFIX + 'no wake word (chat ' + OP + ', sender ' + OP + ')']]);
		}
		const spaced = mention();
		expect((await routeUpdate(msg({ text: '   @Widi woi' }), spaced.d)).action).toBe('turn');
		expect(spaced.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'woi' });
	});

	it('the router reads the wake character from the settings: a bot woken by ! does not wake on @', async () => {
		const bang = deps({ settings: { ...settings, privateMessage: 'mention', wakeupBot: '!' } });
		expect(await routeUpdate(msg({ text: '@Widi woi' }), bang.d)).toEqual({ action: 'ignored' });
		const r = await routeUpdate(msg({ text: '!Widi woi' }), bang.d);
		expect(r).toEqual({ action: 'turn', sessionId: expect.stringMatching(/^s-/), chunks: [] });
		expect(bang.client.prompt).toHaveBeenLastCalledWith(expect.stringMatching(/^s-/), { text: 'woi' });
	});

	it('the group gate is untouched by the mode: a group message in a mention-mode bot follows the group branch only (BC-9)', async () => {
		const g = (mentions?: string[]) => msg({ key: { remoteJid: 'g@g.us', participant: OP, fromMe: false, id: 'm-g' }, ...(mentions ? { mentions } : {}) });
		const x = mention({ chatId: 'g@g.us', settings: { ...settings, allowGroups: true, privateMessage: 'mention', wakeupBot: '@' } });
		expect(await routeUpdate(g(), x.d)).toEqual({ action: 'ignored' }); // not mentioned → the group line, never the private one
		expect(x.log.mock.calls).toEqual([['[whatsapp-bot] group message ignored — not mentioned (chat g@g.us, sender ' + OP + ')']]);
		expect((await routeUpdate(g([ME]), x.d)).action).toBe('turn'); // mentioned → admitted, the text as written (no wake word in a group)
		expect(x.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'hi' });
	});
});
// ─── ADR-0114 The Chip Is an Address — a chip is read from every box and stripped in every private mode (1.3-T) ──
describe('router — the chip is an address (ADR-0114 D1–D5)', () => {
	type Over = Partial<Parameters<typeof routeUpdate>[1]>;
	const GROUP = 'g@g.us';
	const gKey = { remoteJid: GROUP, participant: OP, fromMe: false, id: 'm-chip' };
	const DL = async () => Buffer.from('abcd');
	/** A group message built the way the adapter builds one: the wire's content through the REAL reader (D1). */
	const wire = (message: Record<string, unknown>, key: WaMessage['key'] = gKey, text = ''): WaMessage => {
		const e = readEnvelope(message);
		return msg({ key, text: text + e.text, message, ...(e.mentions.length > 0 ? { mentions: e.mentions } : {}) });
	};
	/** One media box with a caption and its own list — the shape mediaMsg builds, plus the chip beside the caption. */
	const box = (kind: string, mimetype: string, mentionedJid?: string[], caption = 'look') => ({ [kind]: { mimetype, caption, ...(mentionedJid ? { contextInfo: { mentionedJid } } : {}) } });
	const KINDS: Array<[string, string]> = [['imageMessage', 'image/jpeg'], ['documentMessage', 'application/pdf'], ['audioMessage', 'audio/mpeg'], ['videoMessage', 'video/mp4']];
	const promptTexts = (x: ReturnType<typeof deps>) => (x.d.client.prompt as unknown as { mock: { calls: Array<[string, { text: string }]> } }).mock.calls.map((c) => c[1].text);
	const noDsi = (x: ReturnType<typeof deps>) => expect(Object.values(x.client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	const groupDeps = (over: Over = {}) => deps({ settings: { ...settings, allowGroups: true }, chatId: GROUP, downloadMediaMessage: DL, ...over });
	/** A private router whose mode came from the REAL reader; `allow` unless the yaml says otherwise. */
	const privateDeps = (text: string, mentions: string[], over: Over = {}, yaml = 'whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: allow\n') => {
		const x = readDeps(yaml, over);
		return { ...x, m: msg({ text, message: { conversation: text }, ...(mentions.length > 0 ? { mentions } : {}) }) };
	};

	it.each(KINDS)('AC21–AC24 — group, %s captioned look with a chip in its OWN contextInfo → a turn, the caption in the prompt exactly once (BC-5)', async (kind, mimetype) => {
		const x = groupDeps();
		const r = await routeUpdate(wire(box(kind, mimetype, [ME])), x.d);
		expect(r.action).toBe('turn');
		expect(x.client.prompt).toHaveBeenCalledTimes(1);
		const text = promptTexts(x)[0]!;
		expect(text.split('look')).toHaveLength(2); // `look` once
		expect(x.log).not.toHaveBeenCalledWith(expect.stringContaining('not mentioned'));
	});

	it('AC25 — group, the same image with NO contextInfo → ignored; one log line, not mentioned; nothing sent, no DSI call', async () => {
		const x = groupDeps();
		expect(await routeUpdate(wire(box('imageMessage', 'image/jpeg')), x.d)).toEqual({ action: 'ignored' });
		expect(x.log.mock.calls).toEqual([['[whatsapp-bot] group message ignored — not mentioned (chat g@g.us, sender ' + OP + ')']]);
		expect(x.send).not.toHaveBeenCalled();
		expect(x.sendPlain).not.toHaveBeenCalled();
		noDsi(x);
	});

	it('AC26 — group, the same image whose list names ANOTHER account, not this bot → ignored, not mentioned', async () => {
		const x = groupDeps();
		expect(await routeUpdate(wire(box('imageMessage', 'image/jpeg', ['999@lid'])), x.d)).toEqual({ action: 'ignored' });
		expect(x.log).toHaveBeenCalledTimes(1);
		expect(x.log).toHaveBeenCalledWith(expect.stringContaining('not mentioned'));
		noDsi(x);
	});

	it('AC27 — group, a TEXT with a chip → admitted, as today (the control row)', async () => {
		const x = groupDeps();
		const r = await routeUpdate(wire({ conversation: 'hi', extendedTextMessage: { text: 'hi', contextInfo: { mentionedJid: [ME] } } }), x.d);
		expect(r.action).toBe('turn');
		expect(x.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'hi' });
	});

	it('AC28 — private, allow (the real reader): @999 /new --coder with the list → new session in …; createSession with bot-coder', async () => {
		const x = privateDeps('@999 /new --coder', [ME], { map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(x.m, x.d)).toEqual({ action: 'reply', text: 'new session in /w' });
		expect(x.client.createSession).toHaveBeenCalledWith('/w', 'bot-coder', 'whatsapp');
	});

	it('AC29 — private, allow: @999 /status with the list → running: false', async () => {
		const x = privateDeps('@999 /status', [ME], { map: { [keyOf(OP)]: { sessionId: 's-1', cwd: '/w' } } });
		expect(await routeUpdate(x.m, x.d)).toEqual({ action: 'reply', text: 'running: false' });
	});

	it('AC30 — private, allow: @999 woi with the list → the prompt text is woi', async () => {
		const x = privateDeps('@999 woi', [ME]);
		expect((await routeUpdate(x.m, x.d)).action).toBe('turn');
		expect(promptTexts(x)).toEqual(['woi']);
	});

	it('AC31 — private, allow: @999 woi with NO list → the prompt text is @999 woi (a hand-typed name, today)', async () => {
		const x = privateDeps('@999 woi', []);
		expect((await routeUpdate(x.m, x.d)).action).toBe('turn');
		expect(promptTexts(x)).toEqual(['@999 woi']);
	});

	it('AC32 — private, allow: ask @999 tomorrow with the list → the prompt is the whole text', async () => {
		const x = privateDeps('ask @999 tomorrow', [ME]);
		expect((await routeUpdate(msg({ text: 'ask @999 tomorrow', mentions: [ME] }), x.d)).action).toBe('turn');
		expect(promptTexts(x)).toEqual(['ask @999 tomorrow']);
	});

	it('AC33 — private, allow: a photo captioned @999 look with its own list → a turn; the prompt holds look once and never @999', async () => {
		const x = privateDeps('', [ME], { downloadMediaMessage: DL });
		const r = await routeUpdate(wire(box('imageMessage', 'image/jpeg', [ME], '@999 look'), KEY, ''), x.d);
		expect(r.action).toBe('turn');
		expect(x.client.prompt).toHaveBeenCalledTimes(1);
		const text = promptTexts(x)[0]!;
		expect(text.split('look')).toHaveLength(2);
		expect(text).not.toContain('@999');
	});

	it('AC34 — private, allow: the bot named by its LID (meLid set, the list holding 999@lid) → the strip happens', async () => {
		const x = privateDeps('@999 woi', ['999@lid'], { meLid: '999:2@lid' });
		expect((await routeUpdate(msg({ text: '@999 woi', mentions: ['999@lid'] }), x.d)).action).toBe('turn');
		expect(promptTexts(x)).toEqual(['woi']);
	});

	it('AC35 — private, mention: @999 /status with the list → running: false; a bare woi → ignored, no wake word (unchanged)', async () => {
		const yaml = 'whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: mention\n';
		const x = privateDeps('@999 /status', [ME], { map: { [keyOf(OP)]: { sessionId: 's-1', cwd: '/w' } } }, yaml);
		expect(await routeUpdate(x.m, x.d)).toEqual({ action: 'reply', text: 'running: false' });
		const bare = privateDeps('woi', [], {}, yaml);
		expect(await routeUpdate(msg({ text: 'woi' }), bare.d)).toEqual({ action: 'ignored' });
		expect(bare.log).toHaveBeenCalledTimes(1);
		expect(bare.log).toHaveBeenCalledWith(expect.stringContaining('no wake word'));
		expect(bare.client.prompt).not.toHaveBeenCalled();
	});
});

// ─── ADR-0114 amendment — two chips, one command: both bots act (A2-T) ──
describe('router — several chips are one address line (ADR-0114 amendment)', () => {
	type Over = Partial<Parameters<typeof routeUpdate>[1]>;
	const TEXT = '@999 @888 /new --coder'; // two chips of two bots, then the command
	const twoChips = (yaml: string, over: Over = {}) => {
		const x = readDeps(yaml, over);
		return { ...x, m: msg({ text: TEXT, message: { conversation: TEXT }, mentions: [ME] }) }; // THIS bot is named by one of the chips
	};

	it('AC44 — private, allow: two chips then /new --coder → the command runs; new session in …; createSession with bot-coder', async () => {
		const x = twoChips('whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n', { map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(x.m, x.d)).toEqual({ action: 'reply', text: 'new session in /w' });
		expect(x.client.createSession).toHaveBeenCalledWith('/w', 'bot-coder', 'whatsapp');
		expect(x.client.prompt).not.toHaveBeenCalled();
	});

	it('AC45 — private, mention (the real reader): two chips then /new --coder → the command runs, whatever chip is first', async () => {
		const x = twoChips('whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: mention\n', { map: { [keyOf(OP)]: { sessionId: 's-old', cwd: '/w' } } });
		expect(await routeUpdate(x.m, x.d)).toEqual({ action: 'reply', text: 'new session in /w' });
		expect(x.client.createSession).toHaveBeenCalledWith('/w', 'bot-coder', 'whatsapp');
	});

	it('AC46 — private, allow: two chips then ordinary text → the model gets the text without the chips', async () => {
		const x = twoChips('whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n');
		const y = { ...x, m: msg({ text: '@999 @888 who are you', message: { conversation: '@999 @888 who are you' }, mentions: [ME] }) };
		expect((await routeUpdate(y.m, y.d)).action).toBe('turn');
		expect(y.d.client.prompt).toHaveBeenCalledWith(expect.stringMatching(/^s-/), { text: 'who are you' });
	});
});

// ─── ADR-0114 amendment (2026-12-11b) — in a group too, the chips at the front are the address line ──
describe('router — a group chip is stripped once the gate has named this bot (ADR-0114 amendment 2026-12-11b)', () => {
	type Over = Partial<Parameters<typeof routeUpdate>[1]>;
	const g = (text: string, mentions: string[] | undefined, over: Over = {}, message: Record<string, unknown> = { conversation: text }) =>
		msg({ key: { remoteJid: 'g@g.us', participant: OP, fromMe: false, id: 'm-gc' }, text, message, ...(mentions ? { mentions } : {}) });
	const gd = (over: Over = {}) => deps({ settings: { ...settings, allowGroups: true }, chatId: 'g@g.us', ...over });
	const prompts = (x: ReturnType<typeof deps>) => (x.d.client.prompt as unknown as { mock: { calls: Array<[string, { text: string }]> } }).mock.calls.map((c) => c[1].text);

	it('G1 — group: @999 /new --coder with THIS bot named → the command runs; new session in …', async () => {
		const x = gd({ map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(g('@999 /new --coder', [ME]), x.d)).toEqual({ action: 'reply', text: expect.stringMatching(/^new session in /) });
		expect(x.client.createSession).toHaveBeenCalledWith(expect.any(String), 'bot-coder', 'whatsapp');
		expect(x.client.prompt).not.toHaveBeenCalled();
	});

	it('G2 — group: @999 @888 /new --coder, THIS bot named by either chip → the command runs (the phone gate case)', async () => {
		const a = gd({ map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(g('@ME @888 /new --coder', ['888@lid', ME]), a.d)).toEqual({ action: 'reply', text: expect.stringMatching(/^new session in /) });
		const b = gd({ map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(g('@888 @ME /new --coder', [ME, '888@lid']), b.d)).toEqual({ action: 'reply', text: expect.stringMatching(/^new session in /) });
		expect(b.client.createSession).toHaveBeenCalledWith(expect.any(String), 'bot-coder', 'whatsapp');
	});

	it('G3 — group: @999 woi with THIS bot named → a turn, and the model gets woi (the chip is addressing)', async () => {
		const x = gd();
		expect((await routeUpdate(g('@999 woi', [ME]), x.d)).action).toBe('turn');
		expect(prompts(x)).toEqual(['woi']);
	});

	it('G4 — group: a photo captioned @999 look with the chip in its own contextInfo → the prompt holds look once, never the chip', async () => {
		const x = gd({ downloadMediaMessage: async () => Buffer.from('abcd') });
		const e = readEnvelope({ imageMessage: { mimetype: 'image/jpeg', caption: '@999 look', contextInfo: { mentionedJid: [ME] } } });
		expect((await routeUpdate(g('', e.mentions.length > 0 ? e.mentions : undefined, {}, { imageMessage: { mimetype: 'image/jpeg', caption: '@999 look', contextInfo: { mentionedJid: [ME] } } }), x.d)).action).toBe('turn');
		const text = prompts(x)[0]!;
		expect(text.split('look')).toHaveLength(2);
		expect(text).not.toContain('@999');
	});

	it('G5 — group: a chip that is not at the front stays in the text; a hand-typed @ is still not a mention; chips alone go as written', async () => {
		const a = gd();
		expect((await routeUpdate(g('ask @999 tomorrow', [ME]), a.d)).action).toBe('turn');
		expect(prompts(a)).toEqual(['ask @999 tomorrow']);
		const b = gd();
		expect(await routeUpdate(g('@888 /new --coder', undefined), b.d)).toEqual({ action: 'ignored' });
		expect(b.log).toHaveBeenCalledWith(expect.stringContaining('not mentioned'));
		const c = gd();
		await routeUpdate(g('@999 @888', [ME]), c.d);
		expect(prompts(c)).toEqual(['@999 @888']);
	});

	it('G6 — the private rows are unchanged by the group strip: a private @999 /new --coder with the list still runs, without the list still does not (in allow mode)', async () => {
		const allowYaml = 'whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  privateMessage: allow\n';
		const run = (mentions?: string[]) => readDeps(allowYaml, { map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } }).d && routeUpdate(msg({ text: '@999 /new --coder', ...(mentions ? { mentions } : {}) }), readDeps(allowYaml, { map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } }).d);
		expect(await run([ME])).toEqual({ action: 'reply', text: 'new session in /w' });
		const bare = readDeps(allowYaml);
		expect((await routeUpdate(msg({ text: '@999 /new --coder' }), bare.d)).action).toBe('turn');
	});
});

// ─── ADR-0115 The CRID Tag — a prompt that came from a bot says so (1.2-T) ──
describe('router — the crid line on every prompt a bot forwards (ADR-0115 D1–D5)', () => {
	type Over = Parameters<typeof deps>[0]; // what `deps` takes: BotDeps overrides plus its own `final` / `outcome`
	const LINE = '[crid:3EB0TEST] via WhatsApp · whatsapp-2 · ';
	/** A router that knows its own name, as the adapter's always does. */
	const named = (over: Over = {}) => deps({ botName: 'whatsapp-2', ...over });
	const key = { remoteJid: OP, fromMe: false, id: '3EB0TEST' };
	const m = (text: string, over: Partial<WaMessage> = {}) => msg({ key, text, ...over });
	const texts = (x: ReturnType<typeof deps>) => (x.d.client.prompt as unknown as { mock: { calls: Array<[string, { text: string }]> } }).mock.calls.map((c) => c[1].text);

	it('AC10 — a group text: the prompt begins with the line, one blank line, then the text', async () => {
		const x = named({ settings: { ...settings, allowGroups: true }, chatId: 'g@g.us' });
		const r = await routeUpdate(msg({ key: { ...key, remoteJid: 'g@g.us', participant: OP }, text: 'what are you', mentions: [ME] }), x.d);
		expect(r.action).toBe('turn');
		expect(texts(x)).toEqual([LINE + 'group\n\nwhat are you']);
	});

	it('AC11 — a private text: the same line, saying private', async () => {
		const x = named();
		await routeUpdate(m('what are you'), x.d);
		expect(texts(x)).toEqual([LINE + 'private\n\nwhat are you']);
	});

	it('AC12 — a captioned photo: the line sits above the composed prompt, and the caption still appears once (BC-10)', async () => {
		const x = named({ downloadMediaMessage: async () => Buffer.from('abcd') });
		await routeUpdate(m('', { message: { imageMessage: { mimetype: 'image/jpeg', caption: 'what is this?' } } }), x.d);
		expect(texts(x)).toEqual([LINE + 'private\n\nwhat is this?']);
	});

	it('AC13 — a document: the line above the Attached files prompt', async () => {
		const x = named({ downloadMediaMessage: async () => Buffer.from('%PDF') });
		await routeUpdate(m('', { message: { documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf' } } }), x.d);
		expect(texts(x)[0]!.startsWith(LINE + 'private\n\nAttached files:')).toBe(true);
	});

	it('AC14 — the model-no-images retry: both prompts carry the line, each exactly once (BC-9)', async () => {
		const refusal = new DsiClientError(502, 'session/attachment-invalid', 'Model "m" does not support image input.', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });
		const prompt = vi.fn(async () => {
			if (prompt.mock.calls.length === 1) throw refusal;
			return { accepted: true };
		});
		const x = named({ downloadMediaMessage: async () => Buffer.from('abcd'), client: { prompt } as unknown as RouterClient, final: 'ok' });
		await routeUpdate(m('', { message: { imageMessage: { mimetype: 'image/jpeg' } } }), x.d);
		const sent = (prompt.mock.calls as unknown as Array<[string, { text: string }]>).map((c) => c[1].text);
		expect(sent).toHaveLength(2);
		for (const t of sent) {
			expect(t.startsWith(LINE + 'private\n\n'), JSON.stringify(t)).toBe(true);
			expect(t.split('[crid:')).toHaveLength(2); // once
		}
	});

	it('AC15 — a skill launch goes through the same funnel and carries the line', async () => {
		const catalog = vi.fn(async () => ({ ok: true as const, commands: [], skills: [{ name: 'dsi-ports', description: 'Ports', modelInvocable: true }] }));
		const x = named({ map: { [keyOf(OP)]: { sessionId: 's-9', cwd: '/w' } }, client: { catalog } as unknown as RouterClient, final: 'ports!' });
		expect((await routeUpdate(m('/skills dsi-ports'), x.d)).action).toBe('turn');
		expect(texts(x)).toEqual([LINE + 'private\n\n/dsi-ports']);
	});

	it('AC16 — a command sends no prompt, so it carries no line; and the user\'s own blank lines survive after the line', async () => {
		const a = named({ map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(m('/new'), a.d)).toMatchObject({ action: 'reply', text: expect.stringMatching(/^new session in /) });
		expect(a.client.prompt).not.toHaveBeenCalled();
		const b = named();
		await routeUpdate(m('line one\n\nline two'), b.d);
		expect(texts(b)).toEqual([LINE + 'private\n\nline one\n\nline two']);
	});

	it('AC17 — a router with NO name sends the text exactly as before (D4 — this is what keeps the exact-text rows green)', async () => {
		const x = deps();
		await routeUpdate(m('what are you'), x.d);
		expect(texts(x)).toEqual(['what are you']);
	});
});

// ─── ADR-0123 The Self-Healing Notebook — Wave 2 Task 2.1-T ───────────────────
describe('stale-session verified one-shot recovery & dtime/crid stamping (ADR-0123)', () => {
	it('plain prompt with confirmed stale session heals once, writes 4-key record, logs audit line, and delivers reply', async () => {
		const staleId = 'session-stale-mac';
		const freshId = 'session-fresh-vm';
		const createSession = vi.fn(async () => ({ sessionId: freshId }));
		const events = vi.fn(async (sid: string, _since: number, opts?: { full?: boolean }) => {
			if (sid === staleId && opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true as const, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		const prompt = vi.fn(async (sid: string) => {
			if (sid === staleId) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { accepted: true };
		});
		const { d, save, send, log } = deps({
			map: { [keyOf(OP)]: { sessionId: staleId, cwd: '/Users/wharsojo/agentic-ai' } },
			client: { createSession, events, prompt } as unknown as RouterClient,
			final: 'healed reply'
		});
		const res = await routeUpdate(msg({ text: '@1 allo', key: { remoteJid: OP, fromMe: false, id: 'AC86-B816!' } }), d);
		expect(res).toEqual({ action: 'turn', sessionId: freshId, chunks: ['healed reply'] });
		expect(events).toHaveBeenCalledWith(staleId, -1, { full: true });
		expect(createSession).toHaveBeenCalledTimes(1);
		expect(createSession).toHaveBeenCalledWith('/Users/wharsojo/agentic-ai', 'bot-ops', 'whatsapp');
		expect(prompt).toHaveBeenCalledTimes(2);
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map[keyOf(OP)]).toEqual({
			sessionId: freshId,
			cwd: '/Users/wharsojo/agentic-ai',
			dtime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			crid: 'AC86B816'
		});
		expect(send).toHaveBeenCalledWith({ text: 'healed reply' }, expect.anything());
		expect(log.mock.calls.some((c) => String(c[0]).includes(staleId) && String(c[0]).includes(freshId))).toBe(true);
	});

	it('document upload hitting 404 session-not-found on /file heals once without re-downloading media', async () => {
		const staleId = 'session-stale-doc';
		const freshId = 'session-fresh-doc';
		const dl = vi.fn(async () => Buffer.from('%PDF-1.4'));
		const createSession = vi.fn(async () => ({ sessionId: freshId }));
		const events = vi.fn(async (sid: string, _since: number, opts?: { full?: boolean }) => {
			if (sid === staleId && opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true as const, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		const file = vi.fn(async (sid: string, input: { name: string }) => {
			if (sid === staleId) throw new DsiClientError(404, 'session-not-found', 'no such session');
			return { ok: true, path: `/ws/.telegram-inbox/${input.name}` };
		});
		const { d, save } = deps({
			map: { [keyOf(OP)]: { sessionId: staleId, cwd: '/ws' } },
			downloadMediaMessage: dl,
			client: { createSession, events, file } as unknown as RouterClient,
			final: 'doc read'
		});
		const docContent = { documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf', caption: 'review' } };
		const res = await routeUpdate(
			msg({ text: '', key: { remoteJid: OP, fromMe: false, id: 'DOC42' }, message: docContent, full: { key: { remoteJid: OP, fromMe: false, id: 'DOC42' }, message: docContent } }),
			d
		);
		expect(res).toEqual({ action: 'turn', sessionId: freshId, chunks: ['doc read'] });
		expect(dl).toHaveBeenCalledTimes(1); // downloaded ONCE, never re-downloaded on retry
		expect(file).toHaveBeenCalledTimes(2);
		expect(file).toHaveBeenNthCalledWith(1, staleId, expect.objectContaining({ name: 'spec.pdf' }));
		expect(file).toHaveBeenNthCalledWith(2, freshId, expect.objectContaining({ name: 'spec.pdf' }));
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map[keyOf(OP)]).toMatchObject({ sessionId: freshId, crid: 'DOC42' });
	});

	it('/skills heals on confirmed stale session for both listing and skill execution', async () => {
		const staleId = 'session-stale-sk';
		const freshId = 'session-fresh-sk';
		const createSession = vi.fn(async () => ({ sessionId: freshId }));
		const events = vi.fn(async (sid: string, _since: number, opts?: { full?: boolean }) => {
			if (sid === staleId && opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true as const, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		const catalog = vi.fn(async (sid: string) => {
			if (sid === staleId) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true as const, commands: [], skills: [{ name: 'dsi-ports', description: 'Ports', modelInvocable: true }] };
		});
		const a = deps({
			map: { [keyOf(OP)]: { sessionId: staleId, cwd: '/ws' } },
			client: { createSession, events, catalog } as unknown as RouterClient
		});
		expect(await routeUpdate(msg({ text: '/skills', key: { remoteJid: OP, fromMe: false, id: 'SK1' } }), a.d)).toEqual({
			action: 'reply',
			text: '/dsi-ports — Ports'
		});
		expect(a.d.map[keyOf(OP)]).toMatchObject({ sessionId: freshId, crid: 'SK1' });

		// Skill launch (/skills dsi-ports) also uses the healed sessionId for promptAndTurn
		const b = deps({
			map: { [keyOf(OP)]: { sessionId: staleId, cwd: '/ws' } },
			client: { createSession: vi.fn(async () => ({ sessionId: freshId })), events, catalog } as unknown as RouterClient,
			final: 'ports ok'
		});
		const runRes = await routeUpdate(msg({ text: '/skills dsi-ports', key: { remoteJid: OP, fromMe: false, id: 'SK2' } }), b.d);
		expect(runRes).toEqual({ action: 'turn', sessionId: freshId, chunks: ['ports ok'] });
		expect(b.client.prompt).toHaveBeenCalledWith(freshId, { text: '/dsi-ports' });
	});

	it('/cancel clears confirmed stale pointer and replies nothing to cancel without creating a session', async () => {
		const staleId = 'session-stale-cancel';
		const cancel = vi.fn(async () => { throw new DsiClientError(502, 'session/not-found', 'gone'); });
		const events = vi.fn(async (_sid: string, _since: number, opts?: { full?: boolean }) => {
			if (opts?.full) throw new DsiClientError(502, 'session/not-found', 'gone');
			return { ok: true as const, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		const { d, client, save } = deps({
			map: { [keyOf(OP)]: { sessionId: staleId, cwd: '/ws' } },
			client: { cancel, events } as unknown as RouterClient
		});
		expect(await routeUpdate(msg({ text: '/cancel', key: { remoteJid: OP, fromMe: false, id: 'CAN9' } }), d)).toEqual({
			action: 'reply',
			text: 'nothing to cancel'
		});
		expect(client.createSession).not.toHaveBeenCalled();
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map[keyOf(OP)]).toEqual({ sessionId: null, cwd: '/ws', dtime: expect.any(String), crid: 'CAN9' });
	});

	it('unconfirmed session/not-found (events?full=1 200 or 503) and double session/not-found reject without wiping or looping', async () => {
		const staleId = 'session-keep';
		const notFound = new DsiClientError(502, 'session/not-found', 'gone');
		for (const events of [
			vi.fn(async () => ({ ok: true as const, entries: [], lastSeq: -1, running: false, pendingAnswers: [] })),
			vi.fn(async (_sid: string, _since: number, opts?: { full?: boolean }) => {
				if (opts?.full) throw new DsiClientError(503, 'host-unreachable', 'down');
				return { ok: true as const, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
			})
		]) {
			const { d, client, save } = deps({
				map: { [keyOf(OP)]: { sessionId: staleId, cwd: '/ws', dtime: '2026-12-10T00:00:00.000Z', crid: 'OLD' } },
				client: { events, prompt: vi.fn(async () => { throw notFound; }) } as unknown as RouterClient
			});
			await expect(routeUpdate(msg({ text: 'hello' }), d)).rejects.toBe(notFound);
			expect(client.createSession).not.toHaveBeenCalled();
			expect(save).not.toHaveBeenCalled();
			expect(d.map[keyOf(OP)]).toEqual({ sessionId: staleId, cwd: '/ws', dtime: '2026-12-10T00:00:00.000Z', crid: 'OLD' });
		}

		// Double session/not-found: strictly one-shot, never loops
		const secondNotFound = new DsiClientError(502, 'session/not-found', 'still gone');
		const createSession = vi.fn(async () => ({ sessionId: 's-fresh' }));
		const prompt = vi.fn(async (sid: string) => { throw sid === staleId ? notFound : secondNotFound; });
		const events = vi.fn(async (_sid: string, _since: number, opts?: { full?: boolean }) => {
			if (opts?.full) throw notFound;
			return { ok: true as const, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };
		});
		const dbl = deps({
			map: { [keyOf(OP)]: { sessionId: staleId, cwd: '/ws' } },
			client: { createSession, events, prompt } as unknown as RouterClient
		});
		await expect(routeUpdate(msg({ text: 'hello' }), dbl.d)).rejects.toBe(secondNotFound);
		expect(createSession).toHaveBeenCalledTimes(1);
		expect(prompt).toHaveBeenCalledTimes(2);
	});

	it('normal healthy prompt on an existing session stamps dtime and crid and saves the map', async () => {
		const { d, save } = deps({
			map: { [keyOf(OP)]: { sessionId: 's-77', cwd: '/ws', dtime: null, crid: null } },
			final: 'hi'
		});
		await routeUpdate(msg({ text: 'ping', key: { remoteJid: OP, fromMe: false, id: 'MSG-77' } }), d);
		expect(save).toHaveBeenCalledTimes(1);
		expect(d.map[keyOf(OP)]).toEqual({
			sessionId: 's-77',
			cwd: '/ws',
			dtime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			crid: 'MSG77'
		});
	});
});
// ─── ADR-0126 The Heard Voice Note (task 2.2-T): the WhatsApp door hears ───
describe('router — voice notes (ADR-0126 D3/D5/D6)', () => {
	const OGG = { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 7 } };
	const voiceLines = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('voice:'));

	it('(1) an audioMessage + a transcriber seam returning ok → the prompt carries the voice line; client.file is NEVER called', async () => {
		const dl = vi.fn(async () => Buffer.from('ogg'));
		const transcribeVoice = vi.fn(async () => ({ ok: true as const, seconds: 7, text: 'open slack' }));
		const { d } = deps({ downloadMediaMessage: dl, transcribeVoice });
		const r = await routeUpdate(msg({ text: '', message: OGG }), d);
		expect(r.action).toBe('turn');
		expect(dl).toHaveBeenCalledTimes(1);
		expect(transcribeVoice).toHaveBeenCalledWith(Buffer.from('ogg'), { settings: { model: expect.stringMatching(/ggml-base\.bin$/) }, seconds: 7 });
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'Voice note (7 s): "open slack"' });
		expect(d.client.file).not.toHaveBeenCalled();
	});

	it('(2) a failing transcriber → the prompt carries the could-not-be-transcribed line and log got exactly ONE voice: line (with its detail)', async () => {
		const { d, log } = deps({ downloadMediaMessage: async () => Buffer.from('ogg'), transcribeVoice: async () => ({ ok: false as const, seconds: 7, reason: 'failed', detail: 'whisper exited 1' }) });
		await routeUpdate(msg({ text: '', message: OGG }), d);
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'Voice note (7 s) could not be transcribed (failed)' });
		expect(d.client.file).not.toHaveBeenCalled();
		expect(voiceLines(log)).toEqual(['[whatsapp-bot] voice: failed — whisper exited 1']);
	});

	it('(3) a text message → no voice log line, and the prompt is byte-identical to before', async () => {
		const { d, log } = deps({ transcribeVoice: async () => ({ ok: true as const, text: 'never' }) });
		await routeUpdate(msg({ text: 'hello there' }), d);
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'hello there' });
		expect(voiceLines(log)).toEqual([]);
	});

	it('/voice → the two reply strings, routed before any session exists (no session created)', async () => {
		const on = deps({ voiceStatus: () => ({ on: true, detail: 'on (whisper-cli, model ggml-base.bin)' }) });
		expect(await routeUpdate(msg({ text: '/voice' }), on.d)).toEqual({ action: 'reply', text: 'voice notes: on (whisper-cli, model ggml-base.bin)' });
		expect(on.client.createSession).not.toHaveBeenCalled();
		const off = deps({ voiceStatus: () => ({ on: false, detail: 'model missing at /x/ggml-base.bin' }) });
		expect(await routeUpdate(msg({ text: '/voice' }), off.d)).toEqual({ action: 'reply', text: 'voice notes: off — model missing at /x/ggml-base.bin. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)' });
		expect(off.client.createSession).not.toHaveBeenCalled();
	});

	// ADR-0156 D5: the text is the bridge's (voiceReplyText), the status is the seam's — the door spells neither.
	it('/voice off → the bridge text names the flag (AC13); on → unchanged (AC14)', async () => {
		const off = deps({ voiceStatus: () => ({ on: false, detail: 'model missing at /x/y.bin' }) });
		expect(await routeUpdate(msg({ text: '/voice' }), off.d)).toEqual({ action: 'reply', text: 'voice notes: off — model missing at /x/y.bin. Run: dsi dsh --voice (installs whisper-cpp, ffmpeg and the model)' });
		const on = deps({ voiceStatus: () => ({ on: true, detail: 'on (whisper-cli, model ggml-base.bin)' }) });
		expect(await routeUpdate(msg({ text: '/voice' }), on.d)).toEqual({ action: 'reply', text: 'voice notes: on (whisper-cli, model ggml-base.bin)' });
	});

	it('(AC16) an audio message whose transcriber says engine-missing → the prompt line ends with the enable hint', async () => {
		const { d, log } = deps({ downloadMediaMessage: async () => Buffer.from('ogg'), transcribeVoice: async () => ({ ok: false as const, seconds: 4, reason: 'engine-missing' }) });
		await routeUpdate(msg({ text: '', message: OGG }), d);
		const line = vi.mocked(d.client.prompt).mock.calls.map((c) => String(c[1]?.text)).find((t) => t.startsWith('Voice note'))!;
		expect(line).toBe('Voice note (4 s) could not be transcribed (engine-missing) — send /voice to enable voice');
		expect(voiceLines(log)).toEqual(['[whatsapp-bot] voice: engine-missing']);
	});

	it('/voice with the real voiceStatus and an empty-PATH env is NOT reachable through deps (no env seam) — the probe itself is pinned by chat-bridge 1.1-T(12)', () => {
		expect(typeof voiceStatus).toBe('function');
	});
});

describe('readWhatsAppSettings — the voice block (ADR-0126 D6)', () => {
	const write = (extra: string) => { const p = join(mkdtempSync(join(tmpdir(), 'wa-voice-')), 'settings.yaml'); writeFileSync(p, 'dsitoken: t\n' + extra); return readWhatsAppSettings(p); };
	it('a voice block → { model, language } trimmed; no block → no key (the wiring defaults it to on)', () => {
		expect(write('voice:\n  model: /m.bin\n  language: " id "\n').voice).toEqual({ model: '/m.bin', language: 'id' });
		expect(write('').voice).toBeUndefined();
		expect(write('voice: 42\n').voice).toBeUndefined();
	});
});
