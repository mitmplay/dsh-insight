import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Paired with scripts/agents-md-guard.mjs (ADR-0142 D2). Runs in the node
// project: it spawns real `git commit`s in a temp repo whose commit-msg hook
// is the guard itself (`--msg-file "$1"`). Deviation from task 2.1-T's
// pre-commit wiring: on Apple Git 2.39.5 COMMIT_EDITMSG holds the PREVIOUS
// commit's message at pre-commit time, so karpathy A2 is false — commit-msg
// is the only hook that sees the real message (Wave 2 note, deviation D2).
const GUARD = resolve(process.cwd(), 'scripts/agents-md-guard.mjs');

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });

let repo: string;

function writeAgents(lines: number) {
  writeFileSync(join(repo, 'AGENTS.md'), Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
}

const commit = (...args: string[]) => git(repo, 'commit', ...args);

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'agents-md-guard-'));
  const init = ['init -q', 'config user.email t@example.com', 'config user.name t', 'config commit.gpgsign false'];
  for (const c of init) {
    const [cmd, ...rest] = c.split(' ');
    git(repo, cmd, ...rest);
  }
  mkdirSync(join(repo, 'hooks'));
  const hook = join(repo, 'hooks', 'commit-msg');
  writeFileSync(hook, `#!/bin/sh\nexec node "${GUARD}" --msg-file "$1"\n`);
  chmodSync(hook, 0o755);
  git(repo, 'config', 'core.hooksPath', join(repo, 'hooks'));
  writeAgents(30);
  git(repo, 'add', 'AGENTS.md');
  const first = commit('-m', 'fixture');
  expect(first.status).toBe(0);
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

const stageAgents = () => git(repo, 'add', 'AGENTS.md');

describe('agents-md-guard as a real pre-commit hook (ADR-0142 D2)', () => {
  it('(a) a commit that does not stage AGENTS.md → exit 0', () => {
    writeFileSync(join(repo, 'other.txt'), 'x');
    git(repo, 'add', 'other.txt');
    const r = commit('-m', 'other');
    expect(r.status).toBe(0);
  });

  it('(b) additive +5/-0 → exit 0', () => {
    writeAgents(35);
    stageAgents();
    const r = commit('-m', 'grow');
    expect(r.status, r.stderr).toBe(0);
  });

  it('(c) reword +1/-1 → exit 0', () => {
    const text = readFileSync(join(repo, 'AGENTS.md'), 'utf8').replace('line 3', 'line three');
    writeFileSync(join(repo, 'AGENTS.md'), text);
    stageAgents();
    const r = commit('-m', 'reword');
    expect(r.status, r.stderr).toBe(0);
  });

  it('(d) shrink +0/-1 with message x → exit 1, stderr names both counts and the trailer', () => {
    // delete ONE line of the file as it stands (after the reword above)
    const lines = readFileSync(join(repo, 'AGENTS.md'), 'utf8').split('\n');
    writeFileSync(join(repo, 'AGENTS.md'), lines.slice(0, -2).join('\n') + '\n');
    stageAgents();
    const r = commit('-m', 'x');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('AGENTS.md shrinks (added 0, deleted 1)');
    expect(r.stderr).toContain('AGENTS-CHANGE: <why>');
    // the refusal left the commit unmade and the change staged
    expect(git(repo, 'log', '--oneline').stdout.trim().split('\n')).toHaveLength(4);
  });

  it('(e) the same shrink with -m x -m "AGENTS-CHANGE: drop S1 because" → exit 0', () => {
    const r = commit('-m', 'x', '-m', 'AGENTS-CHANGE: drop S1 because');
    expect(r.status, r.stderr).toBe(0);
  });

  it('(f) --check-history over the fixture commits → refused=0', () => {
    const r = spawnSync('node', [GUARD, '--check-history'], { cwd: repo, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toMatch(/^commits=\d+ refused=0$/);
  });
});
