import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { API_ROOT, createDsiClient, DsiClientError, type FetchLike } from '../src/dsi-client.ts';

interface Call {
	url: string;
	init: RequestInit | undefined;
}

/** Records every call; answers from a canned body/status; never touches the network. */
function fetchDouble(body: unknown = { ok: true }, status = 200) {
	const calls: Call[] = [];
	const fetch: FetchLike = async (input, init) => {
		calls.push({ url: String(input), init });
		return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	};
	return { calls, fetch };
}

const HEADER = 'Authorization';

describe('createDsiClient — the one DSI door (ADR-0090 D1)', () => {
	it('sets the bearer on every call and uses only /api/dsh/* paths', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, accepted: true, sessionId: 's1', path: '/x', running: false, entries: [], lastSeq: -1, pendingAnswers: [] });
		const c = createDsiClient({ baseUrl: 'http://127.0.0.1:5201', token: 'sekret', fetch });
		await c.createSession('/ws');
		await c.prompt('s1', { text: 'hi' });
		await c.events('s1', 0);
		await c.respond('s1', 'r1', { answers: [] });
		await c.cancel('s1');
		await c.file('s1', { name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' });
		await c.turn('s1');
		expect(calls).toHaveLength(7);
		for (const call of calls) {
			const url = new URL(call.url);
			expect(url.origin).toBe('http://127.0.0.1:5201');
			expect(url.pathname.startsWith('/api/dsh/')).toBe(true);
			expect(new Headers(call.init?.headers).get(HEADER)).toBe('Bearer sekret');
		}
	});

	// Both packages' src/ are swept: dsi-client.ts now lives in chat-bridge and telegram-bot imports it (ADR-0098 D1).
	const SRC_DIRS = [join(import.meta.dirname, '..', 'src'), join(import.meta.dirname, '..', '..', 'telegram-bot', 'src')];

	it('D1 source gate: every /api/ literal in src/ lives in dsi-client.ts and starts with /api/dsh/', () => {
		for (const src of SRC_DIRS) {
			for (const file of readdirSync(src)) {
				const text = readFileSync(join(src, file), 'utf-8');
				for (const m of text.matchAll(/['"`](\/api\/[a-z]+)/g)) {
					expect(file, `${file} mentions ${m[1]}`).toBe('dsi-client.ts');
					expect(m[1]!.startsWith(API_ROOT)).toBe(true);
				}
			}
		}
	});

	it('D1 fetch gate: only dsi-client.ts, index.ts (Telegram download) and floor-cli.ts (the bot status probe) mention fetch(', () => {
		const offenders: string[] = [];
		for (const src of SRC_DIRS) {
			for (const file of readdirSync(src)) {
				const text = readFileSync(join(src, file), 'utf-8');
				if (!/\bfetch\(/.test(text)) continue;
				if (file === 'dsi-client.ts') continue;
				if (file === 'index.ts' && text.includes('api.telegram.org')) continue;
				// ADR-0091 D2: the floor CLI (telegram-bot's floor-cli.ts + chat-bridge's floor-plan.ts) asks the bot's
				// OWN loopback status port (statusUrl from slot.ts) — never DSI. Both NAME fetch() in a comment only.
				if ((file === 'floor-cli.ts' || file === 'floor-plan.ts') && (text.includes('statusUrl(slot)') || text.includes('statusUrlFor(')) && !text.includes('/api/dsh/')) continue;
				offenders.push(file);
			}
		}
		expect(offenders).toEqual([]);
	});

	it('non-2xx → DsiClientError{status, code} (401 unauthorized from the guard)', async () => {
		const { fetch } = fetchDouble({ ok: false, error: { code: 'unauthorized', message: 'nope' } }, 401);
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 'bad', fetch });
		await expect(c.turn('s1')).rejects.toMatchObject({ name: 'DsiClientError', status: 401, code: 'unauthorized' });
	});

	// ADR-0100 D3 / fact 6: the wire already takes agentPreset; the client used to drop it. An ABSENT
	// preset must leave the body byte-identical to before (no key) — the route validates, the client passes.
	it('createSession: no preset → the body is exactly {cwd}; a named preset adds agentPreset; an empty string adds nothing (ADR-0100 D3)', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, sessionId: 's1', path: '/ws' });
		const c = createDsiClient({ baseUrl: 'http://127.0.0.1:5201', token: 'sekret', fetch });
		const bodyOf = (i: number): Record<string, unknown> => JSON.parse(String(calls[i]!.init?.body)) as Record<string, unknown>;
		await c.createSession('/ws');
		expect(bodyOf(0)).toEqual({ cwd: '/ws' });
		expect('agentPreset' in bodyOf(0)).toBe(false);
		await c.createSession('/ws', 'telegram-ops');
		expect(bodyOf(1)).toEqual({ cwd: '/ws', agentPreset: 'telegram-ops' });
		await c.createSession('/ws', '');
		expect(bodyOf(2)).toEqual({ cwd: '/ws' });
		expect(calls[1]!.url).toBe('http://127.0.0.1:5201/api/dsh/sessions');
	});

	// ADR-0104 D1: the birth door rides the same body. Absent → no key (the page's create stays byte-identical).
	it('createSession: no door → the body has no door key; a door adds it; a door plus a preset carries both (ADR-0104 D1)', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, sessionId: 's1' });
		const c = createDsiClient({ baseUrl: 'http://127.0.0.1:5201', token: 'sekret', fetch });
		const bodyOf = (i: number): Record<string, unknown> => JSON.parse(String(calls[i]!.init?.body)) as Record<string, unknown>;
		await c.createSession('/ws', undefined, undefined);
		expect(bodyOf(0)).toEqual({ cwd: '/ws' });
		expect('door' in bodyOf(0)).toBe(false);
		await c.createSession('/ws', undefined, 'telegram');
		expect(bodyOf(1)).toEqual({ cwd: '/ws', door: 'telegram' });
		await c.createSession('/ws', 'bot-ops', 'whatsapp');
		expect(bodyOf(2)).toEqual({ cwd: '/ws', agentPreset: 'bot-ops', door: 'whatsapp' });
	});

	// W5 (ADR-0100 D4, the prompt source envelope) is decision-gated: this pins that W1 leaves prompt() alone.
	it('prompt(): the body is still exactly {text} (+ images) — no source key in this wave (ADR-0100 D4 is gated)', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, accepted: true });
		const c = createDsiClient({ baseUrl: 'http://127.0.0.1:5201', token: 'sekret', fetch });
		await c.prompt('s1', { text: 'hi' });
		await c.prompt('s1', { text: 'look', images: [{ mediaType: 'image/png', data: 'AA==' }] });
		expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ text: 'hi' });
		const withImage = JSON.parse(String(calls[1]!.init?.body)) as Record<string, unknown>;
		expect(Object.keys(withImage).sort()).toEqual(['images', 'text']);
	});

// ADR-0110 D4: the host's refusal reason must survive the trip back to the door.
describe('DsiClientError.details — the host details ride along (ADR-0110 D4)', () => {
	it('(1) a 502 with error.details → the error carries them; status, code and message are unchanged', async () => {
		const { fetch } = fetchDouble({ ok: false, error: { code: 'session/attachment-invalid', message: 'Model "m" does not support image input.', details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' } } }, 502);
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		const err: unknown = await c.prompt('s1', { text: 'hi' }).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(DsiClientError);
		const e = err as DsiClientError;
		expect(e.details).toEqual({ reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });
		expect(e.status).toBe(502);
		expect(e.code).toBe('session/attachment-invalid');
		expect(e.message).toBe('DSI 502 session/attachment-invalid: Model "m" does not support image input.');
	});

	it('(2) the same body WITHOUT details → the details key is ABSENT; the keys stay [status, code, name]', async () => {
		const { fetch } = fetchDouble({ ok: false, error: { code: 'session/attachment-invalid', message: 'no' } }, 502);
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		const err: unknown = await c.prompt('s1', { text: 'hi' }).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(DsiClientError);
		expect('details' in (err as object)).toBe(false);
		expect(Object.keys(err as object)).toEqual(['status', 'code', 'name']);
		expect(Object.keys(new DsiClientError(502, 'a', 'b'))).toEqual(['status', 'code', 'name']);
		expect(Object.keys(new DsiClientError(502, 'a', 'b', { reason: 'x' }))).toEqual(['status', 'code', 'name', 'details']);
	});

	it('(3) a 502 with a non-JSON body → code http-502, and no details', async () => {
		const fetch: FetchLike = async () => new Response('bad gateway', { status: 502 });
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		const err: unknown = await c.prompt('s1', { text: 'hi' }).catch((e: unknown) => e);
		expect(err).toMatchObject({ status: 502, code: 'http-502' });
		expect('details' in (err as object)).toBe(false);
	});
});

	it('a non-JSON error body yields an http-<status> code', async () => {
		const fetch: FetchLike = async () => new Response('nope', { status: 503 });
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		await expect(c.cancel('s1')).rejects.toMatchObject({ status: 503, code: 'http-503' });
	});

	it('prompt body is {text, images} and targets …/prompt', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, accepted: true });
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		const images = [{ mediaType: 'image/jpeg' as const, data: 'aGk=', name: 'p.jpg' }];
		await c.prompt('s 1', { text: 'why?', images });
		expect(calls[0]?.url).toBe('http://dsi/api/dsh/session/s%201/prompt');
		expect(calls[0]?.init?.method).toBe('POST');
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ text: 'why?', images });
		await c.prompt('s1', { text: 'plain' });
		expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ text: 'plain' });
	});

	it('file body is {name, mediaType, data} and returns {ok, path}', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, path: '/ws/.telegram-inbox/t/a.txt' });
		const c = createDsiClient({ baseUrl: 'http://dsi/', token: 't', fetch });
		const out = await c.file('s1', { name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' });
		expect(calls[0]?.url).toBe('http://dsi/api/dsh/session/s1/file'); // trailing slash trimmed
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' });
		expect(out).toEqual({ ok: true, path: '/ws/.telegram-inbox/t/a.txt' });
	});

	it('events is a GET with ?since= and carries no body; turn is a GET long-poll', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, entries: [], lastSeq: 3, running: false, pendingAnswers: [] });
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		await c.events('s1', 3);
		await c.turn('s1');
		expect(calls[0]?.url).toBe('http://dsi/api/dsh/session/s1/events?since=3');
		expect(calls[0]?.init?.method).toBe('GET');
		expect(calls[0]?.init?.body).toBeUndefined();
		expect(calls[1]?.url).toBe('http://dsi/api/dsh/session/s1/turn');
	});

	it('events with { full: true } appends &full=1; omitted or { full: false } keeps ?since= only (ADR-0123 D2)', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] });
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		await c.events('s-1', -1);
		await c.events('s-1', -1, { full: false });
		await c.events('s-1', -1, { full: true });
		expect(calls[0]?.url).toBe('http://dsi/api/dsh/session/s-1/events?since=-1');
		expect(calls[1]?.url).toBe('http://dsi/api/dsh/session/s-1/events?since=-1');
		expect(calls[2]?.url).toBe('http://dsi/api/dsh/session/s-1/events?since=-1&full=1');
	});
});

describe('createDsiClient — catalog (ADR-0092 D5)', () => {
	const body = { ok: true, commands: [{ name: 'compact' }], skills: [{ name: 'dsi-sync', description: 'mirror', modelInvocable: true }] };

	it('catalog(s1) is a GET …/api/dsh/session/s1/catalog with the bearer and no body; resolves the body', async () => {
		const { calls, fetch } = fetchDouble(body);
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 'sekret', fetch });
		await expect(c.catalog('s1')).resolves.toEqual(body);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe('http://dsi/api/dsh/session/s1/catalog');
		expect(calls[0]?.init?.method).toBe('GET');
		expect(calls[0]?.init?.body).toBeUndefined();
		expect(new Headers(calls[0]?.init?.headers).get(HEADER)).toBe('Bearer sekret');
	});

	it('a 503 {error:{code:host-down}} rejects with DsiClientError status 503 code host-down', async () => {
		const { fetch } = fetchDouble({ error: { code: 'host-down', message: 'nope' } }, 503);
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		await expect(c.catalog('s1')).rejects.toMatchObject({ name: 'DsiClientError', status: 503, code: 'host-down' });
	});

	it('the sessionId is URL-encoded (a/b → a%2Fb) — one path segment, never two', async () => {
		const { calls, fetch } = fetchDouble(body);
		const c = createDsiClient({ baseUrl: 'http://dsi', token: 't', fetch });
		await c.catalog('a/b');
		expect(calls[0]?.url).toBe('http://dsi/api/dsh/session/a%2Fb/catalog');
	});
});

describe('createDsiClient — WhatsApp pairing (ADR-0117 D1–D2)', () => {
	it('publishWhatsAppPair posts JSON to /api/dsh/whatsapp/pair with Bearer token', async () => {
		const { calls, fetch } = fetchDouble({ ok: true });
		const c = createDsiClient({ baseUrl: 'http://127.0.0.1:5174/', token: 'sekret', fetch });
		const report = {
			bot: 'whatsapp-1',
			slot: 1,
			state: 'qr' as const,
			version: 1,
			qr: '2@abc,def',
			modules: ['101', '010', '101'],
			expiresAt: '2026-12-13T08:03:00.000Z',
			allowCount: 0,
			privateMessage: 'mention' as const,
			wakeupBot: '@'
		};
		await expect(c.publishWhatsAppPair(report)).resolves.toEqual({ ok: true });
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe('http://127.0.0.1:5174/api/dsh/whatsapp/pair');
		expect(calls[0]?.init?.method).toBe('POST');
		expect(new Headers(calls[0]?.init?.headers).get(HEADER)).toBe('Bearer sekret');
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(report);
	});

	it('getWhatsAppPair hits /api/dsh/whatsapp/pair?bot=<encoded> when named and bare path when omitted', async () => {
		const { calls, fetch } = fetchDouble({ ok: true, record: null });
		const c = createDsiClient({ baseUrl: 'http://127.0.0.1:5174', token: 'sekret', fetch });
		await c.getWhatsAppPair('whatsapp-1');
		await c.getWhatsAppPair();
		expect(calls[0]?.url).toBe('http://127.0.0.1:5174/api/dsh/whatsapp/pair?bot=whatsapp-1');
		expect(calls[0]?.init?.method).toBe('GET');
		expect(calls[0]?.init?.body).toBeUndefined();
		expect(calls[1]?.url).toBe('http://127.0.0.1:5174/api/dsh/whatsapp/pair');
		expect(calls[1]?.init?.method).toBe('GET');
	});
});
