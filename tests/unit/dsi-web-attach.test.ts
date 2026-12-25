import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bin = join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs');

const tempDirs: string[] = [];

function makeTempSettings(initialContent: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-web-attach-'));
	tempDirs.push(dir);
	const file = join(dir, 'settings.yaml');
	writeFileSync(file, initialContent, 'utf8');
	return file;
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of ['DSH_PORT', 'DSH_BASE_URL', 'DSI_SLOT', 'DSI_PORT', 'DSI_AUTH_TOKEN', 'DSI_CONFIG_PATH', 'DSI_HOST_OWNERSHIP', 'DSI_ALLOW_SHARED_CHECKOUT']) {
		delete env[key];
	}
	// ADR-0082 D2 floor lock (as narrowed by ADR-0141 D4): a live floor in THIS
	// checkout refuses any second start (exit 64, stdout) BEFORE the arg/env/
	// port validation these tests pin. The documented bypass warns and proceeds,
	// so the refusals under test are reached regardless of the host's floors.
	return { ...env, DSI_ALLOW_SHARED_CHECKOUT: '1', ...extra };
}

function runCli(args: string[], extraEnv: Record<string, string> = {}) {
	return spawnSync(process.execPath, [bin, ...args], {
		env: cleanEnv(extraEnv),
		encoding: 'utf8',
		timeout: 20_000
	});
}

function listenEphemeral(): Promise<{ server: net.Server; port: number }> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address();
			if (!addr || typeof addr === 'string') {
				server.close();
				reject(new Error('failed to bind ephemeral TCP port'));
				return;
			}
			resolve({ server, port: addr.port });
		});
	});
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe('dsi web & dsh --blueprints behavioral CLI contract (ADR-0119)', () => {
	it('dsi web --zai refuses with exit 64 and directs operator to dsh --blueprints', () => {
		const r = runCli(['web', '--zai']);
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('--blueprints');
	});

	it('dsi web --ov refuses with exit 64 and directs operator to dsh --blueprints', () => {
		const r = runCli(['web', '--ov']);
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('--blueprints');
	});

	it('DSH_PORT=abc dsi web exits 64 naming DSH_PORT', () => {
		const r = runCli(['web'], { DSH_PORT: 'abc' });
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('DSH_PORT');
	});

	it('dsi web --port 3080 --dsh-url http://127.0.0.1:3080 refuses contradictory targets with exit 64', () => {
		const r = runCli(['web', '--port', '3080', '--dsh-url', 'http://127.0.0.1:3080']);
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('--dsh-url');
		expect(r.stderr).toContain('--port');
	});

	it('dsi dsh --blueprints --bogus refuses unknown flags with exit 64', () => {
		const r = runCli(['dsh', '--blueprints', '--bogus']);
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('--bogus');
	});

	it('dsi web --token with invalid DSH_PORT leaves settings.yaml untouched and never echoes the token', () => {
		const initial = 'dsh:\n  authToken: original-token\n';
		const cfg = makeTempSettings(initial);
		const secret = 'SECRET_DO_NOT_WRITE';
		const r = runCli(['web', '--token', secret], { DSH_PORT: 'abc', DSI_CONFIG_PATH: cfg });
		expect(r.status).toBe(64);
		expect(readFileSync(cfg, 'utf8')).toBe(initial);
		expect(r.stderr).not.toContain(secret);
		expect(r.stdout).not.toContain(secret);
	});

	it('dsi web --token on a busy UI port exits 64 with DSI_SLOT=2 hint, leaves settings.yaml untouched, and never echoes the token', async () => {
		const initial = 'dsh:\n  authToken: original-token\n';
		const cfg = makeTempSettings(initial);
		const secret = 'SECRET_DO_NOT_WRITE';
		const { server, port } = await listenEphemeral();
		try {
			const r = runCli(['web', '--token', secret], {
				DSI_PORT: String(port),
				DSI_SKIP_ORPHAN_SWEEP: '1',
				DSI_CONFIG_PATH: cfg
			});
			expect(r.status).toBe(64);
			expect(r.stderr).toContain('DSI_SLOT=2');
			expect(readFileSync(cfg, 'utf8')).toBe(initial);
			expect(r.stderr).not.toContain(secret);
			expect(r.stdout).not.toContain(secret);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	}, 20_000);
});

describe('Attached desks keep the host\'s home — web verb source pins (ADR-0141 D1 verb-scoped, Task 5.2-T)', () => {
	it('the web branch sugars with harnessHomeFromSlot: false; the --sync call does not', () => {
		const src = readFileSync(bin, 'utf8');
		const webBranch = src.slice(src.indexOf("if (command === 'web')"));
		expect(webBranch).toContain("if (!applySlotSugar(withDev ? 'pair' : 'build', { harnessHomeFromSlot: false })) process.exit(64)");
		const syncBranch = src.slice(src.indexOf("if (flag === '--sync')"), src.indexOf("else if (flag === '--plugin'"));
		expect(syncBranch).toContain('if (!applySlotSugar(mode)) process.exit(64)');
		expect(syncBranch).not.toContain('harnessHomeFromSlot');
	});

	it('the web startup line names the harness home — the env value when set, harnessHome() as the default', () => {
		const src = readFileSync(bin, 'utf8');
		const webBranch = src.slice(src.indexOf("if (command === 'web')"));
		const needle = 'harness home ${process.env.DSH_HOME ?? harnessHome()}';
		const lineAt = webBranch.indexOf(needle);
		expect(lineAt).toBeGreaterThanOrEqual(0);
		expect(lineAt).toBeLessThan(webBranch.indexOf('startDsiServer(')); // said BEFORE the server starts, like the --sync startup line
	});

	it("the web branch's attach semantics are untouched: hostOwnership 'attached' + resolveHostTarget still in place", () => {
		const webBranch = readFileSync(bin, 'utf8').slice(readFileSync(bin, 'utf8').indexOf("if (command === 'web')"));
		expect(webBranch).toContain("hostOwnership: 'attached'");
		expect(webBranch).toContain('resolveHostTarget(');
	});
});
