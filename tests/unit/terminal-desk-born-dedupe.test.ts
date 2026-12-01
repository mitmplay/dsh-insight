/**
 * terminal-desk-born-dedupe — The Desk That Opens Itself (ADR 2026-11-29), task 2.2.
 * happy-dom, mount + flushSync, a FakeEventSource for the hub, a fetch double
 * whose /api/terminal probe can be HELD so a live session-born frame lands
 * while the rebuild ladder is still running (restoring === true).
 *  - AC7: a restored desk that adopts the newborn through the ladder AND
 *    receives its live frame mid-restore ends with exactly ONE tab for it
 *    (pendingBorn flush + the sessionId dedupe);
 *  - the VIRGIN desk (no mirror — the panel a wire birth opens): it mounts
 *    AFTER the hub fanned the birth out, so only the ladder's list() sweep can
 *    adopt the newborn; one tab, no stray self-open shell beside it;
 *  - control: a virgin desk with no orphan keeps today's one fresh self-open row.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetStreamHubForTests } from '../../src/lib/services/terminal/stream-hub.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';

/** The floor wire's EventSource (ADR-0088 D1): unnamed data lines routed by
 *  the channel tag — onmessage/onerror only, URL-tagged so the wire is findable. */
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	readonly url: string;
	closed = false;
	onmessage: ((e: { data: string }) => void) | null = null;
	onerror: ((e: unknown) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	/** Fire ONE floor wire frame on the given channel. */
	frame(channel: string, data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel, data }) });
	}
	close(): void {
		this.closed = true;
	}
}

class FakeResizeObserver {
	observe(): void {}
	disconnect(): void {}
}

type FetchRoute = (url: string, init?: RequestInit) => Promise<Response> | undefined;
type ListSession = { id: string; exited: boolean; deskIntent?: string };
type Mirror = { tabs: Array<{ sessionIds: string[] }>; selectedTab: number };

let fetchRoute: FetchRoute = () => undefined;
let mintCalls = 0;
const reattachCalls: string[] = [];
let mirrors: Mirror[] = [];
let deskRef: unknown = null;
// The desk's component tree compiles on first import (3-4 s under vite):
// hoisted into beforeAll so compile time is never charged to a test's budget.
let Host: typeof import('./TerminalDeskHost.svelte').default;

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

async function tick(ms = 10): Promise<void> {
	await new Promise((r) => setTimeout(r, ms));
}

/** The registry probe: answers `list` once `gate` (if any) resolves. */
function route(list: ListSession[], gate: Promise<void> | null): FetchRoute {
	return (url, init) => {
		if (url === '/api/terminal' && !init) {
			return (async () => {
				if (gate) await gate;
				return jsonResponse({ enabled: true, sessions: list });
			})();
		}
		if (url === '/api/terminal' && init) {
			mintCalls++;
			return Promise.resolve(jsonResponse({ sessionId: 't-minted', token: 'tk-minted', totalBytes: 0 }));
		}
		if (url.includes('/reattach')) {
			reattachCalls.push(url);
			return Promise.resolve(jsonResponse({ token: 'healed-tok', fromByte: 0 }));
		}
		if (url.includes('/send')) return Promise.resolve(jsonResponse({ ok: true }));
		return Promise.resolve(jsonResponse({}));
	};
}

async function mountDesk(restored: Mirror | null): Promise<{ target: HTMLElement; cleanup: () => void }> {
	FakeEventSource.instances = [];
	mirrors = [];
	const target = document.body.appendChild(document.createElement('div'));
	const app = mount(Host, {
		target,
		props: {
			register: (d: unknown) => { deskRef = d; },
			onShellExit: () => undefined,
			restored,
			onMirror: (m: Mirror) => mirrors.push(m)
		}
	});
	flushSync();
	await tick();
	flushSync();
	return { target, cleanup: () => { unmount(app); target.remove(); } };
}

/** Fire a live session-born on the hub's latest (live) source. */
function bornFrom(payload: Record<string, unknown>): void {
	const live = FakeEventSource.instances.filter((s) => s.url.includes('/api/floor/stream') && !s.closed);
	const es = live[live.length - 1];
	if (!es) throw new Error('no live hub EventSource');
	es.frame('terminal', { event: 'session-born', ...payload });
}

function tabCount(target: HTMLElement): number {
	return target.querySelectorAll('[data-testid^="terminal-tab-button-"]').length;
}

function lastMirror(): Mirror {
	const m = mirrors[mirrors.length - 1];
	if (!m) throw new Error('the desk published no mirror');
	return m;
}

const BORN = { sessionId: 't-9', deskIntent: 'new-tab', baton: { holder: 'automation', holderId: 'probe', since: 1 } };

beforeAll(async () => {
	Host = (await import('./TerminalDeskHost.svelte')).default;
});

beforeEach(() => {
	resetStreamHubForTests();
	FakeEventSource.instances = [];
	mintCalls = 0;
	reattachCalls.length = 0;
	mirrors = [];
	deskRef = null;
	vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);
	vi.stubGlobal('ResizeObserver', FakeResizeObserver as unknown as typeof ResizeObserver);
	vi.stubGlobal('fetch', vi.fn((url: string | URL | Request, init?: RequestInit) => fetchRoute(String(url), init)));
});

afterEach(() => {
	vi.unstubAllGlobals();
	resetStreamHubForTests();
	resetFloorStreamHubForTests();
	document.body.innerHTML = '';
});

describe('TerminalDesk — a wire-born tab is adopted exactly once (ADR 2026-11-29)', () => {
	it('AC7: restored desk, live frame DURING restoring ⇒ the ladder\'s adoption and the held frame collapse to ONE tab', async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		fetchRoute = route([{ id: 'sh-1', exited: false }, { id: 't-9', exited: false, deskIntent: 'new-tab' }], gate);
		const h = await mountDesk({ tabs: [{ sessionIds: ['sh-1'] }], selectedTab: 0 });
		// restoring is true: no tab rendered yet, the probe is held
		expect(tabCount(h.target)).toBe(0);
		// the live frame lands mid-restore ⇒ held in pendingBorn
		bornFrom(BORN);
		flushSync();
		expect(tabCount(h.target)).toBe(0);
		release();
		await tick();
		flushSync();
		await tick();
		flushSync();
		// sh-1 (remembered) + t-9 ONCE — the dedupe dropped the held frame
		expect(tabCount(h.target)).toBe(2);
		expect(lastMirror().tabs.map((t) => t.sessionIds)).toEqual([['sh-1'], ['t-9']]);
		expect(mintCalls).toBe(0);
		h.cleanup();
	});

	it('a VIRGIN desk (no mirror) adopts the registry\'s intent-carrying newborn through the ladder — ONE tab, no stray self-open shell', async () => {
		fetchRoute = route([{ id: 't-9', exited: false, deskIntent: 'new-tab' }], null);
		const h = await mountDesk(null);
		await tick();
		flushSync();
		await tick();
		flushSync();
		expect(tabCount(h.target)).toBe(1);
		expect(lastMirror().tabs.map((t) => t.sessionIds)).toEqual([['t-9']]);
		expect(mintCalls).toBe(0); // the newborn is shown; no second, unrelated shell is minted
		// DISPLAY-FIRST (Headless Split D3): the newborn is adopted with token '' —
		// never reattached, so the minting agent keeps the write baton
		expect(reattachCalls).toEqual([]);
		h.cleanup();
	});

	it('a VIRGIN desk picks the INTENT-CARRYING newborn over an older live headless session (not "the first live")', async () => {
		fetchRoute = route([{ id: 't-1', exited: false }, { id: 't-9', exited: false, deskIntent: 'new-tab' }], null);
		const h = await mountDesk(null);
		await tick();
		flushSync();
		await tick();
		flushSync();
		expect(tabCount(h.target)).toBe(1);
		expect(lastMirror().tabs.map((t) => t.sessionIds)).toEqual([['t-9']]); // the birth that asked to be shown
		expect(reattachCalls.filter((u) => u.includes('t-9'))).toEqual([]);
		expect(mintCalls).toBe(0);
		h.cleanup();
	});

	it('control: a virgin desk with NO orphan keeps today\'s behavior — ONE fresh self-open row', async () => {
		fetchRoute = route([], null);
		const h = await mountDesk(null);
		await tick();
		flushSync();
		await tick();
		flushSync();
		expect(tabCount(h.target)).toBe(1);
		expect(mintCalls).toBe(1);
		expect(lastMirror().tabs.map((t) => t.sessionIds)).toEqual([['t-minted']]);
		h.cleanup();
	});
});
