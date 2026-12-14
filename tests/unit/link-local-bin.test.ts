/**
 * Unit tests for scripts/link-local-bin.mjs (ADR-0121 D1).
 * Covers fresh creation, idempotent keep, stale/dangling symlink replacement,
 * missing node_modules no-op, non-symlink protection, and EPERM/ENOSYS fallback.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureLocalBinLink } from '../../scripts/link-local-bin.mjs';

const createdDirs: string[] = [];

function makeFixture(opts: { withNodeModules?: boolean; withTarget?: boolean } = {}): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-link-bin-'));
	createdDirs.push(dir);
	if (opts.withTarget !== false) {
		mkdirSync(join(dir, 'bin'), { recursive: true });
		writeFileSync(join(dir, 'bin', 'dsi.mjs'), '#!/usr/bin/env node\n', 'utf8');
	}
	if (opts.withNodeModules !== false) {
		mkdirSync(join(dir, 'node_modules'), { recursive: true });
	}
	return dir;
}

afterEach(() => {
	while (createdDirs.length > 0) {
		const dir = createdDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('ensureLocalBinLink (ADR-0121 D1)', () => {
	it('skips cleanly without creating node_modules when node_modules is absent', () => {
		const dir = makeFixture({ withNodeModules: false });
		const logs: string[] = [];
		const res = ensureLocalBinLink({ packageRoot: dir, log: (l) => logs.push(l) });
		expect(res.action).toBe('skipped');
		expect(res.reason).toBe('no-node-modules');
		expect(existsSync(join(dir, 'node_modules'))).toBe(false);
	});

	it('skips cleanly when target bin file is missing', () => {
		const dir = makeFixture({ withTarget: false });
		const res = ensureLocalBinLink({ packageRoot: dir, log: () => {} });
		expect(res.action).toBe('skipped');
		expect(res.reason).toBe('missing-target');
	});

	it('creates node_modules/.bin/dsi -> ../../bin/dsi.mjs and returns kept on re-run', () => {
		const dir = makeFixture();
		const logs: string[] = [];
		const first = ensureLocalBinLink({ packageRoot: dir, log: (l) => logs.push(l) });
		expect(first.action).toBe('created');
		expect(first.target).toBe(join('..', '..', 'bin', 'dsi.mjs'));
		expect(lstatSync(first.linkPath).isSymbolicLink()).toBe(true);
		expect(readlinkSync(first.linkPath)).toBe(join('..', '..', 'bin', 'dsi.mjs'));
		expect(logs.length).toBe(1);

		const second = ensureLocalBinLink({ packageRoot: dir, log: (l) => logs.push(l) });
		expect(second.action).toBe('kept');
		expect(logs.length).toBe(1); // idempotent: silent on no-op
	});

	it('replaces a stale or dangling symlink detected via lstatSync', () => {
		const dir = makeFixture();
		const binDir = join(dir, 'node_modules', '.bin');
		mkdirSync(binDir, { recursive: true });
		const linkPath = join(binDir, 'dsi');
		symlinkSync('../../bin/deleted-old.mjs', linkPath);
		// existsSync is false for a dangling link; lstatSync still detects it
		expect(existsSync(linkPath)).toBe(false);
		expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);

		const res = ensureLocalBinLink({ packageRoot: dir, log: () => {} });
		expect(res.action).toBe('updated');
		expect(readlinkSync(linkPath)).toBe(join('..', '..', 'bin', 'dsi.mjs'));
		expect(existsSync(linkPath)).toBe(true);
	});

	it('refuses to clobber an existing non-symlink file at node_modules/.bin/dsi', () => {
		const dir = makeFixture();
		const binDir = join(dir, 'node_modules', '.bin');
		mkdirSync(binDir, { recursive: true });
		const linkPath = join(binDir, 'dsi');
		writeFileSync(linkPath, 'custom-wrapper', 'utf8');
		const logs: string[] = [];

		const res = ensureLocalBinLink({ packageRoot: dir, log: (l) => logs.push(l) });
		expect(res.action).toBe('skipped');
		expect(res.reason).toBe('non-symlink');
		expect(lstatSync(linkPath).isSymbolicLink()).toBe(false);
		expect(logs.some((l) => l.includes('non-symlink'))).toBe(true);
	});

	it('degrades cleanly when symlink creation fails with EPERM or ENOSYS', () => {
		for (const code of ['EPERM', 'ENOSYS']) {
			const dir = makeFixture();
			const logs: string[] = [];
			const failingSymlink = (() => {
				const err = Object.assign(new Error(code), { code });
				throw err;
			}) as unknown as typeof symlinkSync;
			const res = ensureLocalBinLink({ packageRoot: dir, log: (l) => logs.push(l), symlink: failingSymlink });
			expect(res.action).toBe('skipped');
			expect(res.reason).toBe(code);
			expect(logs.some((l) => l.includes(code))).toBe(true);
		}
	});
});
