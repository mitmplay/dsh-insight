import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { USAGE } from '../src/floor-cli.ts';

// The planners' tests moved with them to packages/chat-bridge/tests/floor-plan.test.ts (ADR-0098 D1);
// what stays here pins the Telegram FACE: the production effects in floor-cli.ts and the
// face-neutral probe they delegate to (chat-bridge/src/floor-plan.ts).
const FACE_SRC = ['../src/floor-cli.ts', '../../chat-bridge/src/floor-plan.ts'].map((f) => readFileSync(join(import.meta.dirname, f), 'utf8'));

describe('floor-cli — the Telegram face (ADR-0093 D2/D4 as amended by 0.1.1)', () => {
	it('source gate — floor-cli.ts spawns the COMPILED entry without a loader', () => {
		const src = FACE_SRC[0]!;
		expect(src).not.toMatch(/--import/);
		expect(src).not.toMatch(/\btsx\b/);
		expect(src).toMatch(/spawn\(process\.execPath, \[join\(PKG_ROOT, 'dist', 'index\.js'\)\]/);
	});

	it('the USAGE line names the checkout spelling and the face the CLI belongs to', () => {
		expect(USAGE).toBe('usage: pnpm --dir packages/telegram-bot floor <status|on|off> [--slot k]');
	});

	it('the production probe never uses fetch() — the WHATWG blocklist would blind slot 1', () => {
		const src = FACE_SRC.join('\n')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, ''); // comments may NAME fetch(); only calls count
		expect(src).not.toMatch(/\bfetch\(/);
		expect(src).toMatch(/from 'node:http'/);
	});
});
