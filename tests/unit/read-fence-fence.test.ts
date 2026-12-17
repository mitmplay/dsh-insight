// The One-Line Blacklist (ADR-0128) 1.4-T — the fence over a stubbed super: an unlisted read
// delegates unchanged for all eight methods, nothing logged; a listed read under enforce throws
// the explained error before any super read (the six content methods) or after one probe that
// found it existing (stat/lstat/listDir), an ABSENT listed path answered as absent (masked);
// audit logs would-deny and delegates, never masks; a full-access default delegates everything;
// the mount line; the log file; a proxy receiver.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FENCE_METHODS, createFence } from '../../template/dsh-fs-read-guard/src/fence.js';

class FakeFsError extends Error {
	constructor(message: string, readonly code: string) {
		super(message);
		this.name = 'FsError';
	}
}

const notFound = () => Object.assign(new Error('no entry'), { code: 'FS_NOT_FOUND' });

/** The backend under test: every read records its call; resolve is a pure normaliser. */
class FakeBase {
	ctx: { sandboxPolicy: unknown };
	calls: string[] = [];
	constructor(ctx: { sandboxPolicy: unknown }) {
		this.ctx = ctx;
	}
	resolve(path: string, opts?: { cwd?: string }) {
		this.calls.push('resolve');
		const base = opts?.cwd ?? '/deploy';
		const absolute = path.startsWith('/') ? path : `${base}/${path}`;
		const parts: string[] = [];
		for (const part of absolute.split('/')) {
			if (part === '' || part === '.') continue;
			if (part === '..') parts.pop();
			else parts.push(part);
		}
		return Promise.resolve({ targetKey: '/' + parts.join('/'), displayPath: path });
	}
	read(name: string, args: unknown[]) {
		this.calls.push(name);
		return Promise.resolve({ name, args });
	}
	/** a target under /absent is a miss — what the real backend throws for a path that does not exist */
	lstat(path: string, ...a: unknown[]) {
		this.calls.push('lstat');
		return path.startsWith('/absent') ? Promise.reject(notFound()) : Promise.resolve({ name: 'lstat', args: [path, ...a] });
	}
	/** a target under /absent is a miss — what the real backend returns for a path that does not exist */
	stat(target: { targetKey: string }, ...a: unknown[]) {
		this.calls.push('stat');
		return Promise.resolve(target.targetKey.startsWith('/absent') ? undefined : { name: 'stat', args: [target, ...a] });
	}
	readText(...a: unknown[]) { return this.read('readText', a); }
	streamText(...a: unknown[]) { return this.read('streamText', a); }
	readBytes(...a: unknown[]) { return this.read('readBytes', a); }
	readByteRange(...a: unknown[]) { return this.read('readByteRange', a); }
	/** a target under /absent is a directory that is not there — the backend's not-found */
	listDir(target: { targetKey: string }, ...a: unknown[]) {
		this.calls.push('listDir');
		if (target.targetKey.startsWith('/absent')) return Promise.reject(notFound());
		return Promise.resolve({ name: 'listDir', args: [target, ...a] });
	}
	watch(...a: unknown[]) { return this.read('watch', a); }
}

const tmpDirs: string[] = [];
const scratch = () => {
	const dir = mkdtempSync(join(tmpdir(), 'read-fence-log-'));
	tmpDirs.push(dir);
	return dir;
};
afterEach(() => {
	vi.useRealTimers();
	for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Policy = { defaultMode: string; workspaceRoot: string; additionalWritableRoots?: string[] };
/** the fence as the test drives it: the fake base plus the two members it adds */
type Fence = FakeBase & { enforce: boolean; deny: { list(): string[] }; ready(): Promise<unknown> };
type Line = { level: string; line: string };

/** The default list plus one absent entry, so the truth rule can be exercised on a listed path. */
const DENY = ['/etc/passwd', '/absent/secret', '/absent/stat', '/absent/lstat', '/absent/listDir'];

function mount(config: Record<string, unknown> = {}, policy: Policy = { defaultMode: 'workspace-write', workspaceRoot: '/deploy' }, dshHome?: string) {
	const lines: Line[] = [];
	const logger = (level: string) => (line: string) => lines.push({ level, line });
	const ctx = { sandboxPolicy: policy, logger: () => ({ info: logger('info'), warn: logger('warn') }), ...(dshHome === undefined ? {} : { get: (name: string) => (name === 'dshHomePath' ? (...segments: string[]) => [dshHome, ...segments].join('/') : undefined) }) };
	const Fence = createFence({ SandboxedFileSystem: FakeBase, FsError: FakeFsError });
	const fs = new Fence(ctx, config) as unknown as Fence;
	return { fs, lines, base: fs as unknown as FakeBase };
}

/** One invocation per fenced method against an already-resolved target: lstat takes a path (the fence resolves it), the rest a target. */
type Target = { targetKey: string; displayPath: string };
function invokers(fs: Fence, signal: AbortSignal) {
	return {
		lstat: (target: Target) => fs.lstat(target.displayPath, { cwd: '/work' }, signal),
		stat: (target: Target) => fs.stat(target, signal),
		readText: (target: Target) => fs.readText(target, signal),
		streamText: (target: Target) => fs.streamText(target, signal),
		readBytes: (target: Target) => fs.readBytes(target, signal, 10),
		readByteRange: (target: Target) => fs.readByteRange(target, { offset: 0, length: 4 }, signal),
		listDir: (target: Target) => fs.listDir(target, signal),
		watch: (target: Target) => fs.watch(target, () => {}, signal),
	};
}

const refused = (error: unknown) =>
	error instanceof FakeFsError && error.code === 'FS_PERMISSION_DENIED' && error.message.startsWith('[read-fence] ');
const probes = ['stat', 'lstat', 'listDir'];
const content = FENCE_METHODS.filter((m) => !probes.includes(m));

describe('the fence — config at mount', () => {
	it('defaults to enforce true, the list is the configured deny entries (nothing else), and the mount line says so', async () => {
		const { fs, lines } = mount({ deny: ['/etc/passwd'] });
		await fs.ready();
		expect(fs.enforce).toBe(true);
		expect(fs.deny.list()).toEqual(['/etc/passwd']); // no deployment root, no harness paths, nothing derived
		expect(lines).toHaveLength(1);
		expect(lines[0]?.level).toBe('info');
		expect(lines[0]?.line).toBe('[read-fence] mounted {"enforce":true,"defaultMode":"workspace-write","deny":["/etc/passwd"]}');
	});

	it('an empty list is a fence that refuses nothing', async () => {
		const { fs, base, lines } = mount({ deny: [] });
		await fs.ready();
		lines.length = 0;
		base.calls.length = 0;
		await fs.readText((await fs.resolve('/etc/passwd')) as Target);
		expect(base.calls).toContain('readText');
		expect(lines).toEqual([]);
	});

	it('bad config fails at mount, naming the key: a non-boolean enforce, a relative entry, a retired key, a bad dedupe window', () => {
		expect(() => mount({ enforce: 'yes' })).toThrow('"enforce"');
		expect(() => mount({ deny: ['relative'] })).toThrow('must be absolute');
		expect(() => mount({ deny: ['relative'] })).toThrow('"deny"');
		expect(() => mount({ roots: ['/x'] })).toThrow('is not a read-fence config key');
		expect(() => mount({ workspaces: ['~/x'] })).toThrow('is not a read-fence config key');
		expect(() => mount({ tempRoots: true })).toThrow('is not a read-fence config key');
		expect(() => mount({ dedupeWindowMs: -5 })).toThrow('non-negative');
	});
});

describe('the fence — enforce', () => {
	it('an UNLISTED read delegates to super unchanged for each of the eight methods — nothing logged, no probe beyond the resolve', async () => {
		const { fs, base, lines } = mount({ deny: DENY });
		await fs.ready();
		lines.length = 0;
		const run = invokers(fs, new AbortController().signal);
		const inside = (await fs.resolve('/work/f.txt')) as Target;
		for (const method of FENCE_METHODS) {
			base.calls.length = 0;
			const result = await run[method as keyof typeof run](inside);
			expect(result).toMatchObject({ name: method });
			expect(base.calls.filter((c) => c !== 'resolve')).toEqual([method]); // exactly the one delegation
		}
		expect(lines).toEqual([]);
	});

	it('every method on a LISTED path throws the explained error — the five content methods BEFORE any super read, stat/lstat/listDir after one probe that found it existing', async () => {
		const { fs, base, lines } = mount({ deny: FENCE_METHODS.map((m) => `/etc/${m}`) });
		await fs.ready();
		const run = invokers(fs, new AbortController().signal);
		for (const method of FENCE_METHODS) {
			const listed = (await fs.resolve(`/etc/${method}`)) as Target; // a distinct path per method: the deduper logs each one
			base.calls.length = 0;
			lines.length = 0;
			await expect(run[method as keyof typeof run](listed)).rejects.toSatisfy(refused);
			expect(JSON.parse(lines[0]?.line ?? '{}')).toMatchObject({ event: 'denied', method, deny: fs.deny.list() });
			expect(base.calls.filter((c) => c !== 'resolve')).toEqual(probes.includes(method) ? [method] : []);
		}
	});

	it('a metadata probe of an ABSENT listed path answers as absent under enforce, with a masked line: stat → undefined, lstat and listDir → the backend\'s not-found', async () => {
		const { fs, base, lines } = mount({ deny: DENY });
		await fs.ready();
		const run = invokers(fs, new AbortController().signal);
		for (const method of probes) {
			const absent = (await fs.resolve(`/absent/${method}`)) as Target; // a distinct path per probe: the deduper logs each one
			base.calls.length = 0;
			lines.length = 0;
			if (method === 'stat') await expect(run.stat(absent)).resolves.toBeUndefined(); // indistinguishable from absent — because it is
			else {
				const error = await run[method as 'lstat' | 'listDir'](absent).catch((e: unknown) => e);
				expect(error).toMatchObject({ code: 'FS_NOT_FOUND' }); // not the refusal
				expect(refused(error)).toBe(false);
			}
			expect(base.calls.filter((c) => c !== 'resolve')).toEqual([method]); // the one probe, nothing else
			expect(JSON.parse(lines[0]?.line ?? '{}')).toMatchObject({ event: 'masked', method, canonicalPath: `/absent/${method}`, scopeId: method === 'lstat' ? '/work' : null });
		}
	});

	it('a content method on an ABSENT listed path still refuses, before any read — existence is never probed for content', async () => {
		const { fs, base, lines } = mount({ deny: DENY });
		await fs.ready();
		base.calls.length = 0;
		lines.length = 0;
		await expect(fs.readText((await fs.resolve('/absent/secret')) as Target)).rejects.toSatisfy(refused);
		expect(base.calls.filter((c) => c !== 'resolve')).toEqual([]);
		expect(JSON.parse(lines[0]?.line ?? '{}')).toMatchObject({ event: 'denied', method: 'readText', canonicalPath: '/absent/secret' });
	});

	it('the refusal is the spec\'s sentence: the requested path, the resolved path, the list, where to remove an entry', async () => {
		const { fs } = mount({ deny: ['/etc/passwd'] });
		await fs.ready();
		const error = await fs.readText((await fs.resolve('/etc/../etc/passwd')) as Target).catch((e: unknown) => e);
		expect(String((error as Error).message)).toBe(
			'[read-fence] "/etc/../etc/passwd" (resolved as "/etc/passwd") is on the read-fence deny list. Denied paths: "/etc/passwd". Remove the entry under "deny" in the fs-read-fence row of the fs-read-guard bundle.',
		);
		await expect(fs.readText((await fs.resolve('/etc/passwd')) as Target)).rejects.toThrow('"/etc/passwd" is on the read-fence deny list');
		await expect(fs.lstat('/etc/passwd', undefined, new AbortController().signal)).rejects.toSatisfy(refused); // existing → the same four parts
		await expect(fs.listDir((await fs.resolve('/etc/passwd')) as Target)).rejects.toSatisfy(refused);
	});
});

	it('the refusal names the CONFIGURED spelling of the entry while the mount line and the log line carry the canonical one (macOS /etc/passwd → /private/etc/passwd)', async () => {
		class MacBase extends FakeBase {
			resolve(path: string, opts?: { cwd?: string }) {
				return super.resolve(path, opts).then((t) => ({ ...t, targetKey: t.targetKey.replace(/^\/etc\//, '/private/etc/') }));
			}
		}
		const lines: Line[] = [];
		const Fence = createFence({ SandboxedFileSystem: MacBase, FsError: FakeFsError });
		const fs = new Fence({ sandboxPolicy: { defaultMode: 'workspace-write', workspaceRoot: '/deploy' }, logger: { info: (line: string) => lines.push({ level: 'info', line }), warn: (line: string) => lines.push({ level: 'warn', line }) } }, { deny: ['/etc/passwd'] }) as unknown as Fence;
		await fs.ready();
		expect(fs.deny.list()).toEqual(['/private/etc/passwd']); // canonical: what is matched
		expect(lines[0]?.line).toContain('"deny":["/private/etc/passwd"]'); // canonical: the mount line
		const error = await fs.readText((await fs.resolve('/etc/passwd')) as Target).catch((e: unknown) => e);
		expect(String((error as Error).message)).toBe('[read-fence] "/etc/passwd" (resolved as "/private/etc/passwd") is on the read-fence deny list. Denied paths: "/etc/passwd". Remove the entry under "deny" in the fs-read-fence row of the fs-read-guard bundle.'); // configured: what the operator removes
		expect(JSON.parse(lines[1]!.line).deny).toEqual(['/private/etc/passwd']); // canonical: the log line
	});
describe('the fence — full access and audit', () => {
	it('a danger-full-access deployment default delegates everything unfenced and logs nothing — even the listed path', async () => {
		const { fs, base, lines } = mount({ deny: DENY }, { defaultMode: 'danger-full-access', workspaceRoot: '/deploy' });
		await fs.ready();
		lines.length = 0;
		const run = invokers(fs, new AbortController().signal);
		const listed = (await fs.resolve('/etc/passwd')) as Target;
		for (const method of FENCE_METHODS) {
			base.calls.length = 0;
			await run[method as keyof typeof run](listed);
			expect(base.calls.filter((c) => c !== 'resolve')).toEqual([method]); // no probe, no mask: the plain delegation
		}
		expect(lines).toEqual([]);
	});

	it('audit logs would-deny once, delegates every time, suppresses repeats, and reports the held count once the window passes', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const { fs, base, lines } = mount({ deny: ['/etc/passwd'], enforce: false, dedupeWindowMs: 60_000 });
		await fs.ready();
		expect(fs.enforce).toBe(false);
		lines.length = 0;
		const listed = (await fs.resolve('/etc/passwd')) as Target;
		for (let i = 0; i < 3; i += 1) expect(await fs.readText(listed)).toMatchObject({ name: 'readText' });
		expect(base.calls.filter((c) => c === 'readText')).toHaveLength(3); // delegated every time
		expect(lines).toHaveLength(1); // logged once
		expect(JSON.parse(lines[0]!.line)).toMatchObject({ event: 'would-deny', method: 'readText', canonicalPath: '/etc/passwd', scopeId: null, deny: ['/etc/passwd'] });
		vi.setSystemTime(Date.now() + 60_000);
		await fs.readText(listed);
		expect(lines).toHaveLength(2);
		expect(lines.map((l) => JSON.parse(l.line).suppressed)).toEqual([undefined, 2]); // the second line speaks for the two held
	});

	it('audit never masks: stat, lstat and listDir of a listed path log would-deny and delegate with the backend\'s answer', async () => {
		const { fs, base, lines } = mount({ deny: probes.map((m) => `/etc/${m}`), enforce: false }); // a distinct listed path per probe: the deduper logs each one
		await fs.ready();
		lines.length = 0;
		base.calls.length = 0;
		await expect(fs.stat((await fs.resolve('/etc/stat')) as Target)).resolves.toMatchObject({ name: 'stat' });
		await expect(fs.listDir((await fs.resolve('/etc/listDir')) as Target)).resolves.toMatchObject({ name: 'listDir' });
		await expect(fs.lstat('/etc/lstat', undefined, new AbortController().signal)).resolves.toMatchObject({ name: 'lstat' });
		expect(base.calls.filter((c) => c !== 'resolve')).toEqual(['stat', 'listDir', 'lstat']);
		expect(lines).toHaveLength(3);
		for (const line of lines) expect(JSON.parse(line.line)).toMatchObject({ event: 'would-deny' });
		expect(lines.map((l) => JSON.parse(l.line).method)).toEqual(['stat', 'listDir', 'lstat']);
	});
});

describe('the fence — the durable log line (the web host exports no plugin log)', () => {
	it('appends every emitted line to <dshHome>/logs/read-fence.jsonl: the mount line, then each refusal — one JSON object per line, deny only', async () => {
		const home = scratch();
		const { fs } = mount({ deny: ['/etc/passwd'] }, undefined, home);
		await fs.ready();
		await fs.readText((await fs.resolve('/etc/passwd')) as Target).catch(() => undefined);
		const file = join(home, 'logs', 'read-fence.jsonl');
		await vi.waitFor(() => expect(existsSync(file)).toBe(true));
		const linesOf = () => readFileSync(file, 'utf-8').trimEnd().split('\n');
		await vi.waitFor(() => expect(linesOf()).toHaveLength(2));
		const lines = linesOf();
		expect(lines[0]).toContain('[read-fence] mounted {"enforce":true');
		expect(lines[0]).toContain('"deny":["/etc/passwd"]');
		const refusedLine = JSON.parse(lines[1]!);
		expect(refusedLine).toMatchObject({ fence: 'read-fence', event: 'denied', method: 'readText', canonicalPath: '/etc/passwd', deny: ['/etc/passwd'] });
		expect('roots' in refusedLine).toBe(false);
	});

	it('honours logFile: an explicit path, or false for the logger alone; a bad value fails at mount', async () => {
		const home = scratch();
		const explicit = mount({ logFile: join(home, 'fence.jsonl') }, undefined, '/never');
		await explicit.fs.ready();
		await vi.waitFor(() => expect(existsSync(join(home, 'fence.jsonl'))).toBe(true));
		const off = mount({ logFile: false }, undefined, home);
		await off.fs.ready();
		await off.fs.readText((await off.fs.resolve('/etc/passwd')) as Target).catch(() => undefined);
		expect(existsSync(join(home, 'logs'))).toBe(false);
		expect(off.lines.length).toBeGreaterThan(0); // the logger still saw it
		expect(() => mount({ logFile: 42 })).toThrow('"logFile"');
	});
});

describe('the fence — through a proxy receiver (how cordis hands the service out)', () => {
	it('decides and delegates with a Proxy as `this` — no private field, nothing only the instance can see', async () => {
		const { fs, base } = mount({ deny: ['/etc/passwd'] });
		await fs.ready();
		const viaProxy = new Proxy(fs, {});
		base.calls.length = 0;
		await expect(viaProxy.stat((await viaProxy.resolve('/work/f.txt')) as Target)).resolves.toMatchObject({ name: 'stat' });
		expect(base.calls).toContain('stat');
		base.calls.length = 0;
		await expect(viaProxy.readText((await viaProxy.resolve('/etc/passwd')) as Target)).rejects.toSatisfy(refused);
		expect(base.calls.filter((c) => c !== 'resolve')).toEqual([]);
	});
});

describe('the fence — the factory', () => {
	it('needs exactly the backend and the error class; nothing else is injected', () => {
		const partial = (deps: Record<string, unknown>) => () => createFence(deps as unknown as Parameters<typeof createFence>[0]);
		expect(partial({ SandboxedFileSystem: FakeBase })).toThrow('FsError must be a function');
		expect(partial({ FsError: FakeFsError })).toThrow('SandboxedFileSystem must be a function');
		expect(typeof createFence({ SandboxedFileSystem: FakeBase, FsError: FakeFsError })).toBe('function');
	});
});