import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PKG_DIR = join(import.meta.dirname, '../..');
// A path that CONTAINS node_modules — the exact condition Node refuses to strip types under
// (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING). Zero network: the tarball is unpacked in place
// and grammy/yaml resolve by walking up to the package's own node_modules.
const INSTALL_ROOT = join(PKG_DIR, 'node_modules', '.publish-install-test');
const INSTALL_DIR = join(INSTALL_ROOT, '@deepseek-insight', 'telegram-bot');

// 0.1.1 regression: the 0.1.0 tarball imported ../src/floor-cli.ts from its bin and died on
// `npx @deepseek-insight/dsi dsh --tg` with ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING.
describe('installed tarball runs on plain node (0.1.1 regression)', () => {
	beforeAll(() => {
		rmSync(INSTALL_ROOT, { recursive: true, force: true });
		mkdirSync(INSTALL_DIR, { recursive: true });
		const packOut = execFileSync('npm', ['pack', '--json', '--pack-destination', tmpdir()], {
			cwd: PKG_DIR,
			encoding: 'utf8',
			env: { ...process.env, npm_config_cache: join(tmpdir(), 'telegram-bot-npm-cache') }
		});
		const tarball = join(tmpdir(), JSON.parse(packOut)[0].filename as string);
		execFileSync('tar', ['xzf', tarball, '-C', INSTALL_DIR, '--strip-components=1']); // npm tarballs wrap in package/
		// the bin shim npm would link: installed packages run the same file
		mkdirSync(join(INSTALL_ROOT, 'bin'), { recursive: true });
		symlinkSync(join(INSTALL_DIR, 'bin', 'dsi-telegram.mjs'), join(INSTALL_ROOT, 'bin', 'dsi-telegram'));
	});
	afterAll(() => rmSync(INSTALL_ROOT, { recursive: true, force: true }));

	it('the unpacked package has dist/ and no src/', () => {
		expect(readdirSync(INSTALL_DIR)).toContain('dist');
		expect(readdirSync(INSTALL_DIR)).not.toContain('src');
	});

	it('bin/dsi-telegram.mjs under node_modules → exit 0 and the slot table, no type-stripping error', () => {
		const r = spawnSync(process.execPath, [join(INSTALL_DIR, 'bin', 'dsi-telegram.mjs'), 'status'], {
			cwd: tmpdir(),
			encoding: 'utf8',
			timeout: 30_000
		});
		const output = r.stdout + r.stderr;
		expect(output).not.toMatch(/ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/);
		expect(output).not.toMatch(/fatal:/);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^slot {2}running/m);
	});
});
