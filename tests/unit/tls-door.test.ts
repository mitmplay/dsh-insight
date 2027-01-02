/**
 * tls-door (ADR-0158 D4/D5/D6, Task 3.2-T): the installer with every seam faked — no brew, no
 * xcaddy, no hash, no network. Everything under a temp DSI_HOME with DSI_CONFIG_PATH beside it;
 * the real ~/.dsi is never read or written.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { CADDY_MODULE, TLS_PASSWORD_BYTES, TLS_PORT, TLS_USERNAME, caddyBin, caddyDir, caddyfilePath, ensureTls, genPassword, isDsiCaddy, renderCaddyfile, stopLeftoverCaddy } from '../../bin/lib/tls-door.mjs';
import { readTlsBlock, setTlsBlock } from '../../bin/lib/dsi-config.mjs';

const saved: Record<string, string | undefined> = {};
let home: string;
let env: Record<string, string | undefined>;

beforeEach(() => {
	for (const k of ['DSI_HOME', 'DSI_CONFIG_PATH', 'DSI_HOME_DIR']) { saved[k] = process.env[k]; delete process.env[k]; }
	home = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'tls-door-'));
	env = { ...process.env, DSI_HOME: home, DYNU_API_KEY: 'sekret' };
	process.env.DSI_HOME = home;
	process.env.DSI_CONFIG_PATH = join(home, 'settings.yaml');
});
afterEach(() => {
	for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
	rmSync(home, { recursive: true, force: true });
});

/** The fake machine: a set of paths that exist, a recording shell, a fake hasher. */
function machine(opts: { binary?: boolean; xcaddy?: boolean; go?: boolean; brew?: boolean; block?: boolean } = {}) {
	const present = new Set<string>(opts.binary === false ? [] : [caddyBin(env)]);
	const cmds: string[] = [];
	const logs: string[] = [];
	const warns: string[] = [];
	const hashes: string[] = [];
	let built = false;
	const sh = vi.fn((cmd: string) => {
		cmds.push(cmd);
		if (cmd === 'command -v xcaddy') return { status: opts.xcaddy === false ? 1 : 0 };
		if (cmd === 'command -v go') return { status: opts.go === false ? 1 : 0 };
		if (cmd === 'command -v brew') return { status: opts.brew === false ? 1 : 0 };
		if (cmd.includes('xcaddy build')) built = true;
		return { status: 0 };
	});
	const exists = vi.fn((p: string) => (built && p === caddyBin(env)) || present.has(p));
	if (opts.block !== false) {
		writeFileSync(process.env.DSI_CONFIG_PATH!, 'dsh:\n  authToken: secret\n');
		setTlsBlock({ hostname: 'h.dynu.net', username: 'dsi', password: 'pw-existing' });
	}
	return {
		cmds, logs, warns, hashes, exists, sh,
		hash: (pw: string) => { hashes.push(pw); return `bcrypt-of-${pw}`; },
		log: (l: string) => logs.push(l),
		warn: (l: string) => warns.push(l)
	};
}

describe('genPassword (AC21)', () => {
	it('24 fixed bytes → 32 chars of [A-Za-z0-9_-]', () => {
		const pw = genPassword(() => Buffer.alloc(TLS_PASSWORD_BYTES, 7));
		expect(pw).toMatch(/^[A-Za-z0-9_-]{32}$/);
	});
});

describe('renderCaddyfile (AC21)', () => {
	it('carries the env placeholder, the site, dns dynu, basic auth, exactly ONE reverse_proxy to the ui port — and no DSH port', () => {
		const text = renderCaddyfile({ hostname: 'h.dynu.net', uiPort: 5202, username: 'dsi', bcrypt: '$2a$14$xyz' });
		expect(text).toContain('{$DYNU_API_KEY}');
		expect(text).toContain('https://h.dynu.net {');
		expect(text).toContain('dns dynu');
		expect(text).toContain('basic_auth');
		expect(text).toContain('dsi $2a$14$xyz');
		expect(text.split('reverse_proxy').length - 1).toBe(1);
		expect(text).toContain('reverse_proxy 127.0.0.1:5202');
		for (const forbidden of ['3080', '3180', 'DSH_PORT']) expect(text).not.toContain(forbidden);
		expect(TLS_PORT).toBe(443);
		expect(TLS_USERNAME).toBe('dsi');
		expect(CADDY_MODULE).toBe('github.com/caddy-dns/dynu');
	});
});

describe('ensureTls (AC21)', () => {
	it('binary present, block present → ok, already, kept; the Caddyfile is written 0600 at caddyfilePath and carries no key', () => {
		const m = machine({ binary: true, block: true });
		const r = ensureTls({ env, hostname: null, uiPort: 5202, sh: m.sh, log: m.log, warn: m.warn, exists: m.exists, hash: m.hash, render: renderCaddyfile });
		expect(r).toEqual({ ok: true, binary: 'already', settings: 'kept', caddyfile: caddyfilePath(env), url: 'https://h.dynu.net', error: null });
		const text = readFileSync(caddyfilePath(env), 'utf8');
		expect(statSync(caddyfilePath(env)).mode & 0o777).toBe(0o600);
		expect(text).not.toContain('sekret');
		expect(text).toContain('bcrypt-of-pw-existing');
		expect(m.hashes).toEqual(['pw-existing']);
		// the binary is there — nothing is shelled, not even the brew probe
		expect(m.cmds).toEqual([]);
	});

	it('binary absent + Go present, xcaddy absent → command -v xcaddy/go, go install xcaddy, xcaddy build --with <module> --output <bin>; installed', () => {
		const m = machine({ binary: false, xcaddy: false, go: true, block: true });
		const r = ensureTls({ env, hostname: null, uiPort: 5202, sh: m.sh, log: m.log, warn: m.warn, exists: m.exists, hash: m.hash });
		expect(r.binary).toBe('installed');
		expect(r.ok).toBe(true);
		expect(m.cmds).toContain('command -v xcaddy');
		expect(m.cmds).toContain('command -v go');
		expect(m.cmds).toContain('go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest');
		expect(m.cmds.some((c) => c.includes('xcaddy build --with github.com/caddy-dns/dynu --output ' + caddyBin(env)))).toBe(true);
		expect(m.cmds.some((c) => c.startsWith('brew'))).toBe(false);
		expect(m.logs.some((l) => l.includes('installing xcaddy'))).toBe(true);
	});

	it('binary absent, no Go, Homebrew present → HOMEBREW_NO_AUTO_UPDATE=1 brew install go, then go install xcaddy, then the build', () => {
		const m = machine({ binary: false, xcaddy: false, go: false, brew: true, block: true });
		const r = ensureTls({ env, hostname: null, uiPort: 5202, sh: m.sh, log: m.log, warn: m.warn, exists: m.exists, hash: m.hash });
		expect(r.binary).toBe('installed');
		expect(m.cmds).toContain('HOMEBREW_NO_AUTO_UPDATE=1 brew install go');
		expect(m.cmds).toContain('go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest');
		expect(m.cmds.some((c) => c.includes('xcaddy build'))).toBe(true);
	});

	it('no Go, no Homebrew → ok:false, one warn naming brew install go, no xcaddy build', () => {
		const m = machine({ binary: false, xcaddy: false, go: false, brew: false, block: true });
		const r = ensureTls({ env, hostname: null, uiPort: 5202, sh: m.sh, log: m.log, warn: m.warn, exists: m.exists, hash: m.hash });
		expect(r.ok).toBe(false);
		expect(r.binary).toBe('failed');
		expect(m.warns.filter((l) => l.includes('brew install go'))).toHaveLength(1);
		expect(m.cmds.some((c) => c.startsWith('xcaddy build'))).toBe(false);
	});

	it('no hostname and no block → ok:false, the warn names --tls=<host', () => {
		const m = machine({ binary: true, block: false });
		const r = ensureTls({ env, hostname: null, uiPort: 5202, sh: m.sh, log: m.log, warn: m.warn, exists: m.exists, hash: m.hash });
		expect(r.ok).toBe(false);
		expect(r.settings).toBe('failed');
		expect(m.warns.some((l) => l.includes('--tls=<host'))).toBe(true);
	});

	it('a hostname with no block → the block is written, the password printed in exactly ONE log line, hash gets the plaintext', () => {
		const m = machine({ binary: true, block: false });
		const r = ensureTls({ env, hostname: 'new.dynu.net', uiPort: 5202, sh: m.sh, log: m.log, warn: m.warn, exists: m.exists, hash: m.hash, render: renderCaddyfile });
		expect(r.settings).toBe('written');
		expect(r.url).toBe('https://new.dynu.net');
		const block = readTlsBlock()!;
		expect(block.hostname).toBe('new.dynu.net');
		expect(block.password).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(parse(readFileSync(process.env.DSI_CONFIG_PATH!, 'utf8'))).toEqual({ tls: { hostname: 'new.dynu.net', username: 'dsi', password: block.password } });
		expect(m.logs.filter((l) => l.includes(block.password))).toHaveLength(1);
		expect(m.hashes).toEqual([block.password]);
		expect(readFileSync(caddyfilePath(env), 'utf8')).toContain(`bcrypt-of-${block.password}`);
	});

	it('binary missing AND block missing → ok:false with both warns, never throws', () => {
		const m = machine({ binary: false, xcaddy: false, go: false, brew: false, block: false });
		const r = ensureTls({ env, hostname: null, uiPort: 5202, sh: m.sh, log: m.log, warn: m.warn, exists: m.exists, hash: m.hash });
		expect(r.ok).toBe(false);
		expect(r.error).toContain('caddy binary');
		expect(r.error).toContain('tls block');
		expect(m.warns.some((l) => l.includes('brew install go'))).toBe(true);
		expect(m.warns.some((l) => l.includes('--tls=<host'))).toBe(true);
	});
});

// ADR-0158 D7 (amended 2027-01-02): the 13:06 floor's caddy outlived its launcher as pid 32062 (ppid 1),
// the sweep could not reach it, and the next --tls launch refused on a busy 443. The takeover is scoped
// to DSI's own binary and Caddyfile; a foreign holder of 443 is named, never touched.
describe('leftover caddy takeover (ADR-0158 D7, amended 2027-01-02)', () => {
	it('isDsiCaddy matches only DSI\'s own binary running DSI\'s own Caddyfile', () => {
		expect(isDsiCaddy(`${caddyBin()} run --config ${caddyfilePath()}`)).toBe(true);
		expect(isDsiCaddy('/usr/local/bin/caddy run --config /etc/caddy/Caddyfile')).toBe(false);
		expect(isDsiCaddy(`${caddyBin()} run --config /etc/caddy/Caddyfile`)).toBe(false);
		expect(isDsiCaddy(undefined)).toBe(false);
	});

	it('stops DSI\'s leftover with SIGTERM and waits for the port; a foreign holder is reported and never signalled', async () => {
		const terminated: [number, string][] = [];
		const logs: string[] = [];
		let free = false;
		const ours = `${caddyBin()} run --config ${caddyfilePath()}`;
		const r = await stopLeftoverCaddy({
			holders: () => [32062, 999],
			commandOf: (pid) => (pid === 32062 ? ours : '/usr/local/bin/caddy run --config /etc/caddy/Caddyfile'),
			terminate: (pid, sig) => { terminated.push([pid, sig]); free = true; },
			portFree: async () => free,
			sleep: async () => {}, now: (() => { let t = 0; return () => (t += 100); })(),
			log: (l) => logs.push(l)
		});
		expect(r.stopped).toEqual([32062]);
		expect(r.foreign).toEqual([999]);
		expect(terminated).toEqual([[32062, 'SIGTERM']]);
		expect(logs.some((l) => l.includes('leftover caddy (pid 32062)'))).toBe(true);
	});

	it('escalates to SIGKILL when the port does not free within the budget', async () => {
		const terminated: [number, string][] = [];
		const ours = `${caddyBin()} run --config ${caddyfilePath()}`;
		await stopLeftoverCaddy({
			holders: () => [32062],
			commandOf: () => ours,
			terminate: (pid, sig) => { terminated.push([pid, sig]); },
			portFree: async () => false,
			sleep: async () => {}, now: (() => { let t = 0; return () => (t += 1000); })(), budgetMs: 2000,
			log: () => {}
		});
		expect(terminated).toEqual([[32062, 'SIGTERM'], [32062, 'SIGKILL']]);
	});
});
