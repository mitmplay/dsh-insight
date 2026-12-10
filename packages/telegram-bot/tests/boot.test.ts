import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BotCommand } from 'grammy/types';
import { describe, expect, it, vi } from 'vitest';

import { menuCommands } from '../src/commands.ts';
import { MISSING_DSI_URL_LINE } from '../src/index.ts';
import { BotsConfigError } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { bootIdentity, botNameFromArgv, pushCommandMenu, readTelegramSettings, resolveBotUsernames } from '../src/index.ts';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Boot the real entry (node, child process — native type stripping, ADR-0093 D2) against a tmp settings file; never reaches Telegram. */
function boot(env: Record<string, string | undefined>, argv: string[] = [], settingsYaml = 'telegram:\n  token: deadbeef\n  bots:\n    - name: default\n      botToken: "1:abc"\n      allowUserIds: [42]\n'): { code: number | null; stdout: string; stderr: string } {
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
	it('source gate — index.ts builds the out seam with createTelegramOut(ctx.api, chatId) and never names parse_mode', () => {
		const idx = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		expect(idx).toContain('createTelegramOut(ctx.api, chatId)');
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
			// ADR-0103 D6/D8 (2026-12-09): the picture maker is the ONLY importer of playwright-core
			// and the ONLY namer of the mermaid package; a media CALL lives only in the seam.
			if (/from ['"]playwright-core['"]|playwright-core\//.test(text) && file !== 'mermaid-image.ts') offenders.push(`${file} (playwright-core)`);
			if (/['"]mermaid\/|import\.resolve\(['"]mermaid/.test(text) && file !== 'mermaid-image.ts') offenders.push(`${file} (mermaid package)`);
			if (/\bapi\.sendPhoto\(|new InputFile\(/.test(text) && file !== 'telegram-out.ts') offenders.push(`${file} (media call)`);
		}
		expect(offenders).toEqual([]);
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
		'telegram:',
		'  token: deadbeef',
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
			bootIdentity([], ENV, '', readTelegramSettings(settingsPath(BOTS_YAML)), HOME);
		} catch (err) {
			msg = (err as Error).message;
		}
		// bootIdentity throws the DETAIL; main()'s notStarting() renders it as `[telegram-bot] not starting: … (see …README.md)`
		expect(msg).toMatch(/^--bot <name> is required — the floor starts a bot as: node dist\/index\.js --bot <name> \(dsi-telegram --on --bot <name>\) — declared: default, ops$/);
	});

	it('--bot default on a list that declares default → telegram-chats.default.json, bot:"default", label (bot: default) — default is an ordinary name (BC-7′)', () => {
		const id = bootIdentity(['--bot', 'default'], ENV, '', readTelegramSettings(settingsPath(BOTS_YAML)), HOME);
		expect(id.name).toBe('default');
		expect(id.chatMapPath).toBe('/tmp/tg-boot-home/.dsi/telegram-chats.default.json');
		expect(id.chatMapPath.endsWith('telegram-chats.default.json')).toBe(true);
		expect(id.status).toMatchObject({ slot: 1, upstream: 'http://127.0.0.1:5175', allowCount: 1, bot: 'default' });
		expect(id.label).toBe('bot: default');
		expect(id.spec.agentPreset).toBe('bot-std'); // ADR-0108 D2: no key in settings -> the sealed default
	});

	it('--bot ops → chat map ends telegram-chats.ops.json, status body bot:"ops" with ITS allow-count, label (bot: ops)', () => {
		const id = bootIdentity(['--bot', 'ops'], ENV, '', readTelegramSettings(settingsPath(BOTS_YAML)), HOME);
		expect(id.name).toBe('ops');
		expect(id.chatMapPath.endsWith('telegram-chats.ops.json')).toBe(true);
		expect(id.chatMapPath).toBe('/tmp/tg-boot-home/.dsi/telegram-chats.ops.json');
		expect(id.status.bot).toBe('ops');
		expect(id.status.allowCount).toBe(2);
		expect(id.status.pid).toBe(process.pid);
		expect(id.label).toBe('bot: ops');
		expect(id.spec).toEqual({ name: 'ops', botToken: '2:def', allowUserIds: [7, 8], agentPreset: 'telegram-ops' });
		expect(id.port).toBe('4192');
		expect(bootIdentity(['--bot=default'], ENV, '', readTelegramSettings(settingsPath(BOTS_YAML)), HOME).chatMapPath).toBe('/tmp/tg-boot-home/.dsi/telegram-chats.default.json');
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

	it('child process: --bot ops with no bridge token → the familiar missing-section line, exit 1', () => {
		const r = boot({ DSI_URL: undefined }, ['--bot', 'ops'], BOTS_YAML.replace('  token: deadbeef\n', ''));
		expect(r.code).toBe(1);
		expect(r.stderr).toContain('is missing telegram.token');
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
