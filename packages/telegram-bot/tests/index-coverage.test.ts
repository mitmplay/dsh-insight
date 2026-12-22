import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { notebookLogPath } from '@deepseek-insight/chat-bridge/notebook.ts';
import { settingsPathFor } from '../src/floor-cli.ts';
import type { Bot } from 'grammy';
import type { BotCommand } from 'grammy/types';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { BotsConfigError, type BotSpec } from '@deepseek-insight/chat-bridge/bots-config.ts';
import type { ChatMap } from '@deepseek-insight/chat-bridge/chat-map.ts';
import { DsiClientError, type DsiClient } from '@deepseek-insight/chat-bridge/dsi-client.ts';
import type { StatusListenerOptions } from '@deepseek-insight/chat-bridge/status-listener.ts';
import type { TelegramOut } from '../src/reply-stream.ts';

interface MockBotApi {
	getMe: ReturnType<typeof vi.fn>;
	setMyCommands: ReturnType<typeof vi.fn>;
	getFile: ReturnType<typeof vi.fn>;
	sendMessage: ReturnType<typeof vi.fn>;
	editMessageText: ReturnType<typeof vi.fn>;
	sendPhoto: ReturnType<typeof vi.fn>;
	raw: {
		getForumTopicInfo: ReturnType<typeof vi.fn>;
	};
}

interface MockBotRecord {
	token: string;
	api: MockBotApi;
	messageHandler?: (ctx: unknown) => Promise<void>;
	errorHandler?: (err: unknown) => void;
	start: ReturnType<typeof vi.fn>;
	stop: ReturnType<typeof vi.fn>;
}

const mockState = vi.hoisted(() => ({
	fakeHome: '',
	bots: [] as MockBotRecord[],
	getMeByToken: new Map<string, () => Promise<{ username?: string; id?: number }>>(),
	getForumTopicInfo: undefined as ((args: { chat_id: number; message_thread_id: number }) => Promise<{ name?: unknown } | undefined>) | undefined,
	onBotStart: undefined as ((bot: MockBotRecord, opts?: { onStart?: () => void }) => Promise<void>) | undefined,
	setMyCommandsImpl: undefined as ((commands: readonly BotCommand[]) => Promise<true>) | undefined,
	statusCalls: [] as StatusListenerOptions[],
	parseBotsOverride: undefined as ((...args: unknown[]) => BotSpec[]) | undefined,
	selectBotOverride: undefined as ((...args: unknown[]) => { spec: BotSpec; index: number }) | undefined
}));

vi.mock('node:os', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:os')>();
	const fs = await import('node:fs');
	const path = await import('node:path');
	if (!mockState.fakeHome) {
		mockState.fakeHome = fs.mkdtempSync(path.join(actual.tmpdir(), 'tg-index-cov-home-'));
	}
	return {
		...actual,
		homedir: () => mockState.fakeHome
	};
});

vi.mock('grammy', async (importOriginal) => {
	const actual = await importOriginal<typeof import('grammy')>();
	class MockBot {
		readonly token: string;
		readonly api: MockBotApi;
		messageHandler?: (ctx: unknown) => Promise<void>;
		errorHandler?: (err: unknown) => void;
		start: ReturnType<typeof vi.fn>;
		stop: ReturnType<typeof vi.fn>;

		constructor(token: string) {
			this.token = token;
			this.api = {
				getMe: vi.fn(async () => {
					const fn = mockState.getMeByToken.get(token);
					return fn ? fn() : {};
				}),
				setMyCommands: vi.fn(async (commands: readonly BotCommand[]) => {
					if (mockState.setMyCommandsImpl) return mockState.setMyCommandsImpl(commands);
					return true as const;
				}),
				getFile: vi.fn(async () => ({ file_id: 'f1', file_path: 'photos/1.jpg', file_size: 4 })),
				sendMessage: vi.fn(async () => ({ message_id: 1 })),
				editMessageText: vi.fn(async () => true),
				sendPhoto: vi.fn(async () => ({ message_id: 2 })),
				raw: {
					getForumTopicInfo: vi.fn(async (args: { chat_id: number; message_thread_id: number }) =>
						mockState.getForumTopicInfo ? mockState.getForumTopicInfo(args) : {}
					)
				}
			};
			this.start = vi.fn(async (opts?: { onStart?: () => void }) => {
				if (mockState.onBotStart) {
					await mockState.onBotStart(this, opts);
				} else {
					opts?.onStart?.();
				}
			});
			this.stop = vi.fn(async () => {});
			mockState.bots.push(this);
		}

		on(event: string, handler: (ctx: unknown) => Promise<void>): void {
			if (event === 'message') this.messageHandler = handler;
		}

		catch(handler: (err: unknown) => void): void {
			this.errorHandler = handler;
		}
	}
	return {
		...actual,
		Bot: MockBot
	};
});

vi.mock('@deepseek-insight/chat-bridge/status-listener.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@deepseek-insight/chat-bridge/status-listener.ts')>();
	return {
		...actual,
		startStatusListener: (opts: StatusListenerOptions) => {
			mockState.statusCalls.push(opts);
			const parsed = typeof opts.port === 'string' ? Number(opts.port) : (opts.port ?? 0);
			const port = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
			return {
				port,
				setStatus: () => {},
				close: async () => {}
			};
		}
	};
});

vi.mock('@deepseek-insight/chat-bridge/bots-config.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@deepseek-insight/chat-bridge/bots-config.ts')>();
	return {
		...actual,
		parseBots: (...args: Parameters<typeof actual.parseBots>) =>
			mockState.parseBotsOverride ? mockState.parseBotsOverride(...args) : actual.parseBots(...args),
		selectBot: (...args: Parameters<typeof actual.selectBot>) =>
			mockState.selectBotOverride ? mockState.selectBotOverride(...args) : actual.selectBot(...args)
	};
});

import {
	MISSING_DSI_URL_LINE,
	NOTHING_TO_ANSWER,
	SKILL_LINE_MAX,
	bootIdentity,
	createTurnOwnership,
	foreignTurnBaseline,
	foreignTurnStrategy,
	formatSkillList,
	main,
	notebookLogFor,
	optionAnswerPayload,
	pushCommandMenu,
	readTelegramSettings,
	resolveBotUsernames,
	routeUpdate,
	startCadenceTimer,
	startTurnWatcher,
	telegramMediaLoader,
	toBotUpdate,
	type BotDeps,
	type TelegramSettings
} from '../src/index.ts';

const tempDirs: string[] = [];

function makeTempFile(name: string, content: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'tg-index-cov-'));
	tempDirs.push(dir);
	const p = join(dir, name);
	writeFileSync(p, content, 'utf-8');
	return p;
}

class ExitSignal extends Error {
	readonly code: number | undefined;
	constructor(code: number | undefined) {
		super(`process.exit(${String(code)})`);
		this.code = code;
	}
}

function stubProcessExit() {
	return vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined): never => {
		throw new ExitSignal(typeof code === 'number' ? code : undefined);
	});
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function makeRouterHarness(opts: { chatId?: number; sessionId?: string | null; map?: ChatMap } = {}) {
	const chatId = opts.chatId ?? 42;
	const sent: string[] = [];
	const log = vi.fn();
	const ownership = createTurnOwnership();
	const out: TelegramOut = {
		sendMessage: vi.fn(async (text: string) => {
			sent.push(text);
			return { messageId: sent.length };
		}),
		editMessage: vi.fn(async () => {}),
		sendPhoto: vi.fn(async () => ({ messageId: 99 }))
	};
	const client: DsiClient = {
		createSession: vi.fn(async () => ({ sessionId: 's-new' })),
		prompt: vi.fn(async () => ({ accepted: true })),
		events: vi.fn(async () => ({
			ok: true as const,
			entries: [],
			lastSeq: 0,
			running: false,
			liveStream: null,
			pendingAnswers: []
		})),
		respond: vi.fn(async () => ({ ok: true, accepted: true })),
		cancel: vi.fn(async () => ({ ok: true, accepted: true })),
		file: vi.fn(async (_sid: string, input: { name: string }) => ({ ok: true, path: `/tmp/${input.name}` })),
		turn: vi.fn(async () => ({ ok: true, running: false })),
		catalog: vi.fn(async () => ({ ok: true as const, commands: [], skills: [] })),
		publishWhatsAppPair: vi.fn(async () => ({ ok: true as const })),
		getWhatsAppPair: vi.fn(async () => ({ ok: true as const, record: null }))
	};
	const map: ChatMap = opts.map ?? (opts.sessionId !== undefined ? { [String(chatId)]: { sessionId: opts.sessionId, cwd: '/ws' } } : {});
	const save = vi.fn();
	const load = vi.fn(async () => ({ bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), size: 4 }));
	const deps: BotDeps = {
		settings: { botToken: '1:abc', allowUserIds: [42], token: 'bridge-tok', agentPreset: 'bot-std' },
		client,
		map,
		save,
		chatId,
		out,
		load,
		log,
		ownership
	};
	return { deps, client, out, sent, map, save, load, log, ownership };
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
	if (mockState.fakeHome) {
		rmSync(join(mockState.fakeHome, '.dsi'), { recursive: true, force: true });
	}
	mockState.bots.length = 0;
	mockState.getMeByToken.clear();
	mockState.getForumTopicInfo = undefined;
	mockState.onBotStart = undefined;
	mockState.setMyCommandsImpl = undefined;
	mockState.statusCalls.length = 0;
	mockState.parseBotsOverride = undefined;
	mockState.selectBotOverride = undefined;
	vi.restoreAllMocks();
});

afterAll(() => {
	if (mockState.fakeHome) {
		rmSync(mockState.fakeHome, { recursive: true, force: true });
	}
});

describe('readTelegramSettings & bootIdentity uncovered branches', () => {
	it('readTelegramSettings handles YAML that parses to null (empty file) and throws BotsConfigError', () => {
		const emptyPath = makeTempFile('empty.yaml', '');
		expect(() => readTelegramSettings(emptyPath)).toThrow(BotsConfigError);
	});

	it('readTelegramSettings coerces missing or non-string bridge token to empty string', () => {
		const p = makeTempFile(
			'settings.yaml',
			['dsitoken: 12345', 'telegram:', '  bots:', '    - name: ops', '      botToken: "1:ops"', '      allowUserIds: [42]'].join('\n')
		);
		const settings = readTelegramSettings(p);
		expect(settings.token).toBe('');
		expect(settings.bots).toHaveLength(1);
	});

	it('bootIdentity falls back to peekSlotFromStamp(DSI_URL) when DSI_SLOT is unset', () => {
		const settings: TelegramSettings = {
			botToken: '',
			allowUserIds: [],
			token: 'tok',
			bots: [{ name: 'ops', botToken: '1:ops', allowUserIds: [42], agentPreset: 'bot-std' }]
		};
		const ident = bootIdentity(['--bot', 'ops'], { DSI_URL: 'http://127.0.0.1:5375' }, '', settings);
		expect(ident.status.slot).toBe(3);
		expect(ident.status.upstream).toBe('http://127.0.0.1:5375');
	});

	it('bootIdentity sets slot to null and upstream to empty string when DSI_SLOT is invalid and DSI_URL is undefined', () => {
		const settings: TelegramSettings = {
			botToken: '',
			allowUserIds: [],
			token: 'tok',
			bots: [{ name: 'ops', botToken: '1:ops', allowUserIds: [42], agentPreset: 'bot-std' }]
		};
		const ident = bootIdentity(['--bot', 'ops'], { DSI_SLOT: '0' }, '', settings);
		expect(ident.status.slot).toBeNull();
		expect(ident.status.upstream).toBe('');

		const identBlank = bootIdentity(['--bot', 'ops'], { DSI_SLOT: '   ', DSI_URL: 'http://127.0.0.1:9999' }, '', settings);
		expect(identBlank.status.slot).toBeNull();
		expect(identBlank.status.upstream).toBe('http://127.0.0.1:9999');
	});
});

describe('optionAnswerPayload & formatSkillList edge cases', () => {
	it('skips non-question frames and answers the first question frame', () => {
		const result = optionAnswerPayload(
			[
				{ rpcId: 'rpc-approval', kind: 'approval', body: {} },
				{ rpcId: 'rpc-q', kind: 'question', body: { questions: [{ id: 'q1', options: [{ label: 'Proceed' }] }] } }
			],
			1
		);
		expect(result).toEqual({
			rpcId: 'rpc-q',
			payload: { answers: [{ id: 'q1', selected: ['Proceed'] }] },
			label: 'Proceed'
		});
	});

	it('returns null when body.questions is not an array or is empty', () => {
		expect(optionAnswerPayload([{ rpcId: 'r1', kind: 'question', body: { questions: 'bad' } }], 1)).toBeNull();
		expect(optionAnswerPayload([{ rpcId: 'r2', kind: 'question', body: { questions: [] } }], 1)).toBeNull();
	});

	it('returns null when question options is not an array', () => {
		expect(optionAnswerPayload([{ rpcId: 'r3', kind: 'question', body: { questions: [{ id: 'q1', options: 'nope' }] } }], 1)).toBeNull();
	});

	it('defaults question id to empty string when q.id is not a string', () => {
		const result = optionAnswerPayload(
			[{ rpcId: 'r4', kind: 'question', body: { questions: [{ id: 99, options: [{ label: 'Yes' }] }] } }],
			1
		);
		expect(result).toEqual({
			rpcId: 'r4',
			payload: { answers: [{ id: '', selected: ['Yes'] }] },
			label: 'Yes'
		});
	});

	it('formatSkillList handles empty description and truncates at SKILL_LINE_MAX', () => {
		const longDesc = 'a'.repeat(SKILL_LINE_MAX + 25) + '\nsecond line';
		const out = formatSkillList([
			{ name: 'empty', description: '', modelInvocable: true },
			{ name: 'long', description: longDesc, modelInvocable: false }
		]);
		expect(out).toBe(`/empty — \n/long — ${'a'.repeat(SKILL_LINE_MAX)}`);
	});
});

describe('promptAndStream, foreignTurnBaseline, foreignTurnStrategy, startTurnWatcher, skillsCommand', () => {
	it('re-throws non-busy errors from the model-no-images retry prompt and releases ownership', async () => {
		const h = makeRouterHarness({ sessionId: 's1' });
		const noImgErr = new DsiClientError(400, 'session/attachment-invalid', 'no vision', {
			reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES'
		});
		const retryErr = new Error('upstream exploded on retry');
		vi.mocked(h.client.prompt).mockRejectedValueOnce(noImgErr).mockRejectedValueOnce(retryErr);

		await expect(
			routeUpdate(
				{ from: { id: 42 }, chat: { id: 42 }, caption: 'describe this', photo: [{ file_id: 'p1' }] },
				h.deps
			)
		).rejects.toThrow('upstream exploded on retry');
		expect(h.ownership.isOwned('s1')).toBe(false);
		expect(h.sent[0]).toContain("The model can't read images");
	});

	it('forwards the stream log callback to deps.log', async () => {
		const h = makeRouterHarness({ sessionId: 's1' });
		h.deps.stream = vi.fn(async (streamOpts) => {
			streamOpts.log?.('stream diagnostic');
			return { messageId: 1, chunks: [], diagrams: [] };
		});

		await routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: 'hello' }, h.deps);
		expect(h.log).toHaveBeenCalledWith('stream diagnostic');
	});

	it('foreignTurnBaseline skips start entries with non-numeric seq and tolerates events errors', async () => {
		const clientWithBadSeq = {
			events: vi.fn(async () => ({
				ok: true as const,
				entries: [
					{ kind: 'turn-lifecycle', phase: 'start', seq: 5 },
					{ kind: 'turn-lifecycle', phase: 'start', seq: 'not-a-number' }
				],
				lastSeq: 6,
				running: false,
				liveStream: null,
				pendingAnswers: []
			}))
		};
		expect(await foreignTurnBaseline(clientWithBadSeq, 's1')).toBe(4);

		const clientRejecting = {
			events: vi.fn(async () => {
				throw new Error('ledger offline');
			})
		};
		expect(await foreignTurnBaseline(clientRejecting, 's1')).toBeUndefined();
	});

	it('foreignTurnStrategy logs String(err) when a non-Error value is thrown', async () => {
		const h = makeRouterHarness({ chatId: -1001, sessionId: 's-foreign' });
		const strategy = foreignTurnStrategy({
			client: h.client,
			map: h.map,
			makeOut: () => h.out,
			log: h.log,
			stream: vi.fn(async () => {
				throw 'raw-string-error';
			})
		});
		await strategy('s-foreign');
		expect(h.log).toHaveBeenCalledTimes(1);
		expect(String(h.log.mock.calls[0]?.[0])).toContain('raw-string-error');
	});

	it('startTurnWatcher runs and stops cleanly when intervalMs is omitted', async () => {
		const h = makeRouterHarness({ chatId: -1001, sessionId: 's-watch' });
		const watcher = startTurnWatcher({
			client: h.client,
			map: h.map,
			ownership: h.ownership,
			strategy: vi.fn(async () => {})
		});
		watcher.start();
		await vi.waitFor(() => expect(h.client.turn).toHaveBeenCalledWith('s-watch'));
		await watcher.stop();
	});

	it('skillsCommand re-throws non-DsiClientError failures from client.catalog', async () => {
		const h = makeRouterHarness({ sessionId: 's1' });
		vi.mocked(h.client.catalog).mockRejectedValueOnce(new Error('socket hang up'));
		await expect(routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: '/skills' }, h.deps)).rejects.toThrow('socket hang up');
	});
});

describe('routeUpdate uncovered command edge branches', () => {
	it('/status with no session replies with guidance and skips client.events', async () => {
		const h = makeRouterHarness();
		await routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: '/status' }, h.deps);
		expect(h.sent).toEqual(['no session yet — send a message or /new']);
		expect(h.client.events).not.toHaveBeenCalled();
	});

	it('/cancel with no session replies with no session yet and skips client.cancel', async () => {
		const h = makeRouterHarness();
		await routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: '/cancel' }, h.deps);
		expect(h.sent).toEqual(['no session yet']);
		expect(h.client.cancel).not.toHaveBeenCalled();
	});

	it('/cancel when host reports accepted=false replies nothing to cancel', async () => {
		const h = makeRouterHarness({ sessionId: 's1' });
		vi.mocked(h.client.cancel).mockResolvedValueOnce({ ok: true, accepted: false });
		await routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: '/cancel' }, h.deps);
		expect(h.sent).toEqual(['nothing to cancel']);
	});

	it('/cancel rethrows unconfirmed session/not-found and non-not-found errors without wiping map', async () => {
		const h1 = makeRouterHarness({ sessionId: 's-keep' });
		vi.mocked(h1.client.cancel).mockRejectedValueOnce(new DsiClientError(502, 'session/not-found', 'glitch'));
		await expect(routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: '/cancel' }, h1.deps)).rejects.toThrow('session/not-found');
		expect(h1.map['42']?.sessionId).toBe('s-keep');

		const h2 = makeRouterHarness({ sessionId: 's-keep' });
		vi.mocked(h2.client.cancel).mockRejectedValueOnce(new DsiClientError(503, 'host-unreachable', 'down'));
		await expect(routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: '/cancel' }, h2.deps)).rejects.toThrow('host-unreachable');
		expect(h2.map['42']?.sessionId).toBe('s-keep');
	});

	it('/1 with no session replies NOTHING_TO_ANSWER and skips client.events', async () => {
		const h = makeRouterHarness();
		await routeUpdate({ from: { id: 42 }, chat: { id: 42 }, text: '/1' }, h.deps);
		expect(h.sent).toEqual([NOTHING_TO_ANSWER]);
		expect(h.client.events).not.toHaveBeenCalled();
	});
});

describe('pushCommandMenu, toBotUpdate, telegramMediaLoader, resolveBotUsernames', () => {
	it('pushCommandMenu logs String(err) when setMyCommands throws a non-Error value', async () => {
		const log = vi.fn();
		const ok = await pushCommandMenu(
			{
				setMyCommands: async () => {
					throw 'plain-failure';
				}
			},
			log
		);
		expect(ok).toBe(false);
		expect(log).toHaveBeenCalledWith('[telegram-bot] menu push failed (plain-failure)');
	});

	it('toBotUpdate returns null when msg or msg.from is absent', () => {
		expect(toBotUpdate({} as Parameters<typeof toBotUpdate>[0])).toBeNull();
		expect(toBotUpdate({ msg: { chat: { id: 1 } } } as Parameters<typeof toBotUpdate>[0])).toBeNull();
	});

	it('toBotUpdate preserves caption, photo, document and omits absent username/first_name/text', () => {
		const photo = [{ file_id: 'ph-1' }];
		const document = { file_id: 'doc-1', mime_type: 'application/pdf', file_name: 'a.pdf', file_size: 123 };
		const update = toBotUpdate({
			msg: {
				from: { id: 7 },
				chat: { id: 10 },
				caption: 'attached',
				photo,
				document
			}
		} as Parameters<typeof toBotUpdate>[0]);
		expect(update).toEqual({
			from: { id: 7 },
			chat: { id: 10 },
			caption: 'attached',
			photo,
			document
		});
		const withMsgId = toBotUpdate({
			msg: { from: { id: 7 }, chat: { id: 10 }, message_id: 4201, text: 'hi' }
		} as Parameters<typeof toBotUpdate>[0]);
		expect(withMsgId).toEqual({ from: { id: 7 }, chat: { id: 10 }, messageId: 4201, text: 'hi' });
	});

	it('telegramMediaLoader throws when Telegram returns no file_path', async () => {
		const fakeBot = { api: { getFile: vi.fn(async () => ({ file_id: 'f1' })) } } as unknown as Bot;
		const loader = telegramMediaLoader(fakeBot, 'tok-1');
		await expect(loader('f1')).rejects.toThrow('Telegram returned no file_path');
	});

	it('telegramMediaLoader throws when file download returns non-ok HTTP status', async () => {
		const fakeBot = { api: { getFile: vi.fn(async () => ({ file_id: 'f1', file_path: 'photos/x.jpg' })) } } as unknown as Bot;
		vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('not found', { status: 404 }));
		const loader = telegramMediaLoader(fakeBot, 'tok-1');
		await expect(loader('f1')).rejects.toThrow('Telegram file download failed (404)');
	});

	it('telegramMediaLoader downloads bytes and prefers file_size when present, else bytes.length', async () => {
		const payload = new Uint8Array([1, 2, 3, 4]);
		const getFile = vi
			.fn()
			.mockResolvedValueOnce({ file_id: 'f1', file_path: 'photos/1.jpg', file_size: 99 })
			.mockResolvedValueOnce({ file_id: 'f2', file_path: 'photos/2.jpg' });
		const fakeBot = { api: { getFile } } as unknown as Bot;
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response(payload, { status: 200 }))
			.mockResolvedValueOnce(new Response(payload, { status: 200 }));

		const loader = telegramMediaLoader(fakeBot, 'tok-abc');
		const first = await loader('f1');
		expect(first).toEqual({ bytes: Buffer.from(payload), size: 99 });
		expect(fetchSpy).toHaveBeenNthCalledWith(1, 'https://api.telegram.org/file/bottok-abc/photos/1.jpg');

		const second = await loader('f2');
		expect(second).toEqual({ bytes: Buffer.from(payload), size: 4 });
		expect(fetchSpy).toHaveBeenNthCalledWith(2, 'https://api.telegram.org/file/bottok-abc/photos/2.jpg');
	});

	it('resolveBotUsernames skips empty/missing usernames and omits id when absent', async () => {
		const bots: BotSpec[] = [
			{ name: 'empty', botToken: 't1', allowUserIds: [1], agentPreset: 'bot-std' },
			{ name: 'missing', botToken: 't2', allowUserIds: [1], agentPreset: 'bot-std' },
			{ name: 'noid', botToken: 't3', allowUserIds: [1], agentPreset: 'bot-std' }
		];
		const out = await resolveBotUsernames(bots, async (tok) => {
			if (tok === 't1') return { username: '' };
			if (tok === 't2') return {};
			return { username: 'bot_no_id' };
		});
		expect(out).toEqual({ noid: { name: 'noid', username: 'bot_no_id' } });
	});
});

describe('main() — error-exit paths', () => {
	const VALID_YAML = [
		'dsitoken: bridge-secret',
		'telegram:',
		'  bots:',
		'    - name: ops',
		'      botToken: "1:ops"',
		'      allowUserIds: [42]'
	].join('\n');

	it('exits 1 via notStarting when readTelegramSettings throws an Error', async () => {
		stubProcessExit();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const badPath = makeTempFile('bad.yaml', 'telegram:\n  token: x\n');

		await expect(main({ DSI_CONFIG_PATH: badPath }, ['--bot', 'ops'])).rejects.toThrow(ExitSignal);
		expect(String(errSpy.mock.calls[0]?.[0])).toContain('[telegram-bot] not starting:');
		expect(String(errSpy.mock.calls[0]?.[0])).toContain('has no bots list');
	});

	it('exits 1 via notStarting when readTelegramSettings throws a non-Error', async () => {
		stubProcessExit();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = makeTempFile('ok.yaml', VALID_YAML);
		mockState.parseBotsOverride = () => {
			throw 'non-error-config-fault';
		};

		await expect(main({ DSI_CONFIG_PATH: p }, ['--bot', 'ops'])).rejects.toThrow(ExitSignal);
		expect(String(errSpy.mock.calls[0]?.[0])).toContain('non-error-config-fault');
	});

	it('exits 1 via notStarting when bootIdentity throws an Error (missing --bot) or non-Error', async () => {
		stubProcessExit();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = makeTempFile('ok.yaml', VALID_YAML);

		await expect(main({ DSI_CONFIG_PATH: p }, [])).rejects.toThrow(ExitSignal);
		expect(String(errSpy.mock.calls[0]?.[0])).toContain('--bot <name> is required');

		mockState.selectBotOverride = () => {
			throw 'non-error-select-fault';
		};
		await expect(main({ DSI_CONFIG_PATH: p }, ['--bot', 'ops'])).rejects.toThrow(ExitSignal);
		expect(String(errSpy.mock.calls[1]?.[0])).toContain('non-error-select-fault');
	});

	it('exits 1 reporting missing dsitoken, telegram.botToken, and telegram.allowUserIds (and handles undefined agentPreset)', async () => {
		stubProcessExit();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const noTokenPath = makeTempFile(
			'notoken.yaml',
			['telegram:', '  bots:', '    - name: ops', '      botToken: "1:ops"', '      allowUserIds: [42]'].join('\n')
		);

		await expect(main({ DSI_CONFIG_PATH: noTokenPath }, ['--bot', 'ops'])).rejects.toThrow(ExitSignal);
		expect(String(errSpy.mock.calls[0]?.[0])).toContain('is missing dsitoken');

		mockState.selectBotOverride = () => ({
			index: 0,
			spec: { name: 'ops', botToken: '', allowUserIds: [], agentPreset: undefined as unknown as string }
		});
		await expect(main({ DSI_CONFIG_PATH: noTokenPath }, ['--bot', 'ops'])).rejects.toThrow(ExitSignal);
		expect(String(errSpy.mock.calls[1]?.[0])).toContain('is missing telegram.botToken, telegram.allowUserIds, dsitoken');
	});

	it('exits 1 with MISSING_DSI_URL_LINE when DSI_URL is undefined or blank', async () => {
		stubProcessExit();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = makeTempFile('ok.yaml', VALID_YAML);

		await expect(main({ DSI_CONFIG_PATH: p }, ['--bot', 'ops'])).rejects.toThrow(ExitSignal);
		expect(errSpy).toHaveBeenNthCalledWith(1, MISSING_DSI_URL_LINE);

		await expect(main({ DSI_CONFIG_PATH: p, DSI_URL: '   ' }, ['--bot', 'ops'])).rejects.toThrow(ExitSignal);
		expect(errSpy).toHaveBeenNthCalledWith(2, MISSING_DSI_URL_LINE);
	});

	it('uses default env, default argv, and the default settings path when called with no arguments', async () => {
		stubProcessExit();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const origArgv = process.argv;
		const hadConfig = 'DSI_CONFIG_PATH' in process.env;
		const origConfig = process.env['DSI_CONFIG_PATH'];
		const hadUrl = 'DSI_URL' in process.env;
		const origUrl = process.env['DSI_URL'];
		const hadHome = 'DSI_HOME' in process.env;
		const origHome = process.env['DSI_HOME'];

		mkdirSync(join(mockState.fakeHome, '.dsi'), { recursive: true });
		// A typed DSI_HOME beats the mocked homedir() — and in a DSH-child shell it names the OPERATOR's real home.
		// 2026-12-23: this line once wrote the fixture over the operator's live settings.yaml. Unset it FIRST, then resolve.
		delete process.env['DSI_HOME'];
		delete process.env['DSI_CONFIG_PATH'];
		delete process.env['DSI_URL'];
		writeFileSync(settingsPathFor(process.env), VALID_YAML, 'utf-8'); // resolved per call in the mocked temp home (ADR-0140 D1)
		process.argv = ['node', 'index.ts', '--bot', 'ops'];
		try {
			await expect(main()).rejects.toThrow(ExitSignal);
			expect(errSpy).toHaveBeenCalledWith(MISSING_DSI_URL_LINE);
		} finally {
			process.argv = origArgv;
			if (hadConfig) process.env['DSI_CONFIG_PATH'] = origConfig;
			else delete process.env['DSI_CONFIG_PATH'];
			if (hadUrl) process.env['DSI_URL'] = origUrl;
			else delete process.env['DSI_URL'];
			if (hadHome) process.env['DSI_HOME'] = origHome;
			else delete process.env['DSI_HOME'];
		}
	});
});

describe('main() — full boot-to-shutdown lifecycles', () => {
	it('boots multi-bot with status port, watches foreign turns with dead-topic recovery, handles messages/topics/errors, and stops watcher cleanly', async () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

		const settingsPath = makeTempFile(
			'multi.yaml',
			[
				'dsitoken: bridge-tok',
				'telegram:',
				'  bots:',
				'    - name: ops',
				'      botToken: "1:ops"',
				'      allowUserIds: [42]',
				'      agentPreset: bot-ops',
				'    - name: qa',
				'      botToken: "2:qa"',
				'      allowUserIds: [42]'
			].join('\n')
		);

		const GROUP_CHAT = -100500;
		const PRIV_CHAT = 777;
		const dsiDir = join(mockState.fakeHome, '.dsi');
		mkdirSync(dsiDir, { recursive: true });
		const chatMapFile = join(dsiDir, 'telegram-chats.ops.json');
		writeFileSync(chatMapFile, JSON.stringify({ [String(GROUP_CHAT)]: { sessionId: 's-foreign', cwd: '/tmp/ws' } }), 'utf-8');

		mockState.getMeByToken.set('1:ops', async () => ({ username: 'ops_bot', id: 101 }));
		mockState.getMeByToken.set('2:qa', async () => ({ username: 'qa_bot', id: 102 }));
		mockState.getForumTopicInfo = async ({ message_thread_id }) =>
			message_thread_id === 46 ? { name: 'Ops Alerts' } : undefined;

		let releaseTurnGate!: () => void;
		const turnGate = new Promise<void>((resolve) => {
			releaseTurnGate = resolve;
		});
		let turnCalls = 0;
		let createSessionMode: 'dsi-error' | 'network-error' = 'dsi-error';

		const foreignEntries = [
			{ seq: 1, time: 0, kind: 'turn-lifecycle', phase: 'start' },
			{ seq: 2, time: 0, kind: 'assistant-message', text: 'foreign reply', streaming: false },
			{ seq: 3, time: 0, kind: 'turn-lifecycle', phase: 'end' }
		];

		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = String(input);
			if (url.includes('/session/s-foreign/turn')) {
				turnCalls += 1;
				if (turnCalls === 1) {
					await turnGate;
					return jsonResponse({ ok: true, running: true });
				}
				return jsonResponse({ ok: true, running: false });
			}
			if (url.includes('/session/s-foreign/events')) {
				const sinceMatch = /since=(-?\d+)/.exec(url);
				const since = sinceMatch ? Number(sinceMatch[1]) : -1;
				const entries = since === -2 ? [] : foreignEntries.filter((e) => e.seq > since);
				return jsonResponse({ ok: true, entries, lastSeq: 3, running: false, liveStream: null, pendingAnswers: [] });
			}
			if (url.includes('/session/s-foreign/prompt')) {
				return jsonResponse({ error: { code: 'session/agent-busy', message: 'busy' } }, 502);
			}
			if (url.endsWith('/api/dsh/sessions')) {
				if (createSessionMode === 'dsi-error') {
					return jsonResponse({ error: { code: 'host/offline', message: 'DSH RPC host/offline: down at /home/op/.dsi/logs/x.log' } }, 503); // ADR-0132 D2: the bubble prints this cause, path stripped
				}
				throw new TypeError('ECONNREFUSED');
			}
			return jsonResponse({ ok: true });
		});

		const ctxMessages: Array<{ text: string; other?: Record<string, unknown> }> = [];
		let rejectNextCtxSendWith400 = false;
		let rejectFirstWatcherSendWith400 = true;
		mockState.onBotStart = async (bot, opts) => {
			opts?.onStart?.();
			bot.errorHandler?.(new Error('grammy polling glitch'));
			let rejectAllCtxSends = false;
			const ctxApi = {
				sendMessage: vi.fn(async (_chatId: number, text: string, other?: Record<string, unknown>) => {
					if (rejectAllCtxSends) throw new Error('telegram unreachable');
					if (rejectNextCtxSendWith400 && other && 'message_thread_id' in other) {
						rejectNextCtxSendWith400 = false;
						throw { error_code: 400, description: 'Bad Request: message thread not found' };
					}
					ctxMessages.push({ text, ...(other === undefined ? {} : { other }) });
					return { message_id: ctxMessages.length };
				}),
				editMessageText: vi.fn(async () => true),
				sendPhoto: vi.fn(async () => ({ message_id: 99 }))
			};

			// 1) Update with missing `from` -> ignored early (L888)
			await bot.messageHandler?.({ msg: { chat: { id: PRIV_CHAT } }, api: ctxApi });

			// 2) /ws updates map and triggers save(map) (L833)
			await bot.messageHandler?.({
				msg: { from: { id: 42 }, chat: { id: PRIV_CHAT }, text: '/ws /tmp/next-ws' },
				api: ctxApi
			});

			// 3) Group topic message exercises topicName (L870) and rememberTopic (L892); prompt returns busy cleanly
			await bot.messageHandler?.({
				msg: {
					from: { id: 42, username: 'alice', first_name: 'Alice' },
					chat: { id: GROUP_CHAT, title: 'Ops Room' },
					text: '@ops_bot check alerts',
					is_topic_message: true,
					message_thread_id: 46
				},
				api: ctxApi
			});

			// Also cover topicName when getForumTopicInfo returns undefined (thread 47)
			await bot.messageHandler?.({
				msg: {
					from: { id: 42 },
					chat: { id: GROUP_CHAT, title: 'Ops Room' },
					text: '@ops_bot second topic',
					is_topic_message: true,
					message_thread_id: 47
				},
				api: ctxApi
			});

			// 4) Handler dead-topic recovery triggers L890 () => topicMemory.forget(chatId)
			rejectNextCtxSendWith400 = true;
			await bot.messageHandler?.({
				msg: { from: { id: 42 }, chat: { id: GROUP_CHAT }, text: '/id' },
				api: ctxApi
			});

			// 5) Re-remember topic 46 on GROUP_CHAT, then let the watcher stream a foreign turn and hit its dead-topic hook (L855)
			await bot.messageHandler?.({
				msg: {
					from: { id: 42 },
					chat: { id: GROUP_CHAT, title: 'Ops Room' },
					text: '@ops_bot remember 46',
					is_topic_message: true,
					message_thread_id: 46
				},
				api: ctxApi
			});

			bot.api.sendMessage.mockImplementation(async (_chatId: number, _text: string, other?: Record<string, unknown>) => {
				if (rejectFirstWatcherSendWith400 && other && 'message_thread_id' in other) {
					rejectFirstWatcherSendWith400 = false;
					throw { error_code: 400, description: 'Bad Request: message thread not found' };
				}
				return { message_id: 50 };
			});

			releaseTurnGate();
			await vi.waitFor(() => expect(bot.api.editMessageText).toHaveBeenCalled());

			// 6) Handler catch paths: DsiClientError (L897 cond[0]), unknown error (L897 cond[1]), and sendMessage rejection (.catch L897)
			createSessionMode = 'dsi-error';
			await bot.messageHandler?.({ msg: { from: { id: 42 }, chat: { id: PRIV_CHAT }, text: '/new' }, api: ctxApi });

			createSessionMode = 'network-error';
			await bot.messageHandler?.({ msg: { from: { id: 42 }, chat: { id: PRIV_CHAT }, text: '/new' }, api: ctxApi });

			rejectAllCtxSends = true;
			await bot.messageHandler?.({ msg: { from: { id: 42 }, chat: { id: PRIV_CHAT }, text: '/new' }, api: ctxApi });
		};

		await main(
			{ DSI_CONFIG_PATH: settingsPath, DSI_URL: 'http://127.0.0.1:5175', DSI_SLOT: '1', DSI_TELEGRAM_PORT: '49190' },
			['--bot', 'ops']
		);

		const logs = logSpy.mock.calls.map((c) => String(c[0]));
		expect(logs.some((l) => l.includes('group mentions on: me @ops_bot; other bots @qa_bot'))).toBe(true);
		expect(logs.some((l) => l.includes('turn watcher on: 1 mapped session —'))).toBe(true);
		expect(logs.some((l) => l.includes('status: http://127.0.0.1:49190/'))).toBe(true);
		expect(logs.some((l) => l.includes('long-polling — send /id to any chat to see your id'))).toBe(true);

		const errs = errSpy.mock.calls.map((c) => String(c[0]));
		expect(errs.some((e) => e.includes('[telegram-bot] bot error:'))).toBe(true);
		expect(errs.some((e) => e.includes('[telegram-bot] update failed:'))).toBe(true);
		expect(rejectNextCtxSendWith400).toBe(false);
		expect(rejectFirstWatcherSendWith400).toBe(false);
		expect(errs.filter((e) => e.includes('topic rejected, sent without one'))).toHaveLength(2);
		expect(mockState.bots[0]?.api.sendMessage).toHaveBeenCalledTimes(2);

		// ADR-0132 D2 (1.3-T): the bubble is the host's cause (DSH prefix off, path → last segment) + the probe hint on its own line.
		expect(ctxMessages.some((m) => m.text === 'Something went wrong: down at x.log\n→ dsi-telegram --probe')).toBe(true);
		expect(ctxMessages.some((m) => m.text.includes('503 host/offline') || m.text.includes('/home/op'))).toBe(false);
		expect(ctxMessages.some((m) => m.text === 'Something went wrong: unknown error')).toBe(true);
		expect(mockState.bots[0]?.api.raw.getForumTopicInfo).toHaveBeenCalledWith({ chat_id: GROUP_CHAT, message_thread_id: 46 });
		expect(mockState.bots[0]?.api.editMessageText).toHaveBeenCalledWith(GROUP_CHAT, 50, 'foreign reply', expect.anything());

		const savedMap = JSON.parse(readFileSync(chatMapFile, 'utf-8')) as ChatMap;
		expect(savedMap[String(PRIV_CHAT)]?.cwd).toBe('/tmp/next-ws');
		expect(mockState.statusCalls).toHaveLength(1);
		expect(mockState.statusCalls[0]?.port).toBe('49190');
	});

	it('boots single-bot with status off, 0 mapped sessions, and no peer bots in mention banner', async () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const settingsPath = makeTempFile(
			'solo.yaml',
			['dsitoken: bridge-tok', 'telegram:', '  bots:', '    - name: solo', '      botToken: "3:solo"', '      allowUserIds: [42]'].join('\n')
		);
		mockState.getMeByToken.set('3:solo', async () => ({ username: 'solo_bot', id: 201 }));

		await main({ DSI_CONFIG_PATH: settingsPath, DSI_URL: 'http://127.0.0.1:5175' }, ['--bot', 'solo']);

		const logs = logSpy.mock.calls.map((c) => String(c[0]));
		expect(logs.some((l) => l.includes('group mentions on: me @solo_bot —'))).toBe(true);
		expect(logs.some((l) => l.includes('other bots'))).toBe(false);
		expect(logs.some((l) => l.includes('turn watcher on: 0 mapped sessions —'))).toBe(true);
		expect(logs.some((l) => l.includes('status: off'))).toBe(true);
	});

	it('boots with group mentions off when getMe fails and routes updates with group undefined', async () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const settingsPath = makeTempFile(
			'anon.yaml',
			['dsitoken: bridge-tok', 'telegram:', '  bots:', '    - name: anon', '      botToken: "4:anon"', '      allowUserIds: [42]'].join('\n')
		);
		mockState.getMeByToken.set('4:anon', async () => {
			throw new Error('401 Unauthorized');
		});

		const replies: string[] = [];
		mockState.onBotStart = async (bot, opts) => {
			opts?.onStart?.();
			const ctxApi = {
				sendMessage: vi.fn(async (_chatId: number, text: string) => {
					replies.push(text);
					return { message_id: 1 };
				}),
				editMessageText: vi.fn(async () => true),
				sendPhoto: vi.fn(async () => ({ message_id: 2 }))
			};
			await bot.messageHandler?.({ msg: { from: { id: 42 }, chat: { id: 99 }, text: '/id' }, api: ctxApi });
		};

		await main({ DSI_CONFIG_PATH: settingsPath, DSI_URL: 'http://127.0.0.1:5175' }, ['--bot', 'anon']);

		const logs = logSpy.mock.calls.map((c) => String(c[0]));
		expect(logs.some((l) => l.includes('group mentions off (Telegram did not name this bot)'))).toBe(true);
		expect(replies).toEqual(['chat id: 99\nuser id: 42']);
	});
});

/** ADR-0140 D2 (Task 1.4-T): boot identity and notebook log follow the env the bot is HANDED. */
describe('boot identity & notebook log — the home from the handed env (ADR-0140 D2)', () => {
	it('bootIdentity: the chat map sits under DSI_HOME of the handed env, with the global unset', () => {
		const had = 'DSI_HOME' in process.env;
		const orig = process.env['DSI_HOME'];
		delete process.env['DSI_HOME'];
		try {
			const settings: TelegramSettings = { botToken: '', allowUserIds: [], token: 'tok', bots: [{ name: 'ops', botToken: '1:ops', allowUserIds: [42], agentPreset: 'bot-std' }] };
			const ident = bootIdentity(['--bot', 'ops'], { DSI_URL: 'http://127.0.0.1:5275', DSI_HOME: '/tmp/probe-home/.dsi-2' }, '', settings);
			expect(ident.chatMapPath).toBe('/tmp/probe-home/.dsi-2/telegram-chats.ops.json');
			expect('DSI_HOME' in process.env).toBe(false);
		} finally {
			if (had) process.env['DSI_HOME'] = orig;
		}
	});

	it('notebookLogFor lays the log out like chat-bridge notebookLogPath, under the HANDED home; startCadenceTimer takes env for its fallback path', async () => {
		expect(notebookLogFor({ DSI_HOME: '/tmp/probe-home' }, 'ops', 7)).toBe('/tmp/probe-home/notebook/ops/7.jsonl');
		expect(relative(notebookLogPath('/home/op', 'ops', 7), notebookLogFor({ DSI_HOME_DIR: '/home/op' }, 'ops', 7))).toBe('');
		// the cadence timer's fallback (no deps.logPath) resolves the home from deps.env, not from ~
		const timer = startCadenceTimer({
			client: { events: async () => ({ ok: true, entries: [], lastSeq: 0, running: false, pendingAnswers: [] }), prompt: async () => ({ accepted: true }) } as never,
			fire: async () => false,
			map: {}, save: () => {}, ownership: { isOwned: () => false, release: () => {} } as never, env: { DSI_HOME: '/tmp/probe-home' }, appendLog: (path) => {
			seen.push(path);
		}, log: () => {} });
		seen.length = 0;
		await timer.tick();
		timer.stop();
		expect(seen.every((p) => p.startsWith('/tmp/probe-home/notebook/'))).toBe(true);
	});
});
const seen: string[] = [];
