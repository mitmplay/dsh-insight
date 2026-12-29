import { describe, expect, it, vi } from 'vitest';
import {
	decodePercentPath,
	resolveFileLinkTarget,
	workspaceFileExists
} from '../../src/lib/utils/file-link';

// ADR-0151 The Second Spelling — the resolver tries the path as written
// first and the percent-decoded spelling second, through the same two
// stages (classic candidates, then the deep fallback). All cases inject
// `exists`/`listRoot` doubles — the same idiom as file-link-shapes.test.ts.
const ROOT = '/Users/wharsojo/agentic-ai';
// The RCA's exact encoded href (session afc4b51d, seq 132) and its real name.
const ENCODED =
	'deepseek-insight/dev/kb/releases/2026-12-25%20-%20The%20Deprecated%20Dial%20—%20DSH%200.3.0-rc.4%20to%200.4.0-alpha.1%2C%20One%20Deleted%20Method%2C%20Two%20Months%20of%20Warning%2C%20and%20a%20Checklist%20That%20Could%20Not%20See%20It.md';
const DECODED =
	'deepseek-insight/dev/kb/releases/2026-12-25 - The Deprecated Dial — DSH 0.3.0-rc.4 to 0.4.0-alpha.1, One Deleted Method, Two Months of Warning, and a Checklist That Could Not See It.md';

const calls = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls.map((c) => c[1]);

describe('decodePercentPath (ADR-0151 D3 admission)', () => {
	it('admits a percent-encoded path and returns the decoded spelling', () => {
		expect(decodePercentPath(ENCODED)).toBe(DECODED);
		expect(decodePercentPath('notes/space%20name.txt')).toBe('notes/space name.txt');
	});
	it('returns null without a % or when decoding changes nothing', () => {
		expect(decodePercentPath('notes/plain.txt')).toBeNull();
		expect(decodePercentPath('a%41b')).toBe('aAb'); // decodes and differs → admitted
	});
	it('returns null on a stray % (decodeURIComponent throws) without throwing', () => {
		expect(decodePercentPath('a%zz.md')).toBeNull();
		expect(decodePercentPath('100%.md')).toBeNull();
	});
	it('returns null when the decoded spelling is an escape, a scheme or //', () => {
		expect(decodePercentPath('%2E%2E/secret.md')).toBeNull();
		expect(decodePercentPath('%2F%2Fevil.com/x')).toBeNull();
		expect(decodePercentPath('%6Aavascript%3Aalert(1)')).toBeNull();
		expect(decodePercentPath('%2Fapi%2Fdsh%2Fx')).toBeNull();
	});
});

describe('resolveFileLinkTarget — the second spelling (ADR-0151 D1–D3)', () => {
	it('a) the RCA-encoded href resolves to the DECODED path and that path is returned', async () => {
		const exists = vi.fn(async (_sid: string, p: string): Promise<'file' | null> => (p === DECODED ? 'file' : null));
		const target = await resolveFileLinkTarget('s1', ENCODED, ROOT, exists, vi.fn(async () => []));
		expect(target).toEqual({ path: DECODED, kind: 'file' });
		expect(exists).toHaveBeenCalledWith('s1', DECODED);
	});

	it('b) raw-first: a literal-%20 filename that exists raw wins and the decoded twin is never probed', async () => {
		const exists = vi.fn(async (_sid: string, p: string): Promise<'file' | null> => (p === 'notes/a%20b.md' ? 'file' : null));
		const target = await resolveFileLinkTarget('s1', 'notes/a%20b.md', ROOT, exists, vi.fn(async () => []));
		expect(target).toEqual({ path: 'notes/a%20b.md', kind: 'file' });
		expect(calls(exists)).toEqual(['notes/a%20b.md']);
		expect(calls(exists)).not.toContain('notes/a b.md');
	});

	it('c) %2E%2E/secret.md → the decoded spelling is refused, exists never sees a .. path, result null', async () => {
		const exists = vi.fn(async (): Promise<null> => null);
		const target = await resolveFileLinkTarget('s1', '%2E%2E/secret.md', ROOT, exists, vi.fn(async () => []));
		expect(target).toBeNull();
		expect(calls(exists).some((p) => typeof p === 'string' && p.includes('..'))).toBe(false);
		expect(decodePercentPath('%2E%2E/secret.md')).toBeNull();
	});

	it('d) a stray % (a%zz.md, 100%.md) never throws and the raw spelling is probed as today', async () => {
		for (const raw of ['a%zz.md', '100%.md']) {
			const exists = vi.fn(async (): Promise<null> => null);
			const target = await resolveFileLinkTarget('s1', raw, ROOT, exists, vi.fn(async () => []));
			expect(target).toBeNull();
			expect(calls(exists)).toEqual([raw]);
		}
	});

	it('e) an encoded scheme or // (%2F%2Fevil.com/x, %6Aavascript%3Aalert(1), %2Fapi%2Fdsh%2Fx) has no second spelling', async () => {
		for (const raw of ['%2F%2Fevil.com/x', '%6Aavascript%3Aalert(1)', '%2Fapi%2Fdsh%2Fx']) {
			const exists = vi.fn(async (): Promise<null> => null);
			const target = await resolveFileLinkTarget('s1', raw, ROOT, exists, vi.fn(async () => []));
			expect(target).toBeNull();
			expect(calls(exists)).toEqual([raw]);
		}
	});

	it('f) bare dev%2Fkb%2Fx.md is found by the deep fallback under deepseek-insight/ with listRoot called exactly once', async () => {
		const exists = vi.fn(async (_sid: string, p: string): Promise<'file' | null> => (p === 'deepseek-insight/dev/kb/x.md' ? 'file' : null));
		const listRoot = vi.fn(async () => ['deepseek-insight', 'other-repo', 'notes']);
		const target = await resolveFileLinkTarget('s1', 'dev%2Fkb%2Fx.md', ROOT, exists, listRoot);
		expect(target).toEqual({ path: 'deepseek-insight/dev/kb/x.md', kind: 'file' });
		expect(listRoot).toHaveBeenCalledTimes(1);
		// the decoded spelling's classic probes run first (ADR-0151 D2), the fallback lands last
		expect(calls(exists).at(-1)).toBe('deepseek-insight/dev/kb/x.md');
	});

	it('g) the gate stays literal: workspaceFileExists(s, a%20b.md) against a listing holding a b.md → false', async () => {
		const fetchImpl = vi.fn(async () =>
			new Response(JSON.stringify({ ok: true, listing: { entries: [{ name: 'a b.md', type: 'file' }] } }), {
				status: 200
			})
		);
		await expect(workspaceFileExists('s', 'a%20b.md', fetchImpl as unknown as typeof fetch)).resolves.toBe(false);
	});

	it('h) a %-free path yields the SAME exists call list as before the change (3 classic probes in the Fullpath Bow order, then fallback)', async () => {
		// The 58 raw links: resolution strips the root prefix → probes [resolved, as-is], then the deep fallback.
		const REL = 'dev/architectural-decission/2026-10/2026-10-10 - ADR-0023.md';
		const PATH_C = '/Users/wharsojo/agentic-ai/' + REL;
		const exists = vi.fn(async (): Promise<null> => null);
		const listRoot = vi.fn(async () => ['deepseek-insight', 'other-repo', 'notes']);
		const target = await resolveFileLinkTarget('s1', PATH_C, '~/' + 'agentic-ai', exists, listRoot);
		expect(target).toBeNull();
		expect(calls(exists)).toEqual([
			REL, // resolved (root prefix stripped)
			'architectural-decission/2026-10/2026-10-10 - ADR-0023.md', // resolved minus its first segment
			PATH_C, // as-is
			'deepseek-insight/' + REL,
			'other-repo/' + REL,
			'notes/' + REL
		]);
		expect(listRoot).toHaveBeenCalledTimes(1);
	});

	it('i) %2520 double-encoded decodes to a different spelling (%20) and is admitted', async () => {
		const exists = vi.fn(async (_sid: string, p: string): Promise<'file' | null> => (p === 'notes/a%20b.md' ? 'file' : null));
		const target = await resolveFileLinkTarget('s1', 'notes/a%2520b.md', ROOT, exists, vi.fn(async () => []));
		expect(target).toEqual({ path: 'notes/a%20b.md', kind: 'file' });
		expect(decodePercentPath('notes/a%2520b.md')).toBe('notes/a%20b.md');
	});

	it('j) an encoded href with #L12 / :12 — lines ride through parseFileLinkHref unchanged and the decoded path still resolves', async () => {
		const { parseFileLinkHref } = await import('../../src/lib/utils/file-link');
		for (const [href, lines] of [
			['notes/space%20name.txt#L12', { start: 12, end: 12 }],
			['notes/space%20name.txt:12', { start: 12, end: 12 }]
		] as const) {
			const parsed = parseFileLinkHref(href);
			expect(parsed.lines).toEqual(lines);
			const exists = vi.fn(async (_sid: string, p: string): Promise<'file' | null> => (p === 'notes/space name.txt' ? 'file' : null));
			const target = await resolveFileLinkTarget('s1', parsed.path, ROOT, exists, vi.fn(async () => []));
			expect(target).toEqual({ path: 'notes/space name.txt', kind: 'file' });
		}
	});

	it('k) both spellings refuse → null (the honest drop stands)', async () => {
		const exists = vi.fn(async (): Promise<null> => null);
		const target = await resolveFileLinkTarget('s1', 'notes/space%20name.txt', ROOT, exists, vi.fn(async () => []));
		expect(target).toBeNull();
		expect(calls(exists)).toEqual(['notes/space%20name.txt', 'notes/space name.txt']);
	});

	it('l) a %-free path has a single spelling: decoded === null, no extra probe', async () => {
		expect(decodePercentPath('notes/plain.txt')).toBeNull();
		const exists = vi.fn(async (): Promise<null> => null);
		await resolveFileLinkTarget('s1', 'notes/plain.txt', ROOT, exists, vi.fn(async () => []));
		expect(calls(exists)).toEqual(['notes/plain.txt']);
	});
});
