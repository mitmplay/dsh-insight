import { describe, expect, it, vi } from 'vitest';
import {
	HistoryController,
	recallRows
} from '../../../../src/lib/components/composer/controller/history-controller.svelte';
import type { DsiEntry } from '../../../../src/lib/types';

/** Direct unit home for the recall machine (Tasks.md 1.1-T). */

type UserEntry = Extract<DsiEntry, { kind: 'user-message' }>;
let seq = 0;
const user = (text: string, meta?: UserEntry['meta']): DsiEntry =>
	({ kind: 'user-message', id: `u${seq++}`, seq, time: 0, text, ...(meta === undefined ? {} : { meta }) }) as DsiEntry;
const other = (kind: string): DsiEntry => ({ kind, id: `x${seq++}`, seq, time: 0, text: 'assistant text' }) as unknown as DsiEntry;

function make(rows: string[], draft = '') {
	const state = { value: draft, rows };
	const focusInsert = vi.fn();
	const setValue = vi.fn((v: string) => {
		state.value = v;
	});
	const ctl = new HistoryController({
		getRows: () => state.rows,
		getValue: () => state.value,
		setValue,
		focusInsert
	});
	return { ctl, state, setValue, focusInsert };
}

describe('recallRows', () => {
	it('keeps only user-message entries, in ledger order', () => {
		const rows = recallRows([
			other('assistant-message'),
			user('first'),
			other('tool-call'),
			user('second'),
			user('third')
		]);
		expect(rows).toEqual(['first', 'second', 'third']);
	});

	it('excludes meta-bearing entries (injected context is not an operator input)', () => {
		const rows = recallRows([
			user('before'),
			user('runtime ctx', 'runtime-context'),
			user('instructions', 'instructions'),
			user('plugin thing', 'plugin'),
			user('recalled', 'recall'),
			user('after')
		]);
		expect(rows).toEqual(['before', 'after']);
	});

	it('excludes empty and whitespace-only text (image-only prompts)', () => {
		expect(recallRows([user(''), user('   '), user('\n\t'), user('real')])).toEqual(['real']);
		expect(recallRows([user(''), user('  ')])).toEqual([]);
	});

	it('keeps slash-command lines the operator typed', () => {
		const rows = recallRows([user('/compact'), user('plain'), user('/skill foo')]);
		expect(rows).toEqual(['/compact', 'plain', '/skill foo']);
	});

	it('collapses consecutive repeats, keeps non-consecutive repeats', () => {
		const rows = recallRows([user('a'), user('a'), user('a'), user('b'), user('a'), user('b'), user('b')]);
		expect(rows).toEqual(['a', 'b', 'a', 'b']);
	});

	it('collapses over KEPT rows — a meta or blank entry between identical prompts does not break it', () => {
		const rows = recallRows([user('same'), user('injected', 'runtime-context'), user('same'), user('  '), user('same'), user('other')]);
		expect(rows).toEqual(['same', 'other']);
	});

	it('hides the transient optimistic bubble + durable twin (adjacent same text)', () => {
		const rows = recallRows([user('hello'), user('hello'), user('next')]);
		expect(rows).toEqual(['hello', 'next']);
	});

	it('empty input → empty rows', () => {
		expect(recallRows([])).toEqual([]);
	});
});

describe('HistoryController', () => {
	it('openList: highlight lands on the newest (last) row', () => {
		const { ctl } = make(['a', 'b', 'c']);
		expect(ctl.open).toBe(false);
		ctl.openList();
		expect(ctl.open).toBe(true);
		expect(ctl.handles()).toBe(true);
		expect(ctl.index).toBe(2);
		expect(ctl.rows).toEqual(['a', 'b', 'c']);
	});

	it('openList: no-op with no rows', () => {
		const { ctl } = make([]);
		ctl.openList();
		expect(ctl.open).toBe(false);
	});

	it('openList: no-op with a non-empty draft', () => {
		const { ctl } = make(['a', 'b'], 'x');
		ctl.openList();
		expect(ctl.open).toBe(false);
	});

	it('openList: a whitespace-only draft counts as empty', () => {
		const { ctl } = make(['a', 'b'], '  \n');
		ctl.openList();
		expect(ctl.open).toBe(true);
	});

	it('cycle clamps both ends — no wrap (ArrowUp at 0 stays 0, +1 at n-1 stays n-1)', () => {
		const { ctl } = make(['a', 'b', 'c']);
		ctl.openList();
		ctl.cycle(1);
		expect(ctl.index).toBe(2); // ↓ on the newest stays put
		ctl.cycle(-1);
		expect(ctl.index).toBe(1);
		ctl.cycle(-1);
		expect(ctl.index).toBe(0);
		ctl.cycle(-1);
		expect(ctl.index).toBe(0); // no wrap
		ctl.cycle(-5);
		expect(ctl.index).toBe(0);
		ctl.cycle(5);
		expect(ctl.index).toBe(2);
	});

	it('cycle is inert while closed', () => {
		const { ctl } = make(['a', 'b', 'c']);
		ctl.cycle(-1);
		expect(ctl.index).toBe(0);
	});

	it('pickHighlighted sets the value, refocuses, closes, returns the text', () => {
		const { ctl, state, setValue, focusInsert } = make(['a', 'b', 'c']);
		ctl.openList();
		ctl.cycle(-1);
		expect(ctl.pickHighlighted()).toBe('b');
		expect(setValue).toHaveBeenCalledWith('b');
		expect(state.value).toBe('b');
		expect(focusInsert).toHaveBeenCalledTimes(1);
		expect(ctl.open).toBe(false);
	});

	it('pick(i) picks the given row', () => {
		const { ctl, state } = make(['a', 'b', 'c']);
		ctl.openList();
		expect(ctl.pick(0)).toBe('a');
		expect(ctl.index).toBe(0);
		expect(state.value).toBe('a');
		expect(ctl.open).toBe(false);
	});

	it('pick(i) rejects an out-of-range index', () => {
		const { ctl, state } = make(['a', 'b']);
		ctl.openList();
		expect(ctl.pick(2)).toBeNull();
		expect(ctl.pick(-1)).toBeNull();
		expect(ctl.pick(0.5)).toBeNull();
		expect(ctl.open).toBe(true);
		expect(state.value).toBe('');
	});

	it('pickHighlighted / pick return null when closed', () => {
		const { ctl, setValue } = make(['a', 'b']);
		expect(ctl.pickHighlighted()).toBeNull();
		expect(ctl.pick(0)).toBeNull();
		expect(setValue).not.toHaveBeenCalled();
	});

	it('noteInput closes on a non-empty draft', () => {
		const { ctl, state } = make(['a', 'b']);
		ctl.openList();
		state.value = 'q';
		ctl.noteInput();
		expect(ctl.open).toBe(false);
	});

	it('noteInput keeps the list open on a whitespace-only draft', () => {
		const { ctl, state } = make(['a', 'b']);
		ctl.openList();
		state.value = ' ';
		ctl.noteInput();
		expect(ctl.open).toBe(true);
	});

	it('noteInput clamps the highlight when rows shrink', () => {
		const { ctl, state } = make(['a', 'b', 'c']);
		ctl.openList();
		state.rows = ['a'];
		ctl.noteInput();
		expect(ctl.open).toBe(true);
		expect(ctl.index).toBe(0);
	});

	it('noteInput closes when rows become empty', () => {
		const { ctl, state } = make(['a', 'b']);
		ctl.openList();
		state.rows = [];
		ctl.noteInput();
		expect(ctl.open).toBe(false);
	});

	it('close: closes; inert when already closed', () => {
		const { ctl } = make(['a']);
		ctl.close();
		expect(ctl.open).toBe(false);
		ctl.openList();
		ctl.close();
		expect(ctl.open).toBe(false);
		expect(ctl.handles()).toBe(false);
	});
});
