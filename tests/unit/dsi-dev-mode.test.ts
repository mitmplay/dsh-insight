import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDevArg, devModeEnv, modeFromBoolean } from '../../bin/lib/dev-mode.mjs';

const dsiRoot = join(process.cwd());

describe('parseDevArg (D4 — --dev optional value)', () => {
  it('bare --dev is pair (today\'s meaning, unchanged)', () => {
    expect(parseDevArg(['--dev'])).toEqual({ mode: 'pair', rest: [] });
  });

  it('--dev pair is pair, value consumed', () => {
    expect(parseDevArg(['--dev', 'pair'])).toEqual({ mode: 'pair', rest: [] });
  });

  it('--dev in-process is in-process, value consumed', () => {
    expect(parseDevArg(['--dev', 'in-process'])).toEqual({ mode: 'in-process', rest: [] });
  });

  it('the value NEVER reaches the host args — --port survives untouched', () => {
    const r = parseDevArg(['--dev', 'in-process', '--port', '3477', '--no-open']);
    expect(r.mode).toBe('in-process');
    expect(r.rest).toEqual(['--port', '3477', '--no-open']);
  });

  it('an unrelated token after --dev is NOT consumed (no value)', () => {
    const r = parseDevArg(['--dev', '--port', '3477']);
    expect(r.mode).toBe('pair');
    expect(r.rest).toEqual(['--port', '3477']);
  });

  it('an unknown value token after --dev is forwarded to the host, not eaten', () => {
    const r = parseDevArg(['--dev', 'wat', '--flag']);
    expect(r.mode).toBe('pair');
    expect(r.rest).toEqual(['wat', '--flag']);
  });

  it('dsi-side flags are stripped (pre-existing contract kept)', () => {
    const r = parseDevArg(['--zai', '--dev', 'in-process', '--ov', '--port', '3081']);
    expect(r.mode).toBe('in-process');
    expect(r.rest).toEqual(['--port', '3081']);
  });

  it('--tg and --tg=<name> never reach the host (ADR-0093 D7; ADR-0102 D3 for the named form)', () => {
    expect(parseDevArg(['--tg', '--port', '3081'])).toEqual({ mode: 'build', rest: ['--port', '3081'] });
    expect(parseDevArg(['--tg=ops', '--port', '3081'])).toEqual({ mode: 'build', rest: ['--port', '3081'] });
    expect(parseDevArg(['--tg=', '--dev', 'in-process', '--port', '3081'])).toEqual({ mode: 'in-process', rest: ['--port', '3081'] });
    expect(parseDevArg(['--tgx'])).toEqual({ mode: 'build', rest: ['--tgx'] }); // a look-alike flag is NOT ours
	// ADR-0107 D4: --wa rides the same strip, both forms
	expect(parseDevArg(['--wa', '--port', '3081'])).toEqual({ mode: 'build', rest: ['--port', '3081'] });
	expect(parseDevArg(['--wa=whatsapp', '--dev', 'in-process', '--port', '3081'])).toEqual({ mode: 'in-process', rest: ['--port', '3081'] });
	expect(parseDevArg(['--tg', '--wa=ops', '--wa'])).toEqual({ mode: 'build', rest: [] });
	expect(parseDevArg(['--wax'])).toEqual({ mode: 'build', rest: ['--wax'] });
    const dev = readFileSync(join(dsiRoot, 'bin', 'lib', 'dev-mode.mjs'), 'utf8');
    expect(dev).toContain("arg === '--tg' || arg.startsWith('--tg=')");
    expect(dev).toContain("arg === '--wa' || arg.startsWith('--wa=')"); // ADR-0107 D4
  });

  it('no --dev at all is build', () => {
    expect(parseDevArg(['--port', '3081'])).toEqual({ mode: 'build', rest: ['--port', '3081'] });
  });
});

describe('devModeEnv (D4/D6 — mode rides as env)', () => {
  it('build: no dev markers at all', () => {
    expect(devModeEnv('build')).toEqual({});
  });

  it('pair: DSI_DEV=1 + DSI_DEV_MODE=pair, NO in-process marker', () => {
    expect(devModeEnv('pair')).toEqual({ DSI_DEV: '1', DSI_DEV_MODE: 'pair' });
  });

  it('in-process: all four markers (introspect = the boot that owns the bounce handle, ADR-0025 W3)', () => {
    expect(devModeEnv('in-process')).toEqual({
      DSI_DEV: '1',
      DSI_DEV_MODE: 'in-process',
      DSI_DEV_IN_PROCESS: '1',
      DSH_HOST_INTROSPECT: '1'
    });
  });
});

describe('devModeEnv (A6 D7c — playwrightMcp ungated from --dev)', () => {
  it('build + flag: ONLY the brain marker — no dev markers on a build floor', () => {
    expect(devModeEnv('build', { playwrightMcp: true })).toEqual({ DSI_MCP_IN_PROCESS: '1' });
  });

  it('pair + flag: brain marker rides beside the dev markers', () => {
    expect(devModeEnv('pair', { playwrightMcp: true })).toEqual({
      DSI_MCP_IN_PROCESS: '1',
      DSI_DEV: '1',
      DSI_DEV_MODE: 'pair'
    });
  });

  it('in-process + flag: full five-marker map', () => {
    expect(devModeEnv('in-process', { playwrightMcp: true })).toEqual({
      DSI_MCP_IN_PROCESS: '1',
      DSI_DEV: '1',
      DSI_DEV_MODE: 'in-process',
      DSI_DEV_IN_PROCESS: '1',
      DSH_HOST_INTROSPECT: '1'
    });
  });

  it('no flag: every mode identical to the pre-A6 map (no-flag = no change)', () => {
    expect(devModeEnv('build', { playwrightMcp: false })).toEqual({});
    expect(devModeEnv('pair', { playwrightMcp: false })).toEqual({ DSI_DEV: '1', DSI_DEV_MODE: 'pair' });
  });
});

describe('modeFromBoolean (bounce bridge until 3.5)', () => {
  it('true → pair, false → build', () => {
    expect(modeFromBoolean(true)).toBe('pair');
    expect(modeFromBoolean(false)).toBe('build');
  });
});

// The pair-shape contract lives inside bin/dsi.mjs, which EXECUTES on import
// (CLI entry). The unit-testable decisions were extracted to dev-mode.mjs;
// the wiring below is pinned by source assertions (find/grep discipline):
// a regression here is a one-line revert, and Wave 4's e2e boots the real
// floor to prove the shape end to end.
describe('dsi.mjs source contract (wiring pins)', () => {
  const src = readFileSync(join(dsiRoot, 'bin', 'dsi.mjs'), 'utf-8');

  it('runSyncedPair skips the host spawn in in-process mode (host: null)', () => {
    expect(src.includes("const host = inProcess ? null : spawn('/bin/sh'")).toBe(true);
  });

  it('in-process skips the 3080 preflight (host port not this CLI\'s business)', () => {
    expect(src.includes("if (inProcess) {")).toBe(true);
    // re-aimed 2026-12-22 (ADR-0135 D2): the preflight now names the page's probe host
    expect(src.includes("await preflightPort(uiPort, 'DSI page', undefined, uiProbeHost)")).toBe(true);
  });

  it('dev server env carries devModeEnv(mode) with the playwrightMcp opt', () => {
    // VERDICT (2026-10-20): source is authoritative. 0bc5949 (Wave 3) moved the
    // playwrightMcp decision into runSyncedPair's opts; startDsiDevServer now
    // normalizes via opts.playwrightMcp === true. Pin updated to the W3 shape.
    expect(src).toContain('...devModeEnv(mode, { playwrightMcp: opts.playwrightMcp === true })');
  });

  it('the --sync path parses the mode via parseDevArg on the mcp-stripped rest, then strips inspector flags (W3.6)', () => {
    expect(src.includes('const { mode, rest: hostArgs0 } = parseDevArg(restNoMcp)')).toBe(true);
    expect(src.includes('extractInspectArgs(hostArgs0)')).toBe(true);
    // VERDICT (2026-10-20): source is authoritative — 0bc5949 (Wave 3) threads
    // the --playwright-mcp flag into runSyncedPair as opts; W3.6 inspector-strip
    // contract (extractInspectArgs on the mcp-stripped rest) is unchanged.
    // VERDICT (2026-12-03, ADR-0093 D7): --tg rides the same opts (telegram: withTg);
    // the mcp contract itself is unchanged.
    // VERDICT (2026-12-07, ADR-0102 D3): the flag is parsed by the door's parseTg and
    // the optional NAME rides beside it (telegramOnly) — the bot is always started by name.
    // VERDICT (2027-01-02, ADR-0158 D7): the parsed --tls flag rides the same opts (tls) — the
    // Caddy child is started by runSyncedPair, never a module global.
    expect(src.includes('runSyncedPair(hostArgs, mode, inspectExecArgv, { playwrightMcp: withPlaywrightMcp, telegram: tg.flag, telegramOnly: tg.only, whatsapp: wa.flag, whatsappOnly: wa.only, tls })')).toBe(true);
  });

  it('teardown tolerates a null host (in-process: vite close hook owns the host)', () => {
    // ADR-0082 Wave 2: the pair teardown moved to bin/lib/floor-teardown.mjs
    // (spoken exits, D1) — null-host tolerance lives there as optional kills,
    // and dsi.mjs pins the wiring call.
    const teardownSrc = readFileSync('bin/lib/floor-teardown.mjs', 'utf8');
    expect(teardownSrc.includes('host?.kill?.(signal)')).toBe(true);
    expect(teardownSrc.includes('ui?.kill?.(signal)')).toBe(true);
		// ADR-0111 D5: the exit seam carries the refused-door exit code (70). Wave 6.2
		// (ADR-0082 D3) added the chain edges as a fourth property — `host ? {...}`
		// keeps a null host (in-process) out of the walk.
		expect(src.includes('exitProcess: (code) => process.exit(doorRefused ? 70 : code),')).toBe(true);
		expect(src.includes('chain: host ? {')).toBe(true);
  });

  it('usage documents --dev in-process', () => {
    expect(src).toContain('--dev in-process boots the DSH host INSIDE the dev');
  });
});
