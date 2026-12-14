/**
 * link-local-bin — maintain `node_modules/.bin/dsi -> ../../bin/dsi.mjs`
 * inside local checkouts and worktrees (ADR-0121 D1).
 *
 * Why: npm@11 `libnpmexec` matches `@deepseek-insight/dsi@<current-version>`
 * (and bare `@deepseek-insight/dsi`) against the checkout root `package.json`,
 * skips `binPaths`, and hands bare `dsi` to `/bin/sh`. `@npmcli/run-script`
 * checks `cwd/node_modules/.bin` BEFORE ambient `$PATH` — so linking the
 * checkout's own bin here prevents both `sh: dsi: command not found` (exit 127)
 * and silent hijacks by older global `dsi` binaries, while leaving `@latest`
 * and other pinned `_npx` versions untouched (`binPaths` still comes first).
 */
import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultPackageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Ensure `<packageRoot>/node_modules/.bin/<binName>` symlinks to `<targetRel>`.
 * Pure-fs, idempotent, never creates a missing `node_modules/`, never clobbers
 * a non-symlink file, and degrades cleanly on symlink-restricted hosts.
 *
 * @param {{ packageRoot?: string, binName?: string, targetRel?: string, log?: (line: string) => void, symlink?: typeof symlinkSync }} [opts]
 * @returns {{ action: 'created' | 'kept' | 'updated' | 'skipped', linkPath: string, target: string, reason?: string }}
 */
export function ensureLocalBinLink({
	packageRoot = defaultPackageRoot,
	binName = 'dsi',
	targetRel = join('bin', 'dsi.mjs'),
	log = (line) => console.log(line),
	symlink = symlinkSync
} = {}) {
	const nodeModulesDir = join(packageRoot, 'node_modules');
	const binDir = join(nodeModulesDir, '.bin');
	const linkPath = join(binDir, binName);
	const absTarget = resolve(packageRoot, targetRel);
	const relTarget = relative(binDir, absTarget);

	if (!existsSync(nodeModulesDir)) {
		return { action: 'skipped', linkPath, target: relTarget, reason: 'no-node-modules' };
	}
	if (!existsSync(absTarget)) {
		return { action: 'skipped', linkPath, target: relTarget, reason: 'missing-target' };
	}

	mkdirSync(binDir, { recursive: true });

	/** @type {import('node:fs').Stats | null} */
	let existing = null;
	try {
		existing = lstatSync(linkPath);
	} catch (err) {
		if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== 'ENOENT') {
			const code = /** @type {NodeJS.ErrnoException} */ (err)?.code ?? 'UNKNOWN';
			log(`link-local-bin: skipped ${linkPath} (${code})`);
			return { action: 'skipped', linkPath, target: relTarget, reason: code };
		}
	}

	if (existing !== null) {
		if (!existing.isSymbolicLink()) {
			log(`link-local-bin: skipped ${linkPath} — non-symlink entry already exists`);
			return { action: 'skipped', linkPath, target: relTarget, reason: 'non-symlink' };
		}
		const currentTarget = readlinkSync(linkPath);
		if (currentTarget === relTarget) {
			return { action: 'kept', linkPath, target: relTarget };
		}
		try {
			unlinkSync(linkPath);
			symlink(relTarget, linkPath, 'file');
			log(`link-local-bin: updated ${linkPath} -> ${relTarget}`);
			return { action: 'updated', linkPath, target: relTarget };
		} catch (err) {
			const code = /** @type {NodeJS.ErrnoException} */ (err)?.code ?? 'UNKNOWN';
			log(`link-local-bin: could not update ${linkPath} (${code}) — skipping`);
			return { action: 'skipped', linkPath, target: relTarget, reason: code };
		}
	}

	try {
		symlink(relTarget, linkPath, 'file');
		log(`link-local-bin: linked ${linkPath} -> ${relTarget}`);
		return { action: 'created', linkPath, target: relTarget };
	} catch (err) {
		const code = /** @type {NodeJS.ErrnoException} */ (err)?.code ?? 'UNKNOWN';
		log(`link-local-bin: could not link ${linkPath} (${code}) — skipping`);
		return { action: 'skipped', linkPath, target: relTarget, reason: code };
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	ensureLocalBinLink();
}
