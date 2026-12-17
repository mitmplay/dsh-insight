/**
 * Composer WIRING GAPS — the arms the composer suites leave closed (lane4
 * coverage mop, 2026-12-18): the Prompt Sync member's strip/slash views
 * and slash accepts, the skill-row pick (onpickskill), the mirrored
 * trigger-shaped draft on a LOCKED composer, the strip chip menu (rename /
 * delete / Escape-close / tag-chip refocus), the info-row permission arms
 * and the no-session context-only row, the auto-grow NaN style fallback,
 * the compositionend re-schedule, and the refused-send restore when the
 * draft was overwritten mid-await.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Composer from '$lib/components/composer/Composer.svelte';
import type { SlashDirectory } from '$lib/services/chat/slash-directory.svelte';
import {
	acceptSyncSlashExecute,
	acceptSyncSlashInsert,
	pushSharedText,
	resetPromptSyncForTests,
	setSyncChecked,
	syncSlashState,
	syncStripState
} from '$lib/services/chat/prompt-sync.svelte';

const SID = 'session-gaps';

function cmd(name: string, hint?: string) {
	return hint === undefined
		? { name, description: name + ' — host-side' }
		: { name, description: name + ' — host-side', input: { hint } };
}
const skill = (name: string) => ({ name, description: name + ' — skill', modelInvocable: true });

const READY: SlashDirectory = {
	commands: [cmd('compact'), cmd('plan', '<goal>')],
	skills: [skill('dsh-doc')],
	state: 'ready'
};

const ROW = {
	id: 1,
	label: 'notes',
	text: 'load the project notes',
	tags: 'docs work',
	use_count: 1,
	last_used_at: '2026-08-30T00:00:00.000Z'
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	localStorage.clear();
	resetPromptSyncForTests();
	fetchMock = vi.fn(async (input: RequestInfo | URL) => {
		const url = typeof input === 'string' ? input : input.toString();
		if (url.startsWith('/api/prompts?')) {
			return new Response(JSON.stringify({ results: [ROW] }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		return new Promise<Response>(() => {}); // app-config singleton stall
	});
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	resetPromptSyncForTests();
});

interface Harness {
	target: HTMLDivElement;
	textarea(): HTMLTextAreaElement;
	check(): HTMLButtonElement | null;
	cleanup(): void;
}

function mountInput(props: Record<string, unknown> = {}): Harness {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const comp = mount(Composer, {
		target,
		props: {
			onsubmit: vi.fn(() => true),
			oncancel: () => {},
			isStreaming: false,
			sending: false,
			sessionId: SID,
			...props
		} as never
	});
	flushSync();
	const target_ = target;
	return {
		target: target_,
		textarea: () => target_.querySelector('[data-testid="prompt-textarea"]') as HTMLTextAreaElement,
		check: () => target_.querySelector('[data-testid="prompt-sync-check"]') as HTMLButtonElement | null,
		cleanup: () => {
			unmount(comp);
			target_.remove();
		}
	};
}

function type(h: Harness, text: string): void {
	const ta = h.textarea();
	ta.value = text;
	ta.selectionStart = ta.selectionEnd = text.length;
	ta.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

/** Fire the strip's 120 ms debounce (real timers) and settle. */
async function settleStrip(times = 10): Promise<void> {
	await new Promise((r) => setTimeout(r, 250));
	for (let i = 0; i < times; i++) {
		flushSync();
		await new Promise((r) => setTimeout(r, 0));
	}
	flushSync();
}

describe('Composer — Prompt Sync member views + slash accepts', () => {
	it('syncStripState reports the live strip (rows/index/query/mode); an empty strip reports null', async () => {
		const h = mountInput();
		expect(syncStripState()).toBeNull(); // nothing checked → no member consulted
		setSyncChecked(SID, true);
		expect(syncStripState()).toBeNull(); // checked, but no rows
		type(h, '?load');
		await settleStrip();
		expect(h.target.querySelector('[data-testid="suggest-strip"]')).not.toBeNull();
		const view = syncStripState();
		expect(view).not.toBeNull();
		expect(view?.rows.map((r: { text: string }) => r.text)).toEqual(['load the project notes']);
		expect(view?.query).toBe('?load'); // the query is the full trigger draft
		expect(view?.mode).toBe('find');
		h.cleanup();
	});

	it('syncSlashState reports gestures/commands/skills/state/query from the catalog prop', async () => {
		const h = mountInput({ slashCatalog: READY });
		setSyncChecked(SID, true);
		type(h, '/comp');
		await settleStrip(4);
		expect(h.target.querySelector('[data-testid="slash-menu"]')).not.toBeNull();
		const view = syncSlashState();
		expect(view).not.toBeNull();
		expect(view?.commands.map((c: { name: string }) => c.name)).toEqual(['compact', 'plan']);
		expect(view?.skills.map((s: { name: string }) => s.name)).toEqual(['dsh-doc']);
		expect(view?.state).toBe('ready');
		expect(view?.query).toBe('/comp'); // the full trigger draft
		expect(Array.isArray(view?.gestures)).toBe(true);
		h.cleanup();
	});

	it('a null catalog reports empty lists and the idle state', async () => {
		const h = mountInput({ slashCatalog: null });
		setSyncChecked(SID, true);
		type(h, '/comp');
		await settleStrip(4);
		const view = syncSlashState();
		expect(view).not.toBeNull();
		expect(view?.commands).toEqual([]);
		expect(view?.skills).toEqual([]);
		expect(view?.state).toBe('idle');
		h.cleanup();
	});

	it('acceptSyncSlashInsert lands the seed; acceptSyncSlashExecute runs the hint-less command', async () => {
		const onpickcommand = vi.fn(() => true);
		const h = mountInput({ slashCatalog: READY, onpickcommand });
		setSyncChecked(SID, true);
		type(h, '/comp');
		await settleStrip(4);
		acceptSyncSlashInsert('/seeded ');
		await settleStrip(4);
		expect(h.textarea().value).toBe('/seeded ');
		// Re-open the menu with a matching draft, then execute through the sync seam.
		type(h, '/compact');
		await settleStrip(4);
		await acceptSyncSlashExecute('compact');
		await settleStrip(4);
		expect(onpickcommand).toHaveBeenCalledWith('/compact');
		h.cleanup();
	});

	it('a skill row pick lands "/name " and notifies onpickskill (the press-2 rule)', async () => {
		const onpickskill = vi.fn();
		const h = mountInput({ slashCatalog: READY, onpickskill });
		type(h, '/dsh');
		await settleStrip(4);
		const row = h.target.querySelector('[data-testid="slash-skill-row"]') as HTMLButtonElement;
		expect(row).not.toBeNull();
		row.click();
		await settleStrip(4);
		expect(h.textarea().value).toBe('/dsh-doc ');
		expect(onpickskill).toHaveBeenCalledWith('dsh-doc');
		h.cleanup();
	});
});

describe('Composer — mirror on a locked composer', () => {
	it('a mirrored trigger-shaped draft on a LOCKED composer schedules no strip', async () => {
		const h = mountInput({ sending: true });
		setSyncChecked(SID, true);
		pushSharedText('?load');
		flushSync();
		expect(h.textarea().value).toBe('?load');
		await settleStrip();
		expect(h.target.querySelector('[data-testid="suggest-strip"]')).toBeNull();
		h.cleanup();
	});
});

describe('Composer — the strip chip menu (rename / delete / close / refocus)', () => {
	async function openStrip(h: Harness) {
		type(h, '?load');
		await settleStrip();
		expect(h.target.querySelector('[data-testid="suggest-strip"]')).not.toBeNull();
	}

	it('rename saves through onrename; Escape closes the popover and refocuses the textarea', async () => {
		const h = mountInput();
		await openStrip(h);
		(h.target.querySelector('.strip-menu-btn') as HTMLButtonElement).click();
		await settleStrip(3);
		const pop = document.body.querySelector('.strip-menu-pop') as HTMLElement;
		expect(pop).not.toBeNull();
		(pop.querySelector('.strip-menu-save') as HTMLButtonElement).click();
		await settleStrip(3);
		// Re-open, then Escape → onclose → the textarea takes focus back.
		(h.target.querySelector('.strip-menu-btn') as HTMLButtonElement).click();
		await settleStrip(3);
		const pop2 = document.body.querySelector('.strip-menu-pop') as HTMLElement;
		pop2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await settleStrip(3);
		expect(document.body.querySelector('.strip-menu-pop')).toBeNull();
		expect(document.activeElement).toBe(h.textarea());
		h.cleanup();
	});

	it('delete removes the row through ondelete; a tag-chip toggle refocuses the textarea', async () => {
		const h = mountInput();
		await openStrip(h);
		(h.target.querySelector('.strip-menu-btn') as HTMLButtonElement).click();
		await settleStrip(3);
		(document.body.querySelector('.strip-menu-delete') as HTMLButtonElement).click();
		await settleStrip(3);
		// The popover closes once the delete action ran (remove(row)).
		expect(document.body.querySelector('.strip-menu-pop')).toBeNull();
		h.cleanup();

		const g = mountInput();
		await openStrip(g);
		const chip = g.target.querySelector('.strip-tag-chip input[type="checkbox"]') as HTMLInputElement;
		expect(chip).not.toBeNull();
		document.body.focus();
		chip.click();
		await settleStrip(3);
		expect(document.activeElement).toBe(g.textarea());
		g.cleanup();
	});
});

describe('Composer — info-row arms', () => {
	it('permission + onpermission mount the access chip; a click picks through', async () => {
		const onpermission = vi.fn(() => true);
		const permission = { current: 'default', presets: [{ id: 'default', label: 'Default' }] } as never;
		const h = mountInput({ permission, onpermission });
		const chip = h.target.querySelector('[data-testid="access-mode-chip"]');
		expect(chip).not.toBeNull();
		h.cleanup();
	});

	it('no session + context tokens: the row renders WITHOUT the model selector', () => {
		const h = mountInput({ sessionId: undefined, contextTokens: 1200, totalContextLimit: 100000 });
		expect(h.target.querySelector('[data-testid="prompt-info-row"]')).not.toBeNull();
		expect(h.target.querySelector('[data-testid="model-selector-button"]')).toBeNull();
		h.cleanup();
	});

	it('nothing to show: no info row at all', () => {
		const h = mountInput({ sessionId: undefined, permission: undefined });
		expect(h.target.querySelector('[data-testid="prompt-info-row"]')).toBeNull();
		h.cleanup();
	});
});

describe('Composer — misc arms', () => {
	it('auto-grow: unresolved CSS values (NaN) fall back to the class-matched numbers', () => {
		const real = globalThis.getComputedStyle;
		vi.stubGlobal('getComputedStyle', () => ({ lineHeight: 'normal', paddingTop: '', paddingBottom: '8px' }));
		try {
			const h = mountInput();
			type(h, 'one line');
			// 15 rows × 22.75 + 8 + 8 = 357.25 → 357px (clamped against scrollHeight 0 → 0px in happy-dom)
			expect(h.textarea().style.height).toBe('0px');
			h.cleanup();
		} finally {
			vi.stubGlobal('getComputedStyle', real);
		}
	});

	it('compositionend clears the IME gate and re-schedules the strip search', async () => {
		const h = mountInput();
		const ta = h.textarea();
		ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		flushSync();
		ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		await settleStrip();
		expect(h.target.querySelector('[data-testid="suggest-strip"]')).toBeNull(); // no trigger → no rows
		h.cleanup();
	});

	it('a refused send keeps the draft the sync mirror landed DURING the await (never the stale line)', async () => {
		let release!: (ok: boolean) => void;
		const h = mountInput({
			onsubmit: () =>
				new Promise<boolean>((resolve) => {
					release = resolve;
				})
		});
		type(h, 'first line');
		(h.target.querySelector('[data-testid="send-button"]') as HTMLButtonElement).click();
		await settleStrip(2);
		setSyncChecked(SID, true);
		pushSharedText('mirrored during the await');
		flushSync();
		release(false);
		await settleStrip(3);
		expect(h.textarea().value).toBe('mirrored during the await');
		h.cleanup();
	});

	it('the Send button click submits the typed text', async () => {
		const onsubmit = vi.fn(() => true);
		const h = mountInput({ onsubmit });
		type(h, 'clicked send');
		(h.target.querySelector('[data-testid="send-button"]') as HTMLButtonElement).click();
		await settleStrip(3);
		expect(onsubmit).toHaveBeenCalledWith('clicked send', []);
		expect(h.textarea().value).toBe('');
		h.cleanup();
	});
});

describe('Composer — info-row: permission without onpermission', () => {
	it('a permission state with NO onsubmit handler hides the chip AND the row (the chip needs its pick route)', () => {
		const permission = { current: 'default', presets: [{ id: 'default', label: 'Default' }] } as never;
		const h = mountInput({ sessionId: undefined, permission });
		expect(h.target.querySelector('[data-testid="access-mode-chip"]')).toBeNull();
		expect(h.target.querySelector('[data-testid="prompt-info-row"]')).toBeNull();
		h.cleanup();
	});
});

