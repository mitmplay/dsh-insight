import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { authDirForSlot, moveAside, openAuth } from '../src/auth.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'wa-auth-'));

describe('auth — the credential directory (W2 2.2-T)', () => {
	it('authDirForSlot(k) = ~/.dsi/whatsapp-auth-<k>/', () => {
		expect(authDirForSlot(1, { DSI_HOME: '/home/op/.dsi' })).toBe('/home/op/.dsi/whatsapp-auth-1');
		expect(authDirForSlot(9, { DSI_HOME: '/home/op/.dsi' })).toBe('/home/op/.dsi/whatsapp-auth-9');
	});

	/** ADR-0140 D2 (Task 1.2-T, probe P3 turned green): the credential folder follows the env the function is HANDED; the global is never read or written. */
	it('ADR-0140 D2: the credential folder sits under the HANDED home — with the global DSI_HOME unset', () => {
		const had = 'DSI_HOME' in process.env;
		const orig = process.env['DSI_HOME'];
		delete process.env['DSI_HOME'];
		try {
			expect(authDirForSlot(2, { DSI_HOME: '/tmp/probe-home' })).toBe('/tmp/probe-home/whatsapp-auth-2');
			expect(authDirFor(2, 'whatsapp', { DSI_HOME: '/tmp/probe-home' })).toBe('/tmp/probe-home/whatsapp-auth-2');
			expect(authDirFor(2, 'sales', { DSI_HOME: '/tmp/probe-home' })).toBe('/tmp/probe-home/whatsapp-auth-2-sales');
			// term 3 — no stamp: the bare boot ~/.dsi
			expect(authDirForSlot(1, {})).toBe(join(homedir(), '.dsi', 'whatsapp-auth-1'));
			expect(authDirFor(1, 'sales', {})).toBe(join(homedir(), '.dsi', 'whatsapp-auth-1-sales'));
			// a relative stamp resolves against the base dir
			expect(authDirForSlot(2, { DSI_HOME: '.dsi-2' })).toBe(join(homedir(), '.dsi-2', 'whatsapp-auth-2'));
			expect('DSI_HOME' in process.env).toBe(false);
		} finally {
			if (had) process.env['DSI_HOME'] = orig;
		}
	});

	it('a slot outside 1–9 throws naming ADR-0091 D7', () => {
		for (const bad of [0, 10, 1.5, NaN]) {
			expect(() => authDirForSlot(bad, { DSI_HOME: '/home/op/.dsi' })).toThrow(/1–9/);
			expect(() => authDirForSlot(bad, { DSI_HOME: '/home/op/.dsi' })).toThrow(/ADR-0091 D7/);
		}
	});

	it('openAuth creates the directory with mode 0700 (real fs, Baileys state)', async () => {
		const dir = join(tmp(), 'nested', 'whatsapp-auth-1');
		const { state, saveCreds } = await openAuth(dir);
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		expect(state.creds).toBeDefined();
		await saveCreds();
		expect(existsSync(join(dir, 'creds.json'))).toBe(true);
		expect(JSON.parse(readFileSync(join(dir, 'creds.json'), 'utf8'))).toHaveProperty('noiseKey');
	});

	it('openAuth pins an EXISTING directory back to 0700', async () => {
		const dir = join(tmp(), 'whatsapp-auth-1');
		fs.mkdirSync(dir, { mode: 0o755 });
		fs.chmodSync(dir, 0o755);
		await openAuth(dir);
		expect(statSync(dir).mode & 0o777).toBe(0o700);
	});

	it('openAuth never touches the network — the state factory is the only seam', async () => {
		const openState = vi.fn(async () => ({ state: { creds: { me: { id: '1@s.whatsapp.net' } } }, saveCreds: async () => {} }));
		const dir = join(tmp(), 'whatsapp-auth-2');
		const out = await openAuth(dir, { openState: openState as never });
		expect(openState).toHaveBeenCalledWith(dir);
		expect(out.state.creds.me?.id).toBe('1@s.whatsapp.net');
	});

	it('moveAside renames the directory to <dir>.logged-out-<ts> and leaves the original absent', () => {
		const dir = join(tmp(), 'whatsapp-auth-1');
		fs.mkdirSync(dir);
		fs.writeFileSync(join(dir, 'creds.json'), '{}');
		const target = moveAside(dir, { now: () => new Date('2026-12-05T01:23:45.678Z') });
		expect(target).toBe(`${dir}.logged-out-2026-12-05T01-23-45-678Z`);
		expect(existsSync(dir)).toBe(false);
		expect(existsSync(join(target, 'creds.json'))).toBe(true);
	});

	it('moveAside uses the injected fs for the rename', () => {
		const renameSync = vi.fn();
		moveAside('/x/whatsapp-auth-1', { fs: { renameSync }, now: () => new Date(0) });
		expect(renameSync).toHaveBeenCalledWith('/x/whatsapp-auth-1', '/x/whatsapp-auth-1.logged-out-1970-01-01T00-00-00-000Z');
	});
});

// ─── ADR-0105 The Second Number — W2 2.1-T ────────────────────────────────────
import { mkdirSync, writeFileSync } from 'node:fs';

import { authDirFor, isRegistered } from '../src/auth.ts';

describe('authDirFor — a credential folder per BOT, keyed by name (ADR-0105 D3)', () => {
	it('the bot whatsapp keeps authDirForSlot character for character; another bot gets -<name>', () => {
		for (const k of [1, 2, 9]) {
			const env = { DSI_HOME: '/home/op/.dsi' };
			expect(authDirFor(k, 'whatsapp', env)).toBe(authDirForSlot(k, env));
			expect(authDirFor(k, 'whatsapp')).toBe(authDirForSlot(k));
		}
		expect(authDirFor(1, 'sales', { DSI_HOME: '/home/op/.dsi' })).toBe('/home/op/.dsi/whatsapp-auth-1-sales');
		expect(authDirFor(9, 'bot-2', { DSI_HOME: '/home/op/.dsi' })).toBe('/home/op/.dsi/whatsapp-auth-9-bot-2');
	});

	it('a name that is not BOT_NAME_RE or a slot outside 1–9 throws; nothing is created', () => {
		expect(() => authDirFor(1, 'Bad_Name', { DSI_HOME: '/home/op/.dsi' })).toThrow(/bot name must match/);
		expect(() => authDirFor(1, 'Sales', { DSI_HOME: '/home/op/.dsi' })).toThrow(/bot name must match/);
		expect(() => authDirFor(1, '../x', { DSI_HOME: '/home/op/.dsi' })).toThrow(/bot name must match/);
		expect(() => authDirFor(0, 'sales', { DSI_HOME: '/home/op/.dsi' })).toThrow(/1–9/);
		expect(() => authDirFor(10, 'whatsapp', { DSI_HOME: '/home/op/.dsi' })).toThrow(/1–9/);
	});
});

describe('isRegistered — whether a folder holds a pairing (ADR-0105 D6)', () => {
	/** The FIELD LAYOUT of the real ~/.dsi/whatsapp-auth-1/creds.json of a live, paired bot (read 2026-12-09) — NO real keys. */
	function registeredCreds(): Record<string, unknown> {
		return {
			registrationId: 90,
			// the real file says registered: false while the bot is up and paired — Baileys flips it back after the open
			registered: false,
			me: { id: '628123456789:3@s.whatsapp.net', lid: 1234, name: 'op' },
			noiseKey: { private: [1, 2], public: [1, 2] },
			signedIdentityKey: { private: [3, 4], public: [3, 4] },
			signedPreKey: { keyId: 1, publicKey: [5], signature: [6] },
			nextPreKeyId: 813
		};
	}

	it('the real shape (me.id set, a signed identity key present) → true, even with registered: false', () => {
		const dir = join(tmp(), 'whatsapp-auth-1');
		mkdirSync(dir);
		writeFileSync(join(dir, 'creds.json'), JSON.stringify(registeredCreds()));
		expect(isRegistered(dir)).toBe(true);
	});

	it('an empty dir → false; a file that is {} → false; a file with no me.id → false; junk → false; never a throw', () => {
		const empty = join(tmp(), 'whatsapp-auth-1');
		mkdirSync(empty);
		expect(isRegistered(empty)).toBe(false); // no creds.json yet
		writeFileSync(join(empty, 'creds.json'), '{}');
		expect(isRegistered(empty)).toBe(false);
		writeFileSync(join(empty, 'creds.json'), JSON.stringify({ ...registeredCreds(), me: {} }));
		expect(isRegistered(empty)).toBe(false);
		writeFileSync(join(empty, 'creds.json'), '{not json');
		expect(isRegistered(empty)).toBe(false);
		writeFileSync(join(empty, 'creds.json'), 'null');
		expect(isRegistered(empty)).toBe(false);
	});

	it('a missing dir → false; the fs is a seam', () => {
		expect(isRegistered('/nonexistent/whatsapp-auth-1-x')).toBe(false);
		const existsSync = vi.fn(() => false);
		const readFileSync = vi.fn();
		expect(isRegistered('/x', { existsSync, readFileSync })).toBe(false);
		expect(existsSync).toHaveBeenCalledWith('/x/creds.json');
		expect(readFileSync).not.toHaveBeenCalled();
	});
});
