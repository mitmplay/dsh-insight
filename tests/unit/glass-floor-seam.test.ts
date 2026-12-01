import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

import * as urlSeam from '../../.agents/skills/glass-url/scripts/_connect.mjs';
import * as dsiSeam from '../../.agents/skills/glass-dsi/scripts/_connect.mjs';

const { floorFromStamp, resolveDsiBase, resolveOrSummon, summonGlass, isFloorTab, pickSession } = urlSeam;

// Type-only shims: the .mjs default params (fetch, identity=undefined) infer
// non-test-friendly types; cast call-site opts instead of touching the shared script.
type ResolveOpts = NonNullable<Parameters<typeof resolveOrSummon>[0]>;
const opts = (o: Record<string, unknown>) => o as unknown as ResolveOpts;
const registry = (sessions: Array<Record<string, unknown>>): Response =>
	new Response(JSON.stringify({ sessions }), { headers: { 'content-type': 'application/json' } });
const jsonRes = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

// ── Task 1.1-T — floorFromStamp: the stamp is the ONLY source (ADR-0089 D2) ──
describe('floorFromStamp', () => {
	const die = (m: string) => { throw new Error(m); };
	it('stamp wins verbatim (trailing slash stripped)', () => {
		expect(floorFromStamp({ env: { DSI_UI: 'http://127.0.0.1:9000/' }, dieFn: die })).toBe('http://127.0.0.1:9000');
	});
	it('unset stamp dies LOUD naming DSI_UI and the fix', () => {
		const msg = (() => { try { floorFromStamp({ env: {}, dieFn: die }); return ''; } catch (e) { return (e as Error).message; } })();
		expect(msg).toContain('DSI_UI');
		expect(msg).toContain('export DSI_UI');
	});
	it('non-http stamp dies the same way', () => {
		const msg = (() => { try { floorFromStamp({ env: { DSI_UI: 'garbage' }, dieFn: die }); return ''; } catch (e) { return (e as Error).message; } })();
		expect(msg).toContain('DSI_UI');
	});
	it('unset stamp: NO fetch occurs — die fires before any network call', async () => {
		const fetched: string[] = [];
		const fetchImpl = (async (input: RequestInfo | URL) => { fetched.push(String(input)); return registry([]); }) as typeof fetch;
		const msg = await resolveDsiBase({ env: {}, fetchImpl, dieFn: (m: string) => { throw new Error(m); } } as never).catch((e: Error) => e.message);
		expect(msg).toContain('DSI_UI');
		expect(fetched).toEqual([]);
	});
});

describe('resolveDsiBase', () => {
	it('fetches ONLY the stamped base, exactly once', async () => {
		const fetched: string[] = [];
		const fetchImpl = (async (input: RequestInfo | URL) => {
			fetched.push(String(input));
			return registry([{ id: 's', port: 9, ownerSessionId: null }]);
		}) as typeof fetch;
		const v = await resolveDsiBase({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, dieFn: (m: string) => { throw new Error(m); } } as never);
		expect(v.base).toBe('http://127.0.0.1:9000');
		expect(fetched).toEqual(['http://127.0.0.1:9000/api/browser']);
	});
	it('stamped floor down — dies loud naming the stamp, no other base ever dialed', async () => {
		const fetched: string[] = [];
		const fetchImpl = (async (input: RequestInfo | URL) => { fetched.push(String(input)); throw new Error('down'); }) as typeof fetch;
		const msg = await resolveDsiBase({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, dieFn: (m: string) => { throw new Error(m); } } as never).catch((e: Error) => e.message);
		expect(msg).toContain('DSI_UI');
		expect(msg).toContain('9000');
		expect(fetched).toEqual(['http://127.0.0.1:9000/api/browser']);
	});
});

// ── Task 1.2-T — the self-summon decision tree (ADR-0089 D5) ──
const ownedListing = () => [{ id: 'mine', port: 9401, ownerSessionId: 'me', createdAt: '2026-12-01T10:00:00Z', panelAttached: true, visibility: 'live' }];

describe('resolveOrSummon', () => {
	it('owned glass exists — ZERO POSTs, straight adoption', async () => {
		const calls: Array<{ method: string; url: string }> = [];
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ method: init?.method ?? 'GET', url: String(input) });
			return registry(ownedListing());
		}) as typeof fetch;
		const v = await resolveOrSummon(opts({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, identity: 'me', pickSessionFn: pickSession, settleMs: 0 }));
		expect(v.session.id).toBe('mine');
		expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
	});

	it('no glass — exactly ONE POST then ONE GET, POST body carries the identity', async () => {
		const calls: Array<{ method: string; url: string; body?: string }> = [];
		let posted = false;
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (init?.method === 'POST') {
				posted = true;
				calls.push({ method: 'POST', url, body: String(init.body) });
				return jsonRes({ id: 'new', port: 9402, ownerSessionId: 'me', panelAttached: true, visibility: 'unattached' });
			}
			calls.push({ method: 'GET', url });
			// pre-list: empty; post-birth re-list: the new glass
			if (posted) return registry([{ id: 'new', port: 9402, ownerSessionId: 'me', createdAt: '2026-12-01T10:01:00Z', panelAttached: true, visibility: 'live' }]);
			return registry([]);
		}) as typeof fetch;
		const v = await resolveOrSummon(opts({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, identity: 'me', pickSessionFn: pickSession, settleMs: 0 }));
		expect(v.session.id).toBe('new');
		expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
		expect(JSON.parse(calls[1].body ?? '{}')).toEqual({ ownerSessionId: 'me' });
	});

	it('birth receipt panelAttached:false — dies LOUD naming DSI_UI and panelAttached, no re-list', async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push((init?.method ?? 'GET') + ' ' + String(input));
			if (init?.method === 'POST') return jsonRes({ id: 'orphan', port: 9403, ownerSessionId: 'me', panelAttached: false, visibility: 'unverified' });
			return registry([]);
		}) as typeof fetch;
		const msg = await resolveOrSummon(opts({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, identity: 'me', pickSessionFn: pickSession, settleMs: 0, dieFn: (m: string) => { throw new Error(m); } })).catch((e: Error) => e.message);
		expect(msg).toContain('DSI_UI');
		expect(msg).toContain('panelAttached');
		expect(calls.filter((c) => c.startsWith('GET')).length).toBe(1); // pre-list only — the receipt already convicted
	});

	it('re-list visibility:"unverified" — dies LOUD the same way', async () => {
		let posted = false;
		const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
			if (init?.method === 'POST') { posted = true; return jsonRes({ id: 'new', panelAttached: true }); }
			if (posted) return registry([{ id: 'new', port: 9404, ownerSessionId: 'me', createdAt: '2026-12-01T10:02:00Z', panelAttached: false, visibility: 'unverified' }]);
			return registry([]);
		}) as typeof fetch;
		const msg = await resolveOrSummon(opts({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, identity: 'me', pickSessionFn: pickSession, settleMs: 0, dieFn: (m: string) => { throw new Error(m); } })).catch((e: Error) => e.message);
		expect(msg).toContain('DSI_UI');
		expect(msg).toContain('panelAttached');
	});

	it('summonGlass with no identity in the POST body never happens — identity-less empty match dies instead', async () => {
		const fetchImpl = (async () => registry([])) as typeof fetch;
		const msg = await resolveOrSummon(opts({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, identity: undefined, pickSessionFn: pickSession, settleMs: 0, dieFn: (m: string) => { throw new Error(m); } })).catch((e: Error) => e.message);
		expect(msg).toContain('--owner-session');
	});
});

describe('isFloorTab (origin compare, unchanged)', () => {
	it('same origin (any path) = floor tab', () => {
		expect(isFloorTab('http://127.0.0.1:9000/some/path?x=1', 'http://127.0.0.1:9000')).toBe(true);
	});
	it('different port = foreign tab', () => {
		expect(isFloorTab('http://127.0.0.1:9001/', 'http://127.0.0.1:9000')).toBe(false);
	});
	it('junk url is never a floor tab', () => {
		expect(isFloorTab('about:blank', 'http://127.0.0.1:9000')).toBe(false);
	});
});

// ── Task 1.3-T — shape parity: the glass-dsi copy decides identically ──
describe('glass-dsi shape parity (Floor Seam D3)', () => {
	it('both copies export the SAME named seam', () => {
		expect(Object.keys(dsiSeam).sort()).toEqual(Object.keys(urlSeam).sort());
	});
	it('floorFromStamp decides identically on identical inputs', () => {
		const die = (m: string) => { throw new Error(m); };
		expect(dsiSeam.floorFromStamp({ env: { DSI_UI: 'http://127.0.0.1:9000' }, dieFn: die }))
			.toBe(urlSeam.floorFromStamp({ env: { DSI_UI: 'http://127.0.0.1:9000' }, dieFn: die }));
		const dieMsg = (fn: () => unknown) => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };
		expect(dieMsg(() => dsiSeam.floorFromStamp({ env: {}, dieFn: die }))).toBe(dieMsg(() => urlSeam.floorFromStamp({ env: {}, dieFn: die })));
	});
	it('resolveOrSummon decides identically: one POST then one GET on both copies', async () => {
		for (const seam of [urlSeam, dsiSeam]) {
			const calls: string[] = [];
			let posted = false;
			const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
				if (init?.method === 'POST') { posted = true; calls.push('POST'); return jsonRes({ id: 'new', panelAttached: true }); }
				calls.push('GET');
				if (posted) return registry([{ id: 'new', port: 9405, ownerSessionId: 'me', createdAt: '2026-12-01T10:03:00Z', panelAttached: true, visibility: 'live' }]);
				return registry([]);
			}) as typeof fetch;
			const v = await seam.resolveOrSummon(opts({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, identity: 'me', pickSessionFn: seam.pickSession, settleMs: 0 }));
			expect(v.session.id).toBe('new');
			expect(calls).toEqual(['GET', 'POST', 'GET']);
		}
	});
	it('unheld receipt dies identically on both copies', async () => {
		const dieMsg = async (seam: typeof urlSeam) => {
			const fetchImpl = (async (_i: RequestInfo | URL, init?: RequestInit) =>
				init?.method === 'POST' ? jsonRes({ panelAttached: false, visibility: 'unverified' }) : registry([])
			) as typeof fetch;
			return seam.resolveOrSummon(opts({ env: { DSI_UI: 'http://127.0.0.1:9000' }, fetchImpl, identity: 'me', pickSessionFn: seam.pickSession, settleMs: 0, dieFn: (m: string) => { throw new Error(m); } })).catch((e: Error) => e.message);
		};
		expect(await dieMsg(dsiSeam)).toBe(await dieMsg(urlSeam));
	});
});

// ── Task 1.4-C pins — the literal ban, now comments included (no literals at all) ──
describe('literal ban across glass-url + glass-dsi scripts', () => {
	const files = [
		'.agents/skills/glass-url/scripts/_connect.mjs',
		'.agents/skills/glass-url/scripts/glass-url.mjs',
		'.agents/skills/glass-dsi/scripts/_connect.mjs',
		'.agents/skills/glass-dsi/scripts/glass.mjs',
	];
	const banned = /\b(5174|5175|5210|5274|52\d\d)\b/;
	it('no floor-port literal survives anywhere — code, comment, or recipe', () => {
		for (const f of files) {
			const src = readFileSync(f, 'utf-8');
			const offenders = src.split('\n').map((l, i) => ({ l, i })).filter((x) => banned.test(x.l));
			expect(offenders.map((x) => f + ':' + (x.i + 1) + ' ' + x.l.trim()), f).toEqual([]);
		}
	});
	it('the summon lives in the driver, not in prose: no wire recipe text remains in the connectors', () => {
		for (const f of ['.agents/skills/glass-url/scripts/_connect.mjs', '.agents/skills/glass-dsi/scripts/_connect.mjs']) {
			const src = readFileSync(f, 'utf-8');
			expect(src).not.toContain('two-call');
			expect(src).not.toContain('DEFAULT_FLOOR_BASES');
			expect(src).not.toContain('discoveredFloorPorts');
			expect(src).toContain('export async function summonGlass');
			expect(src).toContain('export function floorFromStamp');
		}
	});
	it('connect returns base in both copies', () => {
		for (const f of ['.agents/skills/glass-url/scripts/_connect.mjs', '.agents/skills/glass-dsi/scripts/_connect.mjs']) {
			expect(readFileSync(f, 'utf-8')).toContain('ctx: browser.contexts()[0], base }');
		}
	});
});
