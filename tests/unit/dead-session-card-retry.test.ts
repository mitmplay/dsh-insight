/**
 * DeadSessionCard — the Try again affordance (Born-Late Panel T3-T,
 * ADR-0059 D2) and the per-kind rendering (ADR-0145 D6, task 3.2-T).
 * Pins: `session-unknown` keeps the reaped copy with Retry and Close;
 * `migration-required` closes and offers NO Retry (a retry cannot
 * migrate); `host-refused` shows the code; `wire-lost` shows transport
 * copy with Retry. Clicking the retry fires the wire-bound verb (never
 * close). Paraglide keys: messages.tryAgain / close / sessionNotFound /
 * reapedNote / dead*.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DeadSessionCard from '../../src/lib/components/sessions/DeadSessionCard.svelte';
import RowSessionItemHost from '../fixtures/RowSessionItemHost.svelte';
import { failureFromHostCode, wireLost, type ColdFailure } from '$lib/services/conversation/cold-failure';
import type { DsiSessionSummary, DsiWorkspaceSummary } from '../../src/lib/types';

const workspaces: DsiWorkspaceSummary[] = [];

function mountCard(failure: ColdFailure) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const onretry = vi.fn();
	const onclose = vi.fn();
	const c = mount(DeadSessionCard, {
		target,
		props: { failure, onretry, onclose }
	});
	flushSync();
	return { target, onretry, onclose, c };
}

function cardText(target: HTMLElement): string {
	return target.querySelector('[data-testid="panel-error"]')?.textContent ?? '';
}

afterEach(() => {
	vi.restoreAllMocks();
});

const reaped = failureFromHostCode('session/not-found', 'Session sch-1 not found on the DSH host.');

describe('dead-session-card Try again (ADR-0059 T3-T)', () => {
	it('the dead card renders the Try again control with the honest message', () => {
		const { target, onretry, onclose, c } = mountCard(reaped);
		const card = target.querySelector('[data-testid="panel-error"]');
		expect(card).not.toBeNull();
		expect(card?.getAttribute('role')).toBe('alert');
		expect(target.querySelector('[data-testid="panel-error-retry"]')?.textContent?.trim()).toBe('Try again');
		expect(target.querySelector('[data-testid="panel-error-close"]')).not.toBeNull();
		unmount(c);
		target.remove();
	});

	it('clicking Try again fires the retry verb (not close)', () => {
		const { target, onretry, onclose, c } = mountCard(reaped);
		(target.querySelector('[data-testid="panel-error-retry"]') as HTMLButtonElement).click();
		flushSync();
		expect(onretry).toHaveBeenCalledTimes(1);
		expect(onclose).not.toHaveBeenCalled();
		unmount(c);
		target.remove();
	});

	it('a healthy session row never shows the card or its retry', () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const session: DsiSessionSummary = {
			sessionId: 'healthy-1',
			title: 'A live session',
			workspace: '/tmp/ws',
			running: false,
			updatedAt: Date.now(),
			parentSessionId: null,
			origin: null,
			agentPreset: null
		} as never;
		const c = mount(RowSessionItemHost, { target, props: { session, workspaces } });
		flushSync();
		expect(target.querySelector('[data-testid="panel-error"]')).toBeNull();
		expect(target.querySelector('[data-testid="panel-error-retry"]')).toBeNull();
		unmount(c);
		target.remove();
	});
});

describe('dead-session-card by kind (ADR-0145 D6, 3.2-T)', () => {
	it('session-unknown keeps the reaped copy with Retry and Close', () => {
		const { target, onretry, onclose, c } = mountCard(reaped);
		const text = cardText(target);
		expect(text).toContain('Session not found'); // m.sessionNotFound title
		expect(text).toContain('reaped'); // m.reapedNote stays — the ONLY reaped kind
		expect(target.querySelector('[data-testid="panel-error-retry"]')).not.toBeNull();
		expect(target.querySelector('[data-testid="panel-error-close"]')).not.toBeNull();
		unmount(c);
		target.remove();
	});

	it('migration-required has Close and NO Retry (a retry cannot migrate)', () => {
		const { target, c } = mountCard(failureFromHostCode('session/migration-required', 'old wire'));
		expect(target.querySelector('[data-testid="panel-error-retry"]')).toBeNull();
		expect(target.querySelector('[data-testid="panel-error-close"]')).not.toBeNull();
		expect(cardText(target)).toContain('DSH'); // the copy names DSH
		unmount(c);
		target.remove();
	});

	it('host-refused shows the code', () => {
		const { target, c } = mountCard(failureFromHostCode('session/frozen', 'frostbitten'));
		expect(cardText(target)).toContain('session/frozen');
		expect(target.querySelector('[data-testid="panel-error-retry"]')).not.toBeNull();
		unmount(c);
		target.remove();
	});

	it('tail-failed shows the message with Retry', () => {
		const { target, c } = mountCard({ kind: 'tail-failed', message: 'relay hiccup' });
		expect(cardText(target)).toContain('relay hiccup');
		expect(target.querySelector('[data-testid="panel-error-retry"]')).not.toBeNull();
		unmount(c);
		target.remove();
	});

	it('wire-lost shows the transport copy with Retry (never the reaped note)', () => {
		const { target, c } = mountCard(wireLost('dsh-connection: transport failure for session/history: HTTP 503'));
		const text = cardText(target);
		expect(text).toContain('wire dropped'); // m.deadWireLostTitle
		expect(text).not.toContain('reaped'); // transport trouble never says reaped
		expect(target.querySelector('[data-testid="panel-error-retry"]')).not.toBeNull();
		unmount(c);
		target.remove();
	});
});
