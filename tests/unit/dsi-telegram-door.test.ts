import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	TELEGRAM_BOT_PKG,
	ensureTelegramBot,
	missingTelegramKeys,
	planTelegramDoor,
	startTelegramBot,
	telegramSettingsWarning
} from '../../bin/lib/telegram-door.mjs';

const GOOD = 'telegram:\n  botToken: "1:abc"\n  allowUserIds: [42]\n  token: deadbeef\n';
const bin = join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs');

/** Fake shell: records every call; answers `command -v` from `onPath` (only after
 *  an `npm i -g` call when revealOnInstall is set — a fresh install reveals the bin),
 *  everything else exit 0. */
function fakeSh(onPath: string | null, { revealOnInstall = false } = {}) {
	const calls: Array<{ args: string[]; opts: any }> = [];
	let visible = !revealOnInstall;
	const sh = (args: string[], opts: any = {}) => {
		calls.push({ args, opts });
		if (args[0] === '-c' && String(args[1]).startsWith('npm i -g')) visible = true;
		if (args[0] === '-c' && args[1] === 'command -v dsi-telegram') {
			return onPath && visible ? { status: 0, stdout: onPath + '\n' } : { status: 1, stdout: '' };
		}
		return { status: 0, stdout: '' };
	};
	return { sh, calls };
}

describe('missingTelegramKeys / planTelegramDoor — pure over the settings text (D7)', () => {
	it('a complete telegram: section → nothing missing', () => {
		expect(missingTelegramKeys(GOOD)).toEqual([]);
	});

	it('absent section, empty strings and empty lists each name their key', () => {
		expect(missingTelegramKeys('')).toEqual(['botToken', 'allowUserIds', 'token']);
		expect(missingTelegramKeys('telegram:\n  botToken: ""\n  allowUserIds: []\n  token: x\n')).toEqual(['botToken', 'allowUserIds']);
		expect(missingTelegramKeys('dsh:\n  authToken: t\n')).toEqual(['botToken', 'allowUserIds', 'token']);
	});

	it('the plan installs only when the bin is missing and starts only when the settings are complete', () => {
		expect(planTelegramDoor({ settingsText: GOOD, binPath: '/usr/local/bin/dsi-telegram' })).toEqual({ install: false, start: true, missing: [] });
		expect(planTelegramDoor({ settingsText: GOOD, binPath: null })).toEqual({ install: true, start: true, missing: [] });
		expect(planTelegramDoor({ settingsText: 'telegram:\n  botToken: ""\n', binPath: null })).toEqual({ install: true, start: false, missing: ['botToken', 'allowUserIds', 'token'] });
	});

	it('the warning names the missing keys, the file and the fix', () => {
		const w = telegramSettingsWarning(['allowUserIds'], '/home/op/.dsi/settings.yaml');
		expect(w).toContain('/home/op/.dsi/settings.yaml');
		expect(w).toContain('allowUserIds missing or empty');
		expect(w).toContain('dsi-telegram on');
		expect(w.split('\n')).toHaveLength(3);
	});
});

describe('ensureTelegramBot — install only when the bin is missing', () => {
	it('bin on PATH → no npm call', () => {
		const f = fakeSh('/opt/bin/dsi-telegram');
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh: f.sh, log: (l) => lines.push(l) });
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-telegram', ranInstall: false });
		expect(f.calls.some((c) => c.args[1].includes('npm i -g'))).toBe(false);
	});

	it('bin missing → `npm i -g @deepseek-insight/telegram-bot`, inherited stdio, one announce line first', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram', { revealOnInstall: true });
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh: f.sh, log: (l) => lines.push(l) });
		const npm = f.calls.find((c) => c.args[1] === 'npm i -g ' + TELEGRAM_BOT_PKG);
		expect(npm).toBeDefined();
		expect(npm?.opts).toEqual({});
		expect(r.ranInstall).toBe(true);
		expect(r.path).toBe('/usr/local/bin/dsi-telegram');
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('installing it globally');
	});

	it('a failed install is one loud line, never a throw', () => {
		const f = fakeSh(null);
		const sh = (args: string[], opts: any = {}) => (String(args[1]).startsWith('npm i -g') ? { status: 1, stdout: '' } : f.sh(args, opts));
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh, log: (l) => lines.push(l) });
		expect(r.installed).toBe(false);
		expect(r.ranInstall).toBe(true);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain('failed (exit 1)');
	});
});

describe('startTelegramBot — the floor stamp is the upstream (ADR-0091 D3)', () => {
	it('complete settings → `dsi-telegram on` with DSI_UI = this floor, inherited stdio', () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-door-'));
		const settingsPath = join(dir, 'settings.yaml');
		writeFileSync(settingsPath, GOOD);
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const r = startTelegramBot({ uiPort: '5174', settingsPath, env: { HOME: '/home/op' }, sh: f.sh, log: () => {} });
		const on = f.calls.find((c) => c.args[1] === 'dsi-telegram on');
		expect(on?.opts).toEqual({ env: { HOME: '/home/op', DSI_UI: 'http://127.0.0.1:5174' } });
		expect(r).toBe('started');
	});

	it('incomplete settings → the warning, no `on` call, verdict warned', () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-door-'));
		const settingsPath = join(dir, 'settings.yaml');
		writeFileSync(settingsPath, 'telegram:\n  botToken: "1:abc"\n');
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const lines: string[] = [];
		const r = startTelegramBot({ uiPort: '5174', settingsPath, sh: f.sh, log: (l) => lines.push(l) });
		expect(r).toBe('warned');
		expect(f.calls.some((c) => c.args[1] === 'dsi-telegram on')).toBe(false);
		expect(lines[0]).toContain('(allowUserIds, token missing or empty)');
		expect(lines[0]).not.toMatch(/\((botToken|.*botToken)/); // the complete key is not named in the missing list
	});

	it('page not up / bin missing → not started, each with its own line', () => {
		const dir = mkdtempSync(join(tmpdir(), 'tg-door-'));
		const settingsPath = join(dir, 'settings.yaml');
		writeFileSync(settingsPath, GOOD);
		const a: string[] = [];
		expect(startTelegramBot({ uiPort: '5174', settingsPath, sh: fakeSh('/x/dsi-telegram').sh, log: (l) => a.push(l), pageUp: false })).toBe('no-page');
		const b: string[] = [];
		expect(startTelegramBot({ uiPort: '5174', settingsPath, sh: fakeSh(null).sh, log: (l) => b.push(l) })).toBe('no-bin');
		expect(a[0]).toContain('did not answer in time');
		expect(b[0]).toContain('not on PATH');
	});
});

describe('launcher wiring — --tg in both branches (ADR-0093 D7)', () => {
	it('imports the module, not a copy', () => {
		const src = readFileSync(bin, 'utf8');
		expect(src).toMatch(/import \{ ensureTelegramBot, startTelegramBot \} from '\.\/lib\/telegram-door\.mjs'/);
	});

	it('the --sync branch and the web branch both read --tg, install early, and start after the page listens', () => {
		const src = readFileSync(bin, 'utf8');
		const syncBranch = src.slice(src.indexOf("if (flag === '--sync')"), src.indexOf("else if (flag === '--plugin'"));
		expect(syncBranch).toContain("rest.includes('--tg')");
		expect(syncBranch.indexOf('if (withTg) ensureTelegramBot()')).toBeLessThan(syncBranch.indexOf('runSyncedPair('));
		expect(syncBranch).toMatch(/telegram: withTg/);
		const webBranch = src.slice(src.indexOf("if (command === 'web')"));
		expect(webBranch).toContain("rest.includes('--tg')");
		expect(webBranch).toContain("arg !== '--tg'");
		expect(webBranch.indexOf('if (withTg) ensureTelegramBot()')).toBeLessThan(webBranch.indexOf('startDsiServer()'));
		expect(webBranch).toContain('startTelegramBot(');
	});

	it('runSyncedPair starts the bot only after the UI port answers', () => {
		const src = readFileSync(bin, 'utf8');
		const pair = src.slice(src.indexOf('async function runSyncedPair'), src.indexOf('async function killOrphans'));
		expect(pair).toMatch(/waitPortListening\(uiPort, [\d_]+\)\.then\(\(up\) => startTelegramBot\(\{ uiPort, pageUp: up \}\)\)/);
	});

	it('--tg never reaches the host: parseDevArg strips it beside --zai/--ov; USAGE names it', () => {
		const dev = readFileSync(join(import.meta.dirname, '..', '..', 'bin', 'lib', 'dev-mode.mjs'), 'utf8');
		expect(dev).toMatch(/arg === '--zai' \|\| arg === '--ov' \|\| arg === '--tg'/);
		const src = readFileSync(bin, 'utf8');
		expect(src).toMatch(/'\s*--tg\s+install the Telegram bot package/);
	});
});
