import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { MISSING_DSI_URL_LINE, MISSING_SLOT_LINE, baileysLogger, createLifecycle, parseBaileysLogLevel } from '../src/index.ts';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Boot the real entry (node, child process — native type stripping, ADR-0093 D2) against a tmp settings file; never reaches WhatsApp. */
function boot(env: Record<string, string | undefined>, settings = 'telegram:\n  token: deadbeef\nwhatsapp:\n  allowJids: ["1@s.whatsapp.net"]\n', argv: string[] = ['--bot', 'whatsapp']): { code: number | null; stdout: string; stderr: string } {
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
	it('a missing telegram.token → one line naming it, exit 1 (allowJids is NOT fatal — see pairing mode)', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:5175' }, 'telegram:\n  botToken: "1:abc"\n');
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr).toContain('[whatsapp-bot] not starting');
		expect(r.stderr).toContain('telegram.token');
		expect(r.stderr).not.toContain('whatsapp.allowJids'); // pairing mode owns that case now (D3, 2026-12-05)
		expect(r.stdout).not.toMatch(/bridging/);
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
	it('no --bot → exit 1, ONE line naming --bot whatsapp and the exact command, before settings are read (W1 of ADR-0100 D1/D2 as amended, BC-8)', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:5175' }, undefined, []);
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr.trim()).toBe('[whatsapp-bot] not starting: --bot whatsapp is required — the floor starts this bot as: node dist/index.js --bot whatsapp');
		expect(r.stdout).not.toMatch(/bridging/);
	});

	it('--bot ops → exit 1, ONE line naming the one bot this face declares; extra unknown argv tokens are ignored, never fatal', () => {
		const r = boot({ DSI_URL: 'http://127.0.0.1:5175' }, undefined, ['--bot', 'ops']);
		expect(r.code).toBe(1);
		expect(r.stderr.trim().split('\n')).toHaveLength(1);
		expect(r.stderr.trim()).toMatch(/^\[whatsapp-bot\] not starting: --bot ops is not this face's bot — this face declares one bot: --bot whatsapp$/);
		// a hand start with extra Node flags still boots past the guard (it dies later on a missing DSI_URL here, not on --bot)
		const ok = boot({ DSI_URL: undefined }, undefined, ['--trace-warnings', '--bot=whatsapp']);
		expect(ok.stderr).toContain(MISSING_DSI_URL_LINE);
		expect(ok.stderr).not.toMatch(/--bot whatsapp is required/);
	});

	it('the boot log line names the bot: (slot N; bot: whatsapp; …) — source pin', () => {
		const src = readFileSync(join(pkgRoot, 'src/index.ts'), 'utf8');
		expect(src).toContain("'; bot: ' + WHATSAPP_BOT_NAME + '; auth: '");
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
		lc.onConnectionUpdate({ connection: 'close', lastDisconnect: { error: boom(401), date: new Date() } });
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
