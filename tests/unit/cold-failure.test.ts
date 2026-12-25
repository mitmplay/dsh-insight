/**
 * ADR-0145 D5 — Wave 1 task 1.1-T: the cold-failure contract pins.
 * One case per host-code branch (session/not-found → session-unknown;
 * session/migration-required → migration-required; any other code →
 * host-refused carrying its code), the wireLost/tailFailed shapes,
 * and exhaustiveness — every kind in the union is constructible from
 * the module's own surface.
 */
import { describe, expect, it } from 'vitest';
import {
	type ColdFailure,
	failureFromHostCode,
	tailFailed,
	wireLost
} from '../../src/lib/services/conversation/cold-failure.js';

describe('failureFromHostCode — one case per code branch (1.1-T)', () => {
	it('session/not-found → session-unknown (the ONLY reaped kind)', () => {
		expect(failureFromHostCode('session/not-found', 'gone')).toEqual({
			kind: 'session-unknown',
			message: 'gone'
		});
	});

	it('session/migration-required → migration-required', () => {
		expect(failureFromHostCode('session/migration-required', 'old wire')).toEqual({
			kind: 'migration-required',
			message: 'old wire'
		});
	});

	it('any other code → host-refused carrying the code verbatim', () => {
		expect(failureFromHostCode('session/frozen', 'nope')).toEqual({
			kind: 'host-refused',
			code: 'session/frozen',
			message: 'nope'
		});
		expect(failureFromHostCode('permission/denied', 'nope').kind).toBe('host-refused');
	});
});

describe('wireLost / tailFailed — shapes (1.1-T)', () => {
	it('wireLost carries kind wire-lost and the message', () => {
		expect(wireLost('dsh-connection: transport failure for session/history: HTTP 503')).toEqual({
			kind: 'wire-lost',
			message: 'dsh-connection: transport failure for session/history: HTTP 503'
		});
	});

	it('tailFailed carries kind tail-failed and the message', () => {
		expect(tailFailed('relay hiccup')).toEqual({ kind: 'tail-failed', message: 'relay hiccup' });
	});
});

describe('exhaustiveness — every kind constructible (1.1-T)', () => {
	it('all five kinds are reachable from the module surface', () => {
		const kinds: ColdFailure['kind'][] = [
			failureFromHostCode('session/not-found', 'm').kind,
			failureFromHostCode('session/migration-required', 'm').kind,
			failureFromHostCode('session/other', 'm').kind,
			wireLost('m').kind,
			tailFailed('m').kind
		];
		expect([...kinds].sort()).toEqual(
			['host-refused', 'migration-required', 'session-unknown', 'tail-failed', 'wire-lost'].sort()
		);
	});
});
