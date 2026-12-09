import { describe, it, expect } from 'vitest';

import { parse } from 'yaml';
// The REAL readers, from dist/ — the thing the launcher loads (ADR-0102 D1).
import { parseBots, readWhatsAppBots } from '@deepseek-insight/chat-bridge/bots-config.js';
import { DOOR_NAME_RE, botVerb, ensureBot, parseFlag, planDoor, readBots, startBots } from '../../bin/lib/bot-door.mjs';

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
