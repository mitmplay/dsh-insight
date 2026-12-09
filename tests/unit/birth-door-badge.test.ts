/**
 * The Birth Mark (ADR-0104 D2) — the `bot` badge. Contract: the badge
 * renders `bot` for a set birthDoor and NOTHING for null/undefined; its
 * click never reaches the row (propagation stops, like RowJobBadge); and
 * through the real spine owner (SidebarSessions over a stubbed
 * /api/dsh/sessions) a bot-ops row with a door wears it while a bot-coder
 * row WITHOUT one — a hand-started session — wears none (the anti-goal).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BirthDoorBadge from '../../src/lib/components/sidebar/session-list/BirthDoorBadge.svelte';
import SidebarSessions from '../../src/lib/components/sessions/SidebarSessions.svelte';
import type { DsiPreset, DsiSessionSummary, DsiWorkspaceSummary } from '../../src/lib/types';

const jsonResponse = (body: unknown): Response =>
	new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const row = (sessionId: string, title: string, agentPreset: string, extra: Partial<DsiSessionSummary> = {}): DsiSessionSummary =>
	({
		sessionId,
		title,
		agentPreset,
		running: false,
		blank: false,
		updatedAt: Date.now() - 60_000,
		workspace: '/tmp/alpha',
		turns: null,
		parentSessionId: null,
		origin: null,
		...extra
	}) as DsiSessionSummary;

/** A1 is a vantage; B was born through Telegram on bot-ops; C was started by hand on bot-coder. */
const SESSIONS: DsiSessionSummary[] = [
	row('A', 'Desk vantage', 'main'),
	row('B', 'Ops over Telegram', 'bot-ops', { birthDoor: 'telegram' }),
	row('C', 'Coder by hand', 'bot-coder', { birthDoor: null })
];

let instance: Record<string, unknown> | null = null;
let host: HTMLElement | null = null;

function mountAt(component: never, props: Record<string, unknown>): HTMLElement {
	host = document.createElement('div');
	document.body.appendChild(host);
	instance = mount(component, { target: host, props });
	flushSync();
	return host;
}

afterEach(() => {
	if (instance) unmount(instance);
	instance = null;
	host?.remove();
	host = null;
	vi.unstubAllGlobals();
});

describe('BirthDoorBadge', () => {
	it("renders the text 'bot' for birthDoor 'telegram' and for 'whatsapp', naming the door in the title", () => {
		const tg = mountAt(BirthDoorBadge as never, { door: 'telegram' });
		const el = tg.querySelector('[data-testid="birth-door-badge"]');
		expect(el?.textContent?.trim()).toBe('bot');
		expect(el?.getAttribute('title')).toMatch(/telegram/i);
		expect(el?.getAttribute('data-door')).toBe('telegram');
		unmount(instance as never);
		instance = null;
		const wa = mountAt(BirthDoorBadge as never, { door: 'whatsapp' });
		expect(wa.querySelector('[data-testid="birth-door-badge"]')?.getAttribute('title')).toMatch(/whatsapp/i);
	});

	it.each([null, undefined])('renders NOTHING in the DOM for door %j', (door) => {
		const h = mountAt(BirthDoorBadge as never, { door });
		expect(h.querySelector('[data-testid="birth-door-badge"]')).toBeNull();
		expect(h.querySelector('.birth-badge')).toBeNull();
	});

	it('a click on the badge does not reach the row (propagation stops)', () => {
		host = document.createElement('div');
		document.body.appendChild(host);
		host.innerHTML = '<div class="row"><span class="other">x</span></div>';
		const rowEl = host.querySelector('.row') as HTMLElement;
		// The badge mounts INSIDE the row (its own mount root below the row, as
		// in the real tree) — Svelte 5 delegates the handler at the mount root.
		rowEl.innerHTML = '<div class="badge-slot"></div><span class="other">x</span>';
		let rowVerbCalls = 0;
		rowEl.addEventListener('click', () => { rowVerbCalls += 1; });
		instance = mount(BirthDoorBadge as never, {
			target: rowEl.querySelector('.badge-slot') as HTMLElement,
			props: { door: 'telegram' }
		});
		flushSync();
		const badge = rowEl.querySelector('[data-testid="birth-door-badge"]') as HTMLElement;
		badge.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(rowVerbCalls).toBe(0);
		(rowEl.querySelector('.other') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(rowVerbCalls).toBe(1);
	});
});

describe('the spine row wears the badge from birthDoor only', () => {
	it('the bot-ops row born through Telegram wears bot; the hand-started bot-coder row wears none', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) =>
				String(input) === '/api/dsh/sessions'
					? jsonResponse({
							ok: true,
							sessions: SESSIONS,
							workspaces: [] as DsiWorkspaceSummary[],
							presets: [{ id: 'main', name: null, description: null, isDefault: true }] as DsiPreset[]
						})
					: jsonResponse({ ok: true })
			)
		);
		const h = mountAt(SidebarSessions as never, {
			currentSessionId: 'A',
			filter: { workspace: null, preset: null, showBlank: true },
			onfilterchange: vi.fn()
		});
		for (let i = 0; i < 10; i++) {
			flushSync();
			await Promise.resolve();
		}
		flushSync();
		const cards = [...h.querySelectorAll('[data-testid="sidebar-session-card"]')];
		expect(cards.map((c) => c.getAttribute('data-session-id'))).toEqual(['B', 'C']); // A is the open vantage (paneled exclusion)
		expect(cards[0]?.querySelectorAll('[data-testid="birth-door-badge"]')).toHaveLength(1);
		expect(cards[0]?.querySelector('[data-testid="birth-door-badge"]')?.textContent?.trim()).toBe('bot');
		expect(cards[1]?.querySelector('[data-testid="birth-door-badge"]')).toBeNull(); // bot-coder, no registry entry
		expect(h.querySelectorAll('[data-testid="birth-door-badge"]')).toHaveLength(1);
	});
});
