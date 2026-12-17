// The One-Line Blacklist (ADR-0128) 1.1-T — roots.js: `deny` validation names the key;
// /etc/passwd ↔ /private/etc/passwd through an injected canonicaliser; a same-prefix sibling
// is not denied; a `..` escape that lands on the entry is; list() is canonical and deduplicated.
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	CONFIG_KEYS,
	RootConfigError,
	Roots,
	canonicalizePath,
	isDenied,
	isPathUnder,
	parseConfig,
	validateEntry,
} from '../../template/dsh-fs-read-guard/src/roots.js';

const dirs: string[] = [];
async function scratch(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'read-fence-deny-'));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	const { rm } = await import('node:fs/promises');
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** The lane's canonicaliser: the backend's resolve(), which on macOS spells /etc as /private/etc. */
const macCanonical = async (p: string) => {
	const { targetKey } = await fakeResolve(p);
	return targetKey;
};
async function fakeResolve(path: string, opts?: { cwd?: string }) {
	const base = opts?.cwd ?? '/deploy';
	const absolute = path.startsWith('/') ? path : `${base}/${path}`;
	const parts: string[] = [];
	for (const part of absolute.split('/')) {
		if (part === '' || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return { targetKey: '/' + parts.join('/').replace(/^etc\//, 'private/etc/'), displayPath: path };
}

describe('deny — parseConfig / validateEntry', () => {
	it('one key: `deny`; missing → empty list; CONFIG_KEYS is exactly ["deny"]', () => {
		expect(CONFIG_KEYS).toEqual(['deny']);
		expect(parseConfig({})).toEqual({ deny: [] });
		expect(parseConfig({ deny: ['~/a', '/b'] })).toEqual({ deny: ['~/a', '/b'] });
	});

	it('rejects entries that are relative, globs, another user\'s home, empty, NUL, or not strings — naming "deny" and the entry', () => {
		const bad: [unknown, string][] = [
			['relative/path', 'must be absolute'],
			['~/*.md', 'not a glob'],
			['/a/[bc]', 'not a glob'],
			['~other/x', 'must be absolute'],
			['', 'non-empty string'],
			['/a/\0b', 'NUL'],
			[42, 'non-empty string'],
		];
		for (const [entry, reason] of bad) {
			expect(() => parseConfig({ deny: [entry] })).toThrow(RootConfigError);
			expect(() => parseConfig({ deny: [entry] })).toThrow(reason);
			expect(() => parseConfig({ deny: [entry] })).toThrow('"deny"');
		}
		expect(validateEntry('/etc/passwd', 'deny')).toBe('/etc/passwd');
	});

	it('the retired keys are gone: roots, workspaces, tempRoots are not config keys any more', () => {
		for (const key of ['roots', 'workspaces', 'tempRoots']) {
			expect(() => parseConfig({ [key]: [] })).toThrow('is not a read-fence config key');
			expect(() => parseConfig({ [key]: [] })).toThrow(`"${key}"`);
		}
		expect(() => parseConfig({ deny: '/not-an-array' })).toThrow('must be an array');
		expect(() => parseConfig(null)).toThrow('must be an object');
	});
});

describe('deny — canonicalizePath (the resolve() rule: realpath of the deepest existing ancestor)', () => {
	it('collapses `..` and a trailing slash, and keeps a missing suffix after its existing ancestor', async () => {
		const dir = await scratch();
		await mkdir(join(dir, 'root', 'sub'), { recursive: true });
		await mkdir(join(dir, 'outside'));
		expect(await canonicalizePath(join(dir, 'root', 'sub', '..', '..', 'outside'))).toBe(await canonicalizePath(join(dir, 'outside')));
		expect(await canonicalizePath(join(dir, 'root') + '/')).toBe(await canonicalizePath(join(dir, 'root')));
		expect(await canonicalizePath(join(dir, 'root', 'not-yet', 'file.txt'))).toBe(join(await canonicalizePath(join(dir, 'root')), 'not-yet', 'file.txt'));
	});

	it('expands ~ and ~/', async () => {
		expect(await canonicalizePath('~')).toBe(await canonicalizePath(homedir()));
		expect(await canonicalizePath('~/some/missing/file')).toBe(join(await canonicalizePath(homedir()), 'some', 'missing', 'file'));
	});
});

describe('deny — isPathUnder (ported containment) and isDenied', () => {
	it('the entry itself and a descendant are under; a same-prefix sibling and a parent are not', async () => {
		expect(await isPathUnder('/r/box', '/r/box')).toBe(true);
		expect(await isPathUnder('/r/box/a/b', '/r/box')).toBe(true);
		expect(await isPathUnder('/r/box-2/a', '/r/box')).toBe(false);
		expect(await isPathUnder('/r', '/r/box')).toBe(false);
		expect(await isDenied('/r/box-2/a', ['/r/box', '/elsewhere'])).toBe(false);
		expect(await isDenied('/elsewhere/x', ['/r/box', '/elsewhere'])).toBe(true);
		expect(await isDenied('/r/box/a', [])).toBe(false);
	});
});

describe('Roots — the deny list', () => {
	it('`/etc/passwd` on the list denies /private/etc/passwd (the macOS canonical form) and not /etc/passwd-bak', async () => {
		const roots = await Roots.create({ deny: ['/etc/passwd'] }, { canonicalize: macCanonical });
		expect(roots.list()).toEqual(['/private/etc/passwd']);
		expect(await roots.allowed('/private/etc/passwd')).toBe(true);
		expect(await roots.allowed('/etc/passwd')).toBe(true); // the alias spelling: same identity on the real volume, and lexically under once canonicalised
		expect(await roots.allowed('/etc/passwd-bak')).toBe(false);
		expect(await roots.allowed('/etc/hosts')).toBe(false);
	});

	it('the real volume: /etc/passwd canonicalises to /private/etc/passwd on macOS and the entry denies both spellings', async () => {
		const roots = await Roots.create({ deny: ['/etc/passwd'] });
		expect(roots.list()).toEqual([await canonicalizePath('/etc/passwd')]);
		expect(await roots.allowed(await canonicalizePath('/etc/passwd'))).toBe(true);
		expect(await roots.allowed(await canonicalizePath('/etc/../etc/passwd'))).toBe(true); // the `..` escape that lands on the entry
		expect(await roots.allowed('/private/etc/passwd')).toBe(true);
		expect(await roots.allowed('/private/etc/passwd-bak')).toBe(false);
	});

	it('a `..` escape that lands on the entry is denied; one that lands elsewhere is not (canonicaliser collapses first)', async () => {
		const roots = await Roots.create({ deny: ['/etc/passwd'] }, { canonicalize: macCanonical });
		expect(await roots.allowed(await macCanonical('/etc/../etc/passwd'))).toBe(true);
		expect(await roots.allowed(await macCanonical('/etc/hosts/../passwd'))).toBe(true);
		expect(await roots.allowed(await macCanonical('/etc/../etc/hosts'))).toBe(false);
	});

	it('a trailing slash on the configured entry is the same entry', async () => {
		const dir = await scratch();
		await mkdir(join(dir, 'box'));
		const roots = await Roots.create({ deny: [join(dir, 'box') + '/'] });
		expect(roots.configured).toEqual([await canonicalizePath(join(dir, 'box'))]);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'box', 'f')))).toBe(true);
	});

	it('a `~/` entry is canonicalised under the home directory', async () => {
		const roots = await Roots.create({ deny: ['~/read-fence-unit-probe'] });
		expect(roots.configured).toEqual([join(await canonicalizePath(homedir()), 'read-fence-unit-probe')]);
	});

	it('list() is canonical and deduplicated, in config order; two spellings of one file are one entry', async () => {
		const roots = await Roots.create({ deny: ['/etc/passwd', '/etc/../etc/passwd', '/etc/hosts'] }, { canonicalize: macCanonical });
		expect(roots.list()).toEqual(['/private/etc/passwd', '/private/etc/hosts']);
	});

	it('a file entry denies exactly that file; a directory entry denies its children', async () => {
		const dir = await scratch();
		await mkdir(join(dir, 'd'));
		await writeFile(join(dir, 'one.txt'), 'x');
		await writeFile(join(dir, 'd', 'two.txt'), 'x');
		const roots = await Roots.create({ deny: [join(dir, 'one.txt'), join(dir, 'd')] });
		expect(await roots.allowed(await canonicalizePath(join(dir, 'one.txt')))).toBe(true);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'two.txt')))).toBe(false);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'd', 'two.txt')))).toBe(true);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'd', 'nested', 'three.txt')))).toBe(true);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'f.txt')))).toBe(false);
	});

	it('an absent entry is accepted, canonicalised through its ancestor, and matches nothing until it exists', async () => {
		const dir = await scratch();
		const roots = await Roots.create({ deny: [join(dir, 'later')] });
		expect(roots.configured).toEqual([join(await canonicalizePath(dir), 'later')]);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'later', 'x')))).toBe(true); // under the (future) entry by spelling
		expect(await roots.allowed(await canonicalizePath(join(dir, 'other', 'x')))).toBe(false);
	});

	it('a symlinked entry canonicalises to its target, and targets spelled through the link are denied', async () => {
		const dir = await scratch();
		await mkdir(join(dir, 'real'));
		await symlink(join(dir, 'real'), join(dir, 'link'), 'dir');
		await writeFile(join(dir, 'real', 'f.txt'), 'x');
		const roots = await Roots.create({ deny: [join(dir, 'link')] });
		expect(roots.configured).toEqual([await canonicalizePath(join(dir, 'real'))]);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'link', 'f.txt')))).toBe(true);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'real', 'f.txt')))).toBe(true);
		expect(await roots.allowed(await canonicalizePath(join(dir, 'f.txt')))).toBe(false);
	});

	it('new Roots(parseConfig(c)) validates synchronously; init() does the I/O — bad config fails at mount', async () => {
		expect(() => new Roots(parseConfig({ deny: ['relative'] }))).toThrow(RootConfigError);
		const dir = await scratch();
		const roots = new Roots(parseConfig({ deny: [join(dir, 'x')] }), {});
		expect(roots.configured).toEqual([]); // not canonicalised yet
		await roots.init();
		expect(roots.configured).toEqual([join(await canonicalizePath(dir), 'x')]);
	});

	it('the canonicaliser is injectable — the fence passes its backend\'s resolve()', async () => {
		const seen: string[] = [];
		const roots = await Roots.create({ deny: ['~/a', '/b'] }, { canonicalize: async (p) => { seen.push(p); return '/' + p.replace(/[^a-z]/g, ''); } });
		expect(seen).toEqual(['~/a', '/b']);
		expect(roots.configured).toEqual(['/a', '/b']);
	});

	it('has none of the retired surface: no session roots, no temp roots, no workspaces', () => {
		const roots = new Roots(parseConfig({ deny: ['/etc/passwd'] }));
		for (const member of ['addSessionRoot', 'removeSessionRoot', 'clearSessionRoots', 'setTempRoots', 'session', 'temp', 'workspaces']) {
			expect(member in roots, member).toBe(false);
		}
	});
});