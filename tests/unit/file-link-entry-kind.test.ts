/** ADR-0155 The Folder Link D2 — the kind gate: `workspaceEntryKind` reads the
 *  host entry's `type` ('file' | 'directory', null for 'other' / absent /
 *  refused) and `resolveFileLinkTarget` returns the kind the probe reported. */
import { describe, expect, it, vi } from 'vitest';
import {
	resolveFileLinkTarget,
	workspaceEntryKind,
	workspaceFileExists
} from '../../src/lib/utils/file-link';

function tree(entries: { name: string; type: string }[] | null, status = 200) {
	return vi.fn(async () => {
		if (status !== 200) return new Response('nope', { status });
		return new Response(JSON.stringify({ ok: true, listing: { entries: entries ?? [] } }), { status: 200 });
	}) as unknown as typeof fetch;
}

describe('workspaceEntryKind (ADR-0155 D2)', () => {
	it('a) a directory entry → directory', async () => {
		await expect(workspaceEntryKind('s1', 'dev/specs/x', tree([{ name: 'x', type: 'directory' }]))).resolves.toBe('directory');
	});
	it('b) a file entry → file', async () => {
		await expect(workspaceEntryKind('s1', 'src/a.ts', tree([{ name: 'a.ts', type: 'file' }]))).resolves.toBe('file');
	});
	it("c) an 'other' entry (socket) → null, and the boolean wrapper says false", async () => {
		const fetchImpl = tree([{ name: 'sock', type: 'other' }]);
		await expect(workspaceEntryKind('s1', 'run/sock', fetchImpl)).resolves.toBeNull();
		await expect(workspaceFileExists('s1', 'run/sock', fetchImpl)).resolves.toBe(false);
	});
	it('d) name absent → null', async () => {
		await expect(workspaceEntryKind('s1', 'src/missing.ts', tree([{ name: 'other.ts', type: 'file' }]))).resolves.toBeNull();
	});
	it('e) non-OK response → null; empty and .. paths → null with no fetch', async () => {
		await expect(workspaceEntryKind('s1', 'src/a.ts', tree(null, 404))).resolves.toBeNull();
		const fetchImpl = tree([{ name: 'a.ts', type: 'file' }]);
		await expect(workspaceEntryKind('s1', '', fetchImpl)).resolves.toBeNull();
		await expect(workspaceEntryKind('s1', '../a.ts', fetchImpl)).resolves.toBeNull();
		expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
	});
});

describe('resolveFileLinkTarget reports the probed kind', () => {
	it("f) a directory candidate → { path, kind: 'directory' }; the deep-fallback candidate reports THAT candidate's kind", async () => {
		const dirProbe = vi.fn(async (_s: string, p: string): Promise<'file' | 'directory' | null> =>
			p === 'dev/specs' ? 'directory' : null);
		expect(await resolveFileLinkTarget('s1', 'dev/specs', null, dirProbe)).toEqual({ path: 'dev/specs', kind: 'directory' });
		const kinds: Record<string, 'file' | 'directory'> = { 'notes/d': 'file', 'deepseek-insight/dev/specs': 'directory' };
		const fallbackProbe = vi.fn(async (_s: string, p: string): Promise<'file' | 'directory' | null> => kinds[p] ?? null);
		const listRoot = vi.fn(async () => ['notes', 'deepseek-insight']);
		expect(await resolveFileLinkTarget('s1', 'dev/specs', null, fallbackProbe, listRoot)).toEqual({
			path: 'deepseek-insight/dev/specs',
			kind: 'directory'
		});
		expect(listRoot).toHaveBeenCalledTimes(1);
	});
	it('g) a file candidate still → kind: file', async () => {
		const probe = vi.fn(async (_s: string, p: string): Promise<'file' | 'directory' | null> => (p === 'README.md' ? 'file' : null));
		expect(await resolveFileLinkTarget('s1', 'README.md', null, probe)).toEqual({ path: 'README.md', kind: 'file' });
	});
});
