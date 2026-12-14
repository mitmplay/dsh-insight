import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';
// The REAL readers, from dist/ — the thing the launcher loads (ADR-0102 D1).
import { parseBots, readWhatsAppBots } from '@deepseek-insight/chat-bridge/bots-config.js';
import { DOOR_NAME_RE, botPinnedVersion, botVerb, ensureBot, parseFlag, planDoor, readBots, readInstalledBotVersion, startBots } from '../../bin/lib/bot-door.mjs';

/** Both faces' readers, exactly as the faces pass them. */
const TELEGRAM = (doc: Record<string, unknown>, label: string) => parseBots(doc, label);
const WHATSAPP = (doc: Record<string, unknown>) => readWhatsAppBots(doc);

const TG = ['telegram:', '  bots:', '    - name: ops', '      botToken: "1:aaa"', '      allowUserIds: [42]'].join('\n');
const WA = ['whatsapp:', '  bots:', '    - name: main', '      allowJids: []', '    - name: second', '      allowJids: []'].join('\n');
// no `bots:` and none of the bot's keys → the WhatsApp reader declares nothing
const WA_EMPTY = 'whatsapp:\n  other: 1\n';

/** A shell that records calls and answers `command -v` from `onPath`. */
function fakeSh(onPath: string | null) {
	const calls: string[] = [];
	const sh = (args: string[], opts: any = {}) => {
		calls.push(String(args[1]));
		if (String(args[1]).startsWith('command -v ')) return onPath ? { status: 0, stdout: onPath + '\n' } : { status: 1, stdout: '' };
		return { status: 0, stdout: '' };
	};
	return { sh, calls };
}

describe('parseFlag — one parser for both faces (D1)', () => {
	it('bare = every bot, --x=<v> = that one, --x= is kept as empty (undeclared), nothing = off', () => {
		for (const flag of ['tg', 'wa']) {
			expect(parseFlag(['--' + flag], flag)).toEqual({ flag: true, only: null });
			expect(parseFlag(['--dev', `--${flag}=ops`, '--port', '3180'], flag)).toEqual({ flag: true, only: 'ops' });
			expect(parseFlag([`--${flag}=`], flag)).toEqual({ flag: true, only: '' });
			expect(parseFlag(['--dev', '--ov'], flag)).toEqual({ flag: false, only: null });
		}
	});

	it('a value beats a bare flag, the LAST value wins, and one face never answers the other', () => {
		expect(parseFlag(['--tg', '--tg=x'], 'tg')).toEqual({ flag: true, only: 'x' });
		expect(parseFlag(['--tg=a', '--tg=b'], 'tg')).toEqual({ flag: true, only: 'b' });
		expect(parseFlag(['--tg=ops'], 'wa')).toEqual({ flag: false, only: null });
		expect(parseFlag(['--tgx', '--tg'], 'tg')).toEqual({ flag: true, only: null }); // a look-alike is not a value
	});
});

describe('readBots / planDoor — pure over the settings text, through either face (D2)', () => {
	it('the declared names come back in order from both readers', () => {
		expect(readBots(TG, TELEGRAM, 'telegram')).toEqual({ bots: ['ops'] });
		expect(readBots(WA, WHATSAPP, 'whatsapp')).toEqual({ bots: ['main', 'second'] });
	});

	it('an invalid YAML text is { error } with the fixed prefix, one line, never a throw', () => {
		for (const [reader, label] of [[TELEGRAM, 'telegram'], [WHATSAPP, 'whatsapp']] as const) {
			const r = readBots('x: [unclosed', reader, label);
			expect('bots' in r).toBe(false);
			expect((r as { error: string }).error.startsWith('settings.yaml is not valid YAML: ')).toBe(true);
			expect((r as { error: string }).error).not.toContain('\n');
		}
	});

	it('a shape error is the reader\'s own message (BotsConfigError), anything else is rethrown', () => {
		const r = readBots('telegram:\n  botToken: "1:abc"\n', TELEGRAM, 'telegram');
		expect('bots' in r).toBe(false);
		expect((r as { error: string }).error).toMatch(/no bots list/);
		expect(() => readBots('a: 1', () => { throw new TypeError('boom'); }, 'telegram')).toThrow(/boom/);
	});

	it('planDoor: install only when the bin is missing, start on good settings, refuse on a parser error or an undeclared name', () => {
		expect(planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp' })).toEqual({ install: false, start: true, bots: ['main', 'second'], only: null, error: null });
		expect(planDoor({ settingsText: WA, binPath: null, reader: WHATSAPP, label: 'whatsapp', only: 'second' })).toEqual({ install: true, start: true, bots: ['main', 'second'], only: 'second', error: null });
		const ghost = planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', only: 'ghost' });
		expect(ghost.start).toBe(false);
		expect(ghost.install).toBe(false); // the bin is there; only the name is wrong
		expect(ghost.error).toBe('no bot named "ghost" is declared — declared: main, second');
		const bad = planDoor({ settingsText: 'x: [unclosed', binPath: null, reader: WHATSAPP, label: 'whatsapp' });
		expect(bad).toEqual({ install: true, start: false, bots: [], only: null, error: bad.error });
		expect(bad.error).toMatch(/not valid YAML/);
		expect(planDoor({ settingsText: WA, binPath: null, reader: WHATSAPP, label: 'whatsapp', only: '' }).start).toBe(false); // --wa= is undeclared, never "all"
		expect(planDoor({ settingsText: WA_EMPTY, binPath: null, reader: WHATSAPP, label: 'whatsapp' })).toEqual({ install: true, start: true, bots: [], only: null, error: null });
	});
});

describe('ensureBot — install only when the bin is missing (D7, face-neutral)', () => {
	const face = { pkg: '@deepseek-insight/some-bot', label: '--x', bin: 'dsi-some', installHint: 'dsi-some on --bot <name>' };

	it('bin on PATH → no npm call, the path reported', () => {
		const f = fakeSh('/opt/bin/dsi-some');
		const lines: string[] = [];
		expect(ensureBot({ ...face, sh: f.sh, log: (l: string) => lines.push(l) })).toEqual({ installed: true, path: '/opt/bin/dsi-some', ranInstall: false });
		expect(f.calls).toEqual(['command -v dsi-some']);
		expect(lines).toEqual([]);
	});

	it('bin missing → announce, `npm i -g <pkg>` with inherited stdio, then looked up again', () => {
		let visible = false;
		const calls: Array<{ cmd: string; opts: any }> = [];
		const sh = (args: string[], opts: any = {}) => {
			const cmd = String(args[1]);
			calls.push({ cmd, opts });
			if (cmd.startsWith('npm i -g')) { visible = true; return { status: 0 }; }
			return visible ? { status: 0, stdout: '/usr/local/bin/dsi-some\n' } : { status: 1, stdout: '' };
		};
		const lines: string[] = [];
		const r = ensureBot({ ...face, sh, log: (l: string) => lines.push(l) });
		expect(r).toEqual({ installed: true, path: '/usr/local/bin/dsi-some', ranInstall: true });
		expect(calls.map((c) => c.cmd)).toEqual(['command -v dsi-some', 'npm i -g @deepseek-insight/some-bot', 'command -v dsi-some']);
		expect(calls[1].opts).toEqual({}); // inherited stdio — the operator watches npm
		expect(lines).toHaveLength(1);
		expect(lines[0]).toBe('dsi dsh: --x — @deepseek-insight/some-bot not found on PATH, installing it globally (npm i -g)');
	});

	it('a failed install is one loud line carrying the face\'s hint, never a throw', () => {
		const sh = (args: string[]) => (String(args[1]).startsWith('npm i -g') ? { status: 1 } : { status: 1, stdout: '' });
		const lines: string[] = [];
		const r = ensureBot({ ...face, sh, log: (l: string) => lines.push(l) });
		expect(r).toEqual({ installed: false, path: null, ranInstall: true });
		expect(lines[1]).toBe('dsi dsh: --x — npm i -g @deepseek-insight/some-bot failed (exit 1) — the floor boots without the bot; install it by hand, then: dsi-some on --bot <name>');
	});
});

describe('startBots + botVerb — every target by name, a bad name refused before any shell (D4)', () => {
	it('one step per target in order, each verdict recorded, refusals independent', () => {
		const seen: string[] = [];
		const r = startBots({ targets: ['a', 'b'], label: '--x', log: () => {}, step: (n) => (seen.push(n), n === 'a' ? 'started' : 'refused') });
		expect(seen).toEqual(['a', 'b']);
		expect(r).toEqual({ verdicts: [{ bot: 'a', verdict: 'started' }, { bot: 'b', verdict: 'refused' }] });
	});

	it('a name outside DOOR_NAME_RE is refused BEFORE the step runs — one line, the loop continues', () => {
		const lines: string[] = [];
		let ran = 0;
		const evil = "ev'il; rm -rf /";
		const r = startBots({ targets: [evil, 'ok'], label: '--x', log: (l) => lines.push(l), step: () => (ran++, 'started') });
		expect(ran).toBe(1);
		expect(r).toEqual({ verdicts: [{ bot: evil, verdict: 'refused' }, { bot: 'ok', verdict: 'started' }] });
		expect(lines).toEqual(['dsi dsh: --x — bot name "ev\'il; rm -rf /" is not allowed here — refused before any shell']);
		for (const bad of ['', 'Ops', '-x', 'a b', 'a;b', 'é']) expect(DOOR_NAME_RE.test(bad)).toBe(false);
		for (const good of ['a', 'whatsapp', 'ops-2', '7bot']) expect(DOOR_NAME_RE.test(good)).toBe(true);
	});

	it('botVerb is the one spelling both faces shell out with', () => {
		expect(botVerb('dsi-telegram on', 'ops')).toBe("dsi-telegram on --bot 'ops'");
		expect(botVerb('dsi-whatsapp pair', 'whatsapp')).toBe("dsi-whatsapp pair --bot 'whatsapp'");
	});
});

describe('root package.json bots pin — lockstep with workspace bot manifests (ADR-0118 D1, ADR-0093 D1)', () => {
	const repoRoot = join(import.meta.dirname, '..', '..');
	const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
	const telegramPkg = JSON.parse(readFileSync(join(repoRoot, 'packages', 'telegram-bot', 'package.json'), 'utf8'));
	const whatsappPkg = JSON.parse(readFileSync(join(repoRoot, 'packages', 'whatsapp-bot', 'package.json'), 'utf8'));

	it('root package.json bots.telegram and bots.whatsapp equal the exact workspace package versions', () => {
		expect(rootPkg.bots).toEqual({
			telegram: telegramPkg.version,
			whatsapp: whatsappPkg.version
		});
		// exact pins only — never ranges or tags
		expect(rootPkg.bots.telegram).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
		expect(rootPkg.bots.whatsapp).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
		expect(botPinnedVersion('telegram')).toBe(telegramPkg.version);
		expect(botPinnedVersion('whatsapp')).toBe(whatsappPkg.version);
	});

	it('neither bot package is added to root dependencies (ADR-0093 D1)', () => {
		expect(rootPkg.dependencies).not.toHaveProperty('@deepseek-insight/telegram-bot');
		expect(rootPkg.dependencies).not.toHaveProperty('@deepseek-insight/whatsapp-bot');
	});
});

describe('botPinnedVersion — reads exact pins from package.json safely (ADR-0118 D1)', () => {
	it('returns exact trimmed pins for telegram/whatsapp and null for missing key, missing file, blank value, or invalid JSON', () => {
		const rootPkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'));
		expect(botPinnedVersion('telegram')).toBe(rootPkg.bots.telegram);
		expect(botPinnedVersion('whatsapp')).toBe(rootPkg.bots.whatsapp);
		expect(botPinnedVersion('nonexistent')).toBeNull();

		const dir = mkdtempSync(join(tmpdir(), 'bot-pin-'));
		try {
			const custom = join(dir, 'package.json');
			writeFileSync(custom, JSON.stringify({ bots: { telegram: ' 1.2.3 ', empty: '   ', num: 42 } }));
			expect(botPinnedVersion('telegram', custom)).toBe('1.2.3');
			expect(botPinnedVersion('empty', custom)).toBeNull();
			expect(botPinnedVersion('num', custom)).toBeNull();
			expect(botPinnedVersion('missing', custom)).toBeNull();

			const badJson = join(dir, 'bad.json');
			writeFileSync(badJson, '{not json');
			expect(botPinnedVersion('telegram', badJson)).toBeNull();

			expect(botPinnedVersion('telegram', join(dir, 'missing.json'))).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('readInstalledBotVersion — resolves symlink -> ../package.json and checks pkg name (ADR-0118 D2)', () => {
	it('reads the version from a real npm-global symlink layout', () => {
		const dir = mkdtempSync(join(tmpdir(), 'bot-symlink-'));
		try {
			const pkgRoot = join(dir, 'lib', 'node_modules', '@deepseek-insight', 'whatsapp-bot');
			const pkgBinDir = join(pkgRoot, 'bin');
			const globalBinDir = join(dir, 'bin');
			mkdirSync(pkgBinDir, { recursive: true });
			mkdirSync(globalBinDir, { recursive: true });
			writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: '@deepseek-insight/whatsapp-bot', version: '0.8.0' }));
			const target = join(pkgBinDir, 'dsi-whatsapp.mjs');
			writeFileSync(target, '#!/usr/bin/env node\n');
			const link = join(globalBinDir, 'dsi-whatsapp');
			symlinkSync(target, link);

			expect(readInstalledBotVersion(link, '@deepseek-insight/whatsapp-bot')).toBe('0.8.0');
			// wrong package name returns null
			expect(readInstalledBotVersion(link, '@deepseek-insight/telegram-bot')).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('returns null (never throws) on broken symlink, non-symlink shim without ../package.json, bad JSON, or blank version', () => {
		const dir = mkdtempSync(join(tmpdir(), 'bot-symlink-edge-'));
		try {
			// 1. broken symlink
			const broken = join(dir, 'broken-bin');
			symlinkSync(join(dir, 'does-not-exist.mjs'), broken);
			expect(readInstalledBotVersion(broken, '@deepseek-insight/whatsapp-bot')).toBeNull();

			// 2. non-symlink wrapper shim (no ../package.json)
			const shimDir = join(dir, 'volta', 'bin');
			mkdirSync(shimDir, { recursive: true });
			const shim = join(shimDir, 'dsi-whatsapp');
			writeFileSync(shim, '#!/bin/sh\nexec real "$@"\n');
			expect(readInstalledBotVersion(shim, '@deepseek-insight/whatsapp-bot')).toBeNull();

			// 3. invalid JSON in ../package.json
			const badPkgRoot = join(dir, 'bad-json');
			mkdirSync(join(badPkgRoot, 'bin'), { recursive: true });
			writeFileSync(join(badPkgRoot, 'package.json'), '{bad');
			const badBin = join(badPkgRoot, 'bin', 'dsi-whatsapp.mjs');
			writeFileSync(badBin, '');
			expect(readInstalledBotVersion(badBin, '@deepseek-insight/whatsapp-bot')).toBeNull();

			// 4. blank version in ../package.json
			const blankPkgRoot = join(dir, 'blank-ver');
			mkdirSync(join(blankPkgRoot, 'bin'), { recursive: true });
			writeFileSync(join(blankPkgRoot, 'package.json'), JSON.stringify({ name: '@deepseek-insight/whatsapp-bot', version: '  ' }));
			const blankBin = join(blankPkgRoot, 'bin', 'dsi-whatsapp.mjs');
			writeFileSync(blankBin, '');
			expect(readInstalledBotVersion(blankBin, '@deepseek-insight/whatsapp-bot')).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('planDoor — version-aware install flag (ADR-0118 D3)', () => {
	it('marks install=true when pinnedVersion and installedVersion both exist and differ; false on match or unreadable shim', () => {
		expect(planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', installedVersion: '0.9.0', pinnedVersion: '0.9.0' }).install).toBe(false);
		expect(planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', installedVersion: '0.8.0', pinnedVersion: '0.9.0' }).install).toBe(true);
		expect(planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', installedVersion: '0.9.5', pinnedVersion: '0.9.0' }).install).toBe(true);
		// unreadable shim (null installedVersion) does NOT trigger install loop
		expect(planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', installedVersion: null, pinnedVersion: '0.9.0' }).install).toBe(false);
		// unpinned does not trigger install when binPath exists
		expect(planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', installedVersion: '0.8.0', pinnedVersion: null }).install).toBe(false);
		// propagates install=true even when settings are invalid or name is undeclared
		expect(planDoor({ settingsText: 'x: [unclosed', binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', installedVersion: '0.8.0', pinnedVersion: '0.9.0' })).toMatchObject({ install: true, start: false });
		expect(planDoor({ settingsText: WA, binPath: '/bin/dsi-whatsapp', reader: WHATSAPP, label: 'whatsapp', only: 'ghost', installedVersion: '0.8.0', pinnedVersion: '0.9.0' })).toMatchObject({ install: true, start: false });
	});
});

describe('ensureBot — exact version pin, upgrade, shim safety, skip env, and D7 resilience (ADR-0118 D1–D3)', () => {
	const face = { pkg: '@deepseek-insight/some-bot', label: '--x', bin: 'dsi-some', installHint: 'dsi-some on --bot <name>' };

	it('Branch A (missing + pinned) → installs pkg@pin with inherited stdio and pinned announce line', () => {
		let visible = false;
		const calls: Array<{ cmd: string; opts: any }> = [];
		const sh = (args: string[], opts: any = {}) => {
			const cmd = String(args[1]);
			calls.push({ cmd, opts });
			if (cmd.startsWith('npm i -g')) { visible = true; return { status: 0 }; }
			return visible ? { status: 0, stdout: '/usr/local/bin/dsi-some\n' } : { status: 1, stdout: '' };
		};
		const lines: string[] = [];
		const r = ensureBot({ ...face, version: '0.9.0', sh, log: (l) => lines.push(l) });
		expect(r).toEqual({ installed: true, path: '/usr/local/bin/dsi-some', ranInstall: true });
		expect(calls.map((c) => c.cmd)).toEqual(['command -v dsi-some', 'npm i -g @deepseek-insight/some-bot@0.9.0', 'command -v dsi-some']);
		expect(calls[1].opts).toEqual({});
		expect(lines).toEqual(['dsi dsh: --x — @deepseek-insight/some-bot not found on PATH, installing @deepseek-insight/some-bot@0.9.0 globally (npm i -g)']);
	});

	it('Branch A (missing + pinned + failed install) → D7 warning with pkg@pin and installHint', () => {
		const sh = (args: string[]) => (String(args[1]).startsWith('npm i -g') ? { status: 2 } : { status: 1, stdout: '' });
		const lines: string[] = [];
		const r = ensureBot({ ...face, version: '0.9.0', sh, log: (l) => lines.push(l) });
		expect(r).toEqual({ installed: false, path: null, ranInstall: true });
		expect(lines[1]).toBe('dsi dsh: --x — npm i -g @deepseek-insight/some-bot@0.9.0 failed (exit 2) — the floor boots without the bot; install it by hand, then: dsi-some on --bot <name>');
	});

	it('Branch C (found + pinned + DSI_SKIP_BOT_VERSION_CHECK=1) → logs skip notice, zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-some');
		const lines: string[] = [];
		const r = ensureBot({
			...face,
			version: '0.9.0',
			sh: f.sh,
			log: (l) => lines.push(l),
			readInstalledVersion: () => '0.8.0',
			env: { DSI_SKIP_BOT_VERSION_CHECK: '1' }
		});
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-some', ranInstall: false });
		expect(f.calls).toEqual(['command -v dsi-some']);
		expect(lines).toEqual(['dsi dsh: --x — skipping @deepseek-insight/some-bot version check (DSI_SKIP_BOT_VERSION_CHECK=1); keeping /opt/bin/dsi-some']);
	});

	it('Branch D (found + pinned + exact match) → silent fast path, zero logs and zero npm calls', () => {
		const f = fakeSh('/opt/bin/dsi-some');
		const lines: string[] = [];
		const r = ensureBot({
			...face,
			version: '0.9.0',
			sh: f.sh,
			log: (l) => lines.push(l),
			readInstalledVersion: () => '0.9.0',
			env: {}
		});
		expect(r).toEqual({ installed: true, path: '/opt/bin/dsi-some', ranInstall: false });
		expect(f.calls).toEqual(['command -v dsi-some']);
		expect(lines).toEqual([]);
	});

	it('Branch E (found + pinned + unreadable shim / null) → warns once with exact npm command, zero npm calls (no infinite loop)', () => {
		const f = fakeSh('/opt/volta/bin/dsi-some');
		const lines: string[] = [];
		const r = ensureBot({
			...face,
			version: '0.9.0',
			sh: f.sh,
			log: (l) => lines.push(l),
			readInstalledVersion: () => null,
			env: {}
		});
		expect(r).toEqual({ installed: true, path: '/opt/volta/bin/dsi-some', ranInstall: false });
		expect(f.calls).toEqual(['command -v dsi-some']);
		expect(lines).toEqual(['dsi dsh: --x — found dsi-some at /opt/volta/bin/dsi-some but could not verify @deepseek-insight/some-bot version (pinned 0.9.0) — keeping existing bin; to align: npm i -g @deepseek-insight/some-bot@0.9.0']);

		// throwing readInstalledVersion also falls back cleanly without throwing (D7)
		const throwLines: string[] = [];
		const r2 = ensureBot({
			...face,
			version: '0.9.0',
			sh: f.sh,
			log: (l) => throwLines.push(l),
			readInstalledVersion: () => { throw new Error('fs boom'); },
			env: {}
		});
		expect(r2).toEqual({ installed: true, path: '/opt/volta/bin/dsi-some', ranInstall: false });
		expect(throwLines).toHaveLength(1);
	});

	it('Branch F (found + pinned + older mismatch) → announces mismatch, runs npm i -g pkg@pin with inherited stdio, logs upgraded + bounce hint', () => {
		const calls: Array<{ cmd: string; opts: any }> = [];
		const sh = (args: string[], opts: any = {}) => {
			const cmd = String(args[1]);
			calls.push({ cmd, opts });
			if (cmd.startsWith('command -v ')) return { status: 0, stdout: '/usr/local/bin/dsi-some\n' };
			return { status: 0 };
		};
		const lines: string[] = [];
		const r = ensureBot({
			...face,
			version: '0.9.0',
			stopHint: 'dsi-some stop --bot <name>',
			sh,
			log: (l) => lines.push(l),
			readInstalledVersion: () => '0.8.0',
			env: {}
		});
		expect(r).toEqual({ installed: true, path: '/usr/local/bin/dsi-some', ranInstall: true });
		expect(calls.map((c) => c.cmd)).toEqual(['command -v dsi-some', 'npm i -g @deepseek-insight/some-bot@0.9.0', 'command -v dsi-some']);
		expect(calls[1].opts).toEqual({});
		expect(lines).toEqual([
			'dsi dsh: --x — installed @deepseek-insight/some-bot@0.8.0 does not match pinned 0.9.0, installing @deepseek-insight/some-bot@0.9.0 globally (npm i -g)',
			'dsi dsh: --x — upgraded @deepseek-insight/some-bot 0.8.0 → 0.9.0 (if a bot is already running, bounce it with: dsi-some stop --bot <name>)'
		]);
	});

	it('Branch F (found + pinned + newer mismatch) → aligns to exact pin and uses default bounce hint when stopHint omitted', () => {
		const f = fakeSh('/usr/local/bin/dsi-some');
		const lines: string[] = [];
		const r = ensureBot({
			...face,
			version: '0.9.0',
			sh: f.sh,
			log: (l) => lines.push(l),
			readInstalledVersion: () => '0.10.0',
			env: {}
		});
		expect(r).toEqual({ installed: true, path: '/usr/local/bin/dsi-some', ranInstall: true });
		expect(f.calls).toEqual(['command -v dsi-some', 'npm i -g @deepseek-insight/some-bot@0.9.0', 'command -v dsi-some']);
		expect(lines).toEqual([
			'dsi dsh: --x — installed @deepseek-insight/some-bot@0.10.0 does not match pinned 0.9.0, installing @deepseek-insight/some-bot@0.9.0 globally (npm i -g)',
			'dsi dsh: --x — upgraded @deepseek-insight/some-bot 0.10.0 → 0.9.0 (if a bot is already running, bounce it with: dsi-some off --bot <name>)'
		]);
	});

	it('Branch F (mismatch upgrade failure) → D7 warning keeping old bin path, never throws', () => {
		const sh = (args: string[]) => {
			const cmd = String(args[1]);
			if (cmd.startsWith('npm i -g')) return { status: 1 };
			return { status: 0, stdout: '/usr/local/bin/dsi-some\n' };
		};
		const lines: string[] = [];
		const r = ensureBot({
			...face,
			version: '0.9.0',
			sh,
			log: (l) => lines.push(l),
			readInstalledVersion: () => '0.8.0',
			env: {}
		});
		expect(r).toEqual({ installed: false, path: '/usr/local/bin/dsi-some', ranInstall: true });
		expect(lines).toEqual([
			'dsi dsh: --x — installed @deepseek-insight/some-bot@0.8.0 does not match pinned 0.9.0, installing @deepseek-insight/some-bot@0.9.0 globally (npm i -g)',
			'dsi dsh: --x — npm i -g @deepseek-insight/some-bot@0.9.0 failed (exit 1) — installed @deepseek-insight/some-bot@0.8.0 remains on PATH; update it by hand: npm i -g @deepseek-insight/some-bot@0.9.0, then: dsi-some on --bot <name>'
		]);
	});
});

describe('dsi-bump-up SKILL.md — worktree mirror parity and ADR-0118 bot-pin contract', () => {
	const repoRoot = join(import.meta.dirname, '..', '..');
	const agentsSkill = readFileSync(join(repoRoot, '.agents', 'skills', 'dsi-bump-up', 'SKILL.md'), 'utf8');
	const pkgSkill = readFileSync(join(repoRoot, 'skills', 'dsi-bump-up', 'SKILL.md'), 'utf8');

	it('.agents/skills/dsi-bump-up/SKILL.md and skills/dsi-bump-up/SKILL.md are byte-identical', () => {
		expect(agentsSkill).toBe(pkgSkill);
	});

	it('documents bots.telegram, bots.whatsapp, bot-before-root publish order, and never claims --tg/--wa install unpinned', () => {
		expect(agentsSkill).toContain('bots.telegram');
		expect(agentsSkill).toContain('bots.whatsapp');
		expect(agentsSkill).toMatch(/before root/i);
		expect(agentsSkill).not.toMatch(/unpinned/i);
	});
});
