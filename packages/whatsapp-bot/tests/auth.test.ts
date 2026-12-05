import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { authDirForSlot, moveAside, openAuth } from '../src/auth.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'wa-auth-'));

describe('auth — the credential directory (W2 2.2-T)', () => {
	it('authDirForSlot(k) = ~/.dsi/whatsapp-auth-<k>/', () => {
		expect(authDirForSlot(1, '/home/op')).toBe('/home/op/.dsi/whatsapp-auth-1');
		expect(authDirForSlot(9, '/home/op')).toBe('/home/op/.dsi/whatsapp-auth-9');
	});

	it('a slot outside 1–9 throws naming ADR-0091 D7', () => {
		for (const bad of [0, 10, 1.5, NaN]) {
			expect(() => authDirForSlot(bad, '/home/op')).toThrow(/1–9/);
			expect(() => authDirForSlot(bad, '/home/op')).toThrow(/ADR-0091 D7/);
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
