// @vitest-environment node
/**
 * birth-registry (ADR-0104 D1): absent file → []; append then load; a
 * repeated sessionId is not duplicated; malformed JSON → [] without a
 * throw; the written file is valid JSON; isBirthDoor accepts exactly the
 * two doors (the row `origin` values 'side'/'subagent' are NOT doors).
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	appendBirth,
	birthRegistryPath,
	isBirthDoor,
	loadBirthRegistry
} from '$lib/server/birth-registry';

let dir: string;
let path: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'birth-registry-'));
	path = join(dir, 'session-births.json');
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('birth-registry', () => {
	it('an absent file loads as an empty list', () => {
		expect(loadBirthRegistry(path)).toEqual([]);
	});

	it('append then load → one record carrying its door', () => {
		appendBirth(path, { sessionId: 's-1', door: 'telegram', createdAt: '2026-12-09T00:00:00.000Z' });
		expect(loadBirthRegistry(path)).toEqual([
			{ sessionId: 's-1', door: 'telegram', createdAt: '2026-12-09T00:00:00.000Z' }
		]);
	});

	it('appending the same sessionId twice keeps one record', () => {
		appendBirth(path, { sessionId: 's-1', door: 'telegram', createdAt: '2026-12-09T00:00:00.000Z' });
		appendBirth(path, { sessionId: 's-1', door: 'whatsapp', createdAt: '2026-12-09T00:01:00.000Z' });
		const records = loadBirthRegistry(path);
		expect(records).toHaveLength(1);
		expect(records[0].door).toBe('telegram');
	});

	it('a malformed file loads as [] and does not throw (one warn line)', () => {
		writeFileSync(path, '{ not json', 'utf-8');
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(loadBirthRegistry(path)).toEqual([]);
		expect(warn).toHaveBeenCalledTimes(1);
		writeFileSync(path, '{"root":"not an array"}', 'utf-8');
		expect(loadBirthRegistry(path)).toEqual([]);
	});

	it('the written file is valid JSON', () => {
		appendBirth(path, { sessionId: 's-2', door: 'whatsapp', createdAt: '2026-12-09T00:00:00.000Z' });
		expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual([
			{ sessionId: 's-2', door: 'whatsapp', createdAt: '2026-12-09T00:00:00.000Z' }
		]);
	});

	it('appends into a directory that does not exist yet (atomic temp + rename)', () => {
		const nested = join(dir, 'home', 'session-births.json');
		appendBirth(nested, { sessionId: 's-3', door: 'telegram', createdAt: '2026-12-09T00:00:00.000Z' });
		expect(loadBirthRegistry(nested).map((r) => r.sessionId)).toEqual(['s-3']);
	});

	it('isBirthDoor accepts the two doors and nothing else', () => {
		expect(isBirthDoor('telegram')).toBe(true);
		expect(isBirthDoor('whatsapp')).toBe(true);
		for (const v of ['side', 'subagent', 'bot', '', undefined, null, 1]) {
			expect(isBirthDoor(v)).toBe(false);
		}
	});

	it('filters non-record rows out of an array root: null, primitives, empty id, bad door', () => {
		writeFileSync(
			path,
			JSON.stringify([
				null,
				's-prim',
				42,
				{ sessionId: '', door: 'telegram', createdAt: 'x' },
				{ sessionId: 's-door', door: 'side', createdAt: 'x' },
				{ sessionId: 's-ok', door: 'whatsapp', createdAt: '2026-12-09T00:00:00.000Z' }
			]),
			'utf-8'
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(loadBirthRegistry(path)).toEqual([
			{ sessionId: 's-ok', door: 'whatsapp', createdAt: '2026-12-09T00:00:00.000Z' }
		]);
		expect(warn).not.toHaveBeenCalled();
	});

	it('appendBirth refuses a non-record (null and malformed) and writes nothing', () => {
		expect(() => appendBirth(path, null as never)).toThrow('appendBirth: not a birth record');
		expect(() =>
			appendBirth(path, { sessionId: 's-x', door: 'side' as never, createdAt: 'x' })
		).toThrow('appendBirth: not a birth record');
		expect(existsSync(path)).toBe(false);
	});

	it('a path ending in a separator names its temp file .registry.<pid>.tmp', () => {
		// The basename split yields '' for a trailing separator, so the
		// writeAtomic fallback ('registry') is the temp file's stem. The file
		// cannot exist at that path, so the rename throws — the temp name is
		// pinned by the error message (ENOENT carries the full temp path).
		const sepPath = join(dir, 'nested') + '/';
		let caught: unknown;
		try {
			appendBirth(sepPath, { sessionId: 's-4', door: 'telegram', createdAt: 'x' });
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(Error);
		expect(String((caught as Error).message)).toContain(`.registry.${process.pid}.tmp`);
	});

	it('birthRegistryPath keeps the file beside a Windows-style settings path', () => {
		expect(birthRegistryPath('C:\\Users\\op\\.dsi\\settings.yaml')).toContain('session-births.json');
	});
	it('birthRegistryPath places the file beside the settings file', () => {
		expect(birthRegistryPath('/home/op/.dsi/settings.yaml')).toBe('/home/op/.dsi/session-births.json');
	});
});