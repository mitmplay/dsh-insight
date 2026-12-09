// @vitest-environment node
/**
 * SessionDirectory.listSessions — the birth registry join (ADR-0104 D1/D2).
 * birthDoor comes from the registry and nothing else: a `bot-ops` row with
 * no entry stays null (the anti-goal); a missing file leaves all null.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionDirectory } from '$lib/server/connection/session-directory';
import { normalizeSessionRow } from '$lib/server/connection/normalize';

let home: string;

function row(sessionId: string, preset?: string) {
	return { sessionId, cwd: '/w', projections: { values: preset ? { agentPreset: preset } : {} } };
}

function directoryWith(rows: unknown[]): SessionDirectory {
	const conn = {
		rpc: async () => ({ items: rows }),
		log: () => {},
		downlinks: { waitForProjections: async () => null }
	};
	return new SessionDirectory(conn as never);
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'birth-dir-'));
	process.env.DSI_CONFIG_PATH = join(home, 'settings.yaml');
});

afterEach(() => {
	delete process.env.DSI_CONFIG_PATH;
});

describe('SessionDirectory.listSessions — birthDoor join', () => {
	it('sets birthDoor from the registry: B is whatsapp, A and C are null', async () => {
		writeFileSync(
			join(home, 'session-births.json'),
			JSON.stringify([{ sessionId: 'B', door: 'whatsapp', createdAt: '2026-12-09T00:00:00.000Z' }])
		);
		const { items } = await directoryWith([row('A'), row('B'), row('C')]).listSessions();
		expect(items.map((s) => [s.sessionId, s.birthDoor])).toEqual([
			['A', null],
			['B', 'whatsapp'],
			['C', null]
		]);
	});

	it('a bot-ops / bot-coder row with no registry entry stays null (D2 anti-goal)', async () => {
		writeFileSync(join(home, 'session-births.json'), '[]');
		const { items } = await directoryWith([row('A', 'bot-ops'), row('B', 'bot-coder')]).listSessions();
		expect(items.map((s) => s.agentPreset)).toEqual(['bot-ops', 'bot-coder']);
		expect(items.map((s) => s.birthDoor)).toEqual([null, null]);
	});

	it('a missing registry file → all null, no throw', async () => {
		const { items } = await directoryWith([row('A'), row('B')]).listSessions();
		expect(items.map((s) => s.birthDoor)).toEqual([null, null]);
	});

	it('a malformed registry file → all null, one warn line', async () => {
		writeFileSync(join(home, 'session-births.json'), 'nope');
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { items } = await directoryWith([row('A')]).listSessions();
		expect(items[0].birthDoor).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it('normalizeSessionRow on a bare row yields birthDoor null', () => {
		expect(normalizeSessionRow(row('A') as never).birthDoor).toBeNull();
	});
});
