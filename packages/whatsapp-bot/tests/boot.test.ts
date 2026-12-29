import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { MISSING_DSI_URL_LINE, MISSING_SLOT_LINE, MISSING_WHATSAPP_LINE, LOGOUT_NOT_REACHED_LINE, PAIR_PUBLISH_FLUSH_MS, baileysLogger, createLifecycle, createLogoutGuard, parseBaileysLogLevel, pairWindowElapsedLine, pairWindowMsFromEnv, publishPairBestEffort, siblingNumbersOnFloor } from '../src/index.ts';
import { guardDecision } from '../src/number-guard.ts';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Boot the real entry (node, child process — native type stripping, ADR-0093 D2) against a tmp settings file; never reaches WhatsApp. */
function boot(env: Record<string, string | undefined>, settings = 'dsitoken: deadbeef\nwhatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n', argv: string[] = ['--bot', 'whatsapp']): { code: number | null; stdout: string; stderr: string } {
	const settingsPath = join(mkdtempSync(join(tmpdir(), 'wa-boot-')), 'settings.yaml');
	writeFileSync(settingsPath, settings);
	const r = spawnSync(process.execPath, ['src/index.ts', ...argv], {
		cwd: pkgRoot,
		env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DSI_CONFIG_PATH: settingsPath, ...env },
		encoding: 'utf8',
		timeout: 30_000
	});
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe('boot — one clear line, exit 1, no crash loop (W2 2.5-T)', () => {
	it('a missing dsitoken (including legacy telegram.token alone) → one line naming dsitoken, exit 1 (allowJids is NOT fatal — see pairing mode)', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:5175' }, 'telegram:\n  botToken: "1:abc"\n');
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr).toContain('[whatsapp-bot] not starting');
		expect(r.stderr).toContain('dsitoken');
		expect(r.stderr).not.toContain('telegram.token');
		expect(r.stderr).not.toContain('whatsapp.allowJids'); // pairing mode owns that case now (D3, 2026-12-05)
		expect(r.stdout).not.toMatch(/bridging/);

		// ADR-0116 D1 clean cut: legacy telegram.token alone fails closed naming dsitoken
		const legacy = boot({ DSI_URL: 'http://127.0.0.1:5175' }, 'telegram:\n  token: legacy-secret\nwhatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n');
		expect(legacy.code).toBe(1);
		expect(legacy.stderr).toContain('is missing dsitoken');
	});

	it('missing DSI_URL → the ADR-0091 D3 line, one line, exit 1', () => {
		const r = boot({ DSI_URL: undefined });
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr).toContain(MISSING_DSI_URL_LINE);
		expect(r.stderr).toMatch(/dsi-whatsapp/);
	});

	it('an empty DSI_URL counts as unset', () => {
		const r = boot({ DSI_URL: '   ' });
		expect(r.code).toBe(1);
		expect(r.stderr).toContain(MISSING_DSI_URL_LINE);
	});

	it('no DSI_SLOT and a non-stamp DSI_URL → the slot line (the credential directory is per floor)', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:3000' });
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr).toContain(MISSING_SLOT_LINE);
	});
	it('no --bot → exit 1, ONE line naming --bot <name> and the exact command, before settings are read (ADR-0100 D2 as amended, BC-8; ADR-0105 D3)', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:5175' }, undefined, []);
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr.trim()).toBe('[whatsapp-bot] not starting: --bot <name> is required — the floor starts a bot as: node dist/index.js --bot <name> (declared in whatsapp.bots[])');
		expect(r.stdout).not.toMatch(/bridging/);
	});

	it('--bot ghost → exit 1, ONE line naming the declared bots and the fix (ADR-0105 D3); extra unknown argv tokens are ignored, never fatal', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:5175' }, undefined, ['--bot', 'ghost']);
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr.trim()).toMatch(/^\[whatsapp-bot\] not starting: --bot ghost: no bot named "ghost" — declared: whatsapp — start it with a declared name, or add it with \/dsi-whatsapp --pair --bot ghost$/);
		// a hand start with extra Node flags still boots past the guard (it dies later on a missing DSI_URL here, not on --bot)
		const ok = boot({ DSI_URL: undefined }, undefined, ['--trace-warnings', '--bot=whatsapp']);
		expect(ok.stderr).toContain(MISSING_DSI_URL_LINE);
		expect(ok.stderr).not.toMatch(/--bot whatsapp is required/);
	});

	it('a settings file with no whatsapp: section → ONE line naming it and the README (ADR-0105: an absent section is its own line)', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:5175' }, 'dsitoken: t\n');
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr).toContain(MISSING_WHATSAPP_LINE);
		expect(r.stderr).not.toContain('dsitoken');
	});

	it('the boot log line names THIS bot: (slot N; bot <name>; …) — source pin (ADR-0105 D3)', () => {
		const src = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		expect(src).toContain("'; bot: ' + botName + '; auth: '");
		expect(src).toContain('authDirFor(slot, botName, env)'); // the credential folder is keyed by NAME, under the handed home (ADR-0140 D2)
		expect(src).not.toContain('loadChatMap(CHAT_MAP_PATH'); // the map is the bot's own, not the constant
		expect(src).toContain('port: logoutRun ? 0 : env['); // a --logout run answers no status port
		expect(src).toContain('if (logoutRun || batch.type'); // and handles no message
	});
});


describe('baileys logger — Baileys\' own lines through OUR log, never pino JSON on stdout', () => {
	it('default warn: trace/debug/info are swallowed; warn and error reach the log with the baileys prefix', () => {
		const log = vi.fn();
		const l = baileysLogger('warn', log);
		l.info({ x: 1 }, 'connected to WA');
		l.debug('noise');
		l.warn('printQRInTerminal is deprecated');
		l.error(new Error('Connection Terminated'), 'connection errored');
		expect(log.mock.calls.map((c) => c[0])).toEqual([
			'[whatsapp-bot] baileys warn: printQRInTerminal is deprecated',
			'[whatsapp-bot] baileys error: connection errored Connection Terminated'
		]);
	});

	it('child() returns a logger of the same level (Baileys calls child() everywhere)', () => {
		const log = vi.fn();
		const l = baileysLogger('error', log);
		const c = l.child({ class: 'ns' });
		c.warn('hidden');
		c.error({}, 'shown');
		expect(log).toHaveBeenCalledTimes(1);
		expect(c.level).toBe('error');
	});

	it('parseBaileysLogLevel: known levels pass, unknown/unset → warn', () => {
		expect(parseBaileysLogLevel('info')).toBe('info');
		expect(parseBaileysLogLevel('silent')).toBe('silent');
		expect(parseBaileysLogLevel('FATAL')).toBe('warn');
		expect(parseBaileysLogLevel(undefined)).toBe('warn');
	});
});

describe('lifecycle — connection.update branches (PRD §3.6)', () => {
	function harness() {
		const onQr = vi.fn(() => true);
		const log = vi.fn();
		const moveAside = vi.fn((dir: string) => dir + '.logged-out-x');
		const reconnect = vi.fn();
		const exit = vi.fn();
		const lc = createLifecycle({ log, onQr, moveAside, reconnect, exit, authDir: '/h/.dsi/whatsapp-auth-1' });
		return { lc, onQr, log, moveAside, reconnect, exit };
	}
	const boom = (statusCode: number) => Object.assign(new Error('closed'), { output: { statusCode } });

	it('each qr bumps the version and hands it to onQr', () => {
		const { lc, onQr } = harness();
		lc.onConnectionUpdate({ qr: 'A' });
		lc.onConnectionUpdate({ qr: 'B' });
		expect(lc.version).toBe(2);
		expect(onQr.mock.calls).toEqual([['A', 1], ['B', 2]]);
	});

	it('close → reconnect with backoff 1 s, 2 s, 4 s … capped at 30 s; open resets the ladder', () => {
		const { lc, reconnect, log } = harness();
		for (let i = 0; i < 7; i++) lc.onConnectionUpdate({ connection: 'close', lastDisconnect: { error: boom(428), date: new Date() } });
		expect(reconnect.mock.calls.map((c) => c[0])).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
		expect(log.mock.calls[0]?.[0]).toMatch(/connection closed \(428\) — reconnecting in 1000 ms/);
		lc.onConnectionUpdate({ connection: 'open' });
		expect(log.mock.calls.at(-1)?.[0]).toMatch(/connected — listening/);
		lc.onConnectionUpdate({ connection: 'close', lastDisconnect: { error: boom(500), date: new Date() } });
		expect(reconnect.mock.calls.at(-1)?.[0]).toBe(1_000);
	});

	it('loggedOut (401) → moveAside(authDir), one log line, exit 1, and NO reconnect', () => {
		const { lc, moveAside, log, exit, reconnect } = harness();
		lc.onConnectionUpdate(loggedOut());
		expect(moveAside).toHaveBeenCalledWith('/h/.dsi/whatsapp-auth-1');
		expect(exit).toHaveBeenCalledWith(1);
		expect(reconnect).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledTimes(1);
		expect(log.mock.calls[0]?.[0]).toMatch(/logged out — credentials moved to \/h\/\.dsi\/whatsapp-auth-1\.logged-out-x/);
	});

	it('a close without an error object logs "no reason" and still reconnects', () => {
		const { lc, log, reconnect } = harness();
		lc.onConnectionUpdate({ connection: 'close' });
		expect(log.mock.calls[0]?.[0]).toMatch(/connection closed \(no reason\)/);
		expect(reconnect).toHaveBeenCalledWith(1_000);
	});
});

// ─── ADR-0105 The Second Number — W2 2.3-T: the pair window, the number guard, --logout ────
const AUTH_DIR = '/h/.dsi/whatsapp-auth-1-sales';

/** The lifecycle with spies, a movable clock, and — like main() — the number guard wired into onOpen. */
function wired(
	over: Partial<Parameters<typeof createLifecycle>[0]> = {},
	guard: { me: string | undefined; siblings: { bot: string; number: string | null }[] } = { me: undefined, siblings: [] }
) {
	const log = vi.fn();
	const onQr = vi.fn(() => true);
	const moveAside = vi.fn((d: string) => d + '.logged-out-x');
	const reconnect = vi.fn();
	const exit = vi.fn();
	const setStatus = vi.fn();
	let t = 1_000;
	const guardOnOpen = ({ first }: { first: boolean }): void => {
			const d = guardDecision(guard.me, guard.siblings, { first, inPairWindow: life.inPairWindow() });
			if (d.kind === 'refuse') {
				log('[whatsapp-bot] ' + d.line);
				if (d.moveAside) moveAside(AUTH_DIR); // its OWN folder
				exit(1);
				return;
			}
			setStatus({ number: d.number });
	};
	const { onOpen: custom, ...rest } = over;
	const life = createLifecycle({
		log, onQr, moveAside, reconnect, exit, authDir: AUTH_DIR, now: () => t, ...rest,
		onOpen: custom ?? guardOnOpen
	});
	return { life, log, onQr, moveAside, reconnect, exit, setStatus, tick: (ms: number) => { t += ms; } };
}

const ME = '6281234:9@s.whatsapp.net';
const CONFLICT = [{ bot: 'whatsapp', number: '6281234' }];
const REFUSAL = '[whatsapp-bot] not pairing: bot whatsapp is already paired to 6281234 — one number is one bot (ADR-0105 D7)';

describe('the pair window and the number guard at open (ADR-0105 D4/D7)', () => {
	it('onOpen is called with first: true once, then first: false on a reconnect; `opened` flips', () => {
		const onOpen = vi.fn();
		const f = wired({ onOpen });
		expect(f.life.opened).toBe(false);
		f.life.onConnectionUpdate({ connection: 'open' });
		f.life.onConnectionUpdate({ connection: 'open' });
		expect(onOpen.mock.calls.map((c) => c[0])).toEqual([{ first: true }, { first: false }]);
		expect(f.life.opened).toBe(true);
		expect(f.exit).not.toHaveBeenCalled();
	});

	it('pair window given and no open before it ends → ONE line (declared but not paired), exit 1, the folder untouched; after an open the timer is a no-op; no window → nothing', () => {
		const f = wired({ pairWindowMs: 180_000 });
		expect(f.life.inPairWindow()).toBe(true);
		f.tick(180_000);
		expect(f.life.inPairWindow()).toBe(false);
		expect(f.life.pairWindowElapsed()).toBe(true);
		expect(f.exit).toHaveBeenCalledWith(1);
		expect(f.log.mock.calls).toEqual([[pairWindowElapsedLine(180_000)]]);
		expect(pairWindowElapsedLine(180_000)).toBe('[whatsapp-bot] no scan within 3 minutes — this bot is declared but not paired');
		expect(pairWindowElapsedLine(60_000)).toBe('[whatsapp-bot] no scan within 1 minute — this bot is declared but not paired');
		expect(f.moveAside).not.toHaveBeenCalled();

		const g = wired({ pairWindowMs: 1000 });
		g.life.onConnectionUpdate({ connection: 'open' });
		g.tick(5000);
		expect(g.life.pairWindowElapsed()).toBe(false);
		const h = wired();
		expect(h.life.inPairWindow()).toBe(false);
		expect(h.life.pairWindowElapsed()).toBe(false);
		expect(g.exit).not.toHaveBeenCalled();
		expect(h.exit).not.toHaveBeenCalled();
		expect(pairWindowMsFromEnv('180000')).toBe(180_000);
		expect(pairWindowMsFromEnv(' 9000 ')).toBe(9000);
		for (const junk of [undefined, '', '0', '-5', '1e3', 'abc', '1.5']) expect(pairWindowMsFromEnv(junk), String(junk)).toBeUndefined();
	});

	it('open with the SAME number as a sibling inside the pair window → the refusal line, moveAside ONCE on the bot\'s own folder, exit 1', () => {
		const f = wired({ pairWindowMs: 180_000 }, { me: ME, siblings: CONFLICT });
		f.life.onConnectionUpdate({ connection: 'open' });
		expect(f.log.mock.calls.map((c) => c[0])).toContain(REFUSAL);
		expect(f.moveAside).toHaveBeenCalledTimes(1);
		expect(f.moveAside).toHaveBeenCalledWith(AUTH_DIR);
		expect(f.exit).toHaveBeenCalledWith(1);
		expect(f.setStatus).not.toHaveBeenCalled();
	});

	it('the same OUTSIDE the window (first open of a later start) → moveAside not called, exit 1; a second open (reconnect) with the conflicting sibling → no exit', () => {
		const f = wired({}, { me: ME, siblings: CONFLICT });
		f.life.onConnectionUpdate({ connection: 'open' });
		expect(f.moveAside).not.toHaveBeenCalled();
		expect(f.exit).toHaveBeenCalledTimes(1);
		expect(f.exit).toHaveBeenCalledWith(1);
		const g = wired({}, { me: ME, siblings: CONFLICT });
		g.exit.mockClear();
		g.log.mockClear();
		g.life.onConnectionUpdate({ connection: 'open' }); // the first open of this process
		g.life.onConnectionUpdate({ connection: 'open' }); // the reconnect
		expect(g.exit).toHaveBeenCalledTimes(1); // only the first open ever ends the process
	});

	it('a DIFFERENT number → the status number is set to its digits and the bot stays up; no number yet → null', () => {
		const f = wired({ pairWindowMs: 180_000 }, { me: '6285555:1@s.whatsapp.net', siblings: CONFLICT });
		f.life.onConnectionUpdate({ connection: 'open' });
		expect(f.setStatus).toHaveBeenCalledWith({ number: '6285555' });
		expect(f.exit).not.toHaveBeenCalled();
		const g = wired({}, { me: undefined, siblings: CONFLICT });
		g.life.onConnectionUpdate({ connection: 'open' });
		expect(g.setStatus).toHaveBeenCalledWith({ number: null });
		expect(g.log.mock.calls.map((c) => c[0])).toContain('[whatsapp-bot] connected — listening for messages');
	});
});

describe('siblingNumbersOnFloor — one GET per sibling port of the row; an error = absent (ADR-0105 D7)', () => {
	it('a bot on 4151 asks 4150 and 4152 … 4156, never itself; reports bot + number; skips a foreign body and a refused port', async () => {
		const asked: string[] = [];
		const get = async (url: string) => {
			asked.push(url);
			if (url.endsWith(':4150/')) return { status: 200, text: JSON.stringify({ ok: true, slot: 1, pid: 7, upstream: 'u', startedAt: 'x', allowCount: 1, bot: 'whatsapp', number: '6281234' }) };
			if (url.endsWith(':4152/')) return { status: 200, text: JSON.stringify({ ok: true, slot: 1, pid: 8, upstream: 'u', startedAt: 'x', allowCount: 1, bot: 'ops' }) }; // not paired: no number
			if (url.endsWith(':4153/')) return { status: 200, text: 'hello' }; // foreign
			throw new Error('ECONNREFUSED');
		};
		expect(await siblingNumbersOnFloor(1, 4151, get)).toEqual([{ bot: 'whatsapp', number: '6281234' }, { bot: 'ops', number: null }]);
		expect(asked).toEqual(['http://127.0.0.1:4150/', 'http://127.0.0.1:4152/', 'http://127.0.0.1:4153/', 'http://127.0.0.1:4154/', 'http://127.0.0.1:4155/', 'http://127.0.0.1:4156/']);
		const bot0: string[] = [];
		await siblingNumbersOnFloor(1, 4150, async (url) => { bot0.push(url); throw new Error('x'); });
		expect(bot0).toHaveLength(6);
		expect(bot0[0]).toBe('http://127.0.0.1:4151/');
		expect(await siblingNumbersOnFloor(1, 4999, async () => { throw new Error('x'); })).toEqual([]); // not a port of this row
	});
});

/** A socket closed by the server's logout (status 401), shaped as the connection update the bot reads. */
const loggedOut = () => ({ connection: 'close', lastDisconnect: { error: Object.assign(new Error('closed'), { output: { statusCode: 401 } }), date: new Date() } }) as const;

describe('--logout — log the device out, let the logged-out branch move the folder aside, exit 0 (ADR-0105 D5)', () => {
	it('open → the client\'s logout called once; close 401 → moveAside(authDir), exit 0, no reconnect', () => {
		const f = wired(); // the default: a server-side logout exits 1
		const logout = vi.fn(async () => {});
		f.life.onConnectionUpdate({ connection: 'open' });
		f.life.onConnectionUpdate(loggedOut());
		// the wiring of main(): onOpen calls sock.logout() in a logout run
		const g = wired({ loggedOutExitCode: 0, onOpen: ({ first }) => { if (first) void logout(); } });
		g.life.onConnectionUpdate({ connection: 'open' });
		expect(logout).toHaveBeenCalledTimes(1);
		g.life.onConnectionUpdate({ connection: 'open' });
		expect(logout).toHaveBeenCalledTimes(1); // only the first open logs out
		g.life.onConnectionUpdate(loggedOut());
		expect(g.moveAside).toHaveBeenCalledWith(AUTH_DIR);
		expect(g.exit).toHaveBeenCalledWith(0);
		expect(g.reconnect).not.toHaveBeenCalled();
		expect(g.log.mock.calls.map((c) => c[0])).toContain('[whatsapp-bot] logged out — credentials moved to ' + AUTH_DIR + '.logged-out-x; scan the QR again to pair');
		// the default exit code of the logged-out branch is still 1 (the server logged us out)
		f.life.onConnectionUpdate(loggedOut());
		expect(f.exit).toHaveBeenCalledWith(1);
	});

	it('no connection within 30 s → the "logout not reached" line, exit 2; the folder is untouched; an opened run is never ended', () => {
		const exit = vi.fn();
		const log = vi.fn();
		const g = createLogoutGuard({ startedAt: 1000, exit, log });
		expect(g.check(30_999)).toBe(false);
		expect(exit).not.toHaveBeenCalled();
		expect(g.check(31_000)).toBe(true);
		expect(exit).toHaveBeenCalledWith(2);
		expect(log).toHaveBeenCalledWith(LOGOUT_NOT_REACHED_LINE);
		expect(LOGOUT_NOT_REACHED_LINE).toContain('logout not reached');
		const h = createLogoutGuard({ startedAt: 0, exit });
		h.opened();
		expect(h.check(60_000)).toBe(false);
	});
});

// ─── ADR-0112 The Second Name — W1 1.2-T: the adapter keeps the second name, and prints both ────
import { readdirSync } from 'node:fs'; // the BC-4 gate reads every source file (appended import; the cases above are unedited)
describe('boot source gates — ADR-0112 The Second Name (W1 1.2-T)', () => {
	const src = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');

	it('AC10 — source: the creds.update handler keeps me.lid as meLid BEFORE saveCreds, and connect() seeds meLid from state.creds before the socket (ADR-0112 D2)', () => {
		const handler = /sock\.ev\.on\('creds\.update', \(update\) => \{([\s\S]*?)\n\t\t\}\);/.exec(src);
		expect(handler, 'the creds.update handler is a block that receives the update').not.toBeNull();
		const body = handler![1]!;
		expect(body).toContain("const lid = update?.me?.lid;");
		expect(body).toMatch(/if \(typeof lid === 'string' && lid\.length > 0\) meLid = lid;/); // a non-string never overwrites a known name
		expect(body.indexOf('meLid = lid;')).toBeLessThan(body.indexOf('saveCreds()'));
		expect(src).toContain('meLid = state.creds.me?.lid ?? meLid;');
		const connect = src.slice(src.indexOf('const connect = async (): Promise<void> => {'));
		expect(connect.indexOf('meLid = state.creds.me?.lid ?? meLid;')).toBeGreaterThan(-1);
		expect(connect.indexOf('meLid = state.creds.me?.lid ?? meLid;')).toBeLessThan(connect.indexOf('const sock = makeWASocket({')); // seeded before every socket, reconnects included
	});

	it('AC11 — source: at connection open, after the paired-as line, ONE line names both: group names: me <phone identity>, lid <lid or unknown> (ADR-0112 D6)', () => {
		const open = src.indexOf("if (u.connection === 'open' && sock.user?.id) {");
		expect(open).toBeGreaterThan(-1);
		const block = src.slice(open, src.indexOf("sock.ev.on('messages.upsert'", open)); // the open branch, up to the next handler
		const lines = block.split('\n').filter((l) => l.includes('log('));
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain("log(LOG_PREFIX + ' paired as ' + me);");
		expect(lines[1]).toContain("log(LOG_PREFIX + ' group names: me ' + me + ', lid ' + (meLid ?? 'unknown'));"); // D5: lid unknown, and the gate is phone-identity only
	});

	it('AC12 — source: the inbound log line prints participantAlt, in the same parenthesised style as remoteJidAlt', () => {
		const line = src.split('\n').find((l) => l.includes('message from '));
		expect(line, 'one inbound log line').toBeDefined();
		expect(line).toContain("${keyAlts.remoteJidAlt ? ' (' + keyAlts.remoteJidAlt + ')' : ''}");
		expect(line).toContain("${keyAlts.participantAlt ? ' (' + keyAlts.participantAlt + ')' : ''}");
		expect(src).toContain('const keyAlts = m.key as { remoteJidAlt?: string; participantAlt?: string };');
	});

	it('BC-4 (D3) — no mention is compared as an exact string any more: `.includes(deps.me` is gone from src/, and the gate calls isMentioned; meLid reaches the router beside me', () => {
		const srcDir = join(pkgRoot, 'src');
		for (const f of readdirSync(srcDir)) {
			if (!f.endsWith('.ts')) continue;
			expect(readFileSync(join(srcDir, f), 'utf8'), f).not.toContain('.includes(deps.me');
		}
		expect(src).toContain('!isMentioned(msg.mentions, deps.me, deps.meLid)');
		expect(src).toMatch(/export function isMentioned\(mentions: readonly string\[\] \| undefined, me: string \| undefined, meLid: string \| undefined\): boolean/);
		expect(src).toMatch(/\n\tmeLid\?: string \| undefined;/); // the seam on BotDeps
		expect(src).toMatch(/\n\tlet meLid: string \| undefined;/); // and the adapter's own home for it, beside me
		expect(src).toContain('export async function routeUpdate'); // the router is still where it was — no Baileys import inside it (BC-9)
	});
});

// ADR-0113 D4, D6, D8, D9 — source pins for the shared inbox (The Shared Inbox, 1.3-T).
describe('boot — the shared inbox (ADR-0113): the boot line, and the one place the rule is asked', () => {
	const src = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
	const main = src.slice(src.indexOf('export async function main'));
	const router = src.slice(src.indexOf('export async function routeUpdate'), src.indexOf('export function disconnectCode'));

	it('AC20 — the boot path logs ONE line containing "private messages:": the mode, the wake character for mention, and every default it took (D8)', () => {
		expect(main).toContain(' private messages: ');				// the mode
		expect(main).toContain('(wake "');								// … and the wake character, for mention only
		expect(main).toContain('not understood, using mention');		// a privateMessage that is not one of the three (ADR-0117 D6)
		expect(main).toContain('unusable, using "');						// a wakeupBot that is not a non-blank string
		expect(main.match(/ private messages: /g)).toHaveLength(1);		// ONE line, never two
		// it sits after the slot check, so every exit-1 line above it is still the single line its test pins
		expect(main.indexOf(' private messages: ')).toBeGreaterThan(main.indexOf('log(MISSING_SLOT_LINE)'));
		expect(main).toContain('botSettingsOf(spec, settings.wakeupBot, settings.notebook)'); // the section's wake character reaches the router
	});

	// ADR-0153 D5: the same one line names the strangers mode, and a value it did not understand (The Silent Stranger, 1.3-T).
	it('the boot line names the strangers mode, and the raw value only when it is not understood — still ONE "private messages:" line', () => {
		expect(main).toContain('— strangers: ${botSettings.strangers}'); // silent (default) or notAuthorized, on the same line
		expect(main).toContain('not understood, using silent');
		expect(main).toContain("spec.strangersRaw !== undefined ?"); // the raw clause is conditional — nothing appended otherwise
		expect(main).toContain("spec.strangersRaw !== undefined ? ` — strangers ${JSON.stringify(spec.strangersRaw ?? null)} not understood, using silent` : ''");
		expect(main.match(/ private messages: /g)).toHaveLength(1); // still ONE line, never two
		expect(main.match(/strangers: \$\{botSettings\.strangers\}/g)).toHaveLength(1);
	});

	it('AC21 — routeUpdate calls privateGate, exactly once, and imports it from its own module (D9)', () => {
		expect(router.match(/privateGate\(/g)).toHaveLength(1);
		expect(src).toContain("from './private-gate.ts'");
	});

	it('AC21 — the two refusal lines are the router\'s (D6): disabled, and no wake word with the chat and the sender', () => {
		expect(router).toContain('private message ignored — disabled`);');
		expect(router).toContain('private message ignored — no wake word (chat ${deps.chatId}, sender ${sender})`);');
		expect(router.match(/private message ignored —/g)).toHaveLength(2); // the two written here; the stranger's line comes from privateRefusalLine
		// the order of the matrix (amendment 2026-12-11a b, ADR-0153 D3/D6): the allow-list is computed first; /id answers ONLY a listed
		// sender (every bot, disabled included — AC16); disabled is asked BEFORE the allow-list's refusal, the wake test AFTER it
		const disabledAt = router.indexOf('private message ignored — disabled');
		const allowedAt = router.indexOf('const allowed = isAllowedSender(');
		const noWakeAt = router.indexOf('private message ignored — no wake word');
		const idAt = router.indexOf("first.name === '/id' && allowed"); // guarded by the allow-list: a stranger's /id is refused below
		expect(allowedAt).toBeLessThan(noWakeAt);
		expect(allowedAt).toBeLessThan(idAt);
		expect(idAt).toBeLessThan(disabledAt);
		expect(disabledAt).toBeLessThan(router.indexOf('privateRefusalLine(deps.chatId, sender, senderAlt)')); // the stranger's refusal, under disabled (D6)
		expect(src).toContain("private message ignored — sender not allowed (chat ${chatId}, sender ${sender}, phone ${senderAlt ?? 'unknown'})");
		// the group branch is not edited: it still ends on its own line, and `group` never reaches the gate
		expect(router).toContain('group message ignored — ${reason} (chat ${deps.chatId}, sender ${sender})');
		expect(router).toContain('const gate = group ? undefined : privateGate(deps.settings, gateInput, isMentioned(msg.mentions, deps.me, deps.meLid));');
	});

	it('the module map after the wave: privateGate lives in private-gate.ts and index.ts only; whatsapp-out.ts is still the ONLY sender; the gate is asked nowhere else', () => {
		const srcDir = join(pkgRoot, 'src');
		const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
		expect(files).toContain('private-gate.ts');
		expect(files.filter((f) => /\bprivateGate\b|splitWake\(/.test(readFileSync(join(srcDir, f), 'utf8'))).sort()).toEqual(['index.ts', 'private-gate.ts']);
		expect(files.filter((f) => f !== 'whatsapp-out.ts' && /\.sendMessage\(/.test(readFileSync(join(srcDir, f), 'utf8')))).toEqual([]);
		const gate = readFileSync(join(srcDir, 'private-gate.ts'), 'utf8');
		expect(gate).not.toMatch(/^\s*import\b/m); // the rule imports nothing — not from index.ts either (no cycle)
	});
});

// ─── ADR-0114 The Chip Is an Address — the adapter calls the reader (1.3-T) ──
describe('the messages.upsert handler — one reader opens every box (ADR-0114 D1, AC36)', () => {
	it('the handler calls readEnvelope and no longer reads extendedTextMessage?.contextInfo itself — source pin', () => {
		const src = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		const handler = src.slice(src.indexOf("sock.ev.on('messages.upsert'"));
		expect(handler.length).toBeGreaterThan(0);
		expect(handler).toContain('readEnvelope(m.message)');
		expect(handler).not.toContain('extendedTextMessage?.contextInfo');
		expect(src).toContain("import { readEnvelope } from './envelope.ts';");
		expect(src.match(/readEnvelope\(/g)).toHaveLength(1); // ONE call site (the import line has no parenthesis)
	});
});

// ─── ADR-0115 The CRID Tag — the adapter names the bot and tags its log line (1.2-T) ──
describe('the messages.upsert handler — the bot signs its prompts (ADR-0115 D3, D4)', () => {
	const src = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');

	it('AC18 — the adapter passes its own name into the deps, and the funnel is the ONE place the line is added', () => {
		const handler = src.slice(src.indexOf("sock.ev.on('messages.upsert'"));
		expect(handler).toContain('botName,');
		expect(src).toContain("import { cridLine, cridTag, withCridLine } from '@deepseek-insight/chat-bridge/crid.ts';");
		expect(src.match(/cridLine\(/g)).toHaveLength(1); // ONE call site: promptAndTurn
		expect(src).toContain("cridLine({ id: msg.key.id, channel: 'WhatsApp', botName: deps.botName, scope: isGroupJid(msg.key.remoteJid ?? '') ? 'group' : 'private' })");
	});

	it('AC19 — the message-from log line carries the same id, built by cridTag — never written by hand', () => {
		expect(src).toContain('const cridSuffix = cridTag(m.key.id);');
		const line = src.split('\n').find((l) => l.includes('LOG_PREFIX} message from'));
		expect(line).toContain("${cridSuffix.length > 0 ? ' ' + cridSuffix : ''}");
		expect(src).not.toMatch(/\[crid:/); // the bracket tag is spelled in crid.ts only
	});
});

// ─── ADR-0117 D2 — best-effort pairing lifecycle publisher (Task 2.1-T) ──
describe('pairing lifecycle publisher (ADR-0117 D2)', () => {
	it('publishPairBestEffort swallows errors with one warning line and never throws', async () => {
		const logs: string[] = [];
		await expect(
			publishPairBestEffort(
				async () => {
					throw new Error('ECONNREFUSED');
				},
				{ bot: 'whatsapp-1', slot: 1, state: 'qr', version: 1, qr: '2@x' },
				(l) => logs.push(l)
			)
		).resolves.toBeUndefined();
		expect(logs).toEqual(['[whatsapp-bot] pair publish (qr) failed: ECONNREFUSED']);
	});

	it('publishPairBestEffort respects the 1500 ms exit flush cap when DSI hangs', async () => {
		vi.useFakeTimers();
		try {
			const never = () => new Promise<void>(() => {});
			let settled = false;
			const p = publishPairBestEffort(never, { bot: 'whatsapp-1', slot: 1, state: 'expired', reason: 'timeout' }, () => {}, PAIR_PUBLISH_FLUSH_MS).then(() => {
				settled = true;
			});
			await vi.advanceTimersByTimeAsync(PAIR_PUBLISH_FLUSH_MS - 1);
			expect(settled).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			await p;
			expect(settled).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('createLifecycle invokes onPairExpired before exit(1) when pairWindowElapsed fires', async () => {
		const order: string[] = [];
		const life = createLifecycle({
			log: () => {},
			onQr: () => true,
			moveAside: () => '',
			reconnect: () => {},
			exit: (code) => order.push(`exit:${code}`),
			authDir: '/tmp/auth',
			pairWindowMs: 60_000,
			onPairExpired: async (reason) => {
				order.push(`expired:${reason}`);
			}
		});
		expect(life.pairWindowElapsed()).toBe(true);
		await Promise.resolve();
		await Promise.resolve();
		expect(order).toEqual([`expired:${pairWindowElapsedLine(60_000)}`, 'exit:1']);
	});

	it('source pin: main() wires publishWhatsAppPair on qr, paired, expired, and error with PAIR_PUBLISH_FLUSH_MS', () => {
		const src = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		const mainSrc = src.slice(src.indexOf('export async function main'));
		expect(mainSrc).toContain('qrMatrix(qr)');
		expect(mainSrc).toContain("state: 'qr'");
		expect(mainSrc).toContain("state: 'paired'");
		expect(mainSrc).toContain("state: 'expired'");
		expect(mainSrc).toContain("state: 'error'");
		expect(mainSrc.match(/PAIR_PUBLISH_FLUSH_MS/g)).toHaveLength(2);
	});
});

/** ADR-0140 D1/D2 (Task 1.2-T): the stamp reaches the settings file through the spawned process's env — no DSI_CONFIG_PATH bridge. */
// ─── ADR-0156 D4/D5 (Task 1.3-T): the voice source gate — WhatsApp had no twin of Telegram's ADR-0126 gate; this is it ───
describe('voice notes — source gate (ADR-0126 D1/D2 × ADR-0156 D4/D5): no door src/ names the engine binaries; the boot line names the flag', () => {
	const src = join(pkgRoot, 'src');
	it('every file under src/ names neither binary; voice-note pieces come ONLY from the chat-bridge module (AC15)', () => {
		for (const file of readdirSync(src)) {
			const text = readFileSync(join(src, file), 'utf8');
			expect(text, file).not.toMatch(/whisper|ffmpeg/);
			if (!/voice-note/.test(text)) continue;
			const froms = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
			expect(froms.filter((f) => /voice-note/.test(f)), file).toEqual(['@deepseek-insight/chat-bridge/voice-note.ts']);
		}
	});

	it('src/index.ts prints `[whatsapp-bot] voice: ${` exactly once, after the `bridging WhatsApp →` line; voiceReplyText( once; the command spelled zero times (AC15)', () => {
		const idx = readFileSync(join(src, 'index.ts'), 'utf8');
		expect(idx.indexOf('`[whatsapp-bot] voice: ${')).toBeGreaterThan(idx.indexOf("' bridging WhatsApp → '"));
		expect(idx.split('`[whatsapp-bot] voice: ${').length - 1).toBe(1);
		expect(idx.split('voiceReplyText(').length - 1).toBe(1);
		expect(idx.split('dsi dsh --voice').length - 1).toBe(0);
		expect(idx).toContain("const text = voiceReplyText(st);");
	});
});

describe('boot — the home comes from the handed env (ADR-0140 D1)', () => {
	it('DSI_HOME set, DSI_CONFIG_PATH unset → boots from <home>/settings.yaml (the file the line names is under the stamped home)', () => {
		const home = join(mkdtempSync(join(tmpdir(), 'wa-boot-home-')), '.dsi-2');
		mkdirSync(home);
		writeFileSync(join(home, 'settings.yaml'), 'dsitoken: t\n'); // the ONLY settings file in play holds dsitoken alone
		const r = boot({ DSI_CONFIG_PATH: undefined, DSI_HOME: home }, 'dsitoken: ignored\nwhatsapp:\n  allowJids: []\n', ['--bot', 'whatsapp']);
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		// read from the stamped home (which holds only dsitoken) — NOT the real ~/.dsi, which would answer "no bot named" or "missing dsitoken"
		expect(r.stderr).toContain(MISSING_WHATSAPP_LINE);
		expect(r.stderr).toContain(join(home, 'settings.yaml'));
		expect(r.stderr).not.toContain('dsitoken');
	});

	it('DSI_HOME set but no file there → the line names <home>/settings.yaml as missing dsitoken; the real ~/.dsi is never consulted', () => {
		const home = join(mkdtempSync(join(tmpdir(), 'wa-boot-home-')), '.dsi-9');
		const r = boot({ DSI_CONFIG_PATH: undefined, DSI_HOME: home }, 'ignored', ['--bot', 'whatsapp']);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain(join(home, 'settings.yaml') + ' is missing dsitoken');
	});

	it('DSI_CONFIG_PATH still wins over DSI_HOME (typed override, term 1)', () => {
		const home = join(mkdtempSync(join(tmpdir(), 'wa-boot-home-')), '.dsi-2');
		const r = boot({ DSI_HOME: home }, 'dsitoken: t\n', ['--bot', 'whatsapp']);
		expect(r.stderr).toContain(MISSING_WHATSAPP_LINE);
		expect(r.stderr).not.toContain(home);
	});
});
