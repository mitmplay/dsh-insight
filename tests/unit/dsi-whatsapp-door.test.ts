import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';
// The REAL reader, from dist/ — the thing the launcher loads (ADR-0102 D1; ADR-0105 D1).
import { readWhatsAppBots } from '@deepseek-insight/chat-bridge/bots-config.js';
import { botPinnedVersion } from '../../bin/lib/bot-door.mjs';
import {
	WHATSAPP_BOT_PKG,
	ensureWhatsAppBot,
	parseWa,
	planWhatsAppDoor,
	readWhatsAppBots as readWa,
	startWhatsAppBots,
	whatsappSettingsWarning
} from '../../bin/lib/whatsapp-door.mjs';

// ADR-0105 D1: a list — two bots, in this order.
const LIST = ['whatsapp:', '  bots:', '    - name: sales', '      allowJids: ["6281"]', '    - name: support', '      allowJids: []', '      allowGroups: false'].join('\n');
// The flat block every install starts with — the reader lifts it into the one bot `whatsapp`.
const FLAT = 'whatsapp:\n  allowJids: ["628123456789"]\n  allowGroups: false\n';
const THREE = ['whatsapp:', '  bots:', '    - name: main', '    - name: sales', '    - name: support'].join('\n');
const SKIP = (name: string) => `skipped (slot 1, bot ${name}) — not paired — /dsi-whatsapp --pair --bot ${name}`;
const RUN = (name: string) => `already running (slot 1, bot ${name}, pid 4242, upstream http://127.0.0.1:5174)`;
const ANNOUNCE = (name: string) => `dsi dsh: --wa — ${name} is not paired: starting it for the QR — scan within 3 minutes`;
const LISTED = (name: string) => `dsi dsh: --wa — ${name} is not paired — one QR per run; next: /dsi-whatsapp --pair --bot ${name}`;
const bin = join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs');
const doorSrc = readFileSync(join(import.meta.dirname, '..', '..', 'bin', 'lib', 'whatsapp-door.mjs'), 'utf8');

type On = { status: number; out: string };

/** Fake shell: records every call; answers `command -v` from `binPath` (only after
 *  an `npm i -g` call when revealOnInstall is set), `dsi-whatsapp on --bot <name>` from
 *  `on` (default: already running, exit 0), `dsi-whatsapp pair --bot <name>` from `pairExit`. */
function fakeSh(
	binPath: string | null,
	{ revealOnInstall = false, on = {} as Record<string, On>, pairExit = {} as Record<string, number> } = {}
) {
	const calls: Array<{ args: string[]; opts: any }> = [];
	let visible = !revealOnInstall;
	const sh = (args: string[], opts: any = {}) => {
		calls.push({ args, opts });
		const cmd = String(args[1]);
		if (cmd.startsWith('npm i -g')) {
			visible = true;
			return { status: 0, stdout: '' };
		}
		if (cmd === 'command -v dsi-whatsapp') return binPath && visible ? { status: 0, stdout: binPath + '\n' } : { status: 1, stdout: '' };
		const m = /^dsi-whatsapp (on|pair) --bot '([a-z0-9-]+)'$/.exec(cmd);
		if (m && m[1] === 'on') return { status: on[m[2]]?.status ?? 0, stdout: on[m[2]]?.out ?? RUN(m[2]) };
		if (m && m[1] === 'pair') return { status: pairExit[m[2]] ?? 0, stdout: '' };
		return { status: 0, stdout: '' };
	};
	const verb = (v: 'on' | 'pair') => calls.filter((c) => String(c.args[1]).startsWith(`dsi-whatsapp ${v} --bot`));
	return { sh, calls, ons: () => verb('on'), pairs: () => verb('pair') };
}

function settingsWith(text: string) {
	const dir = mkdtempSync(join(tmpdir(), 'wa-door-'));
	const settingsPath = join(dir, 'settings.yaml');
	writeFileSync(settingsPath, text);
	return settingsPath;
}

describe('the fixture is the REAL shape (the door\'s tests run the real reader)', () => {
	it('readWhatsAppBots(parse(LIST)) names the declared bots in order; the flat block is the one bot `whatsapp`', () => {
		expect(readWhatsAppBots(parse(LIST) as Record<string, unknown>).map((b) => b.name)).toEqual(['sales', 'support']);
		expect(readWhatsAppBots(parse(FLAT) as Record<string, unknown>).map((b) => b.name)).toEqual(['whatsapp']);
	});
});

describe('parseWa / readWhatsAppBots / planWhatsAppDoor / the warning — pure (D2)', () => {
	it('parseWa table: bare = every bot, --wa=<v> = that one, --wa= kept as empty, nothing = off, a value beats a bare flag, the last wins, --tg is not ours', () => {
		expect(parseWa(['--wa'])).toEqual({ flag: true, only: null });
		expect(parseWa(['--dev', '--wa=sales', '--port', '3180'])).toEqual({ flag: true, only: 'sales' });
		expect(parseWa(['--wa='])).toEqual({ flag: true, only: '' });
		expect(parseWa(['--dev', '--tg'])).toEqual({ flag: false, only: null });
		expect(parseWa(['--wa', '--wa=x'])).toEqual({ flag: true, only: 'x' });
		expect(parseWa(['--wa=a', '--wa=b'])).toEqual({ flag: true, only: 'b' });
	});

	it('declared bots in order; the flat block lifts to `whatsapp`; invalid YAML is an error, never a throw', () => {
		expect(readWa(LIST)).toEqual({ bots: ['sales', 'support'] });
		expect(readWa(FLAT)).toEqual({ bots: ['whatsapp'] });
		const bad = readWa('whatsapp: [unclosed');
		expect('bots' in bad).toBe(false);
		expect((bad as { error: string }).error).toMatch(/^settings\.yaml is not valid YAML: /);
	});

	it('the plan installs only when the bin is missing; refuses on a parser error or an undeclared name, naming the declared', () => {
		expect(planWhatsAppDoor({ settingsText: FLAT, binPath: '/usr/local/bin/dsi-whatsapp' })).toEqual({ install: false, start: true, bots: ['whatsapp'], only: null, error: null });
		expect(planWhatsAppDoor({ settingsText: LIST, binPath: null, only: 'support' })).toEqual({ install: true, start: true, bots: ['sales', 'support'], only: 'support', error: null });
		expect(planWhatsAppDoor({ settingsText: LIST, binPath: null, only: 'ghost' })).toEqual({ install: true, start: false, bots: ['sales', 'support'], only: 'ghost', error: 'no bot named "ghost" is declared — declared: sales, support' });
		expect(planWhatsAppDoor({ settingsText: LIST, binPath: null, only: '' }).start).toBe(false);
		const bad = planWhatsAppDoor({ settingsText: 'whatsapp: [unclosed', binPath: '/x/dsi-whatsapp' });
		expect(bad).toEqual({ install: false, start: false, bots: [], only: null, error: bad.error });
		// version-mismatch planning (ADR-0118 D3)
		expect(planWhatsAppDoor({ settingsText: FLAT, binPath: '/usr/local/bin/dsi-whatsapp', installedVersion: '0.9.0', pinnedVersion: '0.9.0' }).install).toBe(false);
		expect(planWhatsAppDoor({ settingsText: FLAT, binPath: '/usr/local/bin/dsi-whatsapp', installedVersion: '0.8.0', pinnedVersion: '0.9.0' }).install).toBe(true);
		expect(planWhatsAppDoor({ settingsText: FLAT, binPath: '/usr/local/bin/dsi-whatsapp', installedVersion: null, pinnedVersion: '0.9.0' }).install).toBe(false);
	});

	it('the warning is two lines: the reader\'s own message with the path, then the named spelling to run', () => {
		const w = whatsappSettingsWarning('whatsapp: a flat block may not carry name — declare it under bots:', '/home/op/.dsi/settings.yaml');
		const lines = w.split('\n');
		expect(lines).toHaveLength(2);
		expect(lines[0]).toBe('dsi dsh: --wa — /home/op/.dsi/settings.yaml: whatsapp: a flat block may not carry name — declare it under bots: — the bot is NOT started');
		expect(lines[1]).toContain('dsi-whatsapp pair --bot <name>');
		expect(w).not.toContain('allowJids');
	});
});

describe('ensureWhatsAppBot — pinned install, exact match skip, 0.8.0->0.9.0 symlink upgrade, shim safety, and D7 resilience (ADR-0118)', () => {
	const pin = botPinnedVersion('whatsapp')!;

	it('bin on PATH matching root pin → silent fast path, zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-whatsapp');
		const lines: string[] = [];
		expect(ensureWhatsAppBot({ sh: f.sh, log: (l) => lines.push(l), readInstalledVersion: () => pin, env: {} })).toEqual({ installed: true, path: '/opt/bin/dsi-whatsapp', ranInstall: false });
		expect(f.calls.some((c) => String(c.args[1]).startsWith('npm i -g'))).toBe(false);
		expect(lines).toEqual([]);
	});

	it('bin missing → `npm i -g @deepseek-insight/whatsapp-bot@<pin>` with inherited stdio, then found (revealOnInstall)', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp', { revealOnInstall: true });
		const lines: string[] = [];
		const r = ensureWhatsAppBot({ sh: f.sh, log: (l) => lines.push(l), env: {} });
		const npm = f.calls.find((c) => c.args[1] === 'npm i -g ' + WHATSAPP_BOT_PKG + '@' + pin);
		expect(npm?.opts).toEqual({});
		expect(r).toEqual({ installed: true, path: '/usr/local/bin/dsi-whatsapp', ranInstall: true });
		expect(lines).toEqual([`dsi dsh: --wa — @deepseek-insight/whatsapp-bot not found on PATH, installing ${WHATSAPP_BOT_PKG}@${pin} globally (npm i -g)`]);
	});

	it('stale 0.8.0 symlink on PATH → real readInstalledBotVersion detects mismatch and installs @<pin> with bounce hint (debian@orb regression)', () => {
		const dir = mkdtempSync(join(tmpdir(), 'wa-stale-080-'));
		try {
			const pkgRoot = join(dir, 'lib', 'node_modules', '@deepseek-insight', 'whatsapp-bot');
			const pkgBinDir = join(pkgRoot, 'bin');
			const globalBinDir = join(dir, 'bin');
			mkdirSync(pkgBinDir, { recursive: true });
			mkdirSync(globalBinDir, { recursive: true });
			writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: WHATSAPP_BOT_PKG, version: '0.8.0' }));
			const target = join(pkgBinDir, 'dsi-whatsapp.mjs');
			writeFileSync(target, '#!/usr/bin/env node\n');
			const link = join(globalBinDir, 'dsi-whatsapp');
			symlinkSync(target, link);

			const f = fakeSh(link);
			const lines: string[] = [];
			// no readInstalledVersion override: exercises the real symlink -> ../package.json reader
			const r = ensureWhatsAppBot({ sh: f.sh, log: (l) => lines.push(l), env: {} });
			const npm = f.calls.find((c) => c.args[1] === 'npm i -g ' + WHATSAPP_BOT_PKG + '@' + pin);
			expect(npm).toBeDefined();
			expect(npm?.opts).toEqual({});
			expect(r).toEqual({ installed: true, path: link, ranInstall: true });
			expect(lines).toEqual([
				`dsi dsh: --wa — installed ${WHATSAPP_BOT_PKG}@0.8.0 does not match pinned ${pin}, installing ${WHATSAPP_BOT_PKG}@${pin} globally (npm i -g)`,
				`dsi dsh: --wa — upgraded ${WHATSAPP_BOT_PKG} 0.8.0 → ${pin} (if a bot is already running, bounce it with: dsi-whatsapp off --bot <name>)`
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('upgrade failure is one loud D7 warning keeping the old bin on PATH, never a throw', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp');
		const sh = (args: string[], opts: any = {}) => (String(args[1]).startsWith('npm i -g') ? { status: 1, stdout: '' } : f.sh(args, opts));
		const lines: string[] = [];
		const r = ensureWhatsAppBot({ sh, log: (l) => lines.push(l), readInstalledVersion: () => '0.8.0', env: {} });
		expect(r).toEqual({ installed: false, path: '/usr/local/bin/dsi-whatsapp', ranInstall: true });
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain(`npm i -g ${WHATSAPP_BOT_PKG}@${pin} failed (exit 1)`);
		expect(lines[1]).toContain(`installed ${WHATSAPP_BOT_PKG}@0.8.0 remains on PATH`);
		expect(lines[1]).toContain('dsi-whatsapp pair --bot <name>');
	});

	it('unreadable shim (fake non-existent /opt/bin/dsi-whatsapp) → warns once, zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-whatsapp');
		const lines: string[] = [];
		const r = ensureWhatsAppBot({ sh: f.sh, log: (l) => lines.push(l), env: {} });
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-whatsapp', ranInstall: false });
		expect(f.calls.some((c) => String(c.args[1]).startsWith('npm i -g'))).toBe(false);
		expect(lines).toEqual([`dsi dsh: --wa — found dsi-whatsapp at /opt/bin/dsi-whatsapp but could not verify ${WHATSAPP_BOT_PKG} version (pinned ${pin}) — keeping existing bin; to align: npm i -g ${WHATSAPP_BOT_PKG}@${pin}`]);
	});

	it('DSI_SKIP_BOT_VERSION_CHECK=1 → logs skip notice and keeps existing bin with zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-whatsapp');
		const lines: string[] = [];
		const r = ensureWhatsAppBot({ sh: f.sh, log: (l) => lines.push(l), readInstalledVersion: () => '0.8.0', env: { DSI_SKIP_BOT_VERSION_CHECK: '1' } });
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-whatsapp', ranInstall: false });
		expect(f.calls.some((c) => String(c.args[1]).startsWith('npm i -g'))).toBe(false);
		expect(lines).toEqual([`dsi dsh: --wa — skipping ${WHATSAPP_BOT_PKG} version check (DSI_SKIP_BOT_VERSION_CHECK=1); keeping /opt/bin/dsi-whatsapp`]);
	});

	it('a failed fresh install is one loud line, never a throw', () => {
		const f = fakeSh(null);
		const sh = (args: string[], opts: any = {}) => (String(args[1]).startsWith('npm i -g') ? { status: 1, stdout: '' } : f.sh(args, opts));
		const lines: string[] = [];
		const r = ensureWhatsAppBot({ sh, log: (l) => lines.push(l), env: {} });
		expect(r).toEqual({ installed: false, path: null, ranInstall: true });
		expect(lines[1]).toContain(`npm i -g ${WHATSAPP_BOT_PKG}@${pin} failed (exit 1)`);
		expect(lines[1]).toContain('failed (exit 1) — the floor boots without the bot');
		expect(lines[1]).toContain('dsi-whatsapp pair --bot <name>');
	});
});

describe('startWhatsAppBots — paired bots, the first run, the one-pair rule (ADR-0107 D2/D3)', () => {
	it('paired bots: one `on --bot <name>` each, in declared order, stdout CAPTURED, DSI_UI = this floor, no pair', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp');
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(LIST), env: { HOME: '/home/op' }, sh: f.sh, log: (l) => lines.push(l) });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-whatsapp on --bot 'sales'", "dsi-whatsapp on --bot 'support'"]);
		for (const c of f.ons()) expect(c.opts).toEqual({ capture: true, env: { HOME: '/home/op', DSI_UI: 'http://127.0.0.1:5174' } });
		expect(f.pairs()).toHaveLength(0);
		expect(r).toEqual({ verdicts: [{ bot: 'sales', verdict: 'started' }, { bot: 'support', verdict: 'started' }] });
		expect(lines).toEqual(['dsi dsh: --wa — starting 2 bot(s) for this floor: sales, support — one only: --wa=<name>; stop one: dsi-whatsapp off --bot <name>', RUN('sales'), RUN('support')]);
	});

	it('first run, one flat bot, nothing paired: `on` says not paired → the announce line, then ONE `pair` with INHERITED stdio', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp', { on: { whatsapp: { status: 0, out: SKIP('whatsapp') } } });
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(FLAT), env: { HOME: '/home/op' }, sh: f.sh, log: (l) => lines.push(l) });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-whatsapp on --bot 'whatsapp'"]);
		expect(f.pairs().map((c) => c.args[1])).toEqual(["dsi-whatsapp pair --bot 'whatsapp'"]);
		// the risk register\'s pin: `pair`\'s own `pairing (… log <path>)` line must reach the terminal → NOT captured
		expect(f.pairs()[0].opts).toEqual({ env: { HOME: '/home/op', DSI_UI: 'http://127.0.0.1:5174' } });
		expect('capture' in f.pairs()[0].opts).toBe(false);
		expect(r).toEqual({ verdicts: [{ bot: 'whatsapp', verdict: 'paired' }] });
		expect(lines).toEqual(['dsi dsh: --wa — starting 1 bot(s) for this floor: whatsapp — one only: --wa=<name>; stop one: dsi-whatsapp off --bot <name>', ANNOUNCE('whatsapp')]);
	});

	it('bare --wa, three bots, the first paired and running: the SECOND gets the one pair, the THIRD is listed — at most one pair per run', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp', { on: { sales: { status: 0, out: SKIP('sales') }, support: { status: 0, out: SKIP('support') } } });
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(THREE), sh: f.sh, log: (l) => lines.push(l) });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-whatsapp on --bot 'main'", "dsi-whatsapp on --bot 'sales'", "dsi-whatsapp on --bot 'support'"]);
		expect(f.pairs().map((c) => c.args[1])).toEqual(["dsi-whatsapp pair --bot 'sales'"]);
		expect(r).toEqual({ verdicts: [{ bot: 'main', verdict: 'started' }, { bot: 'sales', verdict: 'paired' }, { bot: 'support', verdict: 'listed' }] });
		expect(lines.slice(1)).toEqual([RUN('main'), ANNOUNCE('sales'), LISTED('support')]);
	});

	it('--wa=<name> on an unpaired bot → exactly one pair, for that bot, announced first', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp', { on: { support: { status: 0, out: SKIP('support') } } });
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5175', settingsPath: settingsWith(THREE), sh: f.sh, log: (l) => lines.push(l), only: 'support' });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-whatsapp on --bot 'support'"]);
		expect(f.pairs().map((c) => c.args[1])).toEqual(["dsi-whatsapp pair --bot 'support'"]);
		expect(r).toEqual({ verdicts: [{ bot: 'support', verdict: 'paired' }] });
		expect(lines.slice(1)).toEqual([ANNOUNCE('support')]);
	});

	it('a refused pair is recorded, and the next unpaired bot is still only LISTED (one QR per run, issued or not)', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp', { on: { sales: { status: 0, out: SKIP('sales') }, support: { status: 0, out: SKIP('support') } }, pairExit: { sales: 1 } });
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(THREE), sh: f.sh, log: (l) => lines.push(l) });
		expect(f.pairs()).toHaveLength(1);
		expect(r).toEqual({ verdicts: [{ bot: 'main', verdict: 'started' }, { bot: 'sales', verdict: 'refused' }, { bot: 'support', verdict: 'listed' }] });
	});

	it('`on` matching is "not paired" and nothing stricter; a failed `on` is refused with its line, the loop continues', () => {
		const loose = 'skipped (slot 1, bot sales) — not paired — /dsi-whatsapp --pair --bot sales';
		const f = fakeSh('/usr/local/bin/dsi-whatsapp', { on: { sales: { status: 0, out: loose } } });
		expect(startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(LIST), sh: f.sh, log: () => {} })).toEqual({ verdicts: [{ bot: 'sales', verdict: 'paired' }, { bot: 'support', verdict: 'started' }] });
		const g = fakeSh('/usr/local/bin/dsi-whatsapp', { on: { sales: { status: 1, out: 'not starting: another floor\'s bot sales is already running -- slot 3, pid 9, upstream http://127.0.0.1:5274. One WhatsApp number = one live bot (ADR-0105 D7); --off slot 3 --bot sales first.' } } });
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(LIST), sh: g.sh, log: (l) => lines.push(l) });
		expect(g.pairs()).toHaveLength(0);
		expect(r).toEqual({ verdicts: [{ bot: 'sales', verdict: 'refused' }, { bot: 'support', verdict: 'started' }] });
		expect(lines[1]).toContain('dsi-whatsapp on --bot sales refused (exit 1): not starting: another floor');
	});

	it('invalid settings → warned, zero shell calls, the warning quotes the reader', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp');
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith('whatsapp:\n  bots: { name: a, name: b'), sh: f.sh, log: (l) => lines.push(l) });
		expect(r).toBe('warned');
		expect(f.calls).toHaveLength(0);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('the bot is NOT started');
		expect(lines[0]).toContain('dsi-whatsapp pair --bot <name>');
	});

	it('--wa=ghost → unknown, zero calls, one line naming the declared', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp');
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(LIST), sh: f.sh, log: (l) => lines.push(l), only: 'ghost' });
		expect(r).toBe('unknown');
		expect(f.calls).toHaveLength(0);
		expect(lines).toEqual(['dsi dsh: --wa — no bot named "ghost" is declared — declared: sales, support — nothing started (one only: --wa=<name>)']);
		expect(startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(LIST), sh: f.sh, log: () => {}, only: '' })).toBe('unknown');
	});

	it('no bot declared → none; page not up → no-page; bin missing → no-bin — each one line, zero verb calls', () => {
		const f = fakeSh(null);
		const lines: string[] = [];
		expect(startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith('whatsapp:\n  other: 1\n'), sh: fakeSh('/x').sh, log: (l) => lines.push(l) })).toBe('none');
		expect(lines[0]).toContain('no bot is declared');
		expect(startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(FLAT), sh: fakeSh('/x').sh, log: (l) => lines.push(l), pageUp: false })).toBe('no-page');
		expect(lines[1]).toContain('did not answer in time');
		expect(lines[1]).toContain('DSI_UI=http://127.0.0.1:5174 dsi-whatsapp on --bot <name>');
		expect(startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(FLAT), sh: f.sh, log: (l) => lines.push(l) })).toBe('no-bin');
		expect(lines[2]).toContain('dsi-whatsapp is not on PATH');
		expect(f.ons()).toHaveLength(0);
		expect(f.pairs()).toHaveLength(0);
	});

	it('a declared name carrying a quote is refused before any shell — the reader rejects it, zero sh calls', () => {
		const f = fakeSh('/usr/local/bin/dsi-whatsapp');
		const lines: string[] = [];
		const r = startWhatsAppBots({ uiPort: '5174', settingsPath: settingsWith(LIST.replace('name: support', 'name: "ev\'il; rm -rf /"')), sh: f.sh, log: (l) => lines.push(l) });
		expect(r).toBe('warned');
		expect(f.calls).toHaveLength(0);
		expect(lines[0]).toMatch(/name must match/);
	});

	it('reads env.DSI_CONFIG_PATH when settingsPath is omitted', () => {
		const cfg = settingsWith(LIST);
		const f = fakeSh('/usr/local/bin/dsi-whatsapp');
		const r = startWhatsAppBots({ uiPort: '5174', env: { DSI_CONFIG_PATH: cfg }, sh: f.sh, log: () => {} });
		expect(r).toEqual({ verdicts: [{ bot: 'sales', verdict: 'started' }, { bot: 'support', verdict: 'started' }] });
		expect(f.ons().map((c) => c.args[1])).toEqual(["dsi-whatsapp on --bot 'sales'", "dsi-whatsapp on --bot 'support'"]);
	});

	it('the face names no settings key, writes no file, and shells out only by name', () => {
		expect(doorSrc).not.toContain('allowJids');
		expect(doorSrc).not.toContain('allowGroups');
		expect(doorSrc).not.toContain('writeFileSync');
		expect(doorSrc).not.toMatch(/whatsapp-auth/); // paired is asked of the verb, never of a folder
		for (const m of doorSrc.matchAll(/dsi-whatsapp (on|pair)/g)) expect(doorSrc.slice(m.index, m.index + 24)).toMatch(/^dsi-whatsapp (on|pair) --bot/);
	});
});

describe('launcher wiring — --wa / --wa=<name> in both branches (ADR-0107 D2/D4)', () => {
	const src = readFileSync(bin, 'utf8');

	it('imports the WhatsApp face (with parseWa), not a copy', () => {
		expect(src).toMatch(/import \{ ensureWhatsAppBot, startWhatsAppBots, parseWa \} from '\.\/lib\/whatsapp-door\.mjs'/);
		expect(src).not.toContain("rest.includes('--wa')");
	});

	it('the --sync branch parses via parseWa, installs early, and threads flag + name through runSyncedPair', () => {
		const syncBranch = src.slice(src.indexOf("if (flag === '--sync')"), src.indexOf("else if (flag === '--plugin'"));
		expect(syncBranch).toContain('const wa = parseWa(rest)');
		expect(syncBranch.indexOf('if (wa.flag) ensureWhatsAppBot()')).toBeLessThan(syncBranch.indexOf('runSyncedPair('));
		expect(syncBranch).toContain('whatsapp: wa.flag, whatsappOnly: wa.only');
	});

	it('runSyncedPair starts the WhatsApp bots only after the UI port answers AND the host lists the blueprints (ADR-0107 D2, ADR-0111 D5), passing the name', () => {
		const pair = src.slice(src.indexOf('async function runSyncedPair'), src.indexOf('async function killOrphans'));
		// the page wait and the blueprint check both live inside startDoorGated (pinned in dsi-cli.test.ts)
		// re-aimed 2026-12-22 (ADR-0135 D2): the gate now carries the page's probe host
	expect(pair).toMatch(/startDoorGated\('whatsapp', uiPort, \(up\) => startWhatsAppBots\(\{ uiPort, pageUp: up, only: opts\.whatsappOnly \}\), \{ probeHost: uiProbeHost \}\)/);
		expect(pair).not.toMatch(/\.then\(\(up\) => startWhatsAppBots\(/); // never ungated
		expect(pair).toContain('if (opts.whatsapp === true)');
	});

	it('the web branch: same parseWa, --wa=<name> admitted by the unknown-flag filter, installed before boot, started after the page', () => {
		const webBranch = src.slice(src.indexOf("if (command === 'web')"));
		expect(webBranch).toContain('const wa = parseWa(rest)');
		expect(webBranch).toContain("arg !== '--wa' && !arg.startsWith('--wa=')");
		expect(webBranch.indexOf('if (wa.flag) ensureWhatsAppBot()')).toBeLessThan(webBranch.indexOf('startDsiServer('));
		expect(webBranch).toContain('startWhatsAppBots({ uiPort, pageUp: up, only: wa.only })');
	});

	it('USAGE names --wa[=<name>] and whatsapp.bots[]', () => {
		expect(src).toMatch(/'\s*--wa\[=<name>]'/);
		expect(src).toContain('start every declared WhatsApp bot (or just <name>)');
		expect(src).toContain('whatsapp.bots[]');
		expect(src).toContain('version differs from the package.json pin (ADR-0118)');
	});
});
