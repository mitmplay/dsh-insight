import { describe, expect, it, vi } from 'vitest';

import { NOTHING_TO_ANSWER, NOT_AUTHORIZED, botSettingsOf, isAllowedSender, normaliseAllowJids, normaliseJidEntry, readWhatsAppSettings, routeUpdate, selectWhatsAppBot, type RouterClient, type BotSettings, type WaMessage } from '../src/index.ts';
import { unknownCommandHint } from '../src/commands.ts';
import { keyOf, type ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { ARM_TIMEOUT_MS, LEDGER_HEAD } from '@deepseek-insight/chat-bridge/turn-loop.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ME = 'me@s.whatsapp.net';
const OP = '1@s.whatsapp.net';
const settings: BotSettings = { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops' }; // a configured bot

/** A router whose settings came from the REAL reader, the way main() builds them (ADR-0108 D2: the default lives in the reader, so a hand-built fixture cannot show it). */
function readDeps(yaml: string, over: Partial<Parameters<typeof routeUpdate>[1]> = {}) {
	const p = join(mkdtempSync(join(tmpdir(), 'wa-router-')), 'settings.yaml');
	writeFileSync(p, yaml);
	return deps({ settings: botSettingsOf(selectWhatsAppBot(readWhatsAppSettings(p).bots, 'whatsapp').spec), ...over });
}
const BARE_YAML = 'whatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n  allowGroups: false\n'; // NO agentPreset

function msg(partial: Partial<WaMessage> = {}): WaMessage {
	return { key: { remoteJid: OP, fromMe: false, id: 'm1' }, text: 'hi', message: { conversation: 'hi' }, ...partial };
}

/** Everything the router touches, as spies — `run` drives `onFinal` itself so no turn loop runs. */
function deps(over: Partial<Parameters<typeof routeUpdate>[1]> & { final?: string; outcome?: 'answered' | 'no-reply' | 'never-started' } = {}) {
	const { final, outcome, ...rest } = over;
	const send = vi.fn(async (_chunk: unknown, _options?: unknown) => {});
	const sendPlain = vi.fn(async (_text: string, _options?: unknown) => {});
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
	const d = { settings, client: merged as unknown as RouterClient, map, save, chatId: OP, out: { send, sendPlain }, me: ME, startPresence, log, run: run as never, ...rest };
	return { d, send, sendPlain, map, save, client: merged, stop, startPresence, run, log };
}

describe('router — the gate (W2 2.5-T, kept)', () => {
	it('fromMe echoes are ignored — nothing sent', async () => {
		const { d, send, sendPlain } = deps();
		expect(await routeUpdate(msg({ key: { remoteJid: OP, fromMe: true, id: 'm1' } }), d)).toEqual({ action: 'ignored' });
		expect(send).not.toHaveBeenCalled();
		expect(sendPlain).not.toHaveBeenCalled();
	});

	it('an unknown JID gets Not authorized. — and no DSI call', async () => {
		const { d, sendPlain, client } = deps();
		const r = await routeUpdate(msg({ key: { remoteJid: '999@s.whatsapp.net', fromMe: false, id: 'm2' } }), d);
		expect(r).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(sendPlain).toHaveBeenCalledTimes(1);
		expect(sendPlain).toHaveBeenCalledWith(NOT_AUTHORIZED, { quote: { key: expect.objectContaining({ remoteJid: '999@s.whatsapp.net' }), message: { conversation: 'hi' } } });
		expect(Object.values(client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	});

	it('PAIRING MODE (D3, 2026-12-05): /id answers a JID that is NOT on the allow-list — it is how the operator learns the JID to add', async () => {
		const { d, sendPlain, client } = deps();
		const stranger = '999@s.whatsapp.net';
		const r = await routeUpdate(msg({ text: '/id', key: { remoteJid: stranger, fromMe: false, id: 'm3' } }), d);
		expect(r).toEqual({ action: 'reply', text: 'chat id: ' + stranger + '\nyour id: ' + stranger });
		expect(sendPlain).toHaveBeenCalledTimes(1);
		expect(Object.values(client).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false);
	});

	it('PAIRING MODE: with an EMPTY allow-list a prompt is refused but /id still answers — an unpaired bot cannot be driven', async () => {
		const pairing = { ...settings, allowJids: [] as string[] };
		const prompt = deps({ settings: pairing, chatId: OP });
		expect(await routeUpdate(msg({ text: 'do something' }), prompt.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(prompt.client.prompt).not.toHaveBeenCalled();
		const id = deps({ settings: pairing, chatId: OP });
		expect(await routeUpdate(msg({ text: '/id' }), id.d)).toEqual({ action: 'reply', text: 'chat id: ' + OP + '\nyour id: ' + OP });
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
		const { d: d2, sendPlain: sp2 } = deps();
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

	it('no downloader configured → media is noted, never fetched, and the turn still runs', async () => {
		const { d } = deps();
		await routeUpdate(mediaMsg({ imageMessage: { mimetype: 'image/jpeg' } }), d);
		expect(d.client.prompt).toHaveBeenCalledWith(expect.any(String), { text: 'media is not supported on this bot' });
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
		expect(d.map[keyOf(OP)]).toEqual({ sessionId: 's-live', cwd: '/new/dir' });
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
		const { d, client, map } = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops' }, map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		expect(await routeUpdate(msg({ text: '/new' }), d)).toEqual({ action: 'reply', text: 'new session in /w' });
		expect(client.createSession).toHaveBeenCalledTimes(1);
		expect(client.createSession).toHaveBeenCalledWith('/w', 'bot-ops', 'whatsapp');
		expect(d.map[keyOf(OP)]).toEqual({ sessionId: 's-/w', cwd: '/w' }); // the record stores no preset
	});

	it('/new --coder → the preset argument is bot-coder; the map record has no preset field', async () => {
		const { d, client, map } = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops' }, map: { [keyOf(OP)]: { sessionId: 's-old', cwd: '/w' } } });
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
		expect(d.map[keyOf(OP)]).toEqual({ sessionId: 's-keep', cwd: '/w' });
	});

	// ADR-0108 D2/D3 (W1 1.3-T): the reader's default never shadows a flag, and is never an empty preset.
	it('a bot with NO agentPreset (read from a settings file): a bare /new creates with (cwd, bot-std, whatsapp); the chat map stores no preset', async () => {
		const a = readDeps(BARE_YAML, { map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		await routeUpdate(msg({ text: '/new' }), a.d);
		expect(a.client.createSession).toHaveBeenCalledTimes(1);
		expect(a.client.createSession).toHaveBeenCalledWith('/w', 'bot-std', 'whatsapp');
		expect(a.d.map[keyOf(OP)]).toEqual({ sessionId: 's-/w', cwd: '/w' });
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
		expect(c.d.map[keyOf(OP)]).toEqual({ sessionId: 's-keep', cwd: '/w' });
	});

	it('the first-message create on a bot with NO agentPreset carries bot-std too (three sites, one reader)', async () => {
		const f = readDeps(BARE_YAML);
		await routeUpdate(msg({ text: 'hello' }), f.d);
		expect(f.client.createSession).toHaveBeenCalledWith(join(process.env['HOME'] ?? '', 'agentic-ai'), 'bot-std', 'whatsapp');
	});

	it('a bot with a configured cwd → every create uses it, not the chat map\'s (ADR-0105 A6)', async () => {
		const { d, client } = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops', cwd: '/srv/sales' }, map: { [keyOf(OP)]: { sessionId: null, cwd: '/w' } } });
		await routeUpdate(msg({ text: '/new' }), d);
		expect(client.createSession).toHaveBeenCalledWith('/srv/sales', 'bot-ops', 'whatsapp');
		await routeUpdate(msg({ text: 'hello' }), d); // the first-message create too
		expect(client.createSession).toHaveBeenLastCalledWith('/srv/sales', 'bot-ops', 'whatsapp');
	});
});

describe('one bot per number: each bot answers only its OWN allow-list (ADR-0105 D3/A6)', () => {
	it('a sender on bot A\'s list and not bot B\'s is refused under B and answered under A', async () => {
		const a = deps({ settings: { allowJids: [OP], allowGroups: false, agentPreset: 'bot-ops' } });
		const b = deps({ settings: { allowJids: ['9@s.whatsapp.net'], allowGroups: false, agentPreset: 'bot-ops' } });
		expect(await routeUpdate(msg({ text: 'hello' }), b.d)).toEqual({ action: 'reply', text: NOT_AUTHORIZED });
		expect(b.client.createSession).not.toHaveBeenCalled();
		expect(b.client.prompt).not.toHaveBeenCalled();
		expect((await routeUpdate(msg({ text: 'hello' }), a.d)).action).toBe('turn');
		expect(a.client.createSession).toHaveBeenCalledTimes(1);
		// /id answers before any list (D3) — on both
		expect((await routeUpdate(msg({ text: '/id' }), b.d)).action).toBe('reply');
	});
});
