import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BotCommand } from 'grammy/types';
import { describe, expect, it, vi } from 'vitest';

import { menuCommands } from '../src/commands.ts';
import { MISSING_DSI_URL_LINE } from '../src/index.ts';
import { BotsConfigError } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { bootIdentity, botNameFromArgv, pushCommandMenu, readTelegramSettings, resolveBotUsernames } from '../src/index.ts';
import { createTopicNamer } from '../src/topic.ts';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Boot the real entry (node, child process — native type stripping, ADR-0093 D2) against a tmp settings file; never reaches Telegram. */
function boot(env: Record<string, string | undefined>, argv: string[] = [], settingsYaml = 'dsitoken: deadbeef\ntelegram:\n  bots:\n    - name: default\n      botToken: "1:abc"\n      allowUserIds: [42]\n'): { code: number | null; stdout: string; stderr: string } {
	const settingsPath = join(mkdtempSync(join(tmpdir(), 'tg-boot-')), 'settings.yaml');
	writeFileSync(settingsPath, settingsYaml);
	const r = spawnSync(process.execPath, ['src/index.ts', ...argv], {
		cwd: pkgRoot,
		env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DSI_CONFIG_PATH: settingsPath, ...env },
		encoding: 'utf8',
		timeout: 20_000
	});
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe('boot — no default DSI_URL, the stamp names the floor (ADR-0091 D3)', () => {
	it('main() without DSI_URL → exit 1, one line naming DSI_UI and the dsi-telegram skill', () => {
		const r = boot({ DSI_URL: undefined }, ['--bot', 'default']);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain(MISSING_DSI_URL_LINE);
		expect(r.stderr).toMatch(/DSI_UI/);
		expect(r.stderr).toMatch(/dsi-telegram/);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stdout).not.toMatch(/long-polling/);
	});

	it('an empty DSI_URL counts as unset', () => {
		const r = boot({ DSI_URL: '   ' }, ['--bot', 'default']);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain('DSI_UI');
	});

	it('DEFAULT_DSI_URL is gone from the package — nothing defaults to a port (grep gate)', () => {
		for (const f of ['src/index.ts', '../chat-bridge/src/slot.ts', '../chat-bridge/src/status-listener.ts']) {
			const src = readFileSync(join(pkgRoot, f), 'utf8');
			expect(src, f).not.toMatch(/DEFAULT_DSI_URL/);
		}
		const idx = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		expect(idx).not.toMatch(/env\['DSI_URL'\]\s*\?\?/);
		expect(idx).not.toMatch(/127\.0\.0\.1:\d{4}/);
	});
});

describe('seam wiring (ADR-0097 D3/D5)', () => {
	// Amended 2026-12-11 (ADR-0100 D5-R, the spec's ONE named exception): the pinned literal follows
	// the new construction — the sender is also given the chat's topic reader and the dead-topic hook.
	it('source gate — index.ts builds the out seam with createTelegramOut(ctx.api, chatId, console.error, topicMemory.reader(chatId), …) and never names parse_mode', () => {
		const idx = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		expect(idx).toContain('createTelegramOut(ctx.api, chatId, console.error, topicMemory.reader(chatId), () => topicMemory.forget(chatId))');
		expect(idx).not.toMatch(/parse_mode/);
		expect(idx).not.toMatch(/\bBotOut\b/); // the hand-built seam is gone
	});

	it('grep gate — parse_mode lives in src/ only in telegram-out.ts; marked is imported only in markdown-telegram.ts', () => {
		const src = join(pkgRoot, 'src');
		const offenders: string[] = [];
		for (const file of readdirSync(src)) {
			const text = readFileSync(join(src, file), 'utf8');
			if (/parse_mode/.test(text) && file !== 'telegram-out.ts') offenders.push(`${file} (parse_mode)`);
			if (/from ['"]marked['"]/.test(text) && file !== 'markdown-telegram.ts') offenders.push(`${file} (marked)`);
			// ADR-0103 D6/D8 (2026-12-09), amended by ADR-0125 D1/D3 (2026-12-16): the picture maker left for
			// chat-bridge — NO file in this src/ imports playwright-core or names the mermaid package any more.
			if (/from ['"]playwright-core['"]|playwright-core\//.test(text)) offenders.push(`${file} (playwright-core)`);
			if (/['"]mermaid\/|import\.resolve\(['"]mermaid/.test(text)) offenders.push(`${file} (mermaid package)`);
			if (/\bapi\.sendPhoto\(|new InputFile\(/.test(text) && file !== 'telegram-out.ts') offenders.push(`${file} (media call)`);
		}
		expect(offenders).toEqual([]);
	});

	it('grep gate — message_thread_id is named in src/ only in telegram-out.ts (the send and photo options) and in index.ts\'s pre-existing toBotUpdate field and topic-name fetcher', () => {
		const src = join(pkgRoot, 'src');
		const offenders: string[] = [];
		for (const file of readdirSync(src)) {
			if (!/\.ts$/.test(file) || file === 'telegram-out.ts' || file === 'topic.ts') continue; // topic.ts: TopicFields/topicOf read the INCOMING flag (D5-T1)
			const text = readFileSync(join(src, file), 'utf8');
			let rest = text;
			if (file === 'index.ts') {
				const shaperAt = rest.indexOf('export function toBotUpdate(');
				const fetcherAt = rest.indexOf('const topicName = createTopicNamer(');
				expect(shaperAt).toBeGreaterThan(-1);
				expect(fetcherAt).toBeGreaterThan(-1);
				// the two allowed places, as line-filtered slices: everything OUTSIDE them must be clean
				const allowed = (from: number, to: string): string[] => rest.slice(from, rest.indexOf(to, from)).split('\n').filter((l) => l.includes('message_thread_id'));
				const allowedLines = [...allowed(shaperAt, 'export function telegramMediaLoader('), ...allowed(fetcherAt, "console.log('[telegram-bot] topic names on")];
				expect(allowedLines).toHaveLength(3); // the shaper's type field + the fetcher's argument type + its value: nothing else
				rest = rest.split('\n').filter((l) => !l.includes('message_thread_id')).join('\n');
			}
			if (/message_thread_id/.test(rest)) offenders.push(file);
		}
		expect(offenders).toEqual([]);
		const sender = readFileSync(join(src, 'telegram-out.ts'), 'utf8');
		expect(sender.match(/message_thread_id/g)).toHaveLength(1); // ONE namer of the option: the shared `option` helper, used by send and photo
		expect(sender).not.toMatch(/editMessageText\([^)]*option/);
	});

	it('AC13 source gate — main() builds ONE topic memory and hands a reader to both the handler\'s sender and the watcher\'s makeOut (ADR-0100 D5-R3)', () => {
		const idx = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		const mainAt = idx.indexOf('export async function main(');
		const handlerAt = idx.indexOf("bot.on('message'");
		expect(mainAt).toBeGreaterThan(-1);
		expect(idx.match(/createTopicMemory\(/g)).toHaveLength(1); // one per process, never per chat or per update
		const memoryAt = idx.indexOf('const topicMemory = createTopicMemory();');
		expect(memoryAt).toBeGreaterThan(idx.indexOf('const bot = new Bot(settings.botToken);'));
		expect(memoryAt).toBeLessThan(idx.indexOf('foreignTurnStrategy({')); // before the watcher builds its senders
		expect(memoryAt).toBeLessThan(handlerAt);
		const builds = idx.match(/createTelegramOut\([^\n]*/g) ?? [];
		expect(builds).toHaveLength(2); // the handler, and the ONE shared factory (the watcher's makeOut and the notebook beat since ADR-0133 Amendment 1) — nobody else builds a sender
		for (const b of builds) expect(b).toContain('topicMemory.reader(chatId)');
		expect(builds.some((b) => b.includes('ctx.api, chatId,'))).toBe(true); // the handler's
		expect(builds.some((b) => b.includes('bot.api, chatId,'))).toBe(true); // the shared factory
		expect(idx).toMatch(/foreignTurnStrategy\(\{\s*client,\s*map,\s*makeOut\s*\}\),/); // the watcher takes the factory (shorthand), never its own call
		expect(idx).toContain('out: makeOut(chatId),'); // the beat's deps too
		expect(builds.every((b) => b.includes('topicMemory.forget(chatId)'))).toBe(true); // D5-R5: both can drop a dead topic
		// the memory is written in exactly one place: the router seam, bound to THIS update's chat
		expect(idx.match(/topicMemory\.set\(/g)).toHaveLength(1);
		expect(idx).toContain('deps.rememberTopic = (topic) => topicMemory.set(chatId, topic);');
		expect(idx.indexOf('deps.rememberTopic = ')).toBeGreaterThan(handlerAt);
		expect(idx).toContain("console.log('[telegram-bot] topic replies on (last topic per chat)');");
	});

	// ADR-0125 D1 (2026-12-16), task 1.4-T: the pipeline is ONE implementation in chat-bridge — the door only imports it.
	it('ADR-0125 gate — the mermaid pieces are imported ONLY from chat-bridge; no door file keeps a private copy of the pipeline', () => {
		const src = join(pkgRoot, 'src');
		const files = readdirSync(src).filter((f) => f.endsWith('.ts'));
		const offenders: string[] = [];
		for (const file of files) {
			const text = readFileSync(join(src, file), 'utf8');
			// (1) no importer of playwright-core, no namer of the mermaid package, anywhere in src/
			if (/from ['"]playwright-core['"]|playwright-core\//.test(text)) offenders.push(`${file} (playwright-core)`);
			if (/['"]mermaid\//.test(text)) offenders.push(`${file} (mermaid package)`);
			// no private copy: a local definition of the pipeline's pieces is a fork
			if (/function mermaidSources\(|function diagramPictures\(|function renderMermaidImage\(|function isClosedFence\(/.test(text)) offenders.push(`${file} (private pipeline copy)`);
			if (/\bconst PICTURE_POINTER\b/.test(text)) offenders.push(`${file} (private PICTURE_POINTER)`);
		}
		expect(offenders).toEqual([]);
		// (2) index.ts and reply-stream.ts take every mermaid piece from chat-bridge
		for (const file of ['index.ts', 'reply-stream.ts']) {
			const text = readFileSync(join(src, file), 'utf8');
			const mermaidImports = [...text.matchAll(/import[^\n]*\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!).filter((s) => /mermaid|diagram/.test(s));
			expect(mermaidImports.length, `${file} imports a mermaid piece`).toBeGreaterThan(0);
			for (const s of mermaidImports) expect(s).toMatch(/^@deepseek-insight\/chat-bridge\/(mermaid-sources|mermaid-image|diagram-pictures)\.ts$/);
		}
		expect(readFileSync(join(src, 'reply-stream.ts'), 'utf8')).toContain("from '@deepseek-insight/chat-bridge/mermaid-sources.ts'");
		// (3) markdown-telegram takes its pointer label from chat-bridge and defines no local finder
		const md = readFileSync(join(src, 'markdown-telegram.ts'), 'utf8');
		expect(md).toContain("from '@deepseek-insight/chat-bridge/mermaid-sources.ts'");
		expect(md).toMatch(/import \{[^}]*\bpicturePointerLabel\b[^}]*\} from '@deepseek-insight\/chat-bridge\/mermaid-sources\.ts'/);
		expect(md).not.toMatch(/function mermaidSources\(/);
		expect(md).not.toMatch(/export const PICTURE_POINTER/);
		// and the source files that left are gone, not duplicated
		expect(files).not.toContain('mermaid-image.ts');
	});

	it('ADR-0103 sentinel — index.ts (the orchestrator) never names playwright; reply-stream never imports the renderer or the seam', () => {
		const src = join(pkgRoot, 'src');
		expect(readFileSync(join(src, 'index.ts'), 'utf8')).not.toMatch(/playwright/i);
		const rs = readFileSync(join(src, 'reply-stream.ts'), 'utf8');
		expect(rs).not.toMatch(/from ['"][^'"]*(mermaid-image|telegram-out|playwright)/); // no such import (prose may name the seam)
	});
});

describe('menu push (ADR-0092 D1)', () => {
	it('pushCommandMenu passes menuCommands() verbatim and resolves true', async () => {
		const setMyCommands = vi.fn(async (_commands: readonly BotCommand[]) => true as const);
		const log = vi.fn();
		await expect(pushCommandMenu({ setMyCommands }, log)).resolves.toBe(true);
		expect(setMyCommands).toHaveBeenCalledTimes(1);
		expect(setMyCommands.mock.calls[0]?.[0]).toEqual(menuCommands());
		expect(log).not.toHaveBeenCalled();
	});

	it('a throwing api → resolves false, ONE log line matching /menu push failed/, never throws', async () => {
		const api = { setMyCommands: vi.fn(async () => { throw new Error('429 Too Many Requests'); }) };
		const log = vi.fn();
		await expect(pushCommandMenu(api, log)).resolves.toBe(false);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]?.[0])).toMatch(/^\[telegram-bot\] menu push failed \(429 Too Many Requests\)$/);
	});

	it('source gate — the push sits after `new Bot(` and before `bot.start(', () => {
		const idx = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		const push = idx.indexOf('pushCommandMenu(bot.api)');
		expect(push).toBeGreaterThan(idx.indexOf('new Bot('));
		expect(push).toBeLessThan(idx.indexOf('bot.start('));
		expect(idx.match(/pushCommandMenu\(bot\.api\)/g)).toHaveLength(1); // exactly once per boot
	});

	it('grep gate — setMyCommands appears in src/ only in commands.ts (the type) and index.ts (the seam)', () => {
		const src = join(pkgRoot, 'src');
		const offenders: string[] = [];
		for (const file of readdirSync(src)) {
			const text = readFileSync(join(src, file), 'utf8');
			if (/\bsetMyCommands\b/.test(text) && file !== 'commands.ts' && file !== 'index.ts') offenders.push(file);
			// D1: no deleteMyCommands, no per-scope/per-language list, anywhere in the package
			if (/deleteMyCommands|language_code/.test(text)) offenders.push(`${file} (delete/scope/language)`);
		}
		expect(offenders).toEqual([]);
	});
});

// ADR-0100 D1/D2: one process per bot. Which bot a process is comes from `--bot` on its argv; everything
// else (token, allow-list, chat map, status body, preset) follows from the declared entry.
describe('--bot — one process per bot, wired by argv (ADR-0100 D1/D2)', () => {
	const HOME = '/tmp/tg-boot-home';
	const BOTS_YAML = [
		'dsitoken: deadbeef',
		'telegram:',
		'  bots:',
		'    - name: default',
		'      botToken: "1:abc"',
		'      allowUserIds: [42]',
		'    - name: ops',
		'      botToken: "2:def"',
		'      allowUserIds: [7, 8]',
		'      agentPreset: telegram-ops'
	].join('\n');

	function settingsPath(yaml: string): string {
		const p = join(mkdtempSync(join(tmpdir(), 'tg-boot-')), 'settings.yaml');
		writeFileSync(p, yaml);
		return p;
	}
	const ENV = { DSI_URL: 'http://127.0.0.1:5175', DSI_SLOT: '1', DSI_TELEGRAM_PORT: '4192' };
	/** ADR-0140 D2: bootIdentity no longer takes a base-dir argument — the home arrives as the DSI_HOME stamp in the env it is handed. */
	const ENV_HOME = { ...ENV, DSI_HOME: HOME + '/.dsi' };

	it('botNameFromArgv: --bot ops, --bot=ops, --bot after other tokens; absent → undefined (no bare-named bot)', () => {
		expect(botNameFromArgv([])).toBeUndefined();
		expect(botNameFromArgv(['--bot', 'ops'])).toBe('ops');
		expect(botNameFromArgv(['--bot=qa'])).toBe('qa');
		expect(botNameFromArgv(['--slot', '2', '--bot', 'ops'])).toBe('ops');
		expect(botNameFromArgv(['--bot'])).toBe(''); // a bare --bot is not a name — selectBot dies loud naming the declared bots
	});

	it('no --bot → dies loud listing the declared bots; nothing boots (ADR-0100 D2 as amended)', () => {
		let msg = '';
		try {
			bootIdentity([], ENV_HOME, '', readTelegramSettings(settingsPath(BOTS_YAML)));
		} catch (err) {
			msg = (err as Error).message;
		}
		// bootIdentity throws the DETAIL; main()'s notStarting() renders it as `[telegram-bot] not starting: … (see …README.md)`
		expect(msg).toMatch(/^--bot <name> is required — the floor starts a bot as: node dist\/index\.js --bot <name> \(dsi-telegram --on --bot <name>\) — declared: default, ops$/);
	});

	it('--bot default on a list that declares default → telegram-chats.default.json, bot:"default", label (bot: default) — default is an ordinary name (BC-7′)', () => {
		const id = bootIdentity(['--bot', 'default'], ENV_HOME, '', readTelegramSettings(settingsPath(BOTS_YAML)));
		expect(id.name).toBe('default');
		expect(id.chatMapPath).toBe('/tmp/tg-boot-home/.dsi/telegram-chats.default.json');
		expect(id.chatMapPath.endsWith('telegram-chats.default.json')).toBe(true);
		expect(id.status).toMatchObject({ slot: 1, upstream: 'http://127.0.0.1:5175', allowCount: 1, bot: 'default' });
		expect(id.label).toBe('bot: default');
		expect(id.spec.agentPreset).toBe('bot-std'); // ADR-0108 D2: no key in settings -> the sealed default
	});

	it('--bot ops → chat map ends telegram-chats.ops.json, status body bot:"ops" with ITS allow-count, label (bot: ops)', () => {
		const id = bootIdentity(['--bot', 'ops'], ENV_HOME, '', readTelegramSettings(settingsPath(BOTS_YAML)));
		expect(id.name).toBe('ops');
		expect(id.chatMapPath.endsWith('telegram-chats.ops.json')).toBe(true);
		expect(id.chatMapPath).toBe('/tmp/tg-boot-home/.dsi/telegram-chats.ops.json');
		expect(id.status.bot).toBe('ops');
		expect(id.status.allowCount).toBe(2);
		expect(id.status.pid).toBe(process.pid);
		expect(id.label).toBe('bot: ops');
		expect(id.spec).toEqual({ name: 'ops', botToken: '2:def', allowUserIds: [7, 8], agentPreset: 'telegram-ops' });
		expect(id.port).toBe('4192');
		expect(bootIdentity(['--bot=default'], ENV_HOME, '', readTelegramSettings(settingsPath(BOTS_YAML))).chatMapPath).toBe('/tmp/tg-boot-home/.dsi/telegram-chats.default.json');
	});

	it('the boot log line carries (bot: <name>) — the source formats it from identity.label', () => {
		const idx = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		expect(idx).toContain('(${ident.label}; chats: ${chatMapPath}; ${statusLine})');
	});

	it('a flat install (no bots key) is a config error: readTelegramSettings throws BotsConfigError naming the exact YAML to add (ADR-0100 D1 as amended)', () => {
		expect(() => readTelegramSettings(settingsPath('telegram:\n  botToken: "1:abc"\n  allowUserIds: [42]\n  token: deadbeef\n'))).toThrow(BotsConfigError);
		expect(() => readTelegramSettings(settingsPath('telegram:\n  botToken: "1:abc"\n  allowUserIds: [42]\n  token: deadbeef\n'))).toThrow(/^telegram-bot has no bots list — wrap the block in bots:\ntelegram-bot:\n  bots:\n    - name: <name>\n      botToken: …\n      allowUserIds: \[…\]$/);
	});

	it('child process: no --bot → exit 1, ONE line naming --bot and the declared bots, before DSI_URL is even read; nothing boots', () => {
		const r = boot({ DSI_URL: undefined }, [], BOTS_YAML);
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr.trim()).toMatch(/^\[telegram-bot\] not starting: --bot <name> is required — .* — declared: default, ops \(see packages\/telegram-bot\/README\.md\)$/);
		expect(r.stdout).not.toMatch(/long-polling/);
	});

	it('child process: a malformed bots[] (duplicate name) → exit 1, one line naming both entries', () => {
		const r = boot({ DSI_URL: undefined }, [], BOTS_YAML.replace('name: ops', 'name: default'));
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr).toMatch(/duplicate bot name "default" \(telegram-bot\.bots\[0\] and telegram-bot\.bots\[1\]\)/);
	});

	it('child process: --bot ops with no dsitoken (or only legacy telegram.token) → exit 1 naming dsitoken (ADR-0116 D1)', () => {
		const r = boot({ DSI_URL: undefined }, ['--bot', 'ops'], BOTS_YAML.replace('dsitoken: deadbeef\n', ''));
		expect(r.code).toBe(1);
		expect(r.stderr).toContain('is missing dsitoken');
		expect(r.stderr).not.toContain('telegram.token');

		const legacy = boot({ DSI_URL: undefined }, ['--bot', 'ops'], BOTS_YAML.replace('dsitoken: deadbeef\n', '').replace('telegram:\n', 'telegram:\n  token: old-secret\n'));
		expect(legacy.code).toBe(1);
		expect(legacy.stderr).toContain('is missing dsitoken');
	});
});

describe('resolveBotUsernames — who is who on Telegram (ADR-0100 D5)', () => {
	it('asks Telegram once per declared bot, with that bot\'s own token; a failure is an absent entry, never a throw', async () => {
		const asked: string[] = [];
		const getMe = vi.fn(async (token: string) => {
			asked.push(token);
			if (token === 'bad') throw new Error('401 Unauthorized');
			return { username: `u_${token}`, id: token.length };
		});
		const out = await resolveBotUsernames(
			[
				{ name: 'default', botToken: 'a', allowUserIds: [1], agentPreset: 'bot-ops' },
				{ name: 'ops', botToken: 'bad', allowUserIds: [1], agentPreset: 'bot-ops' },
				{ name: 'qa', botToken: 'c', allowUserIds: [1], agentPreset: 'bot-ops' }
			],
			getMe
		);
		expect(out).toEqual({ default: { name: 'default', username: 'u_a', id: 1 }, qa: { name: 'qa', username: 'u_c', id: 1 } });
		expect(asked.sort()).toEqual(['a', 'bad', 'c']);
	});

	it('source gate — boot resolves usernames AFTER new Bot( and before the first poll, and the lookup cannot block boot', () => {
		const idx = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		const at = idx.indexOf('await resolveBotUsernames(settings.bots, (t) => new Bot(t).api.getMe())');
		expect(at).toBeGreaterThan(idx.indexOf('const bot = new Bot(settings.botToken);'));
		expect(at).toBeLessThan(idx.indexOf("bot.on('message'"));
		// every getMe sits inside its own try/catch: one unreachable bot never keeps the others unnamed
		const body = idx.slice(idx.indexOf('export async function resolveBotUsernames'), idx.indexOf('/** Boot: clear error line'));
		expect(body.match(/try \{/g)).toHaveLength(1);
		expect(body).toContain('} catch {');
	});
});

// ADR-0100 D5, amendment 2026-12-11 — the topic-name seam is built in main() and handed to the router from there.
describe('the topic-name seam (ADR-0100 D5-T3, amendment 2026-12-11)', () => {
	const src = join(pkgRoot, 'src');
	const idx = readFileSync(join(src, 'index.ts'), 'utf8');
	const mainAt = idx.indexOf('export async function main(');
	const handlerAt = idx.indexOf("bot.on('message'");
	const topicsAt = idx.indexOf('createTopicNamer(');

	it('source gate — index.ts builds the seam through createTopicNamer, once, inside main() after new Bot( and before the handler', () => {
		expect(mainAt).toBeGreaterThan(-1);
		expect(idx.match(/createTopicNamer\(/g)).toHaveLength(1);
		expect(topicsAt).toBeGreaterThan(idx.indexOf('const bot = new Bot(settings.botToken);'));
		expect(topicsAt).toBeGreaterThan(mainAt);
		expect(topicsAt).toBeLessThan(handlerAt);
	});

	it('grep gate — getForumTopicInfo / api.telegram.org / fetch( live in src/ only in index.ts: the fetcher in main() and the file download; topic.ts names none of them', () => {
		const offenders: string[] = [];
		for (const file of readdirSync(src)) {
			const text = readFileSync(join(src, file), 'utf8');
			if (/getForumTopicInfo|api\.telegram\.org|\bfetch\(/.test(text) && file !== 'index.ts') offenders.push(file);
		}
		expect(offenders).toEqual([]);
		expect(idx.match(/\.getForumTopicInfo\(/g)).toHaveLength(1); // exactly one call (prose may name the method)
		expect(idx.indexOf('.getForumTopicInfo(')).toBeGreaterThan(mainAt); // the fetcher is inside main()
		expect(idx.indexOf('.getForumTopicInfo(')).toBeLessThan(handlerAt);
		expect(idx).toMatch(/\(bot\.api\.raw as unknown as \{ getForumTopicInfo\(/); // through grammY's raw api, untyped
		expect(idx.match(/bot\.api\.raw/g)).toHaveLength(1); // the only raw call in the package
	});

	it('source gate — the fetcher passes chat and thread and returns the raw name; the namer, not the fetcher, decides what a name is', () => {
		const fetcher = idx.slice(topicsAt, idx.indexOf("console.log('[telegram-bot] topic names on"));
		expect(fetcher).toContain('async (chatId, threadId) =>');
		expect(fetcher).toContain('chat_id: chatId');
		expect(fetcher).toContain('message_thread_id: threadId');
		expect(fetcher).toContain('return info?.name;');
		expect(fetcher).not.toMatch(/typeof|catch/); // no second best-effort layer: createTopicNamer owns the failure
		// …so a non-string or missing name is "no name", a string is kept — pinned on the namer with the same shape
		const namer = createTopicNamer(async () => ({ name: 42 }));
		return expect(namer(-100, 77)).resolves.toBeUndefined();
	});

	it('the handler passes topicName into deps, and boot logs one line saying so', () => {
		const depsLine = idx.slice(idx.indexOf('const deps: BotDeps = {', handlerAt), idx.indexOf('\n', idx.indexOf('const deps: BotDeps = {', handlerAt)));
		// ADR-0133 D6: the notebook-log seam rides in deps too (one line per rotation decision, beside the chat map).
		expect(depsLine).toContain('const deps: BotDeps = { settings, client, map, save, chatId, out, load, ownership, ...(group === undefined ? {} : { group }), topicName, notebookLog:');
		expect(idx).toContain("console.log('[telegram-bot] topic names on (getForumTopicInfo, best-effort)');");
	});
});
// ─── ADR-0126 The Heard Voice Note (task 2.4-T): the source gate ───
describe('voice notes — source gate (ADR-0126 D1/D2): no door src/ names the engine binaries', () => {
	const src = join(import.meta.dirname, '..', 'src');
	it('every file under src/ names neither binary; voice-note pieces come ONLY from the chat-bridge module', () => {
		for (const file of readdirSync(src)) {
			const text = readFileSync(join(src, file), 'utf8');
			expect(text, file).not.toMatch(/whisper|ffmpeg/);
			if (!/voice-note/.test(text)) continue;
			const froms = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
			expect(froms.filter((f) => /voice-note/.test(f)), file).toEqual(['@deepseek-insight/chat-bridge/voice-note.ts']);
		}
		const idx = readFileSync(join(src, 'index.ts'), 'utf8');
		expect(idx).toContain("case '/voice':");
		expect(idx).toContain("...(msg.voice === undefined ? {} : { voice: msg.voice }),");
		expect(idx).toContain('voice: settings.voice ?? resolveVoiceSettings({})');
	});

	// ADR-0156 D4/D5 (Task 1.2-T): the boot line names the flag; the reply text is the bridge's, behind the seam.
	// Erratum vs Tasks.md 1.2-T: the per-note failure log (`[telegram-bot] voice: ${v.reason}…`, ADR-0126 D5) predates this wave,
	// so the bare prefix is NOT unique — the BOOT line (the one that names the flag) is what is pinned to exactly once.
	it('src/index.ts prints the boot line `[telegram-bot] voice: ${vst.…}` exactly once, after the `bridging Telegram →` line; still names neither binary (AC11)', () => {
		const idx = readFileSync(join(src, 'index.ts'), 'utf8');
		const boot = idx.indexOf('`[telegram-bot] voice: ${vst.');
		expect(boot).toBeGreaterThan(idx.indexOf('`[telegram-bot] bridging Telegram →'));
		expect(idx.split('`[telegram-bot] voice: ${vst.').length - 1).toBe(1);
		expect(idx).toContain("'; run: ' + VOICE_INSTALL_CMD}");
		for (const file of readdirSync(src)) expect(readFileSync(join(src, file), 'utf8'), file).not.toMatch(/whisper|ffmpeg/);
	});

	it('voiceReplyText( is called exactly once, on the `st` the seam expression produced; the /voice branch probes once (AC12)', () => {
		const idx = readFileSync(join(src, 'index.ts'), 'utf8');
		expect(idx.split('voiceReplyText(').length - 1).toBe(1);
		const branch = idx.slice(idx.indexOf("case '/voice': {"), idx.indexOf("case '/id':"));
		expect(branch).toMatch(/const st = \(deps\.voiceStatus \?\? voiceStatus\)\([^\n]*\);\s*await replyText\(deps, voiceReplyText\(st\)\);/);
		expect(branch.split('?? voiceStatus)(').length - 1).toBe(1);
		expect(idx).toContain("from '@deepseek-insight/chat-bridge/voice-note.ts'");
		expect(idx.split('dsi dsh --voice').length - 1).toBe(0);
	});
});

/** ADR-0140 D1/D2 (Task 1.4-T): the stamp reaches the settings file through the spawned process's env — no DSI_CONFIG_PATH bridge. */
describe('boot — the home comes from the handed env (ADR-0140 D1)', () => {
	it('DSI_HOME set, DSI_CONFIG_PATH unset → boots from <home>/settings.yaml (the file the line names is under the stamped home)', () => {
		const home = join(mkdtempSync(join(tmpdir(), 'tg-boot-home-')), '.dsi-2');
		mkdirSync(home);
		writeFileSync(join(home, 'settings.yaml'), 'dsitoken: t\n'); // the ONLY settings file in play holds dsitoken alone
		const r = boot({ DSI_CONFIG_PATH: undefined, DSI_HOME: home }, ['--bot', 'telegram-1'], 'dsitoken: ignored\n');
		expect(r.code).toBe(1);
		// the stamped file WAS read: it carries a token, so the boot got past dsitoken and stopped at the missing bots list
		expect(r.stderr).toContain('has no bots list');
		expect(r.stderr).not.toContain('dsitoken');
	});

	it('DSI_CONFIG_PATH still wins over DSI_HOME (typed override, term 1)', () => {
		const home = join(mkdtempSync(join(tmpdir(), 'tg-boot-home-')), '.dsi-2');
		// the DSI_CONFIG_PATH file declares a bot and has a token → the boot passes settings and dies on the missing DSI_URL; the stamped home holds NO file at all
		const r = boot({ DSI_HOME: home }, ['--bot', 'telegram-1'], 'dsitoken: t\ntelegram:\n  bots:\n    - name: telegram-1\n      botToken: "1:abc"\n      allowUserIds: [42]\n');
		expect(r.stderr).toContain(MISSING_DSI_URL_LINE);
		expect(r.stderr).not.toContain(home);
	});
});
