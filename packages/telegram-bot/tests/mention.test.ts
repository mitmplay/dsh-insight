import { describe, expect, it } from 'vitest';

import { routeGroupMessage } from '../src/mention.ts';

describe('routeGroupMessage — the three group rules (ADR-0100 D5, the operator\'s words)', () => {
	const me = 'Relaywizard_bot';

	it('no leading @ → plain: the message is for EVERY bot', () => {
		for (const plain of ['hello team', '  hi @Relaywizard_bot', 'ping @whezagl_bot', 'mail me at a@b.com']) {
			expect(routeGroupMessage(plain, me), JSON.stringify(plain)).toEqual({ kind: 'plain' });
		}
	});

	it('@me → mine, and the rest of the line is the prompt (case-insensitive)', () => {
		expect(routeGroupMessage('@Relaywizard_bot reply with pong', me)).toEqual({ kind: 'mine', prompt: 'reply with pong' });
		expect(routeGroupMessage('@relaywizard_bot ping', me)).toEqual({ kind: 'mine', prompt: 'ping' });
		expect(routeGroupMessage('  @Relaywizard_bot\n  two lines\n', me)).toEqual({ kind: 'mine', prompt: 'two lines' });
	});

	it('@me with nothing after it is still mine, with an empty prompt (the router answers with a hint)', () => {
		expect(routeGroupMessage('@Relaywizard_bot', me)).toEqual({ kind: 'mine', prompt: '' });
	});

	it('any other leading @name → other: not mine, whether a bot, a human or unknown', () => {
		for (const other of ['@whezagl_bot status', '@some_human hey', '@unknown_bot x', '@Relaywizard_bot2 hi']) {
			expect(routeGroupMessage(other, me), other).toEqual({ kind: 'other' });
		}
	});
});
