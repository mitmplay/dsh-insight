import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BotCommand } from 'grammy/types';
import { describe, expect, it, vi } from 'vitest';

import { menuCommands } from '../src/commands.ts';
import { MISSING_DSI_URL_LINE } from '../src/index.ts';
import { pushCommandMenu } from '../src/index.ts';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Boot the real entry (node, child process — native type stripping, ADR-0093 D2) against a tmp settings file; never reaches Telegram. */
function boot(env: Record<string, string | undefined>): { code: number | null; stdout: string; stderr: string } {
	const settingsPath = join(mkdtempSync(join(tmpdir(), 'tg-boot-')), 'settings.yaml');
	writeFileSync(settingsPath, 'telegram:\n  botToken: "1:abc"\n  allowUserIds: [42]\n  token: deadbeef\n');
	const r = spawnSync(process.execPath, ['src/index.ts'], {
		cwd: pkgRoot,
		env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DSI_CONFIG_PATH: settingsPath, ...env },
		encoding: 'utf8',
		timeout: 20_000
	});
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe('boot — no default DSI_URL, the stamp names the floor (ADR-0091 D3)', () => {
	it('main() without DSI_URL → exit 1, one line naming DSI_UI and the dsi-telegram skill', () => {
		const r = boot({ DSI_URL: undefined });
		expect(r.code).toBe(1);
		expect(r.stderr).toContain(MISSING_DSI_URL_LINE);
		expect(r.stderr).toMatch(/DSI_UI/);
		expect(r.stderr).toMatch(/dsi-telegram/);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stdout).not.toMatch(/long-polling/);
	});

	it('an empty DSI_URL counts as unset', () => {
		const r = boot({ DSI_URL: '   ' });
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
		}
		expect(offenders).toEqual([]);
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
