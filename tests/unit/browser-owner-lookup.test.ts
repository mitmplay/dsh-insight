/**
 * Wave 1 task 1.2-T — the owner lookup (ADR 2026-11-30 D2, The Grammar's
 * Third Door): GET /api/browser?ownerSessionId= answers THAT conversation's
 * glass(es); no match is a legal-empty list; no param keeps the list shape
 * byte-identical; two owners never cross-match (the born ADR's D4).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }));

vi.mock('$lib/server/browser/registry.js', () => ({
	browserRegistry: { list: listMock, open: vi.fn() }
}));

import { GET } from '../../src/routes/api/browser/+server';

const OWNERS = [
	{ id: 'g1', ownerSessionId: 'session-aaa' },
	{ id: 'g2', ownerSessionId: 'session-bbb' },
	{ id: 'g3', ownerSessionId: null }
];

const get = (query = '') => GET({ url: 'http://x/api/browser' + query });

beforeEach(() => {
	listMock.mockReset();
	listMock.mockReturnValue(OWNERS.map((o) => ({ port: 9222, ...o })));
});

describe('GET /api/browser?ownerSessionId= — the owner lookup', () => {
	it('a filter hit answers that owner’s glass, keeping the list shape', async () => {
		const res = get('?ownerSessionId=session-aaa');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.sessions).toHaveLength(1);
		expect(body.sessions[0].id).toBe('g1');
	});

	it('no owner match is a LEGAL-EMPTY list (born ADR pattern)', async () => {
		const res = get('?ownerSessionId=session-nobody');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ sessions: [] });
	});

	it('legacy sessions with null owner never match a filter', async () => {
		const res = get('?ownerSessionId=null');
		const body = await res.json();
		expect(body.sessions).toHaveLength(0);
	});

	it('two owners do not cross-match (born ADR D4)', async () => {
		const a = await (get('?ownerSessionId=session-aaa')).json();
		const b = await (get('?ownerSessionId=session-bbb')).json();
		expect(a.sessions.map((s: { id: string }) => s.id)).toEqual(['g1']);
		expect(b.sessions.map((s: { id: string }) => s.id)).toEqual(['g2']);
	});

	it('absent param keeps the full list byte-identical (shape pin)', async () => {
		const res = get();
		const body = await res.json();
		expect(body.sessions).toHaveLength(3);
		expect(body.sessions.map((s: { id: string }) => s.id)).toEqual(['g1', 'g2', 'g3']);
	});
});
