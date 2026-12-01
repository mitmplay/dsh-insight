/**
 * page-born-opens-desk — The Desk That Opens Itself (ADR 2026-11-29), task 2.1-T.
 * Same harness conventions as page-coverage-wp2.test.ts (reactiveTestPage +
 * settle, stubbed fetch, stubbed EventSource). Pins the PAGE-level open rule:
 *  - AC4 (D3): no terminal panel + a session-born carrying deskIntent ⇒
 *    addPanelFromSidebar({ kind: 'terminal', action }) ONCE (no afterSessionId)
 *    and a terminal panel appears;
 *  - AC5 (D3, mounted desk): the same frame with a desk MOUNTED ⇒ the door is
 *    NOT called and NOTHING is minted — the desk's own born listener adopts
 *    the session live (one tab). The spec's letter named a forward to
 *    applyTerminalDeskAction; that path is applyAction → mintSession() (a NEW
 *    session), the double tab the ADR forbids — see the completion notes;
 *  - AC6 (Headless Split D2): a frame with NO deskIntent ⇒ neither;
 *  - AC8: unmount closes the hub (zero live EventSources); remount opens one.
 * The page's hub source is births-only from floor mount: ids=[] + born=1 (AC1).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from '../../src/routes/+page.svelte';
import { reactiveTestPage } from '../stubs/app-state-shared.svelte';
import { resetPanelRegistryForTests } from '$lib/services/panels/panel-registry';
import { resetSpineFeedForTests } from '$lib/services/conversation/spine-feed.svelte';
import { resetStreamHubForTests } from '../../src/lib/services/terminal/stream-hub.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';

// Type the request loosely: the recorder must stay shape-agnostic.
const { addPanelCalls } = vi.hoisted(() => ({ addPanelCalls: [] as Array<Record<string, unknown>> }));
// The ONE door a panel walks through — wrapped, not replaced: the real floor
// still adds the panel; the recorder pins the request shape the page sends.
vi.mock('$lib/services/panels/panel-registry', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/services/panels/panel-registry')>();
	return {
		...actual,
		addPanelFromSidebar: (request: Record<string, unknown>) => {
			addPanelCalls.push(request);
			return actual.addPanelFromSidebar(request as never);
		}
	};
});

class StubEventSource {
	static instances: StubEventSource[] = [];
	url: string;
	closed = false;
	readyState = 1;
	onmessage: ((ev: { data: string }) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		StubEventSource.instances.push(this);
	}
	fire(channel: string, data: unknown): void {
		const cb = this.onmessage;
		if (!cb) return;
		try {
			// one unnamed floor data line: { channel, data } (ADR-0088 D1)
			cb({ data: JSON.stringify({ channel, data }) } as MessageEvent);
		} catch {
			/* happy-dom canvas ops can throw */
		}
	}
	close(): void {
		this.closed = true;
	}
}

const SESSION_ROW = {
	sessionId: 's-floor',
	title: 'Floor',
	agentPreset: null,
	running: false,
	blank: false,
	updatedAt: 0,
	workspace: '/ws/x',
	turns: null
};

let terminalSessions: Array<Record<string, unknown>> = [];
let mintCalls = 0;

function installFetch(): void {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? 'GET').toUpperCase();
			let body: unknown;
			if (url.includes('/permission') && method === 'GET') {
				body = { ok: true, permission: { current: 'workspace-write' } };
			} else if (url.includes('/api/dsh/sessions') && method === 'POST') {
				body = { ok: true, sessionId: 's-new', agentPreset: null };
			} else if (url.includes('/api/dsh/sessions')) {
				body = { ok: true, sessions: [SESSION_ROW], workspaces: [] };
			} else if (url.includes('/api/a2a')) {
				body = { ok: true, rows: [] };
			} else if (url.includes('/events')) {
				body = { ok: true, entries: [], lastSeq: -1, running: false };
			} else if (url.includes('/models')) {
				body = { ok: true, current: null };
			} else if (url.includes('/reattach')) {
				body = { ok: true, token: 'tk-1' };
			} else if (url.includes('/api/terminal') && method === 'POST') {
				mintCalls++; // a NEW session — the double-tab signature AC5 forbids
				body = { sessionId: 't-minted', token: 'tk-new' };
			} else if (url.includes('/api/terminal')) {
				body = { ok: true, enabled: true, sessions: terminalSessions };
			} else if (url.includes('/api/prompts')) {
				body = { ok: true, prompts: [] };
			} else if (url.includes('/api/skills')) {
				body = { ok: true, skills: [], categories: [] };
			} else if (url.includes('/api/plugins')) {
				body = { ok: true, plugins: [], marketplace: [] };
			} else if (url.includes('/api/config')) {
				body = { ok: true };
			} else {
				body = { ok: true, entries: [], hasMore: false };
			}
			return new Response(JSON.stringify(body), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		})
	);
}

async function settle(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

async function mountWith(
	panels: Array<Record<string, unknown>>
): Promise<{ target: HTMLElement; instance: Record<string, unknown> }> {
	localStorage.setItem(
		'dsi-panels',
		JSON.stringify({ panels, selectedPanelId: panels[0]?.id ?? null, panelWidth: 600, zoom: 1 })
	);
	const target = document.createElement('div');
	document.body.appendChild(target);
	reactiveTestPage.params = {};
	reactiveTestPage.url = new URL('http://dsi/');
	reactiveTestPage.data = {};
	const instance = mount(Page, { target }) as unknown as Record<string, unknown>;
	await settle();
	await settle();
	return { target, instance };
}

/** The page's terminal-hub sources (the ONE EventSource the hub owns). */
function hubSources(): StubEventSource[] {
	return StubEventSource.instances.filter((s) => s.url.includes('/api/floor/stream'));
}

/** The subs body a floor connection opened with. */
function subsOf(es: StubEventSource): Array<{ channel: string; payload?: Record<string, unknown> }> {
	const marker = 'subs=';
	const at = es.url.indexOf(marker);
	return JSON.parse(decodeURIComponent(es.url.slice(at + marker.length)));
}

/** The terminal-channel payload of a floor connection. */
function terminalSub(es: StubEventSource): { ids?: string[]; born?: boolean } | undefined {
	return subsOf(es).find((s) => s.channel === 'terminal')?.payload;
}

function liveSources(): StubEventSource[] {
	return StubEventSource.instances.filter((s) => !s.closed);
}

function storedKinds(): string[] {
	const raw = localStorage.getItem('dsi-panels');
	if (!raw) return [];
	const blob = JSON.parse(raw) as { panels?: Array<{ kind?: string }> };
	return (blob.panels ?? []).map((p) => p.kind ?? '');
}

const BORN = {
	sessionId: 't-9',
	deskIntent: 'new-tab',
	baton: { holder: 'automation', holderId: 'probe', since: 1 }
};

beforeEach(() => {
	installFetch();
	vi.stubGlobal('EventSource', StubEventSource);
	localStorage.clear();
	terminalSessions = [];
	mintCalls = 0;
	addPanelCalls.length = 0;
	StubEventSource.instances = [];
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	resetSpineFeedForTests();
	resetStreamHubForTests();
	resetFloorStreamHubForTests();
	resetPanelRegistryForTests();
	localStorage.clear();
	document.body.innerHTML = '';
});

describe('+page.svelte — The Desk That Opens Itself (ADR 2026-11-29 D1/D3)', () => {
	it('AC4: NO terminal panel + session-born with deskIntent ⇒ the door once ({kind:terminal, action}, no afterSessionId) ⇒ a terminal panel appears', async () => {
		terminalSessions = [{ id: 't-9', exited: false, deskIntent: 'new-tab', baton: BORN.baton }];
		const { target, instance } = await mountWith([]);
		// the page\'s own ear: ONE births-only hub source since floor mount (AC1)
		const hubs = hubSources();
		expect(hubs).toHaveLength(1);
		expect(hubs[0].url).toContain('/api/floor/stream?subs=');
		expect(terminalSub(hubs[0])).toMatchObject({ ids: [], born: true });
		expect(target.querySelector('[data-testid="panel-terminal"]')).toBeNull();
		hubs[0].fire('terminal', { event: 'session-born', ...BORN });
		await settle();
		await settle();
		expect(addPanelCalls).toStrictEqual([{ kind: 'terminal', action: 'new-tab' }]);
		expect(target.querySelector('[data-testid="panel-terminal"]')).not.toBeNull();
		expect(storedKinds()).toContain('terminal');
		unmount(instance);
	});

	it('AC5 (mounted desk): the same frame ⇒ the door NOT called and NO mint — the desk\'s own listener adopts; exactly one terminal panel stays', async () => {
		terminalSessions = [{ id: 'sh-1', exited: false }];
		const entry = [{ id: 'pt', kind: 'terminal', width: 600, desk: { tabs: [{ sessionIds: ['sh-1'] }], selectedTab: 0 } }];
		const { target, instance } = await mountWith(entry);
		await settle();
		expect(target.querySelector('[data-testid="panel-terminal"]')).not.toBeNull();
		const mintsBefore = mintCalls;
		const liveHub = hubSources()[hubSources().length - 1];
		expect(liveHub.closed).toBe(false);
		liveHub.fire('terminal', { event: 'session-born', ...BORN });
		await settle();
		await settle();
		expect(addPanelCalls).toEqual([]);
		// the forbidden forward (applyTerminalDeskAction → applyAction → mintSession) would land here
		expect(mintCalls).toBe(mintsBefore);
		expect(target.querySelectorAll('[data-testid="panel-terminal"]')).toHaveLength(1);
		unmount(instance);
	});

	it('AC6 (Headless Split D2): session-born with NO deskIntent ⇒ neither the door nor a panel', async () => {
		const { target, instance } = await mountWith([]);
		hubSources()[0].fire('terminal', { event: 'session-born', sessionId: 't-9' });
		await settle();
		expect(addPanelCalls).toEqual([]);
		expect(target.querySelector('[data-testid="panel-terminal"]')).toBeNull();
		unmount(instance);
	});

	it('AC8: unmount closes the hub (zero live EventSources); remount opens exactly one births-only source', async () => {
		const first = await mountWith([]);
		const firstHubs = hubSources();
		expect(firstHubs).toHaveLength(1);
		unmount(first.instance);
		await settle();
		expect(firstHubs.every((s) => s.closed)).toBe(true);
		expect(liveSources()).toHaveLength(0);
		const second = await mountWith([]);
		const live = hubSources().filter((s) => !s.closed);
		expect(live).toHaveLength(1);
		expect(live[0].url).toContain('/api/floor/stream?subs=');
		expect(terminalSub(live[0])).toMatchObject({ ids: [], born: true });
		unmount(second.instance);
	});
});
