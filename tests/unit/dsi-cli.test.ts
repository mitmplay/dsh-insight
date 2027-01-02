/**
 * dsi-cli unit tests — the launcher's Skill Mirror wiring (Wave 2) and the
 * published-manifest contract (D3). bin/dsi.mjs executes at import, so the
 * wiring is pinned structurally (source order + syntax) plus a help smoke.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserOpenUrl, dsiVersion } from '../../bin/lib/host-launch.mjs';

const repoRoot = join(__dirname, '..', '..');
const cli = readFileSync(join(repoRoot, 'bin', 'dsi.mjs'), 'utf-8');
// RETARGET (2026-12-04, ADR-0019 thin shell W4): ensureDsiConfig's DEFINITION moved
// whole to bin/lib/dsi-config.mjs; its CALL and the host spawn it precedes still
// live in the launcher, so the order pin keeps reading `cli` for those two.
const configLib = readFileSync(join(repoRoot, 'bin', 'lib', 'dsi-config.mjs'), 'utf-8');
const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8')) as {
	files?: string[];
};

describe('dsi.mjs — Skill Mirror wiring (Wave 2)', () => {
	it('imports the mirror module', () => {
		expect(cli).toContain("from './lib/mirror-skills.mjs'");
	});

	it('calls the mirror step BEFORE child spawns and blueprint provisioning (sync, blueprints, and web paths)', () => {
		// The mirror call must precede each path's actual work CALL SITE:
		// dsh --sync spawns via runSyncedPair(...), dsh --blueprints runs
		// ensureBlueprints(...), and web spawns via 'const child ='.
		const def = cli.indexOf('function runSkillsMirror');
		const calls = [...cli.matchAll(/\trunSkillsMirror\(\);/g)].map((m) => m.index ?? -1);
		const syncSpawn = cli.indexOf('runSyncedPair('); // first occurrence = the call
		const bpEnsure = cli.indexOf('ensureBlueprints({ templateRoot:'); // first occurrence = dsh --blueprints
		const webSpawn = cli.indexOf('const child ='); // the web branch's spawn line
		expect(def).toBeGreaterThan(-1);
		expect(calls.length).toBe(3); // wired on dsh --sync, dsh --blueprints, and web
		const [syncCall, bpCall, webCall] = calls;
		expect(syncCall).toBeLessThan(syncSpawn); // mirror runs before the pair
		expect(bpCall).toBeLessThan(bpEnsure); // mirror runs before --blueprints installs
		expect(webCall).toBeLessThan(webSpawn); // mirror runs before the child
	});
});

describe('package.json — the skill source ships (D3)', () => {
	it('files includes both skill sources', () => {
		expect(manifest.files).toContain('.agents');
		expect(manifest.files).toContain('skills');
	});

	it('the repo carries the six skill directories, each with a SKILL.md', () => {
		const skills = ['dsi-adr', 'dsi-i18n-migrate', 'dsi-release', 'dsi-spcheck', 'dsi-spec', 'dsi-task'];
		for (const name of skills) {
			const entry = join(repoRoot, 'skills', name, 'SKILL.md');
			expect(existsSyncHard(entry), name).toBe(true);
		}
	});
});

// vitest happy-dom environment has no fs-based existsSync import here by
// design — keep the file dependency-light with one inline check
import { existsSync } from 'node:fs';
function existsSyncHard(path: string): boolean {
	return existsSync(path);
}

describe('dsi.mjs — --zai writes the profile patch, not legacy settings.yaml (D7)', () => {
	it('imports the zai-patch module', () => {
		expect(cli).toContain("from './lib/zai-patch.mjs'");
	});

	it('resolves the target via zaiPatchPath, not the legacy DSH settings join', () => {
		expect(cli).toContain('zaiPatchPath()');
		expect(cli).not.toContain("'.dsh', 'settings.yaml'");
		expect(cli).not.toContain('DSH_SETTINGS_PATH');
	});

	it('keeps the fail-loud contract — the wrapper maps errors to exit 65', () => {
		const fn = cli.indexOf('function addZaiProvider');
		const exit65 = cli.indexOf('process.exit(65)', fn);
		expect(fn).toBeGreaterThan(-1);
		expect(exit65).toBeGreaterThan(fn);
	});

	it('the USAGE help names cordis.patch.yml, not the legacy file, for --zai', () => {
		const zaiHelp = cli.indexOf('--zai    bootstrap the GLM');
		const helpSlice = cli.slice(zaiHelp, zaiHelp + 200);
		expect(helpSlice).toContain('cordis.patch.yml');
	});
});

describe('the patch dialect lives in one module (D11)', () => {
	// Structural pins on file TEXT — bin/dsi.mjs executes at import and the
	// proof of "no bare yaml parse of the patch" is a property of the source.
	const zaiPatch = readFileSync(join(repoRoot, 'bin', 'lib', 'zai-patch.mjs'), 'utf-8');
	const dialect = readFileSync(join(repoRoot, 'bin', 'lib', 'cordis-dialect.mjs'), 'utf-8');

	it('(a) zai-patch.mjs imports parsePatchDocument from the dialect module and calls it', () => {
		expect(zaiPatch).toContain("from './cordis-dialect.mjs'");
		expect(zaiPatch).toContain('parsePatchDocument(');
	});

	it('(b) zai-patch.mjs has no value re-print and no muted warning (D11 rejected / D12)', () => {
		expect(zaiPatch).not.toMatch(/\bstringify\(/);
		expect(zaiPatch).not.toContain('logLevel');
		expect(zaiPatch).not.toContain('logWarn');
		expect(zaiPatch).not.toContain("removeAllListeners('warning')");
	});

	it('(c) cordis-dialect.mjs carries the tag and the core schema, mirroring Include', () => {
		expect(dialect).toContain('tag:yaml.org,2002:js');
		expect(dialect).toContain("schema: 'core'");
	});

	it('(d) no file under bin/ but cordis-dialect.mjs spells 2002:js', () => {
		const binRoot = join(repoRoot, 'bin');
		const offenders = readdirSync(binRoot, { recursive: true, encoding: 'utf-8' })
			.filter((rel) => typeof rel === 'string' && !rel.split(/[\\/]/).includes('node_modules'))
			.map((rel) => join(binRoot, rel))
			.filter((abs) => {
				try {
					return readFileSync(abs, 'utf-8').includes('2002:js');
				} catch {
					return false; // a directory or non-text entry
				}
			})
			.filter((abs) => !abs.endsWith('cordis-dialect.mjs'));
		expect(offenders).toEqual([]);
	});
});

describe('dsi.mjs — first-run config seed (ENOENT 2026-11-04)', () => {
	it('defines ensureDsiConfig and calls it BEFORE the pair spawns any child', () => {
		const def = configLib.indexOf('function ensureDsiConfig');
		const seedCall = cli.indexOf('\tensureDsiConfig();');
		const hostSpawn = cli.indexOf("spawn('/bin/sh', [script, ...hostSpawnArgs]");
		expect(def).toBeGreaterThan(-1);
		expect(seedCall).toBeGreaterThan(def);
		expect(seedCall).toBeLessThan(hostSpawn); // seed precedes the host child
	});

	it('the seed clones the template settings.yaml and never touches an existing config', () => {
		const fn = configLib.slice(configLib.indexOf('function ensureDsiConfig'), configLib.indexOf('function setDshAuthToken'));
		expect(fn).toContain('existsSync(configPath)'); // early-return guard
		expect(fn).toContain('dsiTemplatePath()'); // shipped template source — the ONE name (ADR-0109 D1)
		expect(fn).toContain("'{}\\n'"); // degrade-to-empty fallback
	});
});

describe('dsh-web-synced.sh — update_token survives a missing settings.yaml (ENOENT 2026-11-04)', () => {
	const { mkdtempSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
	const { tmpdir } = require('node:os');
	const scriptPath = join(repoRoot, 'scripts', 'dsh-web-synced.sh');

	/** Run update_token from the script against a scratch DSI_CONFIG_PATH. */
	function runUpdateToken(configPath: string, token: string): { status: number; out: string } {
		const sh = [
			`DSI_CONFIG_PATH='${configPath}'`,
			`. '${scriptPath}' >/dev/null 2>&1`,
			`update_token '${token}'`,
		].join('\n');
		// The script path rides as $0 (sh -c's third arg) so its own
		// DSI_ROOT=$(dirname $0)/.. resolution works, exactly as when
		// dsi.mjs executes the script as a file.
		// Sourcing the script also runs its top-level launcher block, which
		// would npx-spawn a real 'dsh web' and pipe it into watch_host_stdin —
		// a process that blocks on stdin forever (the 5s-timeout hang). Point
		// DSH_WEB_CMD at a no-op and ignore stdin so the watcher's read -r
		// sees EOF immediately and sourcing exits cleanly; update_token itself
		// still runs verbatim afterwards.
		const r = spawnSync('/bin/sh', ['-c', sh, scriptPath], {
			encoding: 'utf-8',
			env: { ...process.env, DSH_WEB_CMD: 'true' },
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		return { status: r.status ?? -1, out: (r.stdout ?? '') + (r.stderr ?? '') };
	}

	it('creates dir + file with the token when settings.yaml does not exist (the first-run case)', () => {
		const root = mkdtempSync(join(tmpdir(), 'dsi-synced-'));
		const configPath = join(root, 'nested', 'settings.yaml'); // dir also missing
		const r = runUpdateToken(configPath, 'tok-first-run');
		expect(r.status).toBe(0);
		expect(r.out).toContain('authToken updated');
		expect(existsSync(configPath)).toBe(true);
		expect(readFileSync(configPath, 'utf-8')).toContain('authToken: tok-first-run');
	});

	it('merges into an existing file without clobbering sibling keys', () => {
		const root = mkdtempSync(join(tmpdir(), 'dsi-synced-'));
		const configPath = join(root, 'settings.yaml');
		writeFileSync(configPath, 'ui:\n  locale: en\ndsh:\n  old: 1\n', 'utf-8');
		const r = runUpdateToken(configPath, 'tok-second');
		expect(r.status).toBe(0);
		const text = readFileSync(configPath, 'utf-8');
		expect(text).toContain('locale: en'); // sibling section survives
		expect(text).toContain('tok-second'); // token updated
	});

	it('still fails loud on a present-but-unparseable file (not a silent skip)', () => {
		const root = mkdtempSync(join(tmpdir(), 'dsi-synced-'));
		const configPath = join(root, 'settings.yaml');
		writeFileSync(configPath, '- just\n- a list\n', 'utf-8');
		const r = runUpdateToken(configPath, 'tok-bad');
		expect(r.status).not.toBe(0);
		expect(existsSync(configPath)).toBe(true);
		expect(readFileSync(configPath, 'utf-8')).not.toContain('tok-bad'); // untouched
	});
});

/**
 * ADR-0111 The Blueprint Shelf (2.2-T) — the launcher's ensure step and the
 * door gate, pinned structurally the way this file pins the mirror: source
 * order (bin/dsi.mjs executes at import) plus the lib's real behaviour in
 * tests/unit/blueprint-shelf.test.ts.
 */
describe('dsi.mjs — The Blueprint Shelf wiring (ADR-0111)', () => {
	const shelf = readFileSync(join(repoRoot, 'bin', 'lib', 'blueprint-shelf.mjs'), 'utf-8');
	const all = (needle: string) => [...cli.matchAll(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].map((m) => m.index ?? -1);
	const fn = (name: string) => {
		const start = cli.indexOf(`function ${name}(`);
		expect(start, name).toBeGreaterThan(-1);
		const end = cli.indexOf('\n}\n', start);
		return cli.slice(start, end);
	};

	it('imports the shelf module', () => {
		expect(cli).toContain("from './lib/blueprint-shelf.mjs'");
		for (const name of ['ensureBlueprints', 'waitForBlueprints']) expect(cli).toContain(name);
	});

	it('runSkillsMirror passes BOTH shipped skill folders (ADR-0111 fact 8)', () => {
		const body = fn('runSkillsMirror');
		expect(body).toContain("['.agents', 'skills']");
		expect(cli).toContain("from './lib/mirror-skills.mjs'"); // the shared mirror, not a second copier
	});

	it('ensureBlueprints() sits after the skills mirror on dsh --blueprints and runSyncedPair, and NOT on attached dsi web (ADR-0119 D3)', () => {
		const mirrors = all('\trunSkillsMirror();');
		const ensures = all('ensureBlueprints({ templateRoot:');
		expect(mirrors).toHaveLength(3);
		expect(ensures).toHaveLength(2);
		// dsh --blueprints path: mirror then ensure inside the --blueprints branch
		const bpBranchStart = cli.indexOf("else if (flag === '--blueprints')");
		expect(bpBranchStart).toBeGreaterThan(-1);
		expect(mirrors[1]).toBeGreaterThan(bpBranchStart);
		expect(ensures[0]).toBeGreaterThan(mirrors[1]);
		// pair path: the mirror call, then the ensure inside runSyncedPair, then the host spawn
		expect(mirrors[0]).toBeLessThan(cli.indexOf('runSyncedPair(hostArgs'));
		expect(ensures[1]).toBeGreaterThan(cli.indexOf('async function runSyncedPair('));
		expect(ensures[1]).toBeLessThan(cli.indexOf("spawn('/bin/sh', [script, ...hostSpawnArgs]"));
		// web path: mirror before child, NEVER ensureBlueprints (attached Face never touches ~/.dsh)
		const webStart = cli.indexOf("if (command === 'web')");
		expect(mirrors[2]).toBeGreaterThan(webStart);
		expect(mirrors[2]).toBeLessThan(cli.indexOf('const child ='));
		expect(cli.slice(webStart)).not.toContain('ensureBlueprints(');
		// it is read from the package template, one level above the template home
		expect(cli).toContain("ensureBlueprints({ templateRoot: path.resolve(dsiTemplatePath(), '..'), webVersion: dshWebVersion() });");
	});

	it('ensureBlueprints runs unconditionally in runSyncedPair and dsh --blueprints (not gated on a bot flag)', () => {
		const pair = cli.slice(cli.indexOf('async function runSyncedPair('), cli.indexOf('async function killOrphans('));
		expect(pair).toMatch(/^\tensureBlueprints\(\{ templateRoot:/m); // one tab: function-body level, not inside an `if`
		expect(pair).not.toMatch(/if \((opts\.telegram|opts\.whatsapp|tg\.flag|wa\.flag)[^\n]*\n[^\n]*ensureBlueprints/);
	});

	it('each of the four door sites is reached through the readiness check — none calls a door start directly', () => {
		expect(all("startDoorGated('telegram',")).toHaveLength(2); // pair + web
		expect(all("startDoorGated('whatsapp',")).toHaveLength(2);
		const telegram = all('startTelegramBot({');
		const whatsapp = all('startWhatsAppBots({');
		expect(telegram).toHaveLength(2);
		expect(whatsapp).toHaveLength(2);
		for (const at of [...telegram, ...whatsapp]) {
			// the door start is the callback of a gated call on the same line
			expect(cli.slice(cli.lastIndexOf('\n', at), at)).toContain('startDoorGated(');
		}
		expect(cli).not.toMatch(/\.then\(\(up\) => start(TelegramBot|WhatsAppBots)\(/); // the old direct form is gone
	});

	it('the gate sits INSIDE the page-listening step and keeps the door contract', () => {
		const body = fn('startDoorGated');
		expect(body.indexOf('waitPortListening(')).toBeLessThan(body.indexOf('waitForBlueprints('));
		expect(body.indexOf('waitForBlueprints(')).toBeLessThan(body.indexOf('start(up)'));
		expect(body).toContain('if (!verdict.ok)');
		expect(body).toContain('start(up);');
	});

	it('a refusal is one stderr line naming the door and the missing blueprints, and makes the floor exit 70', () => {
		const body = fn('startDoorGated');
		expect(body).toContain('not started — blueprint(s) missing from the host:');
		expect(body).toContain('not started — blueprint check unreachable:');
		expect(body).toContain('doorRefused = true;');
		expect(body).toContain('process.exitCode = 70;');
		expect(body).toContain('console.error(');
		// both floors honour the flag where they exit
		expect(cli).toContain('exitProcess: (code) => process.exit(doorRefused ? 70 : code)');
		expect(cli).toContain('process.exit(signal ? 1 : doorRefused ? 70 : (code ?? 1));');
		// local-chat is reported and never gates
		expect(body).toContain('advisoryMissing');
		expect(body).not.toMatch(/advisoryMissing\.length\s*>\s*0\)\s*[^\n]*return/);
	});

	it('the page keeps serving: the refusal returns from the door callback only', () => {
		const body = fn('startDoorGated');
		expect(body).not.toContain('process.exit('); // 70 is the floor\'s EVENTUAL exit code
		expect(body).not.toContain('child.kill');
		expect(body).not.toContain('.kill(');
	});

	it('the shelf module carries the shared layer and no second copy of it', () => {
		for (const shared of ["from './dsi-config.mjs'", "from './mirror-skills.mjs'", "from './plugin-chain.mjs'", "from './ov-plugin.mjs"]) expect(shelf).toContain(shared);
		expect(shelf).not.toMatch(/node_modules|from 'yaml'|from 'zod'/); // node built-ins and the repo's own bin/lib only
	});

	// ADR-0135 (2026-12-22): the readiness probe moved to ./lib/port-probe.mjs —
	// a CONNECT to the address the page serves, never a bind beside it.
	const usage = cli.slice(cli.indexOf('const USAGE = ['), cli.indexOf('\n];', cli.indexOf('const USAGE = [')));
	// every name(...) call with one level of balanced parentheses, args only
	const callsOf = (name: string) => [...cli.matchAll(new RegExp(name + '\\(((?:[^()]|\\([^()]*\\))*)\\)', 'g'))].map((m) => m[1] ?? '');

	it('the launcher asks the page through the port-probe module and owns no socket probe (ADR-0135 D1/D6)', () => {
		expect(cli).toContain("from './lib/port-probe.mjs'");
		expect(cli).not.toMatch(/net\.createServer\(/);
		expect(cli).not.toContain("from 'node:net'");
		expect(cli).not.toMatch(/function portInUse\(/);
		expect(cli).not.toMatch(/function waitPortListening\(/);
	});

	it('runSyncedPair derives the probe host from HOST once and hands it to every page probe (ADR-0135 D2)', () => {
		const pair = cli.slice(cli.indexOf('async function runSyncedPair('), cli.indexOf('async function killOrphans('));
		expect(pair).toContain('const uiProbeHost = probeHost(process.env.HOST);');
		expect(pair).toContain("await preflightPort(uiPort, 'DSI page', undefined, uiProbeHost);");
		expect(pair).toContain("startDoorGated('telegram', uiPort, (up) => startTelegramBot({ uiPort, pageUp: up, only: opts.telegramOnly }), { probeHost: uiProbeHost });");
		expect(pair).toContain("startDoorGated('whatsapp', uiPort, (up) => startWhatsAppBots({ uiPort, pageUp: up, only: opts.whatsappOnly }), { probeHost: uiProbeHost });");
	});

	it('the browser-open gate asks the host port on loopback, same budgets (ADR-0135 D5)', () => {
		expect(cli).toMatch(/waitPortListening\('127\.0\.0\.1', hostPort, firstRun \? 300000 : 30000\)/);
		expect(cli).toContain("await preflightPort(hostPort, 'dsh host', undefined, '127.0.0.1');");
	});

	it('the dsi web branch derives the probe host the same way (ADR-0135 D2)', () => {
		const web = cli.slice(cli.indexOf("if (command === 'web')"));
		expect(web).toContain('const uiProbeHost = probeHost(process.env.HOST);');
		expect(web).toContain("await preflightPort(uiPort, 'DSI page', 'use DSI_SLOT=2 or DSI_PORT=<n> to run beside another floor', uiProbeHost);");
		const doors = [...web.matchAll(/startDoorGated\('(telegram|whatsapp)', [^\n]*/g)].map((m) => m[0]);
		expect(doors).toHaveLength(2);
		for (const line of doors) expect(line).toContain('probeHost: uiProbeHost');
	});

	it('every portInUse call passes an explicit host — the no-default rule (ADR-0135 D2)', () => {
		const args = callsOf('portInUse');
			expect(args.length).toBe(5); // preflight ×2 (busy check, free check) + the takeover's portFree + the teardown's chain portFree (Wave 6.2) + the leftover-caddy takeover's portFree (ADR-0158 D7, 2027-01-02)
		// the second argument is a port — the loop variable, or the door's named constant TLS_PORT (ADR-0158 D7)
		for (const a of args) expect(a, a).toMatch(/^\S[^,]*,\s*(port|TLS_PORT)$/);
	});

	it('USAGE says what pnpm dsi binds and how to get loopback back (ADR-0135 D7)', () => {
		expect(usage).toContain('pnpm dsi');
		expect(usage).toContain('HOST=0.0.0.0');
		expect(usage).toContain('HOST=127.0.0.1 pnpm dsi … restores loopback');
	});
});
describe('dsi.mjs — dsitoken bootstrap wiring (ADR-0116 D3/D4)', () => {
	it('runSyncedPair calls ensureDsiConfig() then ensureDsiToken() before host spawn', () => {
		const fnStart = cli.indexOf('function runSyncedPair');
		const seed = cli.indexOf('\tensureDsiConfig();', fnStart);
		const tok = cli.indexOf('\tensureDsiToken();', fnStart);
		const hostSpawn = cli.indexOf("spawn('/bin/sh', [script, ...hostSpawnArgs]", fnStart);
		expect(fnStart).toBeGreaterThan(-1);
		expect(seed).toBeGreaterThan(fnStart);
		expect(tok).toBeGreaterThan(seed);
		expect(tok).toBeLessThan(hostSpawn);
	});

	it('dsi web calls ensureDsiConfig() and ensureDsiToken() before server spawn, never writes setDshAuthToken, and passes target.baseUrl + hostOwnership attached', () => {
		const webStart = cli.indexOf("if (command === 'web')");
		expect(webStart).toBeGreaterThan(-1);
		const webBranch = cli.slice(webStart);
		const seed = webBranch.indexOf('ensureDsiConfig();');
		const tok = webBranch.indexOf('ensureDsiToken();');
		const childSpawn = webBranch.indexOf('const child =');
		expect(seed).toBeGreaterThan(-1);
		expect(tok).toBeGreaterThan(seed);
		expect(childSpawn).toBeGreaterThan(tok);
		expect(webBranch).not.toContain('setDshAuthToken');
		expect(webBranch).toContain("hostOwnership: 'attached'");
		expect(webBranch).toContain('startDsiDevServer(uiPort, target.baseUrl');
		expect(webBranch).toContain('startDsiServer(uiPort, target.baseUrl');
	});
});

describe('host-launch — dsiVersion and browserOpenUrl (ADR-0121 D2/D3)', () => {
	it('dsiVersion reads root package.json version and degrades to unknown without throwing', () => {
		const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8')) as { version: string };
		expect(dsiVersion()).toBe(pkg.version);
		expect(dsiVersion(join(repoRoot, 'non-existent-package.json'))).toBe('unknown');

		const dir = mkdtempSync(join(tmpdir(), 'dsi-ver-'));
		try {
			const bad = join(dir, 'bad.json');
			writeFileSync(bad, '{not-json', 'utf8');
			expect(dsiVersion(bad)).toBe('unknown');
			const blank = join(dir, 'blank.json');
			writeFileSync(blank, JSON.stringify({ version: '   ' }), 'utf8');
			expect(dsiVersion(blank)).toBe('unknown');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('browserOpenUrl normalizes loopback/wildcard bind hosts to localhost and preserves custom hosts', () => {
		for (const loopback of ['127.0.0.1', '0.0.0.0', '::1', '[::1]', '::', '[::]', '', '   ', undefined]) {
			expect(browserOpenUrl(loopback, 5274)).toBe('http://localhost:5274/');
		}
		expect(browserOpenUrl('192.168.1.10', 5274)).toBe('http://192.168.1.10:5274/');
		expect(browserOpenUrl('dsi.local', '5274')).toBe('http://dsi.local:5274/');
		expect(browserOpenUrl('fe80::1', 5274)).toBe('http://[fe80::1]:5274/');
		expect(browserOpenUrl('[fe80::1]', 5274)).toBe('http://[fe80::1]:5274/');
	});

	it('package.json prepare wires scripts/link-local-bin.mjs and bin/dsi.mjs wires version banners + browserOpenUrl (ADR-0121 D1-D3)', () => {
		const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8')) as { scripts?: Record<string, string> };
		expect(pkg.scripts?.prepare).toContain('node scripts/link-local-bin.mjs');
		expect(cli).toContain('browserOpenUrl');
		expect(cli).toContain('dsiVersion');
		const webBranch = cli.slice(cli.indexOf("if (command === 'web')"));
		expect(webBranch).toContain("dsi web v${dsiVersion()}: serving");
		expect(webBranch).toContain("openBrowser(browserOpenUrl(host, uiPort))");
		const syncFn = cli.slice(cli.indexOf("function runSyncedPair"), cli.indexOf("async function killOrphans"));
		expect(syncFn).toContain("dsi dsh v${dsiVersion()}: serving");
		// --blueprints is run via `npx @deepseek-insight/dsi@latest`: the version
		// banner is its FIRST line, ahead of the flag check, so even the usage
		// error (exit 64) says which dsi produced it (operator ask 2026-12-15).
		const bpBranch = cli.slice(cli.indexOf("else if (flag === '--blueprints')"), cli.indexOf("console.error(flag === undefined"));
		expect(bpBranch.indexOf("dsi dsh v${dsiVersion()}: blueprints — provisioning")).toBeLessThan(bpBranch.indexOf('unknown flag'));
		expect(bpBranch).toContain("dsi dsh v${dsiVersion()}: blueprints ready");
		expect(bpBranch).toContain("dsi dsh v${dsiVersion()}: blueprints provisioning incomplete");
	});
});

// ─── ADR-0156 The Voice Shelf (Task 2.3-T): dsh --voice, the --tg/--wa hint, USAGE ───
describe('dsi.mjs — dsh --voice and the --tg/--wa hint (ADR-0156 D1/D3)', () => {
	it('(AC31) USAGE carries the --voice block, [--voice] on the web/--blueprints/--sync lines, and the --tg/--wa hint sentence', () => {
		expect(cli).toContain('--voice   install what voice notes need');
		expect(cli).toContain('Nothing downloads unless you');
		expect(cli).toContain('pass this flag (ADR-0156 D1/D2)');
		expect(cli).toContain('[--tg[=<name>]] [--wa[=<name>]] [--voice]\'');
		expect(cli).toContain('dsi dsh --blueprints [--zai] [--ov] [--voice]\'');
		expect(cli).toContain('dsi dsh --sync [--zai] [--dev] [--ov] [--voice] [--tls[=<host>]]\''); // W3-D2: the flag list grew by --tls (ADR-0158)
		expect(cli).toContain('--tg / --wa print one hint when voice notes are off (run:');
		expect(cli).toContain('dsi dsh --voice) — they never install it (ADR-0156 D3)\'');
	});

	it('(AC32) source pins: standalone branch; voiceHint( twice, each after ensureWhatsAppBot(); ensureVoice( four places; --voice stripped beside --zai', () => {
		expect(cli).toContain("if (flag === '--voice') {");
		expect(cli).toContain("from './lib/voice-shelf.mjs'");
		expect(cli.split('voiceHint(').length - 1).toBe(2);
		expect(cli.split('ensureVoice(').length - 1).toBe(4);
		expect(cli.split("rest.includes('--voice')").length - 1).toBeGreaterThanOrEqual(3);
		// each hint call sits after an ensureWhatsAppBot(); line
		const hints = [...cli.matchAll(/voiceHint\(readSettingsDoc\(\)\)/g)].map((m) => m.index ?? -1);
		const ensures = [...cli.matchAll(/if \(wa\.flag\) ensureWhatsAppBot\(\);/g)].map((m) => m.index ?? -1);
		expect(hints.length).toBe(2);
		expect(ensures.length).toBe(2);
		for (const i of [0, 1]) {
			expect(hints[i]!).toBeGreaterThan(ensures[i]!);
			expect(hints[i]!).toBeLessThan(i === 0 ? ensures[1]! : Number.MAX_SAFE_INTEGER);
		}
		// the strip: --voice is filtered out beside the other dsi-side flags, on --sync and on web
		expect(cli).toContain("rest.filter((a) => a !== '--voice')");
		expect(cli.match(/const restNoVoice = withVoice \? rest\.filter\(\(a\) => a !== '--voice'\) : rest;/g)?.length).toBe(2);
		// the four call sites: standalone, --sync, --blueprints, web — in file order
		const sites = [...cli.matchAll(/ensureVoice\(\{ settings: readSettingsDoc\(\) \}\)/g)].map((m) => m.index ?? -1);
		expect(sites.length).toBe(4);
		expect(sites[0]!).toBeLessThan(cli.indexOf("if (flag === '--sync')"));
		expect(sites[1]!).toBeGreaterThan(cli.indexOf("if (flag === '--sync')"));
		expect(sites[1]!).toBeLessThan(cli.indexOf("flag === '--blueprints'"));
		expect(sites[2]!).toBeGreaterThan(cli.indexOf("flag === '--blueprints'"));
		expect(sites[2]!).toBeLessThan(cli.indexOf("if (command === 'web')"));
		expect(sites[3]!).toBeGreaterThan(cli.indexOf("if (command === 'web')"));
		// the hint prints the seam's text verbatim (AC35) — never a second spelling
		expect(cli).toContain('if (hint) console.log(hint);');
		expect(cli.split('console.log(hint)').length - 1).toBe(2);
		expect(cli).not.toMatch(/voice notes are off — \$\{/);
	});

	it('(AC33 — by design NO behavioural spawn; the standalone branch is the same function AC26 drives) the --voice branch exits by the report', () => {
		const branch = cli.slice(cli.indexOf("if (flag === '--voice') {"), cli.indexOf("if (flag === '--sync')"));
		expect(branch).toContain('process.exit(report.ok ? 0 : 1);');
		expect(branch.indexOf('ensureVoice(')).toBeLessThan(branch.indexOf('process.exit('));
	});

	it('(AC34) node bin/dsi.mjs --help prints the --voice block and exits 0', () => {
		const r = spawnSync(process.execPath, [join(repoRoot, 'bin', 'dsi.mjs'), '--help'], { encoding: 'utf-8', env: { ...process.env, DSH_WEB_CMD: 'true' } });
		expect(r.status).toBe(0);
		const out = (r.stdout ?? '') + (r.stderr ?? '');
		expect(out).toContain('--voice   install what voice notes need');
		expect(out).toContain('[--voice]');
		expect(out).toContain('--tg / --wa print one hint when voice notes are off');
	});
});

describe('dsi.mjs — dsh --tls: the HTTPS door (ADR-0158 D4/D7, Task 3.3-T)', () => {
	it('(AC22) USAGE carries the --tls block and [--tls[=<host>]] on the --sync line', () => {
		expect(cli).toContain('--tls[=<hostname>]');
		expect(cli).toContain("dsi dsh --sync [--zai] [--dev] [--ov] [--voice] [--tls[=<host>]]'");
		expect(cli).toContain('never written to disk');
	});

	it('(AC22) the standalone branch exists and exits by the report; ensureTls( is called in exactly two places', () => {
		expect(cli).toContain("if (flag === '--tls' ||"); // argv[3] is `--tls=<host>` when typed — the equality alone cannot see it (W3-D3)
		const branch = cli.slice(cli.indexOf("if (flag === '--tls' ||"), cli.indexOf("if (flag === '--sync')"));
		expect(branch).toContain('process.exit(r.ok ? 0 : 1);');
		expect(branch).toContain("console.log('desk at ' + r.url + ' (user dsi, the password printed above)')");
		expect(cli.split('ensureTls(').length - 1).toBe(2);
	});

	it('(AC22) in the sync branch both refusals appear once and sit BEFORE ensureTls(; --tls is stripped beside --voice; tls rides through opts', () => {
		const sync = cli.slice(cli.indexOf("if (flag === '--sync')"), cli.indexOf("flag === '--plugin'"));
		const slotAt = sync.indexOf('floor 1 only');
		const keyAt = sync.indexOf('export DYNU_API_KEY=...');
		const ensureAt = sync.indexOf('ensureTls(');
		expect(cli.split('floor 1 only').length - 1).toBe(1);
		expect(cli.split('export DYNU_API_KEY=...').length - 1).toBe(1);
		expect(slotAt).toBeGreaterThan(-1);
		expect(keyAt).toBeGreaterThan(slotAt);
		expect(ensureAt).toBeGreaterThan(keyAt);
		expect(sync.indexOf('if (parseSlot(process.env.DSI_SLOT) !== null)')).toBe(slotAt === -1 ? -1 : sync.indexOf('floor 1 only') > 0 ? sync.lastIndexOf('if (parseSlot(process.env.DSI_SLOT) !== null)', slotAt) : -1);
		expect(sync).toContain("restNoVoice.filter((a) => a !== '--tls' && !a.startsWith('--tls='))");
		expect(sync).toContain('whatsappOnly: wa.only, tls });');
	});

	it('(AC22) runSyncedPair: preflightPort(TLS_PORT once, Caddy spawned as the third child, tls handed to the teardown wiring, never the password', () => {
		const pair = cli.slice(cli.indexOf('async function runSyncedPair('), cli.indexOf('/** Kill orphaned dsh/dsi leftovers'));
		expect(cli.split('preflightPort(TLS_PORT').length - 1).toBe(1);
		expect(pair).toContain("preflightPort(TLS_PORT, 'caddy', 'a caddy this launcher does not own is holding 443')");
		expect(pair).toContain("spawn(caddyBin(), ['run', '--config', caddyfilePath()], {");
		expect(pair).toContain('DYNU_API_KEY: process.env.DYNU_API_KEY');
		const wiring = pair.slice(pair.indexOf('wireFloorTeardown({'));
		expect(wiring.slice(0, 80)).toContain('tls,'); // the third child's role is its edge name (floor-teardown takes named edges — W3-D5)
		expect(pair).toContain('the password is in ~/.dsi/settings.yaml (tls.password)');
		// the password VALUE is never interpolated into a log line (the line above only names where it lives)
		expect(pair).not.toMatch(/console\.log\([^\n]*\$\{[^}]*password[^}]*\}/);
	});

	it('(AC22) DYNU_API_KEY appears only as process.env reads and inside message strings — never in a file write', () => {
		const lines = cli.split('\n').filter((l) => l.includes('DYNU_API_KEY'));
		expect(lines.length).toBeGreaterThan(0);
		for (const line of lines) {
			expect(line).not.toMatch(/writeFileSync|setTlsBlock|renderCaddyfile|Caddyfile.*\+/);
			expect(line === undefined || /process\.env\.DYNU_API_KEY|'|`/.test(line)).toBe(true);
		}
	});

	it('(AC23) node bin/dsi.mjs --help prints the --tls block and exits 0', () => {
		const r = spawnSync(process.execPath, [join(repoRoot, 'bin', 'dsi.mjs'), '--help'], { encoding: 'utf-8', env: { ...process.env, DSH_WEB_CMD: 'true' } });
		expect(r.status).toBe(0);
		const out = (r.stdout ?? '') + (r.stderr ?? '');
		expect(out).toContain('--tls[=<hostname>]');
		expect(out).toContain('Floor 1 only');
	});

	it('(AC23) DSI_SLOT=2 + --sync --tls=<host> → exit 64, stderr carries "floor 1 only" — the refusal precedes any install', () => {
		const env: Record<string, string | undefined> = { ...process.env, DSH_WEB_CMD: 'true', DSI_SLOT: '2' };
		delete env.DYNU_API_KEY;
		const r = spawnSync(process.execPath, [join(repoRoot, 'bin', 'dsi.mjs'), 'dsh', '--sync', '--tls=h.dynu.net'], { encoding: 'utf-8', env, timeout: 30000 });
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('floor 1 only');
		expect(r.stderr).not.toContain('DYNU_API_KEY'); // the slot refusal fires first
	}, 40000);

	it('(AC23) --sync --tls=<host> with DYNU_API_KEY unset → exit 1, stderr carries DYNU_API_KEY — the key refusal precedes the install', () => {
		const env: Record<string, string | undefined> = { ...process.env, DSH_WEB_CMD: 'true' };
		delete env.DYNU_API_KEY;
		delete env.DSI_SLOT;
		const r = spawnSync(process.execPath, [join(repoRoot, 'bin', 'dsi.mjs'), 'dsh', '--sync', '--tls=h.dynu.net'], { encoding: 'utf-8', env, timeout: 30000 });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain('DYNU_API_KEY');
		expect(r.stderr).not.toContain('xcaddy');
	}, 40000);
});

// ADR-0158 D7 (amended 2027-01-02 after the live door): vite's dev server refuses a Host outside
// server.allowedHosts, and behind the TLS door the Host IS the public hostname — the launcher stamps
// it into the vite child's env through vite's own seam, filled from settings when --tls was bare.
describe('the TLS door and the vite dev child (ADR-0158 D7)', () => {
	it('the vite child env carries __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS exactly once, inside startDsiDevServer, guarded by opts.tls?.flag', () => {
		expect(cli.split('__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS').length - 1).toBe(1);
		const fn = cli.slice(cli.indexOf('function startDsiDevServer('));
		const body = fn.slice(0, fn.indexOf('function startDsiServer('));
		expect(body).toContain('__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: opts.tls.hostname');
		expect(body).toContain('opts.tls?.flag === true');
		// bare --tls: the hostname is read from the settings block after ensureTls succeeds
		expect(cli).toContain('tls.hostname = tls.hostname ?? readTlsBlock()?.hostname ?? null');
		expect(cli).toMatch(/import \{[^}]*readTlsBlock[^}]*\} from '\.\/lib\/dsi-config\.mjs'/);
	});

	it('a leftover DSI caddy on 443 is taken over before the preflight, and the sweep knows the dead-parent shape', () => {
		expect(cli.split('await stopLeftoverCaddy({').length - 1).toBe(1); // exactly one call
		expect(cli).toMatch(/import \{[^}]*stopLeftoverCaddy[^}]*\} from '\.\/lib\/tls-door\.mjs'/);
		const call = cli.indexOf('await stopLeftoverCaddy({');
		const preflight = cli.indexOf('preflightPort(TLS_PORT');
		expect(call).toBeGreaterThan(-1);
		expect(preflight).toBeGreaterThan(call);
		expect(cli).toContain("'\\\\.dsi/bin/caddy run --config'"); // ORPHAN_PATTERNS, scoped to DSI's own binary
		expect(cli).toContain("commandOf: (pid) => { try { return spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)])");
	});
});
