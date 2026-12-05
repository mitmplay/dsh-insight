import { describe, expect, it, vi } from 'vitest';
import { KeyboardRouter } from '../../../../src/lib/components/composer/controller/keyboard-router.svelte';

/** Direct unit home for the LADDER itself (D2 amendment): precedence
 *  asserted without rendering a composer. All three machines are
 *  doubles that claim nothing unless a test says so. */

function make(opts: {
	stripHandles?: boolean;
	slashHandles?: boolean;
	helpHandles?: boolean;
	composing?: boolean;
	runRearm?: boolean;
	historyHandles?: boolean;
	draftEmpty?: boolean;
	historyRows?: number;
}) {
	const strip = {
		handles: vi.fn(() => opts.stripHandles ?? false),
		runRearmNeeded: vi.fn(() => opts.runRearm ?? false),
		rearmRun: vi.fn(),
		accept: vi.fn(),
		cycle: vi.fn(),
		close: vi.fn(),
		rows: [{}, {}, {}],
		index: 0
	};
	const slash = {
		handles: vi.fn(() => opts.slashHandles ?? false),
		memoize: vi.fn(),
		pickHighlighted: vi.fn(),
		cycle: vi.fn(),
		rows: [{}, {}, {}]
	};
	const help = {
		handles: vi.fn(() => opts.helpHandles ?? false),
		onKey: vi.fn(() => true)
	};
	const history = {
		handles: vi.fn(() => opts.historyHandles ?? false),
		openList: vi.fn(),
		cycle: vi.fn(),
		pickHighlighted: vi.fn(),
		close: vi.fn(),
		rows: Array.from({ length: opts.historyRows ?? 0 }, () => ({}))
	};
	const isDraftEmpty = vi.fn(() => opts.draftEmpty ?? false);
	const submit = vi.fn(async () => true);
	const router = new KeyboardRouter({
		strip: strip as never,
		slash: slash as never,
		help: help as never,
		history: history as never,
		isDraftEmpty,
		isComposing: () => opts.composing ?? false,
		submit
	});
	return { router, strip, slash, help, history, isDraftEmpty, submit };
}

const key = (k: string, o: Record<string, boolean> = {}) =>
	new KeyboardEvent('keydown', { key: k, cancelable: true, ...o });

describe('KeyboardRouter', () => {
	it('strip outranks help and slash: with all three live, Tab accepts the strip', async () => {
		const h = make({ stripHandles: true, slashHandles: true, helpHandles: true });
		await h.router.onKey(key('Tab'));
		expect(h.strip.accept).toHaveBeenCalled();
		expect(h.slash.pickHighlighted).not.toHaveBeenCalled();
		expect(h.help.onKey).not.toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('help outranks slash when the strip is silent', async () => {
		const h = make({ slashHandles: true, helpHandles: true });
		await h.router.onKey(key('Enter'));
		expect(h.help.onKey).toHaveBeenCalled();
		expect(h.slash.pickHighlighted).not.toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('IME composing (BC-8): nothing intercepts; plain Enter submits', async () => {
		const h = make({ stripHandles: true, slashHandles: true, helpHandles: true, composing: true });
		const enter = key('Enter');
		await h.router.onKey(enter);
		expect(enter.defaultPrevented).toBe(true);
		expect(h.submit).toHaveBeenCalled();
		expect(h.strip.accept).not.toHaveBeenCalled();
	});

	it('run-shaped draft with no rows: Enter re-arms instead of sending (BC-9)', async () => {
		const h = make({ runRearm: true });
		await h.router.onKey(key('Enter'));
		expect(h.strip.rearmRun).toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('nothing live: plain Enter falls through to the submit ladder', async () => {
		const h = make({});
		await h.router.onKey(key('Enter'));
		expect(h.submit).toHaveBeenCalled();
	});

	it('slash live: Escape memo-closes; unclaimed keys fall through to submit', async () => {
		const h = make({ slashHandles: true });
		await h.router.onKey(key('Escape'));
		expect(h.slash.memoize).toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
		// an unclaimed key is just text for the textarea — the final rung
		// only fires on Enter (no preventDefault either: the box keeps it)
		const a = key('a');
		await h.router.onKey(a);
		expect(a.defaultPrevented).toBe(false);
		expect(h.submit).not.toHaveBeenCalled();
	});
});

describe('KeyboardRouter — rung 5, prompt recall (ADR-0099)', () => {
	it('closed: ArrowUp on an empty draft with rows → opens, default prevented, submit not called', async () => {
		const h = make({ draftEmpty: true, historyRows: 2 });
		const up = key('ArrowUp');
		await h.router.onKey(up);
		expect(up.defaultPrevented).toBe(true);
		expect(h.history.openList).toHaveBeenCalledTimes(1);
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('closed: ArrowUp with no rows → not opened, not prevented (U6)', async () => {
		const h = make({ draftEmpty: true, historyRows: 0 });
		const up = key('ArrowUp');
		await h.router.onKey(up);
		expect(up.defaultPrevented).toBe(false);
		expect(h.history.openList).not.toHaveBeenCalled();
	});

	it('closed: ArrowUp with text in the draft → not opened, not prevented (U7)', async () => {
		const h = make({ draftEmpty: false, historyRows: 2 });
		const up = key('ArrowUp');
		await h.router.onKey(up);
		expect(up.defaultPrevented).toBe(false);
		expect(h.history.openList).not.toHaveBeenCalled();
	});

	it('closed: IME composing → ArrowUp untouched', async () => {
		const h = make({ draftEmpty: true, historyRows: 2, composing: true });
		const up = key('ArrowUp');
		await h.router.onKey(up);
		expect(up.defaultPrevented).toBe(false);
		expect(h.history.openList).not.toHaveBeenCalled();
	});

	it.each(['metaKey', 'ctrlKey', 'altKey'])('closed: %s + ArrowUp → untouched', async (mod) => {
		const h = make({ draftEmpty: true, historyRows: 2 });
		const up = key('ArrowUp', { [mod]: true });
		await h.router.onKey(up);
		expect(up.defaultPrevented).toBe(false);
		expect(h.history.openList).not.toHaveBeenCalled();
	});

	it('open: Enter picks and submit is NOT called (a pick never sends)', async () => {
		const h = make({ historyHandles: true, historyRows: 2 });
		const enter = key('Enter');
		await h.router.onKey(enter);
		expect(enter.defaultPrevented).toBe(true);
		expect(h.history.pickHighlighted).toHaveBeenCalledTimes(1);
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('open: Tab picks (same accept as Enter)', async () => {
		const h = make({ historyHandles: true, historyRows: 2 });
		const tab = key('Tab');
		await h.router.onKey(tab);
		expect(tab.defaultPrevented).toBe(true);
		expect(h.history.pickHighlighted).toHaveBeenCalledTimes(1);
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('open: Shift+Enter falls through — no pick, and the router submits nothing on Shift', async () => {
		const h = make({ historyHandles: true, historyRows: 2 });
		const shiftEnter = key('Enter', { shiftKey: true });
		await h.router.onKey(shiftEnter);
		expect(shiftEnter.defaultPrevented).toBe(false);
		expect(h.history.pickHighlighted).not.toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('open: Escape closes, value untouched by the router, nothing sent', async () => {
		const h = make({ historyHandles: true, historyRows: 2 });
		const esc = key('Escape');
		await h.router.onKey(esc);
		expect(esc.defaultPrevented).toBe(true);
		expect(h.history.close).toHaveBeenCalledTimes(1);
		expect(h.history.pickHighlighted).not.toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('open: ArrowUp → cycle(-1), ArrowDown → cycle(+1), both prevented', async () => {
		const h = make({ historyHandles: true, historyRows: 3 });
		const up = key('ArrowUp');
		await h.router.onKey(up);
		expect(up.defaultPrevented).toBe(true);
		expect(h.history.cycle).toHaveBeenCalledWith(-1);
		const down = key('ArrowDown');
		await h.router.onKey(down);
		expect(down.defaultPrevented).toBe(true);
		expect(h.history.cycle).toHaveBeenCalledWith(1);
		expect(h.history.openList).not.toHaveBeenCalled();
	});

	it('open: ↓ on a single-row list is still prevented (stays put, no cursor move)', async () => {
		const h = make({ historyHandles: true, historyRows: 1 });
		const down = key('ArrowDown');
		await h.router.onKey(down);
		expect(down.defaultPrevented).toBe(true);
		expect(h.history.cycle).toHaveBeenCalledWith(1);
	});

	it('open: an unclaimed key falls through untouched (no preventDefault, no submit)', async () => {
		const h = make({ historyHandles: true, historyRows: 2 });
		const a = key('a');
		await h.router.onKey(a);
		expect(a.defaultPrevented).toBe(false);
		expect(h.history.pickHighlighted).not.toHaveBeenCalled();
		expect(h.history.close).not.toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('open + composing: nothing intercepts (IME pass-through, BC-8)', async () => {
		const h = make({ historyHandles: true, historyRows: 2, composing: true });
		const up = key('ArrowUp');
		await h.router.onKey(up);
		expect(up.defaultPrevented).toBe(false);
		expect(h.history.cycle).not.toHaveBeenCalled();
	});

	it('slash outranks recall: slash live + Enter → slash picks, history untouched', async () => {
		const h = make({ slashHandles: true, historyHandles: true, historyRows: 2 });
		const enter = key('Enter');
		await h.router.onKey(enter);
		expect(h.slash.pickHighlighted).toHaveBeenCalledTimes(1);
		expect(h.history.pickHighlighted).not.toHaveBeenCalled();
		expect(h.history.openList).not.toHaveBeenCalled();
		expect(h.submit).not.toHaveBeenCalled();
	});

	it('with recall live and everything else silent, plain Enter never reaches submit', async () => {
		const h = make({ historyHandles: true, historyRows: 2 });
		await h.router.onKey(key('Enter'));
		await h.router.onKey(key('Tab'));
		expect(h.submit).not.toHaveBeenCalled();
	});
});
