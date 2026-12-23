/**
 * ov-plugin unit tests — `dsi dsh --ov`, moved whole out of bin/dsi.mjs
 * (ADR-0019, The Thin Batch R4 lane B, wave 3). Before the move runOvPlugin had
 * no direct test. Harness (karpathy Layer 2.5): bin/lib/*.mjs is natively loaded
 * under vitest 4, so the install seam is faked the way the launcher meets it — a
 * canned `dsh` / `npx` script first on PATH that records its argv and exits on
 * cue, HOME pointed at a tmp profile, and the lib run in a child node whose
 * exit code IS the assertion.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const LIB = join(import.meta.dirname, '..', '..', 'bin', 'lib', 'ov-plugin.mjs');
const PIN = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf-8')).dsh.webVersion as string;
const PLUGIN = '@openviking/dsh-memory-plugin';

let home: string;
let argvLog: string;

const FAKE = '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$FAKE_ARGV"\nexit "${FAKE_EXIT:-0}"\n';

beforeEach(() => {
	home = mkdtempSync(join(tmpdirSafe(), 'dsi-ov-plugin-'));
	argvLog = join(home, 'fake.argv');
	mkdirSync(join(home, 'bin'));
	for (const name of ['dsh', 'npx']) {
		writeFileSync(join(home, 'bin', name), FAKE);
		chmodSync(join(home, 'bin', name), 0o755);
	}
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
function tmpdirSafe(): string { return process.env.TMPDIR ?? '/tmp'; }

/** Write a profile manifest for `profile` under the tmp HOME. */
function manifest(profile: string, pkg: Record<string, unknown> | string): void {
	const dir = join(home, '.dsh', 'profiles', profile);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'package.json'), typeof pkg === 'string' ? pkg : JSON.stringify(pkg));
}
const installed = { dependencies: { [PLUGIN]: '^1' }, dsh: { profile: { bundles: [PLUGIN] } } };

/** Run runOvPlugin in a child node. Returns its exit code and both streams. */
function run(env: Record<string, string> = {}): { code: number | null; stdout: string; stderr: string } {
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(LIB)}).then((m) => m.runOvPlugin())`], {
		encoding: 'utf8',
		// ADR-0141 D2: the profile is read under the HARNESS home (DSH_HOME), not HOME
		env: { PATH: `${join(home, 'bin')}:${process.env.PATH ?? ''}`, HOME: home, DSH_HOME: join(home, '.dsh'), FAKE_ARGV: argvLog, ...env }
	});
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
const fakeArgv = (): string[] | null => (existsSync(argvLog) ? readFileSync(argvLog, 'utf8').split('\n').filter(Boolean) : null);

describe('runOvPlugin — idempotent through the profile manifest', () => {
	it('a profile that already carries the dependency AND the bundle entry installs nothing', () => {
		manifest('web', installed);
		const r = run();
		expect(r.code).toBe(0);
		expect(r.stdout).toContain(`${PLUGIN} already installed in the web profile — nothing to do`);
		expect(fakeArgv()).toBeNull();
	});

	it('needs BOTH marks: a dependency without the bundle entry still installs', () => {
		manifest('web', { dependencies: { [PLUGIN]: '^1' }, dsh: { profile: { bundles: [] } } });
		const r = run({ DSH_WEB_CMD: 'dsh' });
		expect(r.code).toBe(0);
		expect(fakeArgv()).toEqual(['plugin', '--profile', 'web', 'add', PLUGIN]);
	});

	it('ADR-0141 D2 (Task 2.3-T): the profile package.json is read under DSH_HOME — a manifest under HOME/.dsh alone is NOT found', () => {
		manifest('web', installed); // <HOME>/.dsh/profiles/web — floor-1-style spelling
		const miss = run({ DSH_HOME: join(home, 'dsh-k') });
		expect(miss.stdout).not.toContain('already installed'); // not seen under another home → it installs
		expect(fakeArgv()).not.toBeNull();
		rmSync(argvLog, { force: true }); // the first run's argv is not this run's
		const r = run({ DSH_HOME: join(home, '.dsh') });
		expect(r.code).toBe(0);
		expect(r.stdout).toContain('already installed in the web profile');
		expect(fakeArgv()).toBeNull();
	});

	it('reads the profile DSH_PROFILE names, defaulting to web', () => {
		manifest('alt', installed);
		expect(run({ DSH_PROFILE: 'alt' }).stdout).toContain('already installed in the alt profile');
		manifest('web', installed);
		expect(run().stdout).toContain('already installed in the web profile');
	});
});

describe('runOvPlugin — the launcher rule (DSH_WEB_CMD override, else the published pin via npx)', () => {
	it('DSH_WEB_CMD owns the launch: `<cmd> plugin --profile <p> add <plugin>`', () => {
		const r = run({ DSH_WEB_CMD: 'dsh' });
		expect(r.code).toBe(0);
		expect(fakeArgv()).toEqual(['plugin', '--profile', 'web', 'add', PLUGIN]);
		expect(r.stdout).toContain(`installing ${PLUGIN} into the web profile (dsh plugin --profile web add ${PLUGIN})`);
		expect(r.stdout).toContain(`${PLUGIN} installed — it connects on its own once openviking-server answers`);
	});

	it('without DSH_WEB_CMD the host pin comes from package.json (the wave-2 dshWebVersion)', () => {
		const r = run();
		expect(r.code).toBe(0);
		expect(fakeArgv()).toEqual(['--yes', `@deepseek-ai/dsh@${PIN}`, 'plugin', '--profile', 'web', 'add', PLUGIN]);
		expect(r.stdout).toContain(`npx --yes @deepseek-ai/dsh@${PIN} plugin --profile web add ${PLUGIN}`);
	});
});

describe('runOvPlugin — fail-loud', () => {
	it('a non-zero child exit propagates as the launcher exit code', () => {
		const r = run({ DSH_WEB_CMD: 'dsh', FAKE_EXIT: '7' });
		expect(r.code).toBe(7);
		expect(r.stderr).toContain(`plugin install failed (exit 7) — pnpm on PATH is required; fix the cause above, then re-run`);
	});

	it('an unparseable profile manifest exits 65 before anything spawns', () => {
		manifest('web', '{ not json');
		const r = run({ DSH_WEB_CMD: 'dsh' });
		expect(r.code).toBe(65);
		expect(r.stderr).toContain('cannot parse');
		expect(fakeArgv()).toBeNull();
	});
});
