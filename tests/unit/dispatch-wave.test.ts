import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKLIST_DEFINITION } from '../../scripts/lib/agents-md-contract.mjs';

// Paired with scripts/dispatch-wave.mjs (ADR-0142 D3, ADR-0143 D5). Node project.
const SCRIPT = resolve(process.cwd(), 'scripts/dispatch-wave.mjs');
const PLANNER = 'session-abc12345';
let tmp: string;

const NUMBERED = [
  '0.5 date', '1.1 a', '1.2 b', '1.3 c', '1.4 d', '2.1 a', '2.2 b', '2.3 c', '2.4 d',
  '3.1 a', '3.2 b', '3.3 c', '3.4 d', '3.5 e', '4.1 a', '4.2 b', '4.3 c', '4.4 d', '4.5 e',
  '4.6 f', '4.7 g', '4.8 h', '4.9 checklist.md persisted',
];
const COMMITMENTS = [
  'skip mermaid', 'write internal anti-patterns', 'guess codebase details', 'self-certify', 'produce monolithic specs',
  'forget the unit test task', 'let Tasks drift', 'skip the on-disk check', 'skip the re-render', 'go silent',
];

/** A spec folder fixture with a checklist render of the given shape. */
function specFolder(name: string, opts: { numbered?: number; open?: boolean } = {}) {
  const dir = join(tmp, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'Tasks.md'), '# Tasks\n');
  writeFileSync(join(dir, 'Tasks.json'), '{}');
  const numbered = NUMBERED.slice(0, opts.numbered ?? CHECKLIST_DEFINITION.numbered);
  const lines = [`${CHECKLIST_DEFINITION.header} fixture — repo`];
  for (const item of numbered) lines.push(`[✅] ${item}`);
  lines.push('', '⛔ Behavioral Commitments:');
  COMMITMENTS.forEach((c, i) => lines.push(opts.open && i === 0 ? `[ ] I will NOT ${c}` : `[✅] I will NOT ${c}`));
  writeFileSync(join(dir, 'checklist.md'), lines.join('\n') + '\n');
  return dir;
}

const run = (args: string[]) =>
  spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8', cwd: process.cwd() });

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dispatch-wave-'));
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('dispatch-wave.mjs — envelope build and refusals', () => {
  it('(a) missing --planner → exit 1, stderr names planner', () => {
    const spec = specFolder('a');
    const r = run(['--spec', spec]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('planner');
    expect(r.stdout).toBe('');
  });

  it('(b) 22-line checklist → exit 1, numbered=22/23', () => {
    const spec = specFolder('b', { numbered: 22 });
    const r = run(['--spec', spec, '--planner', PLANNER]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('numbered=22/23');
  });

  it('(c) one open [ ] line → exit 1, open=1', () => {
    const spec = specFolder('c', { open: true });
    const r = run(['--spec', spec, '--planner', PLANNER]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('open=1');
  });

  it('(d) complete render → exit 0 with the report-back sentence, DTSTART, RRULE, spec path, skill', () => {
    const spec = specFolder('d');
    const r = run(['--spec', spec, '--planner', PLANNER]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`send your report to session ${PLANNER} via session_send_message`);
    expect(r.stdout).toContain('DTSTART;TZID=Asia/Singapore:');
    expect(r.stdout).toContain('RRULE:FREQ=DAILY;COUNT=1');
    expect(r.stdout).toContain(spec);
    expect(r.stdout).toMatch(/load the dsi-task skill/i);
    expect(r.stdout.match(/\nRRULE/)).toBeNull(); // rrule stays on one line
    expect(r.stderr).toContain('[ ] DTSTART from the clock');
  });

  it('(e) with --lane → envelope carries the lane test prefix and the lane path', () => {
    const spec = specFolder('e');
    const r = run(['--spec', spec, '--planner', PLANNER, '--lane', process.cwd()]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('env -u DSI_HOME -u DSH_HOME');
    expect(r.stdout).toContain(`lane ${process.cwd()}`);
  });

  it('(e2) with --port 5200 → Live-Verify probe target; with --port 5175 → exit 1', () => {
    const spec = specFolder('e2');
    const ok = run(['--spec', spec, '--planner', PLANNER, '--port', '5200']);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('http://127.0.0.1:5200');
    const bad = run(['--spec', spec, '--planner', PLANNER, '--port', '5175']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('--port 5175');
  });

  it('(f) a spec folder without checklist.md → exit 1 naming it', () => {
    const spec = specFolder('f');
    rmSync(join(spec, 'checklist.md'));
    const r = run(['--spec', spec, '--planner', PLANNER]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('checklist.md');
  });

  it('(g) DTSTART parses to 55–70 s after test start, on the Singapore clock', () => {
    const spec = specFolder('g');
    const started = Date.now();
    const r = run(['--spec', spec, '--planner', PLANNER]);
    const m = r.stdout.match(/DTSTART;TZID=Asia\/Singapore:(\d{8})T(\d{6})/);
    expect(m).not.toBeNull();
    const [y, mo, d] = [Number(m![1].slice(0, 4)), Number(m![1].slice(4, 6)), Number(m![1].slice(6, 8))];
    const [h, mi, s] = [Number(m![2].slice(0, 2)), Number(m![2].slice(2, 4)), Number(m![2].slice(4, 6))];
    const utc = Date.UTC(y, mo - 1, d, h - 8, mi, s); // SGT is UTC+8, no DST
    const delta = (utc - started) / 1000;
    expect(delta).toBeGreaterThanOrEqual(55);
    expect(delta).toBeLessThanOrEqual(70);
  });
});
