import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';
// The REAL parser, from dist/ — the thing the launcher loads (ADR-0102 D1; R4: never an alias to src/).
import { parseBots } from '@deepseek-insight/chat-bridge/bots-config.js';
import { botPinnedVersion } from '../../bin/lib/bot-door.mjs';
import {
	TELEGRAM_BOT_PKG,
	ensureTelegramBot,
	parseTg,
	planTelegramDoor,
	readTelegramBots,
	startTelegramBot,
	telegramSettingsWarning
} from '../../bin/lib/telegram-door.mjs';

// The amended shape (ADR-0100 D1/D2): a bridge token and a bots[] list — two bots, in this order.
const GOOD = [
	'telegram:',
	'  token: deadbeef',
	'  bots:',
	'    - name: relaywizard-bot',
	'      botToken: "1:aaa"',
	'      allowUserIds: [42]',
	'    - name: whezagl-bot',
	'      botToken: "2:bbb"',
	'      allowUserIds: [7, 42]',
].join('\n');
// The retired flat shape — what the door used to call complete.
const FLAT = 'telegram:\n  botToken: "1:abc"\n  allowUserIds: [42]\n  token: deadbeef\n';
const NAMES = ['relaywizard-bot', 'whezagl-bot'];
const bin = join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs');
const doorSrc = readFileSync(join(import.meta.dirname, '..', '..', 'bin', 'lib', 'telegram-door.mjs'), 'utf8');

/** Fake shell: records every call; answers `command -v` from `onPath` (only after
 *  an `npm i -g` call when revealOnInstall is set — a fresh install reveals the bin),
 *  `dsi-telegram on --bot <name>` from `onExit` (default 0), everything else exit 0. */
function fakeSh(onPath: string | null, { revealOnInstall = false, onExit = {} as Record<string, number> } = {}) {
	const calls: Array<{ args: string[]; opts: any }> = [];
	let visible = !revealOnInstall;
	const sh = (args: string[], opts: any = {}) => {
		calls.push({ args, opts });
		if (args[0] === '-c' && String(args[1]).startsWith('npm i -g')) visible = true;
		if (args[0] === '-c' && args[1] === 'command -v dsi-telegram') {
			return onPath && visible ? { status: 0, stdout: onPath + '\n' } : { status: 1, stdout: '' };
		}
		const m = /^dsi-telegram on --bot '([a-z0-9-]+)'$/.exec(String(args[1]));
		if (m) return { status: onExit[m[1]] ?? 0, stdout: '' };
		return { status: 0, stdout: '' };
	};
	const ons = () => calls.filter((c) => String(c.args[1]).startsWith('dsi-telegram on'));
	return { sh, calls, ons };
}

function settingsWith(text: string) {
	const dir = mkdtempSync(join(tmpdir(), 'tg-door-'));
	const settingsPath = join(dir, 'settings.yaml');
	writeFileSync(settingsPath, text);
	return settingsPath;
}

describe('the fixture is the REAL shape — carry-forward #2 (the door\'s tests run the real parser)', () => {
	it('parseBots(parse(GOOD), telegram) names the two declared bots in order', () => {
		expect(parseBots(parse(GOOD) as Record<string, unknown>, 'telegram').map((b) => b.name)).toEqual(NAMES);
	});

	it('the retired flat shape is NOT complete — the real parser throws', () => {
		expect(() => parseBots(parse(FLAT) as Record<string, unknown>, 'telegram')).toThrow(/no bots list/);
	});
});

describe('readTelegramBots / planTelegramDoor / parseTg — pure over the settings text (D7, D1)', () => {
	it('declared bots come back in order; a flat block is an error quoting the parser', () => {
		expect(readTelegramBots(GOOD)).toEqual({ bots: NAMES });
		const flat = readTelegramBots(FLAT);
		expect('error' in flat).toBe(true);
		expect((flat as { error: string }).error).toContain('bots');
	});

	it('an invalid YAML text is an error too, never a throw', () => {
		const r = readTelegramBots('telegram: [unclosed');
		expect('error' in r).toBe(true);
		expect((r as { error: string }).error).toMatch(/not valid YAML/);
	});

	it('the plan installs only when the bin is missing; starts on good settings; refuses on a parser error or an undeclared name', () => {
		expect(planTelegramDoor({ settingsText: GOOD, binPath: '/usr/local/bin/dsi-telegram' })).toEqual({ install: false, start: true, bots: NAMES, only: null, error: null });
		expect(planTelegramDoor({ settingsText: GOOD, binPath: null, only: 'whezagl-bot' })).toEqual({ install: true, start: true, bots: NAMES, only: 'whezagl-bot', error: null });
		const bad = planTelegramDoor({ settingsText: FLAT, binPath: null });
		expect(bad.start).toBe(false);
		expect(bad.install).toBe(true);
		expect(bad.error).toMatch(/no bots list/);
		const ghost = planTelegramDoor({ settingsText: GOOD, binPath: null, only: 'ghost' });
		expect(ghost.start).toBe(false);
		expect(ghost.error).toBe('no bot named "ghost" is declared — declared: relaywizard-bot, whezagl-bot');
		expect(planTelegramDoor({ settingsText: GOOD, binPath: null, only: '' }).start).toBe(false); // --tg= is undeclared, never "all"
		// version-mismatch planning (ADR-0118 D3)
		expect(planTelegramDoor({ settingsText: GOOD, binPath: '/usr/local/bin/dsi-telegram', installedVersion: '0.9.1', pinnedVersion: '0.9.1' }).install).toBe(false);
		expect(planTelegramDoor({ settingsText: GOOD, binPath: '/usr/local/bin/dsi-telegram', installedVersion: '0.3.0', pinnedVersion: '0.9.1' }).install).toBe(true);
		expect(planTelegramDoor({ settingsText: GOOD, binPath: '/usr/local/bin/dsi-telegram', installedVersion: null, pinnedVersion: '0.9.1' }).install).toBe(false);
	});

	it('the warning is two lines: the parser\'s own message with the path, then the named spelling to run', () => {
		const w = telegramSettingsWarning('telegram has no bots list — wrap the block in bots:', '/home/op/.dsi/settings.yaml');
		const lines = w.split('\n');
		expect(lines).toHaveLength(2);
		expect(lines[0]).toBe('dsi dsh: --tg — /home/op/.dsi/settings.yaml: telegram has no bots list — wrap the block in bots: — the bot is NOT started');
		expect(lines[1]).toContain('dsi-telegram on --bot <name>');
		expect(w).not.toContain('botToken');
	});

	it('(h) parseTg table: bare = every bot, --tg=<v> = that one, --tg= is empty (= undeclared), nothing = off, a value beats a bare flag', () => {
		expect(parseTg(['--tg'])).toEqual({ flag: true, only: null });
		expect(parseTg(['--dev', '--tg=ops', '--port', '3180'])).toEqual({ flag: true, only: 'ops' });
		expect(parseTg(['--tg='])).toEqual({ flag: true, only: '' });
		expect(parseTg(['--dev', '--ov'])).toEqual({ flag: false, only: null });
		expect(parseTg(['--tg', '--tg=x'])).toEqual({ flag: true, only: 'x' });
		expect(parseTg(['--tg=a', '--tg=b'])).toEqual({ flag: true, only: 'b' }); // the last value wins
	});
});

describe('ensureTelegramBot — pinned install, exact match skip, mismatch upgrade, shim safety, and D7 resilience (ADR-0118)', () => {
	const pin = botPinnedVersion('telegram')!;

	it('bin on PATH matching root pin → silent fast path, zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-telegram');
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh: f.sh, log: (l) => lines.push(l), readInstalledVersion: () => pin, env: {} });
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-telegram', ranInstall: false });
		expect(f.calls.some((c) => c.args[1].includes('npm i -g'))).toBe(false);
		expect(lines).toEqual([]);
	});

	it('bin missing → `npm i -g @deepseek-insight/telegram-bot@<pin>`, inherited stdio, one announce line first', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram', { revealOnInstall: true });
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh: f.sh, log: (l) => lines.push(l), env: {} });
		const npm = f.calls.find((c) => c.args[1] === 'npm i -g ' + TELEGRAM_BOT_PKG + '@' + pin);
		expect(npm).toBeDefined();
		expect(npm?.opts).toEqual({});
		expect(r.ranInstall).toBe(true);
		expect(r.path).toBe('/usr/local/bin/dsi-telegram');
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`installing ${TELEGRAM_BOT_PKG}@${pin} globally`);
	});

	it('stale installed version → announces mismatch, installs @<pin>, logs upgrade + bounce hint', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh: f.sh, log: (l) => lines.push(l), readInstalledVersion: () => '0.3.0', env: {} });
		const npm = f.calls.find((c) => c.args[1] === 'npm i -g ' + TELEGRAM_BOT_PKG + '@' + pin);
		expect(npm).toBeDefined();
		expect(npm?.opts).toEqual({});
		expect(r).toEqual({ installed: true, path: '/usr/local/bin/dsi-telegram', ranInstall: true });
		expect(lines).toEqual([
			`dsi dsh: --tg — installed ${TELEGRAM_BOT_PKG}@0.3.0 does not match pinned ${pin}, installing ${TELEGRAM_BOT_PKG}@${pin} globally (npm i -g)`,
			`dsi dsh: --tg — upgraded ${TELEGRAM_BOT_PKG} 0.3.0 → ${pin} (if a bot is already running, bounce it with: dsi-telegram off --bot <name>)`
		]);
	});

	it('upgrade failure is one loud D7 warning keeping the old bin on PATH, never a throw', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const sh = (args: string[], opts: any = {}) => (String(args[1]).startsWith('npm i -g') ? { status: 1, stdout: '' } : f.sh(args, opts));
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh, log: (l) => lines.push(l), readInstalledVersion: () => '0.3.0', env: {} });
		expect(r).toEqual({ installed: false, path: '/usr/local/bin/dsi-telegram', ranInstall: true });
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain(`npm i -g ${TELEGRAM_BOT_PKG}@${pin} failed (exit 1)`);
		expect(lines[1]).toContain(`installed ${TELEGRAM_BOT_PKG}@0.3.0 remains on PATH`);
		expect(lines[1]).toContain('dsi-telegram on --bot <name>');
	});

	it('unreadable shim (fake non-existent /opt/bin/dsi-telegram) → warns once, zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-telegram');
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh: f.sh, log: (l) => lines.push(l), env: {} });
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-telegram', ranInstall: false });
		expect(f.calls.some((c) => c.args[1].includes('npm i -g'))).toBe(false);
		expect(lines).toEqual([`dsi dsh: --tg — found dsi-telegram at /opt/bin/dsi-telegram but could not verify ${TELEGRAM_BOT_PKG} version (pinned ${pin}) — keeping existing bin; to align: npm i -g ${TELEGRAM_BOT_PKG}@${pin}`]);
	});

	it('DSI_SKIP_BOT_VERSION_CHECK=1 → logs skip notice and keeps existing bin with zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-telegram');
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh: f.sh, log: (l) => lines.push(l), readInstalledVersion: () => '0.3.0', env: { DSI_SKIP_BOT_VERSION_CHECK: '1' } });
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-telegram', ranInstall: false });
		expect(f.calls.some((c) => c.args[1].includes('npm i -g'))).toBe(false);
		expect(lines).toEqual([`dsi dsh: --tg — skipping ${TELEGRAM_BOT_PKG} version check (DSI_SKIP_BOT_VERSION_CHECK=1); keeping /opt/bin/dsi-telegram`]);
	});

	it('a failed fresh install is one loud line, never a throw — and its hint names the bot (--bot)', () => {
		const f = fakeSh(null);
		const sh = (args: string[], opts: any = {}) => (String(args[1]).startsWith('npm i -g') ? { status: 1, stdout: '' } : f.sh(args, opts));
		const lines: string[] = [];
		const r = ensureTelegramBot({ sh, log: (l) => lines.push(l), env: {} });
		expect(r.installed).toBe(false);
		expect(r.ranInstall).toBe(true);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain(`npm i -g ${TELEGRAM_BOT_PKG}@${pin} failed (exit 1)`);
		expect(lines[1]).toContain('failed (exit 1)');
		expect(lines[1]).toContain('dsi-telegram on --bot <name>');
	});
});

describe('startTelegramBot — every declared bot by name, the floor stamp as upstream (ADR-0102 D2/D3/D4, ADR-0091 D3)', () => {
	it('(a) bare --tg → one `on --bot <name>` per declared bot, in declared order, each with DSI_UI = this floor', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const lines: string[] = [];
		const r = startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(GOOD), env: { HOME: '/home/op' }, sh: f.sh, log: (l) => lines.push(l) });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-telegram on --bot 'relaywizard-bot'", "dsi-telegram on --bot 'whezagl-bot'"]);
		for (const c of f.ons()) expect(c.opts).toEqual({ env: { HOME: '/home/op', DSI_UI: 'http://127.0.0.1:5174' } });
		expect(r).toEqual({ verdicts: [{ bot: 'relaywizard-bot', verdict: 'started' }, { bot: 'whezagl-bot', verdict: 'started' }] });
		// (BC-10) the announce precedes the first spawn and names every bot plus the --tg=<name> spelling
		expect(lines).toHaveLength(1);
		expect(lines[0]).toBe('dsi dsh: --tg — starting 2 bot(s) for this floor: relaywizard-bot, whezagl-bot — one only: --tg=<name>; stop one: dsi-telegram off --bot <name>');
	});

	it('(b) flat block → warned, zero on calls, the warning quotes the parser (names bots, never names botToken as missing)', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const lines: string[] = [];
		const r = startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(FLAT), sh: f.sh, log: (l) => lines.push(l) });
		expect(r).toBe('warned');
		expect(f.ons()).toHaveLength(0);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('no bots list');
		expect(lines[0]).toContain('the bot is NOT started');
		expect(lines[0]).not.toMatch(/botToken[^\n]*(missing|empty)/);
		// the parser's own 6 lines (its header + the 5-line YAML to add) ride verbatim, then the fix line
		expect(lines[0].split('\n')).toHaveLength(7);
	});

	it('(c) --tg=<declared name> → exactly one call, for that bot', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const lines: string[] = [];
		const r = startTelegramBot({ uiPort: '5175', settingsPath: settingsWith(GOOD), sh: f.sh, log: (l) => lines.push(l), only: 'whezagl-bot' });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-telegram on --bot 'whezagl-bot'"]);
		expect(r).toEqual({ verdicts: [{ bot: 'whezagl-bot', verdict: 'started' }] });
		expect(lines[0]).toContain('starting 1 bot(s) for this floor: whezagl-bot');
	});

	it('(d) --tg=ghost → unknown, zero calls, one line listing every declared name — before any spawn', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const lines: string[] = [];
		const r = startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(GOOD), sh: f.sh, log: (l) => lines.push(l), only: 'ghost' });
		expect(r).toBe('unknown');
		expect(f.ons()).toHaveLength(0);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toBe('dsi dsh: --tg — no bot named "ghost" is declared — declared: relaywizard-bot, whezagl-bot — nothing started (one only: --tg=<name>)');
		expect(startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(GOOD), sh: f.sh, log: () => {}, only: '' })).toBe('unknown'); // --tg= is undeclared
	});

	it('(e) first bot refuses (exit 1), second starts → verdicts refused, started — both were called (BC-7)', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram', { onExit: { 'relaywizard-bot': 1 } });
		const r = startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(GOOD), sh: f.sh, log: () => {} });
		expect(f.ons()).toHaveLength(2);
		expect(r).toEqual({ verdicts: [{ bot: 'relaywizard-bot', verdict: 'refused' }, { bot: 'whezagl-bot', verdict: 'started' }] });
	});

	it('(f) page not up → no-page, zero calls, the hint names --bot', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const lines: string[] = [];
		const r = startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(GOOD), sh: f.sh, log: (l) => lines.push(l), pageUp: false });
		expect(r).toBe('no-page');
		expect(f.ons()).toHaveLength(0);
		expect(lines[0]).toContain('did not answer in time');
		expect(lines[0]).toContain('dsi-telegram on --bot <name>');
	});

	it('(g) bin missing → no-bin, zero calls', () => {
		const f = fakeSh(null);
		const lines: string[] = [];
		expect(startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(GOOD), sh: f.sh, log: (l) => lines.push(l) })).toBe('no-bin');
		expect(f.ons()).toHaveLength(0);
		expect(lines[0]).toContain('not on PATH');
	});

	it('(j) a declared name carrying a quote is refused before any shell — the parser rejects it, zero sh calls', () => {
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const evil = GOOD.replace('name: whezagl-bot', "name: \"ev'il; rm -rf /\"");
		const lines: string[] = [];
		const r = startTelegramBot({ uiPort: '5174', settingsPath: settingsWith(evil), sh: f.sh, log: (l) => lines.push(l) });
		expect(r).toBe('warned');
		expect(f.ons()).toHaveLength(0);
		expect(lines[0]).toMatch(/name must match/);
		// and the door re-checks the name inside the loop, BEFORE the shell (R7)
		const loop = doorSrc.slice(doorSrc.indexOf('for (const name of targets)'));
		expect(loop.indexOf('DOOR_NAME_RE.test(name)')).toBeGreaterThan(-1);
		expect(loop.indexOf('DOOR_NAME_RE.test(name)')).toBeLessThan(loop.indexOf("sh(['-c', \"dsi-telegram on --bot '"));
	});

	it('(k) reads env.DSI_CONFIG_PATH when settingsPath is omitted', () => {
		const cfg = settingsWith(GOOD);
		const f = fakeSh('/usr/local/bin/dsi-telegram');
		const r = startTelegramBot({ uiPort: '5174', env: { DSI_CONFIG_PATH: cfg }, sh: f.sh, log: () => {} });
		expect(r).toEqual({ verdicts: [{ bot: 'relaywizard-bot', verdict: 'started' }, { bot: 'whezagl-bot', verdict: 'started' }] });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-telegram on --bot 'relaywizard-bot'", "dsi-telegram on --bot 'whezagl-bot'"]);
	});

	it('(i) BC-4 — the module names no settings key and no bare command', () => {
		expect(doorSrc).not.toContain('botToken');
		expect(doorSrc).not.toContain('allowUserIds');
		expect(doorSrc).not.toMatch(/'dsi-telegram on'(?! --bot)/);
		for (const m of doorSrc.matchAll(/dsi-telegram on/g)) expect(doorSrc.slice(m.index, m.index + 24)).toMatch(/^dsi-telegram on --bot/);
		expect(doorSrc).not.toMatch(/\b[45]\d90\b/); // no typed port
	});
});

describe('launcher wiring — --tg / --tg=<name> in both branches (ADR-0093 D7, ADR-0102 D3)', () => {
	const src = readFileSync(bin, 'utf8');

	it('imports the module (with parseTg), not a copy', () => {
		expect(src).toMatch(/import \{ ensureTelegramBot, startTelegramBot, parseTg \} from '\.\/lib\/telegram-door\.mjs'/);
		expect(src).not.toContain("rest.includes('--tg')");
	});

	it('the --sync branch parses via parseTg, installs early, and threads flag + name through runSyncedPair', () => {
		const syncBranch = src.slice(src.indexOf("if (flag === '--sync')"), src.indexOf("else if (flag === '--plugin'"));
		expect(syncBranch).toContain('const tg = parseTg(rest)');
		expect(syncBranch.indexOf('if (tg.flag) ensureTelegramBot()')).toBeLessThan(syncBranch.indexOf('runSyncedPair('));
		expect(syncBranch).toContain('telegram: tg.flag, telegramOnly: tg.only');
	});

	it('runSyncedPair starts the bot(s) only after the UI port answers AND the host lists the blueprints (ADR-0093 D7, ADR-0111 D5), passing the name', () => {
		const pair = src.slice(src.indexOf('async function runSyncedPair'), src.indexOf('async function killOrphans'));
		// the page wait and the blueprint check both live inside startDoorGated (pinned in dsi-cli.test.ts)
		// re-aimed 2026-12-22 (ADR-0135 D2): the gate now carries the page's probe host
	expect(pair).toMatch(/startDoorGated\('telegram', uiPort, \(up\) => startTelegramBot\(\{ uiPort, pageUp: up, only: opts\.telegramOnly \}\), \{ probeHost: uiProbeHost \}\)/);
		expect(pair).not.toMatch(/\.then\(\(up\) => startTelegramBot\(/); // never ungated
		expect(pair).toContain('if (opts.telegram === true)');
	});

	it('the web branch: same parseTg, --tg=<name> admitted by the unknown-flag filter, name passed through', () => {
		const webBranch = src.slice(src.indexOf("if (command === 'web')"));
		expect(webBranch).toContain('const tg = parseTg(rest)');
		expect(webBranch).toContain("arg !== '--tg' && !arg.startsWith('--tg=')");
		expect(webBranch.indexOf('if (tg.flag) ensureTelegramBot()')).toBeLessThan(webBranch.indexOf('startDsiServer('));
		expect(webBranch).toContain('startTelegramBot({ uiPort, pageUp: up, only: tg.only })');
	});

	it('USAGE names --tg[=<name>] and telegram.bots[]', () => {
		expect(src).toMatch(/'\s*--tg\[=<name>\]'/);
		expect(src).toContain('start every declared Telegram bot (or just <name>)');
		expect(src).toContain('telegram.bots[]');
	});
});
