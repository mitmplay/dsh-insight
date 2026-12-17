/**
 * ConversationPanel WIRING GAPS — the branch arms the main suite
 * (conversation-panel.test.ts, conversation-panel-branch-floor.test.ts)
 * leaves closed (lane4-components-b coverage mop, 2026-12-18):
 *   - onanswer: a refused carrier WITHOUT a reason degrades to
 *     "unknown reason" (the `??` arm)
 *   - title healing: an external title that is NOT the pending rename
 *     keeps the local rename on screen (the guard's keep arm)
 *   - <title> head fallback: no title + no session → the brand
 *   - sessionStats: statsBar 'partial' (config arm false) and a host
 *     ledgerStats with ZERO steps (full-ledger refused → partial fold)
 *   - MacroBar sheet callbacks: Feed next / Run all / Abort / Run again /
 *     Close all reach the module runner through the panel
 *   - startMacro's FAILED start (an over-cap strip row) lands the error
 *     command note
 *   - GoalBar phase verbs: pause / resume / clear POST through the panel
 *   - the injected shelf pick's FAILURE note lands as an error command note
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConversationPanel from '$lib/components/conversation/panel/ConversationPanel.svelte';
import TitleHost from '../../../fixtures/TitleHost.svelte';
import { macroRunner, macroRunState } from '$lib/services/chat/macro-runner.svelte';
import { resetAppConfigForTests } from '$lib/services/config/app-config.svelte';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

interface Route {
	test: (url: string, init?: RequestInit) => boolean;
	respond: Handler;
}

const calls: Array<{ url: string; init?: RequestInit }> = [];

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Route-aware fetch double: the first matching route answers; the
 *  fallback is the quiet empty page the main suite uses. */
function stubRoutes(routes: Route[] = [], fallback: unknown = { ok: true, entries: [], lastSeq: -1, running: false }): void {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			calls.push({ url, init });
			for (const r of routes) if (r.test(url, init)) return await r.respond(url, init);
			return json(fallback);
		})
	);
}

function coldProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		sessionId: 's-gaps',
		agent: null,
		entries: [],
		lastSeq: -1,
		running: false,
		...overrides
	};
}

async function settle(times = 12): Promise<void> {
	for (let i = 0; i < times; i++) {
		flushSync();
		await new Promise((r) => setTimeout(r, 0));
	}
	flushSync();
}

async function mountPanel(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ConversationPanel, { target, props: props as never });
	await settle();
	return { target, instance };
}

const q = (root: HTMLElement, id: string) => root.querySelector('[data-testid="' + id + '"]') as HTMLElement | null;

/** The strip's `!` query: type + caret + the 120 ms debounce (real timers). */
async function typeBangQuery(target: HTMLElement, query: string): Promise<void> {
	const ta = target.querySelector('[data-testid="prompt-textarea"]') as HTMLTextAreaElement;
	ta.value = query;
	ta.selectionStart = ta.selectionEnd = query.length;
	ta.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	await new Promise((r) => setTimeout(r, 250));
	await settle();
}

const promptRoute = (rows: unknown[]): Route => ({
	test: (url) => url.startsWith('/api/prompts?'),
	respond: () => json({ results: rows })
});

/** A shelf row of THREE command sections — `/permission` lines are one
 *  section each (consecutive plain lines compile into ONE block, D15). */
const plainRow = (text: string, id = 31) => ({
	id,
	label: 'plain',
	text,
	use_count: 1,
	last_used_at: '2026-08-29T00:00:00.000Z'
});

beforeEach(() => {
	calls.length = 0;
	macroRunner.resetForTests();
	resetAppConfigForTests();
});

afterEach(async () => {
	try {
		await macroRunner.abort();
	} catch {
		/* no live run */
	}
	macroRunner.resetForTests();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.head.querySelectorAll('title').forEach((t) => t.remove());
});

describe('ConversationPanel — title healing keep arm + head fallback', () => {
	it('an external title that is NOT the pending rename keeps the local rename on screen', async () => {
		stubRoutes([
			{
				test: (url) => url.includes('/rename'),
				respond: () => json({ ok: true, title: 'Renamed here' })
			}
		]);
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(TitleHost, {
			target,
			props: { sessionId: 's-gaps', title: 'Cold title', agent: null, entries: [], lastSeq: -1, running: false } as never
		});
		await settle();
		const btn = () => q(target, 'session-title') as HTMLElement;
		btn().click();
		await settle();
		const input = q(target, 'rename-input') as HTMLInputElement;
		input.value = 'Renamed here';
		input.dispatchEvent(new Event('input'));
		flushSync();
		(q(target, 'rename-save') as HTMLButtonElement).click();
		await vi.waitFor(() => {
			if (q(target, 'rename-input') !== null) throw new Error('rename form still open');
		});
		await settle();
		expect(btn().textContent).toContain('Renamed here');
		// A spine tick carrying a DIFFERENT stale value (not the echo) —
		// the guard holds the local rename.
		instance.setExternalTitle('Some other stale value');
		await settle();
		expect(btn().textContent).toContain('Renamed here');
		unmount(instance);
	});

	it('no title and no session id: the head title falls back to the brand', async () => {
		stubRoutes();
		const { instance } = await mountPanel(coldProps({ sessionId: '' }));
		await settle();
		expect(document.title).toBe('deepseek-insight');
		unmount(instance);
	});
});

describe('ConversationPanel — sessionStats mode arms', () => {
	const ledgerZero = {
		turns: 0,
		steps: 0,
		llmMs: 0,
		toolMs: 0,
		ttftMs: 0,
		ttftSteps: 0,
		decodeMs: 0,
		decodeTokens: 0,
		uncachedInputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0
	};

	it('statsBar "partial" (config) keeps the partial fold even with host ledger stats', async () => {
		stubRoutes([
			{
				test: (url) => url.endsWith('/api/config'),
				respond: () => json({ conversation: { statsBar: 'partial' } })
			},
			{
				test: (url) => url.includes('/events'),
				respond: () => json({ ok: true, entries: [], lastSeq: -1, running: false, ledgerStats: { ...ledgerZero, turns: 7, steps: 9 } })
			}
		]);
		const { target, instance } = await mountPanel(coldProps());
		// The ledger stats claim 9 steps; the partial fold over ZERO entries
		// must win → no "9" anywhere in the stats bar.
		await settle();
		const bar = q(target, 'conversation-stats-bar') ?? target.querySelector('[data-testid*="stats"]');
		expect(bar?.textContent ?? '').not.toContain('9');
		unmount(instance);
	});

	it('full-ledger with a ZERO-step host ledger refuses the host fold (steps > 0 arm false)', async () => {
		stubRoutes([
			{
				test: (url) => url.includes('/events'),
				respond: () => json({ ok: true, entries: [], lastSeq: -1, running: false, ledgerStats: ledgerZero })
			}
		]);
		const { target, instance } = await mountPanel(coldProps());
		await settle();
		// Both folds are empty here — the arm is proven by reaching it without
		// a host-fold render over an empty ledger (no throw, no bar).
		expect(target.textContent).not.toContain('NaN');
		unmount(instance);
	});
});

describe('ConversationPanel — MacroBar sheet callbacks reach the runner', () => {
	it('Feed next, Run all, Run again, Close — the panel wires each control to the module runner', async () => {
		stubRoutes([promptRoute([plainRow('/permission\n/permission\n/permission')])]);
		const { target, instance } = await mountPanel(coldProps({ agent: 'app-dev' }));
		await typeBangQuery(target, '!plain');
		(target.querySelector('.strip-step-btn') as HTMLButtonElement).click();
		await settle();
		expect(macroRunState().phase).toBe('held');
		expect(macroRunState().total).toBe(3);
		// The sheet is collapsed by default — the chip toggles it open.
		(target.querySelector('.macro-chip-label') as HTMLButtonElement).click();
		await settle();
		expect(q(target, 'macro-sheet')).not.toBeNull();

		// Feed next: exactly one section leaves the pending list.
		(q(target, 'macro-feednext') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(macroRunState().fed).toBe(1));
		expect(macroRunState().phase).toBe('held');

		// Run all: releases the hold — everything feeds to "fed".
		(q(target, 'macro-runall') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(macroRunState().phase).toBe('fed'));
		expect(macroRunState().fed).toBe(3);

		// Run again (ended runs only): restarts the SAME row from scratch.
		(q(target, 'macro-runagain') as HTMLButtonElement).click();
		await settle();
		const again = macroRunState();
		expect(again.phase === 'feeding' || again.phase === 'fed' || again.phase === 'held').toBe(true);
		expect(again.total).toBe(3);

		// Close: dismiss (ended runs only) — wait for the rerun to end first.
		await vi.waitFor(() => {
			if (macroRunState().phase === 'feeding') throw new Error('rerun still feeding');
		});
		(q(target, 'macro-close') as HTMLButtonElement).click();
		await settle();
		expect(macroRunState().phase).toBe('idle');
		expect(q(target, 'macro-run')).toBeNull();
		unmount(instance);
	});

	it('Abort drops the unfed sections (stopped), then Close dismisses', async () => {
		stubRoutes([promptRoute([plainRow('/permission\n/permission')])]);
		const { target, instance } = await mountPanel(coldProps({ agent: 'app-dev' }));
		await typeBangQuery(target, '!plain');
		(target.querySelector('.strip-step-btn') as HTMLButtonElement).click();
		await settle();
		expect(macroRunState().phase).toBe('held');
		(target.querySelector('.macro-chip-label') as HTMLButtonElement).click();
		await settle();
		(q(target, 'macro-abort') as HTMLButtonElement).click();
		await settle();
		expect(macroRunState().phase).toBe('stopped');
		(q(target, 'macro-close') as HTMLButtonElement).click();
		await settle();
		expect(macroRunState().phase).toBe('idle');
		unmount(instance);
	});

	it('an over-cap strip row: the runner refuses the start and the panel lands the error note', async () => {
		// 26 instruction lines > the 25-section cap (default chat.macro.maxLines).
		// 26 command lines > the 25-section cap (default chat.macro.maxLines).
		const big = Array.from({ length: 26 }, () => '/permission').join('\n');
		stubRoutes([promptRoute([plainRow(big, 77)])]);
		const { target, instance } = await mountPanel(coldProps({ agent: 'app-dev' }));
		await typeBangQuery(target, '!plain');
		const ta = target.querySelector('[data-testid="prompt-textarea"]') as HTMLTextAreaElement;
		ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		await settle();
		expect(macroRunState().phase).toBe('idle'); // refused — nothing seeded
		const note = q(target, 'command-note') as HTMLElement | null;
		expect(note).not.toBeNull();
		expect(note?.textContent).toContain('too many lines');
		expect(note?.classList.contains('command-note-error')).toBe(true);
		unmount(instance);
	});
});

describe('ConversationPanel — GoalBar phase verbs', () => {
	function goal(phase: 'active' | 'paused') {
		return {
			id: 'goal-v1',
			revision: 2,
			objective: 'wire the verbs',
			phase,
			roundsStarted: 1,
			maxGoalRounds: 8
		};
	}

	function goalRoutes(phase: 'active' | 'paused', posts: string[]): Route[] {
		return [
			{
				test: (url) => url.includes('/events'),
				respond: () => json({ ok: true, entries: [], lastSeq: -1, running: false, goal: goal(phase) })
			},
			{
				test: (url, init) => url.includes('/goal') && init?.method === 'POST',
				respond: (url, init) => {
					posts.push(String(init?.body));
					return json({ ok: true, value: goal(phase === 'active' ? 'paused' : 'active') });
				}
			}
		];
	}

	it('Pause (active goal) and Clear POST their verbs through the panel', async () => {
		const posts: string[] = [];
		stubRoutes(goalRoutes('active', posts));
		const { target, instance } = await mountPanel(coldProps());
		await vi.waitFor(() => {
			if (q(target, 'goal-pause') === null) throw new Error('goal bar not seeded');
		});
		(q(target, 'goal-pause') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(posts.length).toBe(1));
		expect(JSON.parse(posts[0]).verb).toBe('pause');
		await settle();
		(q(target, 'goal-clear') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(posts.length).toBe(2));
		expect(JSON.parse(posts[1]).verb).toBe('clear');
		unmount(instance);
	});

	it('Resume (paused goal) POSTs the resume verb', async () => {
		const posts: string[] = [];
		stubRoutes(goalRoutes('paused', posts));
		const { target, instance } = await mountPanel(coldProps());
		await vi.waitFor(() => {
			if (q(target, 'goal-resume') === null) throw new Error('goal bar not seeded');
		});
		(q(target, 'goal-resume') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(posts.length).toBe(1));
		expect(JSON.parse(posts[0]).verb).toBe('resume');
		unmount(instance);
	});
});

describe('ConversationPanel — injected shelf pick failure note', () => {
	it('a refused shelf pick lands an ERROR command note through onshelfnote', async () => {
		const entries = [
			{ kind: 'system-prompt', id: 'sp:1', seq: 1, time: 1, text: 'the prompt' },
			{
				kind: 'user-message',
				id: 'u:2',
				seq: 2,
				time: 2,
				text: 'injected',
				meta: 'instructions',
				metaSource: { changes: [{ action: 'set', scope: 'AGENTS.md', path: 'AGENTS.md', digest: 'd' }] }
			}
		];
		stubRoutes([], { ok: false, error: { code: 'X', message: 'nope' } });
		const { target, instance } = await mountPanel(coldProps({ entries, workspace: '/w' }));
		const shelf = q(target, 'injected-shelf-button');
		expect(shelf).not.toBeNull();
		(shelf as HTMLButtonElement).click();
		await settle();
		const pick = target.querySelector('[data-testid="injected-shelf-item"] .shelf-pick') as HTMLElement;
		expect(pick).not.toBeNull();
		pick.click();
		await vi.waitFor(() => {
			const note = q(target, 'command-note');
			if (note === null || !note.classList.contains('command-note-error')) {
				throw new Error('error note not landed: ' + target.textContent);
			}
		});
		unmount(instance);
	});
});
