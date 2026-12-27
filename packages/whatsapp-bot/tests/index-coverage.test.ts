import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { chatMapPathFor, notebookLogFor } from '../src/index.ts';
import { settingsPath } from '../src/floor-cli.ts';
import { notebookLogPath } from '@deepseek-insight/chat-bridge/notebook.ts';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class ExitSentinel extends Error {
	readonly code: number;
	constructor(code: number) {
		super(`EXIT:${code}`);
		this.code = code;
	}
}

interface FakeSock {
	ev: EventEmitter;
	user?: { id?: string; lid?: string };
	logout: ReturnType<typeof vi.fn<() => Promise<void>>>;
	sendMessage: ReturnType<typeof vi.fn<(jid: string, content: Record<string, unknown>) => Promise<unknown>>>;
	sendPresenceUpdate: ReturnType<typeof vi.fn<(type: string, jid: string) => Promise<void>>>;
	end: ReturnType<typeof vi.fn<() => void>>;
	ws: { close: ReturnType<typeof vi.fn<() => void>> };
}

function createFakeSock(user?: { id?: string; lid?: string }): FakeSock {
	return {
		ev: new EventEmitter(),
		...(user ? { user } : {}),
		logout: vi.fn(async () => {}),
		sendMessage: vi.fn(async () => ({})),
		sendPresenceUpdate: vi.fn(async () => {}),
		end: vi.fn(() => {}),
		ws: { close: vi.fn(() => {}) }
	};
}

const hoisted = vi.hoisted(() => {
	const createdTempDirs: string[] = [];
	return {
		createdTempDirs,
		homeDir: '',
		socks: [] as FakeSock[],
		sockConfigs: [] as Array<Record<string, unknown>>,
		nextSockUser: undefined as { id?: string; lid?: string } | undefined,
		makeWASocket: vi.fn(),
		fetchLatestBaileysVersion: vi.fn(),
		downloadMediaMessage: vi.fn(),
		useMultiFileAuthState: vi.fn(),
		saveCreds: vi.fn(),
		authCreds: { me: undefined as { id?: string; lid?: string } | undefined },
		startStatusListener: vi.fn(),
		statusPort: null as number | null,
		statusSetStatus: vi.fn(),
		statusClose: vi.fn(async () => {}),
		httpGet: vi.fn(),
		createDsiClient: vi.fn(),
		dsiClient: null as Record<string, ReturnType<typeof vi.fn>> | null
	};
});

vi.mock('node:os', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:os')>();
	const fs = await import('node:fs');
	const path = await import('node:path');
	if (!hoisted.homeDir) {
		const dir = fs.mkdtempSync(path.join(actual.tmpdir(), 'wa-idx-init-'));
		hoisted.createdTempDirs.push(dir);
		hoisted.homeDir = dir;
	}
	return {
		...actual,
		homedir: () => hoisted.homeDir
	};
});

vi.mock('baileys', () => ({
	DisconnectReason: {
		loggedOut: 401,
		restartRequired: 515,
		connectionClosed: 428
	},
	makeWASocket: (...args: unknown[]) => hoisted.makeWASocket(...args),
	fetchLatestBaileysVersion: (...args: unknown[]) => hoisted.fetchLatestBaileysVersion(...args),
	downloadMediaMessage: (...args: unknown[]) => hoisted.downloadMediaMessage(...args),
	useMultiFileAuthState: (...args: unknown[]) => hoisted.useMultiFileAuthState(...args)
}));

vi.mock('@deepseek-insight/chat-bridge/status-listener.ts', () => ({
	startStatusListener: (...args: unknown[]) => hoisted.startStatusListener(...args)
}));

vi.mock('@deepseek-insight/chat-bridge/floor-plan.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@deepseek-insight/chat-bridge/floor-plan.ts')>();
	return {
		...actual,
		httpGet: (...args: unknown[]) => hoisted.httpGet(...args)
	};
});

vi.mock('@deepseek-insight/chat-bridge/dsi-client.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@deepseek-insight/chat-bridge/dsi-client.ts')>();
	return {
		...actual,
		createDsiClient: (...args: unknown[]) => hoisted.createDsiClient(...args)
	};
});

import {
	LOGOUT_NOT_REACHED_LINE,
	LOGOUT_TIMEOUT_MS,
	MISSING_BOT_LINE,
	MISSING_DSI_URL_LINE,
	MISSING_SLOT_LINE,
	MISSING_WHATSAPP_LINE,
	NOTHING_TO_ANSWER,
	baileysLogger,
	botNameFromArgv,
	createLifecycle,
	createLogoutGuard,
	disconnectCode,
	flagFromArgv,
	formatSkillList,
	isAllowedSender,
	isMentioned,
	main,
	matchSkill,
	optionAnswerPayload,
	pairWindowElapsedLine,
	readWhatsAppSettings,
	routeUpdate,
	selectWhatsAppBot,
	siblingNumbersOnFloor,
	type BotDeps,
	type BotSettings,
	type RouterClient,
	type WaMessage
} from '../src/index.ts';
import { unknownCommandHint } from '../src/commands.ts';
import type { ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { DsiClientError } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import type { WhatsAppBotSpec } from '@deepseek-insight/chat-bridge/bots-config.ts';

const OP = '1@s.whatsapp.net';
const ME = '6281234:9@s.whatsapp.net';
const ME_LID = '777888:12@lid';

const BASE_SETTINGS: BotSettings = {
	allowJids: [OP],
	strangers: 'silent', // ADR-0153 D1 default, spelled out (required on BotSettings)
	allowGroups: false,
	agentPreset: 'bot-ops',
	privateMessage: 'allow'
};

interface MsgInput {
	key?: WaMessage['key'];
	text?: string | undefined;
	mentions?: string[] | undefined;
	message?: Record<string, unknown> | undefined;
	full?: Record<string, unknown> | undefined;
}

function makeMsg(partial: MsgInput = {}): WaMessage {
	const key = partial.key ?? { remoteJid: OP, fromMe: false, id: 'm1' };
	const hasMessageProp = 'message' in partial;
	const message = hasMessageProp ? partial.message : { conversation: partial.text ?? 'hi' };
	const base: WaMessage = {
		key,
		...(partial.text !== undefined ? { text: partial.text } : !('text' in partial) ? { text: 'hi' } : {}),
		...(partial.mentions !== undefined ? { mentions: partial.mentions } : {}),
		...(message !== undefined ? { message } : {}),
		full: partial.full ?? { key, ...(message !== undefined ? { message } : {}) }
	};
	return base;
}

function makeDsiClientMock() {
	return {
		createSession: vi.fn(async (cwd: string, _preset?: string, _door?: string) => ({ sessionId: `s-${cwd}` })),
		prompt: vi.fn(async () => ({ accepted: true })),
		events: vi.fn(async () => ({ entries: [] as Record<string, unknown>[], lastSeq: 0, running: false, pendingAnswers: [] as Array<{ rpcId: string; sessionId: string; kind: 'approval' | 'question'; body: Record<string, unknown>; receivedAt: number }> })),
		respond: vi.fn(async () => ({ ok: true, accepted: true })),
		cancel: vi.fn(async () => ({ ok: true, accepted: true })),
		catalog: vi.fn(async () => ({ ok: true as const, commands: [], skills: [] as Array<{ name: string; description: string }> })),
		turn: vi.fn(async () => ({ ok: true, running: false })),
		file: vi.fn(async (_s: string, input: { name: string }) => ({ ok: true, path: `/ws/.telegram-inbox/${input.name}` })),
		publishWhatsAppPair: vi.fn(async () => ({ ok: true as const })),
		getWhatsAppPair: vi.fn(async () => ({ ok: true as const, record: null }))
	};
}

function makeDeps(
	over: Partial<BotDeps> & { final?: string; outcome?: 'answered' | 'no-reply' | 'never-started'; omitRun?: boolean; omitStartPresence?: boolean; omitLog?: boolean } = {}
) {
	const { final, outcome, omitRun, omitStartPresence, omitLog, ...rest } = over;
	const send = vi.fn(async (_chunk: unknown, _options?: unknown) => {});
	const sendPlain = vi.fn(async (_text: string, _options?: unknown) => {});
	const sendPhoto = vi.fn(async (_photo: Uint8Array) => {}); // ADR-0125 D2 lockstep: WhatsAppOut gained its media seam
	const map: ChatMap = rest.map ?? {};
	const save = rest.save ?? vi.fn();
	const client = makeDsiClientMock();
	if (rest.client) Object.assign(client, rest.client);
	const stop = vi.fn();
	const startPresence = vi.fn(() => ({ stop }));
	const log = vi.fn();
	const run = vi.fn(async (opts: { strategy: { onStart(): Promise<void>; onText?(t: string): Promise<void>; onFinal(t: string): Promise<void> } }) => {
		await opts.strategy.onStart();
		if (opts.strategy.onText) await opts.strategy.onText('partial');
		await opts.strategy.onFinal(outcome === 'never-started' ? '' : (final ?? ''));
		return { outcome: outcome ?? ((final ?? '').length > 0 ? ('answered' as const) : ('no-reply' as const)) };
	});
	const deps: BotDeps = {
		settings: rest.settings ?? BASE_SETTINGS,
		client: client as unknown as RouterClient,
		map,
		save,
		chatId: rest.chatId ?? OP,
		out: rest.out ?? { send, sendPlain, sendPhoto },
		me: 'me' in rest ? rest.me : ME,
		...(rest.meLid !== undefined ? { meLid: rest.meLid } : {}),
		...(rest.botName !== undefined ? { botName: rest.botName } : {}),
		...(omitStartPresence ? {} : { startPresence: rest.startPresence ?? startPresence }),
		...(omitRun ? {} : { run: (rest.run ?? run) as never }),
		...(rest.downloadMediaMessage ? { downloadMediaMessage: rest.downloadMediaMessage } : {}),
		...(omitLog ? {} : { log: rest.log ?? log })
	};
	return { deps, send, sendPlain, sendPhoto, map, save, client, stop, startPresence, run, log };
}

const originalArgv = [...process.argv];
let activeTempDirs: string[] = [];

function makeTempDir(prefix = 'wa-idx-'): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	activeTempDirs.push(dir);
	return dir;
}

function writeSettingsFile(content: string): string {
	const dir = makeTempDir('wa-idx-cfg-');
	const p = join(dir, 'settings.yaml');
	writeFileSync(p, content, 'utf-8');
	return p;
}

beforeEach(() => {
	const freshHome = makeTempDir('wa-idx-home-');
	hoisted.homeDir = freshHome;
	hoisted.socks = [];
	hoisted.sockConfigs = [];
	hoisted.nextSockUser = { id: ME };
	hoisted.authCreds = { me: undefined };
	hoisted.statusPort = null;
	hoisted.statusSetStatus.mockReset();
	hoisted.statusClose.mockReset().mockResolvedValue(undefined);
	hoisted.startStatusListener.mockReset().mockImplementation((opts: { port?: number | string }) => {
		const p = hoisted.statusPort ?? (typeof opts.port === 'number' && opts.port > 0 ? opts.port : typeof opts.port === 'string' && Number(opts.port) > 0 ? Number(opts.port) : null);
		return { port: p, setStatus: hoisted.statusSetStatus, close: hoisted.statusClose };
	});
	hoisted.saveCreds.mockReset().mockResolvedValue(undefined);
	hoisted.useMultiFileAuthState.mockReset().mockImplementation(async () => ({
		state: { creds: hoisted.authCreds, keys: {} },
		saveCreds: hoisted.saveCreds
	}));
	hoisted.fetchLatestBaileysVersion.mockReset().mockResolvedValue({ version: [2, 3000, 1] });
	hoisted.downloadMediaMessage.mockReset().mockResolvedValue(Buffer.from('img-bytes'));
	hoisted.makeWASocket.mockReset().mockImplementation((cfg: Record<string, unknown>) => {
		hoisted.sockConfigs.push(cfg);
		const sock = createFakeSock(hoisted.nextSockUser);
		hoisted.socks.push(sock);
		return sock;
	});
	hoisted.httpGet.mockReset().mockRejectedValue(new Error('ECONNREFUSED'));
	hoisted.dsiClient = makeDsiClientMock();
	hoisted.createDsiClient.mockReset().mockImplementation(() => hoisted.dsiClient);
	process.argv = [...originalArgv];
});

afterEach(() => {
	process.argv = [...originalArgv];
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	for (const dir of activeTempDirs) {
		rmSync(dir, { recursive: true, force: true });
	}
	activeTempDirs = [];
});

afterAll(() => {
	for (const dir of hoisted.createdTempDirs) {
		rmSync(dir, { recursive: true, force: true });
	}
	hoisted.createdTempDirs.length = 0;
});

describe('helpers & settings edge branches', () => {
	it('flagFromArgv detects present and absent flags', () => {
		expect(flagFromArgv(['--bot', 'whatsapp', '--logout'], '--logout')).toBe(true);
		expect(flagFromArgv(['--bot', 'whatsapp'], '--logout')).toBe(false);
		expect(flagFromArgv([], '--logout')).toBe(false);
		expect(botNameFromArgv(['--other', '--bot=ops'])).toBe('ops');
	});

	it('selectWhatsAppBot returns match and throws naming declared bots or (none)', () => {
		const bots: WhatsAppBotSpec[] = [
			{ name: 'whatsapp', allowJids: [], allowGroups: false, agentPreset: 'bot-std' },
			{ name: 'sales', allowJids: [], allowGroups: true, agentPreset: 'bot-ops' }
		];
		expect(selectWhatsAppBot(bots, 'sales')).toEqual({ spec: bots[1], index: 1 });
		expect(() => selectWhatsAppBot(bots, 'ghost')).toThrow('no bot named "ghost" — declared: whatsapp, sales');
		expect(() => selectWhatsAppBot([], 'ghost')).toThrow('no bot named "ghost" — declared: (none)');
	});

	it('isAllowedSender and isMentioned cover non-numeric and undefined edge cases', () => {
		expect(isAllowedSender(undefined, [OP])).toBe(false);
		expect(isAllowedSender('1:5@s.whatsapp.net', [OP])).toBe(true);
		expect(isAllowedSender('not-a-jid', [OP])).toBe(false);
		expect(isAllowedSender('custom-id', ['custom-id'])).toBe(true);

		expect(isMentioned(undefined, ME, ME_LID)).toBe(false);
		expect(isMentioned(['6281234@s.whatsapp.net'], undefined, undefined)).toBe(false);
		expect(isMentioned(['777888@lid'], ME, ME_LID)).toBe(true);
		expect(isMentioned(['raw-alias'], 'raw-alias', undefined)).toBe(true);
		expect(isMentioned(['raw-alias'], 'other-alias', undefined)).toBe(false);
		expect(isMentioned(['raw-alias'], undefined, ME_LID)).toBe(false);
	});

	it('readWhatsAppSettings handles missing file, malformed YAML, empty YAML, and missing sections', () => {
		expect(settingsPath(process.env).startsWith(tmpdir())).toBe(true); // the default settings file resolves per call in the mocked temp home
		expect(readWhatsAppSettings()).toEqual({ token: '', bots: [], wakeupBot: '@' });

		const missing = join(makeTempDir('wa-idx-miss-'), 'does-not-exist.yaml');
		expect(readWhatsAppSettings(missing)).toEqual({ token: '', bots: [], wakeupBot: '@' });

		const badYaml = writeSettingsFile('telegram: [unterminated\n');
		expect(readWhatsAppSettings(badYaml)).toEqual({ token: '', bots: [], wakeupBot: '@' });

		const emptyYaml = writeSettingsFile('# comment only\n');
		expect(readWhatsAppSettings(emptyYaml)).toEqual({ token: '', bots: [], wakeupBot: '@' });

		const noSections = writeSettingsFile('other: true\n');
		expect(readWhatsAppSettings(noSections)).toEqual({ token: '', bots: [], wakeupBot: '@' });

		const badToken = writeSettingsFile('dsitoken: 123\nwhatsapp:\n  wakeupBot: "!"\n');
		expect(readWhatsAppSettings(badToken)).toMatchObject({ token: '', wakeupBot: '!', wakeupBotRaw: '!' });
	});

	it('optionAnswerPayload covers non-question skips, malformed questions/options, and valid selection', () => {
		expect(optionAnswerPayload([], 1)).toBeNull();
		expect(optionAnswerPayload([{ rpcId: 'r1', kind: 'approval', body: {} }], 1)).toBeNull();
		expect(optionAnswerPayload([{ rpcId: 'r1', kind: 'question', body: { questions: 'bad' } }], 1)).toBeNull();
		expect(optionAnswerPayload([{ rpcId: 'r1', kind: 'question', body: { questions: [] } }], 1)).toBeNull();
		expect(optionAnswerPayload([{ rpcId: 'r1', kind: 'question', body: { questions: [{ id: 'q1', options: 'bad' }] } }], 1)).toBeNull();
		expect(optionAnswerPayload([{ rpcId: 'r1', kind: 'question', body: { questions: [{ id: 'q1', options: [{ label: 42 }] }] } }], 1)).toBeNull();
		expect(optionAnswerPayload([{ rpcId: 'r1', kind: 'question', body: { questions: [{ id: 'q1', options: [{ label: 'One' }] }] } }], 2)).toBeNull();

		expect(
			optionAnswerPayload(
				[
					{ rpcId: 'r0', kind: 'approval', body: {} },
					{ rpcId: 'r2', kind: 'question', body: { questions: [{ id: 99, options: [{ label: 'Alpha' }, { label: 'Beta' }] }] } }
				],
				2
			)
		).toEqual({
			rpcId: 'r2',
			payload: { answers: [{ id: '', selected: ['Beta'] }] },
			label: 'Beta'
		});

		expect(
			optionAnswerPayload(
				[{ rpcId: 'r3', kind: 'question', body: { questions: [{ id: 'q-id', options: [{ label: 'Yes' }] }] } }],
				1
			)
		).toEqual({
			rpcId: 'r3',
			payload: { answers: [{ id: 'q-id', selected: ['Yes'] }] },
			label: 'Yes'
		});
	});

	it('formatSkillList, matchSkill, and disconnectCode handle edge inputs', () => {
		expect(formatSkillList([])).toBe('no skills available');
		const longDesc = 'x'.repeat(150) + '\nsecond line';
		expect(
			formatSkillList([{ name: 's1', description: '', modelInvocable: true }, { name: 's2', description: longDesc, modelInvocable: true }])
		).toBe(
			`/s1 — \n/s2 — ${'x'.repeat(120)}`
		);
		expect(matchSkill([{ name: 'Review', description: 'd', modelInvocable: true }], 'review')).toEqual({ name: 'Review', description: 'd', modelInvocable: true });
		expect(matchSkill([{ name: 'Review', description: 'd', modelInvocable: true }], 'missing')).toBeUndefined();

		expect(disconnectCode(null)).toBeUndefined();
		expect(disconnectCode('oops')).toBeUndefined();
		expect(disconnectCode({ output: { statusCode: 401 } })).toBe(401);
		expect(disconnectCode({ payload: { statusCode: 515 } })).toBe(515);
		expect(disconnectCode({})).toBeUndefined();
	});
});

describe('routeUpdate, promptAndTurn, skillsCommand & replyLong uncovered branches', () => {
	it('ignores empty/blank text without media and messages with no resolved sender', async () => {
		const { deps, sendPlain } = makeDeps();
		expect(await routeUpdate(makeMsg({ text: '   ', message: {} }), deps)).toEqual({ action: 'ignored' });
		expect(await routeUpdate(makeMsg({ text: undefined, message: undefined }), deps)).toEqual({ action: 'ignored' });
		expect(await routeUpdate(makeMsg({ text: 'hello', key: { remoteJid: '', fromMe: false, id: 'm1' } }), deps)).toEqual({ action: 'ignored' });
		expect(await routeUpdate(makeMsg({ text: 'hello', key: { fromMe: false, id: 'm2' } }), deps)).toEqual({ action: 'ignored' });
		expect(await routeUpdate(makeMsg({ text: 'hello', key: { remoteJid: '999@g.us', fromMe: false, id: 'm3' } }), deps)).toEqual({ action: 'ignored' });
		expect(sendPlain).not.toHaveBeenCalled();
	});

	it('routes wake-stripped /id in DM and group chip-stripped /id through the command switch', async () => {
		const dm = makeDeps({ settings: { ...BASE_SETTINGS, privateMessage: 'mention', wakeupBot: '@' } });
		const r1 = await routeUpdate(makeMsg({ text: '@bot /id' }), dm.deps);
		expect(r1).toEqual({ action: 'reply', text: `chat id: ${OP}\nyour id: ${OP}` });

		const grp = makeDeps({
			settings: { ...BASE_SETTINGS, allowGroups: true },
			chatId: '123@g.us'
		});
		const r2 = await routeUpdate(
			makeMsg({
				text: '@bot /id',
				key: { remoteJid: '123@g.us', participant: OP, fromMe: false, id: 'g1' },
				mentions: ['6281234@s.whatsapp.net']
			}),
			grp.deps
		);
		expect(r2).toEqual({ action: 'reply', text: `chat id: 123@g.us\nyour id: ${OP}` });
	});

	it('covers /cancel (not accepted), /1 without session, /1 with pending answer, and /unknown', async () => {
		const { deps, client } = makeDeps();
		// /1 when no session exists (L571)
		expect(await routeUpdate(makeMsg({ text: '/1' }), deps)).toEqual({ action: 'reply', text: NOTHING_TO_ANSWER });
		// /cancel when no session exists
		expect(await routeUpdate(makeMsg({ text: '/cancel' }), deps)).toEqual({ action: 'reply', text: 'no session yet' });
		// unknown command
		expect(await routeUpdate(makeMsg({ text: '/notacommand' }), deps)).toEqual({ action: 'reply', text: unknownCommandHint() });

		// create session, then test /cancel accepted:false (L564)
		await routeUpdate(makeMsg({ text: '/new' }), deps);
		client.cancel.mockResolvedValueOnce({ ok: true, accepted: false });
		expect(await routeUpdate(makeMsg({ text: '/cancel' }), deps)).toEqual({ action: 'reply', text: 'nothing to cancel' });

		// /2 with pending question
		client.events.mockResolvedValueOnce({
			entries: [],
			lastSeq: 1,
			running: true,
			pendingAnswers: [
				{ rpcId: 'rpc-1', sessionId: 's', kind: 'question', body: { questions: [{ id: 'q1', options: [{ label: 'A' }, { label: 'B' }] }] }, receivedAt: 1 }
			]
		});
		expect(await routeUpdate(makeMsg({ text: '/2' }), deps)).toEqual({ action: 'reply', text: 'answered: B' });
		expect(client.respond).toHaveBeenCalledWith(expect.any(String), 'rpc-1', { answers: [{ id: 'q1', selected: ['B'] }] });
	});

	it('/skills covers DsiClientError, non-DsiClientError rethrow, replyLong > 4000 chars, and with/without args', async () => {
		const err1 = makeDeps();
		err1.client.catalog.mockRejectedValueOnce(new DsiClientError(503, 'upstream/down', 'offline'));
		expect(await routeUpdate(makeMsg({ text: '/skills' }), err1.deps)).toEqual({
			action: 'reply',
			text: 'skills unavailable (DSI 503 upstream/down)'
		});

		const err2 = makeDeps();
		err2.client.catalog.mockRejectedValueOnce(new Error('network boom'));
		await expect(routeUpdate(makeMsg({ text: '/skills' }), err2.deps)).rejects.toThrow('network boom');

		// > 4000 chars triggers replyLong splitWhatsAppText (L278-279)
		const bigSkills = Array.from({ length: 60 }, (_, i) => ({
			name: `skill-${i}`,
			description: 'description '.repeat(8)
		}));
		const longCase = makeDeps();
		longCase.client.catalog.mockResolvedValueOnce({ ok: true, commands: [], skills: bigSkills });
		const rLong = await routeUpdate(makeMsg({ text: '/skills' }), longCase.deps);
		expect(rLong.action).toBe('reply');
		expect(longCase.sendPlain.mock.calls.length).toBeGreaterThan(1);

		// run skill WITHOUT args and WITH args (L443 both branches)
		const runCase = makeDeps({ final: 'done' });
		runCase.client.catalog.mockResolvedValue({ ok: true, commands: [], skills: [{ name: 'Check', description: 'run checks' }] });
		await routeUpdate(makeMsg({ text: '/skills check' }), runCase.deps);
		expect(runCase.client.prompt).toHaveBeenLastCalledWith(expect.any(String), { text: '/Check' });
		await routeUpdate(makeMsg({ text: '/skills check fast --all' }), runCase.deps);
		expect(runCase.client.prompt).toHaveBeenLastCalledWith(expect.any(String), { text: '/Check fast --all' });
	});

	it('promptAndTurn covers missing startPresence fallback, real runTurn onStart/onText/onFinal, multi-chunk output, and missing msg.message', async () => {
		const { deps, client, send } = makeDeps({ omitStartPresence: true, omitRun: true, omitLog: true });
		const bigReply = `${'Hello world! '.repeat(250)}\n\n${'Second part! '.repeat(250)}`;
		client.events
			.mockResolvedValueOnce({ entries: [], lastSeq: 0, running: false, pendingAnswers: [] }) // baseline before prompt
			.mockResolvedValueOnce({
				entries: [],
				lastSeq: 1,
				running: true,
				pendingAnswers: [],
				liveStream: { id: 'ls1', turn: 1, step: 1, seq: 1, time: 1, text: 'streaming...' }
			} as never)
			.mockResolvedValueOnce({
				entries: [{ kind: 'assistant-message', id: 'a1', seq: 2, time: 2, text: bigReply, streaming: false }],
				lastSeq: 2,
				running: false,
				pendingAnswers: []
			});
		client.turn
			.mockResolvedValueOnce({ ok: true, running: true })
			.mockResolvedValueOnce({ ok: true, running: false });

		// remoteJid undefined (self-DM via remoteJidAlt) + message undefined (hits quote L323 false + crid L335 ?? '')
		const r = await routeUpdate(
			makeMsg({
				text: 'hello',
				key: { remoteJidAlt: OP, fromMe: false, id: 'm9' } as never,
				message: undefined
			}),
			deps
		);
		expect(r.action).toBe('turn');
		expect(send.mock.calls.length).toBeGreaterThan(1);
		expect(send.mock.calls[0]?.[1]).toEqual({ quote: { key: { remoteJidAlt: OP, fromMe: false, id: 'm9' } } });
		expect(send.mock.calls[1]?.[1]).toEqual({});
	});

	it('media path logs download failures with and without status, handles no downloader, and handles text+caption & wake-stripped caption', async () => {
		// Download failures: one with status, one without status (L590)
		const f1 = makeDeps({
			final: 'ok',
			downloadMediaMessage: vi.fn()
				.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 410 }))
				.mockRejectedValueOnce(new Error('timeout'))
		});
		await routeUpdate(
			makeMsg({
				text: 'check these',
				message: {
					imageMessage: { mimetype: 'image/jpeg', fileName: 'a.jpg', caption: 'pic cap' },
					documentMessage: { mimetype: 'application/pdf', fileName: 'b.pdf' }
				}
			}),
			f1.deps
		);
		const logged = f1.log.mock.calls.map((c) => String(c[0]));
		expect(logged.some((l) => l.includes('media: a.jpg — 410 gone'))).toBe(true);
		expect(logged.some((l) => l.includes('media: b.pdf — no status timeout'))).toBe(true);

		// Media without downloadMediaMessage -> fallback note (L599)
		const noDl = makeDeps({ final: 'ok' });
		await routeUpdate(
			makeMsg({
				text: '',
				message: { imageMessage: { mimetype: 'image/jpeg' } }
			}),
			noDl.deps
		);
		expect(noDl.client.prompt).toHaveBeenCalledWith(expect.any(String), {
			text: expect.stringContaining('media is not supported on this bot')
		});

		// Media with model-no-images refusal: retry busy, retry non-busy error, and failed landing with empty text
		const noImgErr = new DsiClientError(400, 'session/attachment-invalid', 'no vision', { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' });
		const imgMsg = makeMsg({ text: '', message: { imageMessage: { mimetype: 'image/png', fileName: 'p.png' } } });

		// landing fails + empty text -> returns reply without retry
		const failLand = makeDeps({ downloadMediaMessage: vi.fn(async () => Buffer.from('png')) });
		failLand.client.prompt.mockRejectedValueOnce(noImgErr);
		failLand.client.file.mockRejectedValueOnce(new Error('disk'));
		const rFailLand = await routeUpdate(imgMsg, failLand.deps);
		expect(rFailLand.action).toBe('reply');
		expect(failLand.client.prompt).toHaveBeenCalledTimes(1);

		// retry throws busy -> replies BUSY
		const retryBusy = makeDeps({ downloadMediaMessage: vi.fn(async () => Buffer.from('png')) });
		retryBusy.client.prompt
			.mockRejectedValueOnce(noImgErr)
			.mockRejectedValueOnce(new DsiClientError(409, 'session/agent-busy', 'busy'));
		const rRetryBusy = await routeUpdate(imgMsg, retryBusy.deps);
		expect(rRetryBusy).toEqual({ action: 'reply', text: 'The agent is busy — try again shortly, or /cancel.' });

		// retry throws non-busy -> rethrows
		const retryErr = makeDeps({ downloadMediaMessage: vi.fn(async () => Buffer.from('png')) });
		retryErr.client.prompt
			.mockRejectedValueOnce(noImgErr)
			.mockRejectedValueOnce(new Error('retry crash'));
		await expect(routeUpdate(imgMsg, retryErr.deps)).rejects.toThrow('retry crash');

		// model-no-images on text-only prompt (no images) -> rethrows
		const textNoImg = makeDeps();
		textNoImg.client.prompt.mockRejectedValueOnce(noImgErr);
		await expect(routeUpdate(makeMsg({ text: 'plain' }), textNoImg.deps)).rejects.toThrow(DsiClientError);

		// landing fails BUT caption text is non-empty -> retries prompt and runs turn
		const retryWithText = makeDeps({ final: 'answered', downloadMediaMessage: vi.fn(async () => Buffer.from('png')) });
		retryWithText.client.prompt.mockRejectedValueOnce(noImgErr).mockResolvedValueOnce({ accepted: true });
		retryWithText.client.file.mockRejectedValueOnce(new Error('disk'));
		const rRetryText = await routeUpdate(
			makeMsg({ text: 'look at this', message: { imageMessage: { mimetype: 'image/png', fileName: 'p.png' } } }),
			retryWithText.deps
		);
		expect(rRetryText).toEqual({ action: 'turn', sessionId: expect.any(String), chunks: ['answered'] });
		expect(retryWithText.client.prompt).toHaveBeenCalledTimes(2);

		// wake-stripped media caption in mention mode + document landing (images.length === 0)
		const wakeDoc = makeDeps({
			final: 'got doc',
			settings: { ...BASE_SETTINGS, privateMessage: 'mention', wakeupBot: '@' },
			downloadMediaMessage: vi.fn(async () => Buffer.from('pdf-bytes'))
		});
		const rDoc = await routeUpdate(
			makeMsg({ text: '', message: { documentMessage: { mimetype: 'application/pdf', fileName: 'spec.pdf', caption: '@bot read pdf' } } }),
			wakeDoc.deps
		);
		expect(rDoc).toEqual({ action: 'turn', sessionId: expect.any(String), chunks: ['got doc'] });
		expect(wakeDoc.client.prompt).toHaveBeenCalledWith(expect.any(String), {
			text: expect.stringContaining('read pdf')
		});

		// never-started and no-reply outcomes with and without log
		const ns = makeDeps({ outcome: 'never-started' });
		await routeUpdate(makeMsg({ text: 'ping' }), ns.deps);
		expect(ns.log.mock.calls.some((c) => String(c[0]).includes('did not start'))).toBe(true);
		const nr = makeDeps({ outcome: 'no-reply', omitLog: true });
		await routeUpdate(makeMsg({ text: 'ping' }), nr.deps);

		// unknown skill branch with settings.cwd
		const unkSkill = makeDeps({ settings: { ...BASE_SETTINGS, cwd: '/custom/ws' } });
		unkSkill.client.catalog.mockResolvedValueOnce({ ok: true, commands: [], skills: [] });
		expect(await routeUpdate(makeMsg({ text: '/skills nope' }), unkSkill.deps)).toEqual({
			action: 'reply',
			text: 'unknown skill — /skills to list'
		});

		// /cancel unconfirmed session/not-found and non-not-found errors rethrow cleanly without wiping map
		const cancelUnconfirmed = makeDeps({ map: { [OP]: { sessionId: 's-keep', cwd: '/w' } } });
		cancelUnconfirmed.client.cancel.mockRejectedValueOnce(new DsiClientError(502, 'session/not-found', 'glitch'));
		await expect(routeUpdate(makeMsg({ text: '/cancel' }), cancelUnconfirmed.deps)).rejects.toThrow('session/not-found');
		expect(cancelUnconfirmed.deps.map[OP]?.sessionId).toBe('s-keep');

		const cancel503 = makeDeps({ map: { [OP]: { sessionId: 's-keep', cwd: '/w' } } });
		cancel503.client.cancel.mockRejectedValueOnce(new DsiClientError(503, 'host-unreachable', 'down'));
		await expect(routeUpdate(makeMsg({ text: '/cancel' }), cancel503.deps)).rejects.toThrow('host-unreachable');
		expect(cancel503.deps.map[OP]?.sessionId).toBe('s-keep');

		// healthy existing session media prompt stamps dtime/crid
		const mediaHealthy = makeDeps({
			map: { [OP]: { sessionId: 's-live', cwd: '/w', dtime: null, crid: null } },
			final: 'seen',
			downloadMediaMessage: vi.fn(async () => Buffer.from('img'))
		});
		await routeUpdate(makeMsg({ text: '', message: { imageMessage: { mimetype: 'image/png' } } }), mediaHealthy.deps);
		expect(mediaHealthy.deps.map[OP]?.dtime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
	});
});

describe('createLifecycle, baileysLogger, createLogoutGuard & siblingNumbersOnFloor edge cases', () => {
	it('createLifecycle covers default clock in inPairWindow, rejected onOpen (Error & non-Error), and close after stopped', async () => {
		const log = vi.fn();
		const reconnect = vi.fn();
		const exit = vi.fn();
		const lc = createLifecycle({
			log,
			onQr: () => true,
			moveAside: (d) => `${d}.moved`,
			reconnect,
			exit,
			authDir: '/tmp/auth',
			pairWindowMs: 60_000,
			onOpen: async ({ first }) => {
				if (first) throw new Error('boom-open');
				throw 'string-open';
			}
		});

		// hits default () => Date.now() inside inPairWindow (L657)
		expect(lc.inPairWindow()).toBe(true);

		// hits onOpen .catch handler (L680) for both Error and non-Error
		lc.onConnectionUpdate({ connection: 'open' });
		lc.onConnectionUpdate({ connection: 'open' });
		await vi.waitFor(() => {
			expect(log).toHaveBeenCalledWith('[whatsapp-bot] open handler failed: boom-open');
			expect(log).toHaveBeenCalledWith('[whatsapp-bot] open handler failed: string-open');
		});

		// close after stopped = true does NOT call reconnect
		const lc2 = createLifecycle({
			log: vi.fn(),
			onQr: () => true,
			moveAside: (d) => `${d}.moved`,
			reconnect,
			exit,
			authDir: '/tmp/auth',
			pairWindowMs: 1_000
		});
		expect(lc2.pairWindowElapsed()).toBe(true);
		reconnect.mockClear();
		lc2.onConnectionUpdate({ connection: 'close' });
		expect(reconnect).not.toHaveBeenCalled();
	});

	it('baileysLogger default args and extra rest args, createLogoutGuard default log & custom timeoutMs', () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const logger = baileysLogger();
		(logger.warn as (...a: unknown[]) => void)({ ignored: true }, undefined, 'extra1', 2);
		expect(errSpy).toHaveBeenCalledWith('[whatsapp-bot] baileys warn: extra1 2');

		const exit = vi.fn();
		const guard = createLogoutGuard({ startedAt: 100, exit, timeoutMs: 500 });
		expect(guard.check(599)).toBe(false);
		expect(guard.check(600)).toBe(true);
		expect(errSpy).toHaveBeenCalledWith(LOGOUT_NOT_REACHED_LINE);
		expect(exit).toHaveBeenCalledWith(2);
	});

	it('siblingNumbersOnFloor ignores status body without bot field', async () => {
		const res = await siblingNumbersOnFloor(1, 4150, async (url) => {
			if (url.endsWith(':4151/')) {
				return { status: 200, text: JSON.stringify({ ok: true, slot: 1, pid: 10, upstream: 'u', startedAt: 't', allowCount: 0 }) };
			}
			throw new Error('ECONNREFUSED');
		});
		expect(res).toEqual([]);
	});
});

describe('main(env) — boot guards, lifecycle, messages, pair window, and --logout', () => {
	const VALID_YAML = [
		'dsitoken: test-token',
		'whatsapp:',
		'  bots:',
		'    - name: whatsapp',
		'      allowJids: ["1@s.whatsapp.net"]',
		'      privateMessage: allow',
		'    - name: sales',
		'      allowJids: []',
		'      allowGroups: true',
		'      privateMessage: mention',
		'  wakeupBot: "!"',
		''
	].join('\n');

	function mockThrowingExit() {
		return vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
			throw new ExitSentinel(Number(code ?? 0));
		});
	}

	it('exits 1 on missing --bot (including default env arg), missing token (with the default settings path), missing whatsapp section, unknown bot, missing DSI_URL, and missing slot', async () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const exitSpy = mockThrowingExit();

		// 1. Missing --bot (using default env param)
		process.argv = ['node', 'index.ts'];
		await expect(main()).rejects.toThrow('EXIT:1');
		expect(errSpy).toHaveBeenCalledWith(`[whatsapp-bot] not starting: ${MISSING_BOT_LINE}`);

		// 2. Missing dsitoken using DEFAULT_SETTINGS_PATH (in mocked temp home, never real ~/.dsi)
		expect(settingsPath(process.env).startsWith(tmpdir())).toBe(true); // the default settings file resolves per call in the mocked temp home
		process.argv = ['node', 'index.ts', '--bot', 'whatsapp'];
		errSpy.mockClear();
		await expect(main({ DSI_URL: 'http://127.0.0.1:5175' })).rejects.toThrow('EXIT:1');
		expect(errSpy.mock.calls[0]?.[0]).toContain('is missing dsitoken');

		// 3. Missing whatsapp section
		const noWa = writeSettingsFile('dsitoken: abc\n');
		errSpy.mockClear();
		await expect(main({ DSI_CONFIG_PATH: noWa, DSI_URL: 'http://127.0.0.1:5175' })).rejects.toThrow('EXIT:1');
		expect(errSpy.mock.calls[0]?.[0]).toContain(MISSING_WHATSAPP_LINE);

		// 4. Unknown --bot name
		const validPath = writeSettingsFile(VALID_YAML);
		errSpy.mockClear();
		process.argv = ['node', 'index.ts', '--bot', 'ghost'];
		await expect(main({ DSI_CONFIG_PATH: validPath, DSI_URL: 'http://127.0.0.1:5175' })).rejects.toThrow('EXIT:1');
		expect(errSpy.mock.calls[0]?.[0]).toContain('--bot ghost:');

		// 5. Missing DSI_URL (undefined & blank)
		process.argv = ['node', 'index.ts', '--bot', 'whatsapp'];
		errSpy.mockClear();
		await expect(main({ DSI_CONFIG_PATH: validPath })).rejects.toThrow('EXIT:1');
		expect(errSpy).toHaveBeenCalledWith(MISSING_DSI_URL_LINE);
		errSpy.mockClear();
		await expect(main({ DSI_CONFIG_PATH: validPath, DSI_URL: '   ' })).rejects.toThrow('EXIT:1');
		expect(errSpy).toHaveBeenCalledWith(MISSING_DSI_URL_LINE);

		// 6. Missing DSI_SLOT with non-stamp DSI_URL
		errSpy.mockClear();
		await expect(main({ DSI_CONFIG_PATH: validPath, DSI_URL: 'http://127.0.0.1:3000', DSI_SLOT: '0' })).rejects.toThrow('EXIT:1');
		expect(errSpy).toHaveBeenCalledWith(MISSING_SLOT_LINE);
		expect(exitSpy).toHaveBeenCalled();
	});

	it('logs pairing mode, privateMessage mention/ununderstood, wakeupBot unusable, explicit DSI_SLOT, and status URL', async () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		hoisted.statusPort = 4251;
		const cfgPath = writeSettingsFile([
			'dsitoken: tok',
			'whatsapp:',
			'  wakeupBot: ""',
			'  bots:',
			'    - name: sales',
			'      allowJids: []',
			'      privateMessage: bogus',
			''
		].join('\n'));
		process.argv = ['node', 'index.ts', '--bot', 'sales'];
		hoisted.authCreds = { me: { lid: '555:1@lid' } };
		await main({ DSI_CONFIG_PATH: cfgPath, DSI_URL: 'http://127.0.0.1:3000', DSI_SLOT: '2', DSI_WHATSAPP_PORT: '4251' });

		const stderrLines = errSpy.mock.calls.map((c) => String(c[0]));
		expect(stderrLines.some((l) => l.includes('pairing mode: bot sales has an empty allowJids'))).toBe(true);
		expect(stderrLines.some((l) => l.includes('private messages: mention (wake "@")') && l.includes('not understood, using mention') && l.includes('unusable, using "@"'))).toBe(true);
		expect(logSpy.mock.calls[0]?.[0]).toContain('status: http://127.0.0.1:4251/');
		expect(logSpy.mock.calls[0]?.[0]).toContain('(slot 2; bot: sales;');

		// Also cover privateMessage: mention + non-string wakeupBot
		errSpy.mockClear();
		const mentionPath = writeSettingsFile([
			'dsitoken: tok',
			'whatsapp:',
			'  wakeupBot: 99',
			'  bots:',
			'    - name: sales',
			'      allowJids: ["1@s.whatsapp.net"]',
			'      privateMessage: mention',
			''
		].join('\n'));
		await main({ DSI_CONFIG_PATH: mentionPath, DSI_URL: 'http://127.0.0.1:5175' });
		const mentionLines = errSpy.mock.calls.map((c) => String(c[0]));
		expect(mentionLines.some((l) => l.includes('private messages: mention (wake "@")') && l.includes('unusable, using "@"'))).toBe(true);
	});

	it('drives socket connect, getMessage, qr, creds.update (success & error), open, reconnect with version fallback, and loggedOut', async () => {
		vi.useFakeTimers();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

		const cfgPath = writeSettingsFile(VALID_YAML);
		process.argv = ['node', 'index.ts', '--bot', 'whatsapp'];
		hoisted.authCreds = { me: undefined };
		await main({ DSI_CONFIG_PATH: cfgPath, DSI_URL: 'http://127.0.0.1:5175', WA_BAILEYS_LOG: 'info' });

		expect(hoisted.socks).toHaveLength(1);
		expect(logSpy.mock.calls[0]?.[0]).toContain('status: off');
		const sock1 = hoisted.socks[0]!;
		const cfg1 = hoisted.sockConfigs[0]!;
		expect(cfg1['version']).toEqual([2, 3000, 1]);

		// Exercise getMessage callback (L921)
		const getMessage = cfg1['getMessage'] as (key: unknown) => Promise<unknown>;
		expect(await getMessage({})).toBeUndefined();

		// QR emission
		sock1.ev.emit('connection.update', { qr: 'RAW-QR-1' });
		expect(stdoutSpy).toHaveBeenCalled();
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes('QR version 1'))).toBe(true);

		// Open with unknown lid first, then with undefined user
		sock1.ev.emit('connection.update', { connection: 'open' });
		await Promise.resolve();
		await Promise.resolve();
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes('group names: me 6281234:9@s.whatsapp.net, lid unknown'))).toBe(true);
		expect(hoisted.statusSetStatus).toHaveBeenCalledWith({ number: '6281234' });

		// creds.update sets meLid and handles saveCreds failure (Error & string)
		sock1.ev.emit('creds.update', { me: { lid: ME_LID } });
		hoisted.saveCreds.mockRejectedValueOnce(new Error('disk full'));
		sock1.ev.emit('creds.update', { me: { lid: '' } });
		hoisted.saveCreds.mockRejectedValueOnce('raw-save-fail');
		sock1.ev.emit('creds.update', {});
		await Promise.resolve();
		await Promise.resolve();
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes('saveCreds failed: disk full'))).toBe(true);
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes('saveCreds failed: raw-save-fail'))).toBe(true);

		// Re-open with meLid now known
		sock1.ev.emit('connection.update', { connection: 'open' });
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes(`lid ${ME_LID}`))).toBe(true);

		// Close with transient error -> schedules reconnect -> fetchLatestBaileysVersion rejects (L915)
		hoisted.fetchLatestBaileysVersion.mockRejectedValueOnce(new Error('offline'));
		hoisted.nextSockUser = undefined;
		sock1.ev.emit('connection.update', {
			connection: 'close',
			lastDisconnect: { error: { output: { statusCode: 428 } }, date: new Date() }
		});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(hoisted.socks).toHaveLength(2);
		expect('version' in hoisted.sockConfigs[1]!).toBe(false);

		// Open on sock2 with sock.user undefined skips paired-as log
		const sock2 = hoisted.socks[1]!;
		errSpy.mockClear();
		sock2.ev.emit('connection.update', { connection: 'open' });
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes('paired as'))).toBe(false);

		// LoggedOut moves authDir aside and exits 1 (L879)
		sock2.ev.emit('connection.update', {
			connection: 'close',
			lastDisconnect: { error: { output: { statusCode: 401 } }, date: new Date() }
		});
		expect(exitSpy).toHaveBeenCalledWith(1);
		const dsiDir = join(hoisted.homeDir, '.dsi');
		expect(readdirSync(dsiDir).some((n) => n.startsWith('whatsapp-auth-1.logged-out-'))).toBe(true);
	});

	it('enforces number guard refusal on open (without moveAside outside pair window, with moveAside inside pair window)', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
		const cfgPath = writeSettingsFile(VALID_YAML);

		hoisted.statusPort = 4151;
		hoisted.httpGet.mockImplementation(async (url: string) => {
			if (url.endsWith(':4150/')) {
				return {
					status: 200,
					text: JSON.stringify({ ok: true, slot: 1, pid: 42, upstream: 'u', startedAt: 't', allowCount: 1, bot: 'whatsapp', number: '6281234' })
				};
			}
			throw new Error('ECONNREFUSED');
		});

		// 1. Outside pair window -> refuses, exits 1, authDir NOT moved aside
		process.argv = ['node', 'index.ts', '--bot', 'sales'];
		await main({ DSI_CONFIG_PATH: cfgPath, DSI_URL: 'http://127.0.0.1:5175', DSI_WHATSAPP_PORT: '4151' });
		const authSales = join(hoisted.homeDir, '.dsi', 'whatsapp-auth-1-sales');
		expect(existsSync(authSales)).toBe(true);
		hoisted.socks[0]!.ev.emit('connection.update', { connection: 'open' });
		await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
		expect(existsSync(authSales)).toBe(true);

		// 2. Inside pair window -> refuses, moves authDir aside, exits 1
		exitSpy.mockClear();
		vi.useFakeTimers();
		await main({
			DSI_CONFIG_PATH: cfgPath,
			DSI_URL: 'http://127.0.0.1:5175',
			DSI_WHATSAPP_PORT: '4151',
			DSI_WHATSAPP_PAIR_WINDOW_MS: '60000'
		});
		hoisted.socks[1]!.ev.emit('connection.update', { connection: 'open' });
		await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
		expect(existsSync(authSales)).toBe(false);
		expect(readdirSync(join(hoisted.homeDir, '.dsi')).some((n) => n.startsWith('whatsapp-auth-1-sales.logged-out-'))).toBe(true);
	});

	it('pair window timer fires lifecycle.pairWindowElapsed and exits 1 when no scan happens', async () => {
		vi.useFakeTimers();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

		const cfgPath = writeSettingsFile(VALID_YAML);
		process.argv = ['node', 'index.ts', '--bot', 'sales'];
		await main({ DSI_CONFIG_PATH: cfgPath, DSI_URL: 'http://127.0.0.1:5175', DSI_WHATSAPP_PAIR_WINDOW_MS: '60000' });

		await vi.advanceTimersByTimeAsync(60_000);
		expect(errSpy).toHaveBeenCalledWith(pairWindowElapsedLine(60_000));
		expect(exitSpy).toHaveBeenCalledWith(1);
	});

	it('--logout mode ignores qr & messages, logs out on open and exits 0, and triggers watchdog exit 2 on timeout', async () => {
		vi.useFakeTimers();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
		const cfgPath = writeSettingsFile(VALID_YAML);

		// 1. --bot whatsapp --logout (authDirForSlot branch) -> open -> logout() -> loggedOut -> exit 0
		process.argv = ['node', 'index.ts', '--bot', 'whatsapp', '--logout'];
		await main({ DSI_CONFIG_PATH: cfgPath, DSI_URL: 'http://127.0.0.1:5175' });
		expect(logSpy.mock.calls[0]?.[0]).toContain('logging out');
		expect(hoisted.startStatusListener).toHaveBeenCalledWith(expect.objectContaining({ port: 0 }));

		const sock1 = hoisted.socks[0]!;
		// QR is ignored (L877 () => false)
		sock1.ev.emit('connection.update', { qr: 'IGNORED-QR' });
		// messages.upsert is ignored in logout mode (L943)
		sock1.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [{ key: { remoteJid: OP, fromMe: false, id: 'm1' }, message: { conversation: 'hi' } }]
		});
		expect(sock1.sendMessage).not.toHaveBeenCalled();

		// Open triggers sock.logout(), then 401 exits 0
		sock1.ev.emit('connection.update', { connection: 'open' });
		await Promise.resolve();
		expect(sock1.logout).toHaveBeenCalledTimes(1);
		sock1.ev.emit('connection.update', {
			connection: 'close',
			lastDisconnect: { error: { output: { statusCode: 401 } }, date: new Date() }
		});
		expect(exitSpy).toHaveBeenCalledWith(0);

		// 2. --bot sales --logout (authDirFor branch, empty allowJids) -> never opens -> watchdog exits 2 (L981, L874)
		exitSpy.mockClear();
		errSpy.mockClear();
		process.argv = ['node', 'index.ts', '--bot', 'sales', '--logout'];
		await main({ DSI_CONFIG_PATH: cfgPath, DSI_URL: 'http://127.0.0.1:5175' });
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes('pairing mode'))).toBe(false);
		await vi.advanceTimersByTimeAsync(LOGOUT_TIMEOUT_MS);
		expect(errSpy).toHaveBeenCalledWith(LOGOUT_NOT_REACHED_LINE);
		expect(exitSpy).toHaveBeenCalledWith(2);
	});

	it('messages.upsert dispatches text, presence, save, media download, mentions, non-notify skip, and error fallback', async () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const cfgPath = writeSettingsFile(VALID_YAML);
		process.argv = ['node', 'index.ts', '--bot', 'whatsapp'];
		await main({ DSI_CONFIG_PATH: cfgPath, DSI_URL: 'http://127.0.0.1:5175' });

		const sock = hoisted.socks[0]!;
		const client = hoisted.dsiClient!;

		// Non-notify batch is ignored
		sock.ev.emit('messages.upsert', {
			type: 'append',
			messages: [{ key: { remoteJid: OP, fromMe: false, id: 'skip1' }, message: { conversation: 'old' } }]
		});
		expect(client['prompt']).not.toHaveBeenCalled();

		// Plain text message with alt JIDs & crid -> saves chatMap (L853), starts presence (L964x2), runs turn (onStart/onText/onFinal), sends reply
		client['events']!
			.mockResolvedValueOnce({ entries: [], lastSeq: 0, running: false, pendingAnswers: [] })
			.mockResolvedValueOnce({
				entries: [],
				lastSeq: 1,
				running: true,
				pendingAnswers: [],
				liveStream: { id: 'ls', turn: 1, step: 1, seq: 1, time: 1, text: 'typing...' }
			})
			.mockResolvedValueOnce({
				entries: [{ kind: 'assistant-message', id: 'a1', seq: 2, time: 2, text: 'hello back', streaming: false }],
				lastSeq: 2,
				running: false,
				pendingAnswers: []
			});
		client['turn']!
			.mockResolvedValueOnce({ ok: true, running: true })
			.mockResolvedValueOnce({ ok: true, running: false });

		sock.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [
				{
					key: { remoteJid: OP, remoteJidAlt: '1@lid', participantAlt: '2@s.whatsapp.net', fromMe: false, id: 'MSG1' },
					message: { extendedTextMessage: { text: 'hello bot', contextInfo: { mentionedJid: [ME] } } }
				},
				// Also cover fromMe, missing message, missing id, missing remoteJid, participant present
				{
					key: { participant: OP, fromMe: true }
				}
			]
		});

		await vi.waitFor(() => {
			expect(sock.sendMessage).toHaveBeenCalledWith(OP, expect.objectContaining({ text: 'hello back' }));
			expect(errSpy.mock.calls.some((c) => String(c[0]).includes('turn done: 1 chunk(s)'))).toBe(true);
		});
		// Allow finally { presence.stop() } to complete
		await new Promise((r) => setTimeout(r, 0));
		expect(sock.sendPresenceUpdate).toHaveBeenCalledWith('composing', OP);
		expect(existsSync(join(hoisted.homeDir, '.dsi', 'whatsapp-chats.json'))).toBe(true);
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes('(fromMe): (media)'))).toBe(true);

		// Media message triggers main's downloadMediaMessage wrapper (L966)
		sock.sendMessage.mockClear();
		client['events']!
			.mockResolvedValueOnce({ entries: [], lastSeq: 2, running: false, pendingAnswers: [] })
			.mockResolvedValueOnce({
				entries: [{ kind: 'assistant-message', id: 'a2', seq: 3, time: 3, text: 'nice photo', streaming: false }],
				lastSeq: 3,
				running: false,
				pendingAnswers: []
			});
		client['turn']!.mockResolvedValueOnce({ ok: true, running: false });
		sock.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [{ key: { remoteJid: OP, fromMe: false, id: 'IMG1' }, message: { imageMessage: { mimetype: 'image/png', fileName: 'pic.png' } } }]
		});
		await vi.waitFor(() => {
			expect(hoisted.downloadMediaMessage).toHaveBeenCalled();
			expect(sock.sendMessage).toHaveBeenCalledWith(OP, expect.objectContaining({ text: 'nice photo' }));
		});
		await new Promise((r) => setTimeout(r, 0));

		// routeUpdate rejects with DsiClientError -> logs and sends status/code (L968-970)
		sock.sendMessage.mockClear();
		client['prompt']!.mockRejectedValueOnce(new DsiClientError(502, 'bad_gateway', 'DSH RPC bad_gateway: boom'));
		sock.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [{ key: { remoteJid: OP, fromMe: false, id: 'ERR1' }, message: { conversation: 'trigger dsi err' } }]
		});
		await vi.waitFor(() => {
			// ADR-0132 D2 (1.3-T): cause + hint line.
			expect(sock.sendMessage).toHaveBeenCalledWith(OP, expect.objectContaining({ text: 'Something went wrong: boom\n→ dsi-whatsapp --probe' }));
		});

		// routeUpdate rejects with non-Error AND sendMessage rejects -> hits unknown error + .catch(() => {}) (L969-970)
		client['prompt']!.mockRejectedValueOnce('raw-failure');
		sock.sendMessage.mockRejectedValueOnce(new Error('send failed'));
		sock.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [{ key: { remoteJid: OP, fromMe: false, id: 'ERR2' }, message: { conversation: 'trigger unknown err' } }]
		});
		await vi.waitFor(() => {
			expect(errSpy.mock.calls.some((c) => String(c[0]).includes('update failed: raw-failure'))).toBe(true);
			expect(sock.sendMessage).toHaveBeenCalledWith(OP, expect.objectContaining({ text: 'Something went wrong: unknown error' }));
		});

		// ADR-0132 D2 (1.3-T): an absolute path in the host's message reaches the chat as its last segment only.
		sock.sendMessage.mockClear();
		client['prompt']!.mockRejectedValueOnce(new DsiClientError(502, 'gateway/internal', 'resume failed for /Users/x/y/z.js'));
		sock.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [{ key: { remoteJid: OP, fromMe: false, id: 'ERR3' }, message: { conversation: 'trigger path' } }]
		});
		await vi.waitFor(() => {
			expect(sock.sendMessage).toHaveBeenCalledWith(OP, expect.objectContaining({ text: 'Something went wrong: resume failed for z.js\n→ dsi-whatsapp --probe' }));
		});
	});
});

describe('module top-level guards (PKG_VERSION catch & isMain)', () => {
	afterEach(() => {
		vi.doUnmock('node:fs');
		vi.resetModules();
	});

	it('PKG_VERSION falls back to 0.0.0 when package.json cannot be read, and isMain catches bad argv[1]', async () => {
		vi.resetModules();
		vi.doMock('node:fs', async (importOriginal) => {
			const actual = await importOriginal<typeof import('node:fs')>();
			return {
				...actual,
				readFileSync: ((p: Parameters<typeof actual.readFileSync>[0], ...rest: unknown[]) => {
					if (String(p).endsWith('package.json')) throw new Error('no pkg');
					return (actual.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
				}) as typeof actual.readFileSync
			};
		});
		process.argv = [process.execPath, join(hoisted.homeDir, 'nonexistent-entry.ts')];
		const fresh = await import('../src/index.ts');
		expect(fresh.PKG_VERSION).toBe('0.0.0');

		// Also cover package.json missing version field (pkg.version ?? '0.0.0')
		vi.resetModules();
		vi.doMock('node:fs', async (importOriginal) => {
			const actual = await importOriginal<typeof import('node:fs')>();
			return {
				...actual,
				readFileSync: ((p: Parameters<typeof actual.readFileSync>[0], ...rest: unknown[]) => {
					if (String(p).endsWith('package.json')) return '{}';
					return (actual.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
				}) as typeof actual.readFileSync
			};
		});
		const fresh2 = await import('../src/index.ts');
		expect(fresh2.PKG_VERSION).toBe('0.0.0');
	});

	it('isMain invokes main().catch(...) when argv[1] resolves to src/index.ts', async () => {
		vi.resetModules();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		let calls = 0;
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
			calls++;
			if (calls === 1) throw new ExitSentinel(Number(code ?? 1));
			return undefined as never;
		});
		const indexPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.ts');
		process.argv = [process.execPath, indexPath];
		await import('../src/index.ts');
		await vi.waitFor(() => {
			expect(exitSpy).toHaveBeenCalledTimes(2);
			expect(errSpy).toHaveBeenCalledWith('[whatsapp-bot] fatal:', expect.any(ExitSentinel));
		});
	});
});

/** ADR-0140 D2 (Task 1.2-T): the chat map follows the env the resolver is handed; the global is untouched. */
describe('chatMapPathFor — the home from the handed env (ADR-0140 D2)', () => {
	it('DSI_HOME through the parameter → <home>/whatsapp-chats[.<name>].json, with the global unset', () => {
		const had = 'DSI_HOME' in process.env;
		const orig = process.env['DSI_HOME'];
		delete process.env['DSI_HOME'];
		try {
			expect(chatMapPathFor('whatsapp', { DSI_HOME: '/x/.dsi-2' })).toBe('/x/.dsi-2/whatsapp-chats.json');
			expect(chatMapPathFor('sales', { DSI_HOME: '/x/.dsi-2' })).toBe('/x/.dsi-2/whatsapp-chats.sales.json');
			expect('DSI_HOME' in process.env).toBe(false);
		} finally {
			if (had) process.env['DSI_HOME'] = orig;
		}
	});

	it('a relative stamp resolves against the base dir; no stamp → the bare boot', () => {
		expect(chatMapPathFor('whatsapp', { DSI_HOME: '.dsi-2', DSI_HOME_DIR: '/home/op' })).toBe('/home/op/.dsi-2/whatsapp-chats.json');
		expect(chatMapPathFor('whatsapp', { DSI_HOME_DIR: '/home/op' })).toBe('/home/op/.dsi/whatsapp-chats.json');
	});

	it('notebookLogFor lays the log out like chat-bridge notebookLogPath, under the HANDED home', () => {
		const env = { DSI_HOME: '/tmp/probe-home' };
		expect(notebookLogFor(env, 'wa-bot', '1@s.whatsapp.net')).toBe('/tmp/probe-home/notebook/wa-bot/1@s.whatsapp.net.jsonl');
		expect(notebookLogFor(env, 'wa-bot', '7')).toBe('/tmp/probe-home/notebook/wa-bot/7.jsonl');
		// the same layout chat-bridge's resolver produces from a base dir
		expect(relative(notebookLogPath('/home/op', 'wa-bot', '7'), notebookLogFor({ DSI_HOME_DIR: '/home/op' }, 'wa-bot', '7'))).toBe('');
	});
});
