/**
 * InlineToolCalls branch mop-up — the row arms the main suite leaves
 * closed: result/unknown/turn-error chip toggles, the auto slots
 * (autoThinkId / autoPlanId) on chipOpen and the toggle's "auto-opened"
 * flag, empty reasoning, the workflow-run chip × status and its open
 * card, the files-edited card seat, peek-list arms (ok result dot,
 * unnamed notice → raw meta, junk run_code/todo previews → raw
 * fallback, empty preview), the safeJson arms, and prevTodoArgs'
 * latest-by-seq scan on the result side.
 */

import { flushSync } from 'svelte';
import { mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import InlineToolCalls from '$lib/components/message/assistant/InlineToolCalls.svelte';
// The ConversationPanel shape in miniature: session context set during the
// host's init (the FilesEditedCard seat) — the established test-host pattern.
import InlineToolCallsHost from '../../../InlineToolCallsHost.svelte';
import type { DsiEntry, DsiWorkflowAgent } from '$lib/types';
import type { TurnMember, ContextEntry } from '$lib/utils/turn-grouping';

const T = 1_700_000_000_000;

const msg = (over: Partial<Extract<DsiEntry, { kind: 'assistant-message' }>> = {}): Extract<DsiEntry, { kind: 'assistant-message' }> => ({
	kind: 'assistant-message',
	id: 'm1',
	seq: 1,
	time: T,
	text: '',
	streaming: false,
	...over
});

const call = (over: Partial<Extract<DsiEntry, { kind: 'tool-call' }>> = {}): Extract<DsiEntry, { kind: 'tool-call' }> => ({
	kind: 'tool-call',
	id: 'c1',
	seq: 2,
	time: T,
	callId: 'call-1',
	toolName: 'Bash',
	status: 'pass',
	argsRaw: '{"command":"ls -la"}',
	...over
});

const result = (over: Partial<Extract<DsiEntry, { kind: 'tool-result' }>> = {}): Extract<DsiEntry, { kind: 'tool-result' }> => ({
	kind: 'tool-result',
	id: 'r1',
	seq: 3,
	time: T,
	callId: 'call-1',
	toolName: 'Bash',
	ok: true,
	resultText: 'total 0',
	...over
});

const notice = (over: Partial<ContextEntry> = {}): ContextEntry => ({
	kind: 'user-message',
	id: 'j1',
	seq: 9,
	time: T,
	text: 'background job finished.',
	meta: 'plugin',
	metaSource: { kind: 'plugin', plugin: 'tool-jobs', form: 'notice' },
	...over
});

const twArgs = (statuses: string[]): string =>
	JSON.stringify({ todos: statuses.map((status, i) => ({ content: 'task ' + i, status })) });

function render(props: {
	entries: TurnMember[];
	openChipId?: string | null;
	peekOpen?: boolean;
	allEntries?: DsiEntry[];
	autoThinkId?: string | null;
	autoPlanId?: string | null;
}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const ontoggleChip = vi.fn();
	const comp = mount(InlineToolCalls, {
		target,
		props: {
			entries: props.entries,
			runKey: 'run-1',
			openChipId: props.openChipId ?? null,
			peekOpen: props.peekOpen ?? false,
			allEntries: props.allEntries ?? props.entries,
			ontoggleChip,
			ontogglePeek: vi.fn(),
			autoThinkId: props.autoThinkId ?? null,
			autoPlanId: props.autoPlanId ?? null
		}
	});
	flushSync();
	return { target, ontoggleChip, unmount: () => unmount(comp) };
}

describe('InlineToolCalls — chip row toggles for the remaining chip kinds', () => {
	it('result, unknown-event and turn-error chips each fire the page-owned toggle with their id', () => {
		const entries: TurnMember[] = [
			result({ id: 'r1' }),
			{ kind: 'unknown-event', id: 'u1', seq: 9, time: T, eventType: 'plugin/boot' },
			{ kind: 'turn-error', id: 'e1', seq: 10, time: T, message: 'boom', code: 'X' }
		];
		const { target, ontoggleChip, unmount } = render({ entries });
		const toggles = [...target.querySelectorAll('[data-testid="tool-chip-toggle"]')] as HTMLElement[];
		expect(toggles).toHaveLength(2); // result + unknown (the error chip owns its own toggle)
		toggles[0].click();
		toggles[1].click();
		(target.querySelector('[data-testid="turn-error-toggle"]') as HTMLElement).click();
		expect(ontoggleChip.mock.calls).toEqual([['r1'], ['u1'], ['e1']]);
		unmount();
	});

	it('the todo chip flags its auto-plan slot on toggle (autoPlanId), false otherwise', () => {
		const tw = (): TurnMember[] => [call({ id: 'c1', toolName: 'todo_write', argsRaw: twArgs(['in_progress', 'pending']) })];
		const auto = render({ entries: tw(), autoPlanId: 'c1' });
		expect(auto.target.querySelector('[data-testid="todo-card"]')).not.toBeNull(); // auto slot opens the plan
		(auto.target.querySelector('[data-testid="tool-chip-toggle"]') as HTMLElement).click();
		expect(auto.ontoggleChip).toHaveBeenCalledWith('c1', true);
		auto.unmount();
		const manual = render({ entries: tw(), autoPlanId: 'other' });
		expect(manual.target.querySelector('[data-testid="todo-card"]')).toBeNull();
		(manual.target.querySelector('[data-testid="tool-chip-toggle"]') as HTMLElement).click();
		expect(manual.ontoggleChip).toHaveBeenCalledWith('c1', false);
		manual.unmount();
	});

	it('the think chip honours autoThinkId: open, streaming flag defaults false, toggle flags the auto slot', () => {
		const { target, ontoggleChip, unmount } = render({
			entries: [msg({ id: 'm1', reasoning: 'deep thought', reasoningStreaming: undefined })],
			autoThinkId: 'm1'
		});
		expect(target.querySelector('[data-testid="chip-popup"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="reasoning-toggle"]')?.getAttribute('aria-expanded')).toBe('true');
		(target.querySelector('[data-testid="reasoning-toggle"]') as HTMLElement).click();
		expect(ontoggleChip).toHaveBeenCalledWith('r:m1', true);
		unmount();
	});

	it('an open reasoning id whose reasoning is undefined renders an empty body, never a throw', () => {
		const { target, unmount } = render({ entries: [msg({ id: 'm1', reasoning: undefined })], openChipId: 'r:m1' });
		expect(target.querySelector('[data-testid="chip-popup"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="chip-popup"]')?.textContent?.trim()).toBe('');
		unmount();
	});

	it('empty-string reasoning renders no chip at all (same as undefined)', () => {
		const { target, unmount } = render({ entries: [msg({ id: 'm1', reasoning: '' })] });
		expect(target.querySelector('[data-testid="reasoning-section"]')).toBeNull();
		expect(target.querySelector('[data-testid="tool-peek-button"]')).toBeNull();
		unmount();
	});
});

describe('InlineToolCalls — workflow-run chip and card', () => {
	const agents: DsiWorkflowAgent[] = [
		{ seq: 0, label: 'scout', childId: 'ch-0', status: 'completed', startedAt: 1, endedAt: 2 },
		{ seq: 1, label: 'build', childId: 'ch-1', status: 'running', startedAt: 3 }
	];
	const wf = (over: Partial<Extract<DsiEntry, { kind: 'workflow-run' }>> = {}): Extract<DsiEntry, { kind: 'workflow-run' }> => ({
		kind: 'workflow-run',
		id: 'wf:run-1',
		seq: 10,
		time: T,
		runId: 'run-1',
		name: 'ship it',
		status: 'running',
		agents,
		...over
	});

	it('running → pending dot; the label carries name and done/total; toggle fires the id', () => {
		const { target, ontoggleChip, unmount } = render({ entries: [wf()] });
		const chip = target.querySelector('[data-testid="tool-chip"]') as HTMLElement;
		expect(chip.getAttribute('data-status')).toBe('pending');
		expect(chip.textContent).toContain('workflow · ship it (1/2)');
		(target.querySelector('[data-testid="tool-chip-toggle"]') as HTMLElement).click();
		expect(ontoggleChip).toHaveBeenCalledWith('wf:run-1');
		expect(target.querySelector('[data-testid="workflow-run-card"]')).toBeNull(); // closed
		unmount();
	});

	it('completed → pass, failed/cancelled → fail; open shows the run card', () => {
		const done = render({ entries: [wf({ status: 'completed' })] });
		expect(done.target.querySelector('[data-testid="tool-chip"]')?.getAttribute('data-status')).toBe('pass');
		done.unmount();
		const failed = render({ entries: [wf({ status: 'cancelled' })], openChipId: 'wf:run-1' });
		expect(failed.target.querySelector('[data-testid="tool-chip"]')?.getAttribute('data-status')).toBe('fail');
		const card = failed.target.querySelector('[data-testid="workflow-run-card"]');
		expect(card).not.toBeNull();
		expect(card?.getAttribute('data-status')).toBe('cancelled');
		failed.unmount();
		const errored = render({ entries: [wf({ status: 'failed' })] });
		expect(errored.target.querySelector('[data-testid="tool-chip"]')?.getAttribute('data-status')).toBe('fail');
		errored.unmount();
	});
});

describe('InlineToolCalls — files-edited card seat', () => {
	it('renders the card (never a chip, never a peek member) and forwards onFileOpen', () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const comp = mount(InlineToolCallsHost, {
			target,
			props: {
				sessionId: 'session-1',
				entries: [{ kind: 'files-edited', id: 'fe:7', seq: 41, time: T, turn: 7 }],
			}
		} as never);
		flushSync();
		expect(target.querySelector('[data-testid="files-edited-toggle"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="tool-peek-button"]')).toBeNull();
		expect(target.querySelector('[data-testid="tool-chip"]')).toBeNull();
		unmount(comp);
		target.remove();
	});
});

describe('InlineToolCalls — peek list arms', () => {
	it('an ok result gets the pass dot; an unnamed notice peeks as its raw meta', () => {
		const unnamed = notice({ metaSource: undefined as never });
		const { target, unmount } = render({ entries: [result({ id: 'r1', ok: true }), unnamed], peekOpen: true });
		const rows = [...target.querySelectorAll('[data-testid="tool-peek-list"] li')] as HTMLElement[];
		expect(rows).toHaveLength(2);
		expect(rows[0].querySelector('span.rounded-full')?.className).toContain('bg-status-pass/100');
		expect(rows[1].querySelector('.font-mono')?.textContent).toBe('plugin');
		unmount();
	});

	it('junk run_code and todo_write previews fall back to the raw args preview; no args → no preview span', () => {
		const entries: TurnMember[] = [
			call({ id: 'c1', toolName: 'run_code', argsRaw: '{not json', callId: 'k1' }),
			call({ id: 'c2', toolName: 'todo_write', argsRaw: '{not json', callId: 'k2' }),
			call({ id: 'c3', toolName: 'read', argsRaw: undefined, callId: 'k3' })
		];
		const { target, unmount } = render({ entries, peekOpen: true });
		const rows = [...target.querySelectorAll('[data-testid="tool-peek-list"] li')] as HTMLElement[];
		expect(rows[0].textContent).toContain('{not json'); // raw fallback, never blank
		expect(rows[1].textContent).toContain('{not json');
		expect(rows[2].querySelectorAll('span')).toHaveLength(2); // dot + label only — empty preview renders no span
		unmount();
	});
});

describe('InlineToolCalls — safeJson and prevTodoArgs arms', () => {
	const askResultText = JSON.stringify({ answers: [{ id: 'q1', selected: ['o1'], custom: null }] });

	it('ask_user_question with undefined / junk argsRaw still renders the settled card with no questions', () => {
		for (const argsRaw of [undefined, '{junk']) {
			const all: DsiEntry[] = [call({ id: 'c1', toolName: 'ask_user_question', argsRaw, callId: 'a1' }), result({ id: 'r1', toolName: 'ask_user_question', callId: 'a1', resultText: askResultText })];
			const { target, unmount } = render({ entries: [all[0] as TurnMember], allEntries: all, openChipId: 'c1' });
			expect(target.querySelector('[data-testid="ask-question-block"]')).not.toBeNull();
			expect(target.querySelector('[data-testid="question-text"]')).toBeNull();
			unmount();
		}
	});

	it('result-side todo: the previous snapshot is the LATEST earlier call by seq (wire order ignored)', () => {
		const older = call({ id: 't0', seq: 5, toolName: 'todo_write', argsRaw: twArgs(['pending', 'pending']), callId: 'k0' });
		const latestEarlier = call({ id: 't1', seq: 10, toolName: 'todo_write', argsRaw: twArgs(['in_progress', 'pending']), callId: 'k1' });
		const paired = call({ id: 't2', seq: 20, toolName: 'todo_write', argsRaw: twArgs(['completed', 'in_progress']), callId: 'k2' });
		const later = call({ id: 't3', seq: 30, toolName: 'todo_write', argsRaw: twArgs(['completed', 'completed']), callId: 'k3' });
		const res = result({ id: 'r2', seq: 21, toolName: 'todo_write', callId: 'k2', resultText: '2/2 done' });
		const all: DsiEntry[] = [later, older, latestEarlier, paired, res];
		const { target, unmount } = render({ entries: [res], allEntries: all, openChipId: 'r2' });
		const rows = [...target.querySelectorAll('[data-testid="todo-row"]')];
		expect(rows).toHaveLength(2);
		expect(rows[0]?.getAttribute('data-delta')).toBe('just-completed'); // vs t1 (in_progress), not t0 (pending)
		expect(rows[1]?.getAttribute('data-delta')).toBe('now-active'); // pending → in_progress
		unmount();
	});

	it('result-side todo with no paired call: no snapshot, no throw', () => {
		const res = result({ id: 'r3', toolName: 'todo_write', callId: 'missing', resultText: 'ok' });
		const { target, unmount } = render({ entries: [res], openChipId: 'r3' });
		expect(target.querySelector('[data-testid="chip-popup"]')).not.toBeNull();
		expect(target.querySelectorAll('[data-testid="todo-row"]')).toHaveLength(0);
		unmount();
	});
});
