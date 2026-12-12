import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

import { ensureDsiTokenFile, ensureDsiTokenInText, generateDsiToken, readDsiToken } from '../src/dsi-token.ts';

const FIXED = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0';

describe('generateDsiToken (ADR-0116 D2)', () => {
	it('returns 48 lowercase hex chars and varies across calls', () => {
		const a = generateDsiToken();
		const b = generateDsiToken();
		expect(a).toMatch(/^[0-9a-f]{48}$/);
		expect(b).toMatch(/^[0-9a-f]{48}$/);
		expect(a).not.toBe(b);
	});
});

describe('readDsiToken (ADR-0116 D1)', () => {
	it('reads top-level dsitoken only and rejects empty, whitespace, non-string, and legacy telegram.token', () => {
		expect(readDsiToken({ dsitoken: 'abc123' })).toBe('abc123');
		expect(readDsiToken({ dsitoken: '' })).toBe('');
		expect(readDsiToken({ dsitoken: '   ' })).toBe('');
		expect(readDsiToken({ dsitoken: 12345 })).toBe('');
		expect(readDsiToken({ dsitoken: true })).toBe('');
		expect(readDsiToken({ telegram: { token: 'legacy-secret' } })).toBe('');
		expect(readDsiToken(null)).toBe('');
		expect(readDsiToken(['dsitoken'])).toBe('');
	});
});

describe('ensureDsiTokenInText (ADR-0116 D2 / R1)', () => {
	it('kept: returns byte-identical text when dsitoken is already non-empty (even if stale telegram.token exists)', () => {
		const input = [
			'# top comment',
			'dsitoken: already-set-secret',
			'telegram:',
			'  token: stale-legacy',
			'  bots: []',
			''
		].join('\n');
		const res = ensureDsiTokenInText(input, () => FIXED);
		expect(res).toEqual({ text: input, token: 'already-set-secret', action: 'kept' });
	});

	it('migrated: promotes telegram.token directly before telegram:, removes telegram.token, and preserves comments and quoting', () => {
		const input = [
			'# operator top header',
			'jobs:',
			'  autoClose: false # inline note',
			'# Telegram section header',
			'telegram:',
			'  # Telegram Bridge comment',
			'  token: "legacy-secret-value"',
			'  bots:',
			'    - name: ops',
			'      botToken: "123:ABC"',
			'      allowUserIds: ["999"]',
			'whatsapp:',
			'  bots: []',
			''
		].join('\n');

		const res = ensureDsiTokenInText(input, () => FIXED);
		expect(res.action).toBe('migrated');
		expect(res.token).toBe('legacy-secret-value');

		const parsed = YAML.parse(res.text) as Record<string, unknown>;
		const keys = Object.keys(parsed);
		expect(keys.indexOf('dsitoken')).toBe(keys.indexOf('telegram') - 1);
		expect(parsed['dsitoken']).toBe('legacy-secret-value');
		expect((parsed['telegram'] as Record<string, unknown>)['token']).toBeUndefined();

		// Comments stay attached to their own sections (R1): # Telegram section header stays right above telegram:.
		expect(res.text).toContain('# operator top header');
		expect(res.text).toContain('autoClose: false # inline note');
		expect(res.text).toContain('dsitoken: legacy-secret-value\n# Telegram section header\ntelegram:\n  # Telegram Bridge comment');
		expect(res.text).toContain('botToken: "123:ABC"');
	});

	it('migrated: leaves valid YAML when telegram: only contained token:', () => {
		const input = 'dsh:\n  authToken: abc\ntelegram:\n  token: only-key-secret\n';
		const res = ensureDsiTokenInText(input, () => FIXED);
		expect(res.action).toBe('migrated');
		expect(res.token).toBe('only-key-secret');
		const parsed = YAML.parse(res.text) as Record<string, unknown>;
		expect(Object.keys(parsed)).toEqual(['dsh', 'dsitoken', 'telegram']);
		expect(parsed['dsitoken']).toBe('only-key-secret');
		expect(parsed['telegram']).toEqual({});
	});

	it('minted: updates dsitoken: "" in place directly before telegram: keeping its header comments attached (template shape)', () => {
		const input = [
			'jobs:',
			'  autoClose: false',
			'# Shared bridge secret (48-hex) used by both Telegram and WhatsApp bots to talk to DSI.',
			'# Leave blank in the shipped template — DSI auto-generates a unique per-machine secret on first start.',
			'dsitoken: ""',
			'telegram:',
			'  # Telegram Bridge',
			'  bots:',
			'    - name: telegram-1',
			''
		].join('\n');

		const res = ensureDsiTokenInText(input, () => FIXED);
		expect(res.action).toBe('minted');
		expect(res.token).toBe(FIXED);
		expect(res.text).toBe([
			'jobs:',
			'  autoClose: false',
			'# Shared bridge secret (48-hex) used by both Telegram and WhatsApp bots to talk to DSI.',
			'# Leave blank in the shipped template — DSI auto-generates a unique per-machine secret on first start.',
			`dsitoken: ${FIXED}`,
			'telegram:',
			'  # Telegram Bridge',
			'  bots:',
			'    - name: telegram-1',
			''
		].join('\n'));
	});

	it('minted: relocates empty dsitoken: "" to immediately before telegram: and strips empty telegram.token', () => {
		const input = [
			'jobs:',
			'  autoClose: false',
			'telegram:',
			'  token: ""',
			'  bots: []',
			'dsitoken: ""',
			''
		].join('\n');
		const res = ensureDsiTokenInText(input, () => FIXED);
		expect(res.action).toBe('minted');
		expect(res.token).toBe(FIXED);
		const parsed = YAML.parse(res.text) as Record<string, unknown>;
		expect(Object.keys(parsed)).toEqual(['jobs', 'dsitoken', 'telegram']);
		expect((parsed['telegram'] as Record<string, unknown>)['token']).toBeUndefined();
	});

	it('minted: places dsitoken before whatsapp: when telegram: is absent, or at end when neither exists', () => {
		const waOnly = 'dsh:\n  authToken: a\nwhatsapp:\n  bots: []\n';
		const r1 = ensureDsiTokenInText(waOnly, () => FIXED);
		expect(r1.action).toBe('minted');
		expect(Object.keys(YAML.parse(r1.text) as Record<string, unknown>)).toEqual(['dsh', 'dsitoken', 'whatsapp']);

		const neither = 'dsh:\n  authToken: a\n';
		const r2 = ensureDsiTokenInText(neither, () => FIXED);
		expect(r2.action).toBe('minted');
		expect(Object.keys(YAML.parse(r2.text) as Record<string, unknown>)).toEqual(['dsh', 'dsitoken']);
	});

	it('minted: treats empty file, whitespace-only, comment-only, and {} as empty mapping', () => {
		for (const empty of ['', '   \n\n', '# hello\n', '{}\n']) {
			const res = ensureDsiTokenInText(empty, () => FIXED);
			expect(res.action, JSON.stringify(empty)).toBe('minted');
			expect(res.token).toBe(FIXED);
			expect(YAML.parse(res.text)).toEqual({ dsitoken: FIXED });
			expect(res.text).toContain(`dsitoken: ${FIXED}`);
		}
	});

	it('unparseable: returns untouched text on invalid YAML, top-level list, or top-level scalar', () => {
		for (const bad of ['telegram: [unclosed', '- a\n- b\n', 'just-a-scalar\n']) {
			const res = ensureDsiTokenInText(bad, () => FIXED);
			expect(res, JSON.stringify(bad)).toEqual({ text: bad, token: '', action: 'unparseable' });
		}
	});
	it('minted: replaces null or non-string dsitoken and preserves blank line separation above telegram:', () => {
		const nullToken = 'jobs:\n  autoClose: false\ndsitoken:\ntelegram:\n  bots: []\n';
		const r1 = ensureDsiTokenInText(nullToken, () => FIXED);
		expect(r1.action).toBe('minted');
		expect(r1.token).toBe(FIXED);
		expect(YAML.parse(r1.text)).toEqual({ jobs: { autoClose: false }, dsitoken: FIXED, telegram: { bots: [] } });

		const blankBeforeTg = 'jobs:\n  autoClose: false\n\ntelegram:\n  token: legacy-blank\n  bots: []\n';
		const r2 = ensureDsiTokenInText(blankBeforeTg, () => FIXED);
		expect(r2.action).toBe('migrated');
		expect(r2.token).toBe('legacy-blank');
		expect(r2.text).toBe('jobs:\n  autoClose: false\n\ndsitoken: legacy-blank\ntelegram:\n  bots: []\n');
	});
});

describe('ensureDsiTokenFile (ADR-0116 D2)', () => {
	it('missing: returns missing without creating the file', () => {
		const dir = mkdtempSync(join(tmpdir(), 'dsi-token-missing-'));
		const file = join(dir, 'settings.yaml');
		const logs: string[] = [];
		const res = ensureDsiTokenFile(file, { log: (l) => logs.push(l) });
		expect(res).toEqual({ action: 'missing', token: '' });
		expect(existsSync(file)).toBe(false);
		expect(logs).toEqual([]);
	});

	it('kept: performs zero disk writes, creates no backup, and emits no log', () => {
		const dir = mkdtempSync(join(tmpdir(), 'dsi-token-kept-'));
		const file = join(dir, 'settings.yaml');
		const raw = `dsitoken: ${FIXED}\ntelegram:\n  bots: []\n`;
		writeFileSync(file, raw, 'utf8');
		const logs: string[] = [];
		const res = ensureDsiTokenFile(file, { backup: true, log: (l) => logs.push(l) });
		expect(res).toEqual({ action: 'kept', token: FIXED });
		expect(readFileSync(file, 'utf8')).toBe(raw);
		expect(readdirSync(dir)).toEqual(['settings.yaml']);
		expect(logs).toEqual([]);
	});

	it('unparseable: performs zero disk writes and never leaks any secret', () => {
		const dir = mkdtempSync(join(tmpdir(), 'dsi-token-bad-'));
		const file = join(dir, 'settings.yaml');
		writeFileSync(file, 'telegram: [unclosed', 'utf8');
		const logs: string[] = [];
		const res = ensureDsiTokenFile(file, { backup: true, log: (l) => logs.push(l), homeDir: dir });
		expect(res).toEqual({ action: 'unparseable', token: '' });
		expect(readFileSync(file, 'utf8')).toBe('telegram: [unclosed');
		expect(readdirSync(dir)).toEqual(['settings.yaml']);
		expect(logs).toHaveLength(1);
		expect(logs[0]).toContain('~/settings.yaml');
	});

	it('migrated: preserves 0600 mode, creates backup holding prior content, leaves no .tmp-, and tilde-compresses log without secret', () => {
		const home = mkdtempSync(join(tmpdir(), 'dsi-token-migrate-'));
		const file = join(home, 'settings.yaml');
		const legacy = 'secret-from-old-install-0123456789abcdef';
		const before = `dsh:\n  authToken: x\ntelegram:\n  token: ${legacy}\n  bots: []\n`;
		writeFileSync(file, before, { mode: 0o600 });
		chmodSync(file, 0o600);

		const logs: string[] = [];
		const res = ensureDsiTokenFile(file, { backup: true, log: (l) => logs.push(l), homeDir: home });
		expect(res.action).toBe('migrated');
		expect(res.token).toBe(legacy);
		expect(res.backup).toBeDefined();
		expect(readFileSync(res.backup!, 'utf8')).toBe(before);
		expect(statSync(file).mode & 0o777).toBe(0o600);

		const files = readdirSync(home);
		expect(files.some((f) => f.includes('.tmp-'))).toBe(false);
		expect(files.filter((f) => f.startsWith('settings.yaml.bak-'))).toHaveLength(1);

		expect(logs).toEqual(['migrated telegram.token -> dsitoken in ~/settings.yaml']);
		expect(logs[0]).not.toContain(legacy);
	});

	it('minted: atomic write without backup when backup: false, logs action without leaking token', () => {
		const home = mkdtempSync(join(tmpdir(), 'dsi-token-mint-'));
		const file = join(home, 'settings.yaml');
		writeFileSync(file, 'dsitoken: ""\ntelegram:\n  bots: []\n', { mode: 0o600 });
		chmodSync(file, 0o600);

		const logs: string[] = [];
		const res = ensureDsiTokenFile(file, { backup: false, generate: () => FIXED, log: (l) => logs.push(l), homeDir: home });
		expect(res).toEqual({ action: 'minted', token: FIXED });
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(readdirSync(home)).toEqual(['settings.yaml']);
		expect(logs).toEqual(['generated dsitoken in ~/settings.yaml']);
		expect(logs[0]).not.toContain(FIXED);
	});
});
