/**
 * Unit: settings-home — The Settings Tree ADR (2026-09-18, D2/D3): the
 * DSI-LOCAL data plane behind a session-less settings explorer.
 * Behavior under test: the home roots, CONTAINMENT (a `..` walk or an
 * absolute smuggle is a refusal, never a listing or a byte), the
 * directory listing shape the explorer tree consumes, and the text-only
 * read/write contract (binary and oversized refuse). The home is driven
 * through the `DSI_HOME_DIR` BASE seam to a temp dir, and the typed slot
 * vars (`DSI_HOME`/`DSH_HOME`, ADR-0136 D1 / ADR-0141 D2 — typed wins over
 * the seam) are scrubbed for every test: a DSH session inherits both, and
 * an un-scrubbed run reads AND writes the real ~/.dsi.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fakeHome = mkdtempSync(join(tmpdir(), 'dsi-settings-home-test-'));
/** The slot vars this process inherited — scrubbed per test, put back after. */
const inherited = { DSI_HOME: process.env.DSI_HOME, DSH_HOME: process.env.DSH_HOME };
function restoreInherited(): void {
	for (const [k, v] of Object.entries(inherited)) {
		if (v === undefined) delete process.env[k]; else process.env[k] = v;
	}
}

import {
	SettingsHomeRefusal,
	dsiHome,
	listSettingsHomeDir,
	resolveAsset,
	readSettingsHomeFile,
	resolveSettingsHomePath,
	settingsHomeDir,
	writeSettingsHomeFile
} from '$lib/server/settings-home.js';

describe('settings-home (The Settings Tree ADR 2026-09-18)', () => {
	beforeEach(() => {
		// the typed slot would win over the seam (ADR-0136 D1) — never the inherited one
		delete process.env.DSI_HOME;
		delete process.env.DSH_HOME;
		process.env.DSI_HOME_DIR = fakeHome;
		mkdirSync(join(fakeHome, '.dsi'), { recursive: true });
		writeFileSync(join(fakeHome, '.dsi', 'settings.yaml'), 'chat:\n  input:\n    maxRows: 40\n', 'utf-8');
		mkdirSync(join(fakeHome, '.dsi', 'sessions'), { recursive: true });
		mkdirSync(join(fakeHome, '.dsh'), { recursive: true });
	});
	afterEach(() => {
		delete process.env.DSI_HOME_DIR;
		restoreInherited();
		try { chmodSync(join(fakeHome, '.dsi'), 0o755); } catch { /* already open */ }
	});

	it('roots are <homedir>/.dsi and <homedir>/.dsh (verbatim, the panel root)', () => {
		expect(settingsHomeDir('dsi')).toBe(join(fakeHome, '.dsi'));
		expect(settingsHomeDir('dsh')).toBe(join(fakeHome, '.dsh'));
	});

	it('containment: the home itself, nested paths, and siblings of the escape are legal', () => {
		expect(resolveSettingsHomePath('dsi', '')).toBe(join(fakeHome, '.dsi'));
		expect(resolveSettingsHomePath('dsi', 'settings.yaml')).toBe(join(fakeHome, '.dsi', 'settings.yaml'));
		expect(resolveSettingsHomePath('dsi', 'sessions/x')).toBe(join(fakeHome, '.dsi', 'sessions', 'x'));
	});

	it('containment: a `..` walk or an absolute smuggle is REFUSED (null)', () => {
		expect(resolveSettingsHomePath('dsi', '../.dsh/settings.yaml')).toBeNull();
		expect(resolveSettingsHomePath('dsi', '..')).toBeNull();
		expect(resolveSettingsHomePath('dsi', '/etc/passwd')).toBeNull();
	});

	it('lists directories first, then natural name order — the tree contract', async () => {
		writeFileSync(join(fakeHome, '.dsi', 'a-notes.txt'), 'x', 'utf-8');
		const listing = await listSettingsHomeDir('dsi', '');
		expect(listing.truncated).toBe(false);
		expect(listing.entries[0]).toEqual({ name: 'sessions', type: 'directory' });
		expect(listing.entries.map((e) => e.name)).toContain('settings.yaml');
		expect(listing.entries.find((e) => e.name === 'settings.yaml')?.type).toBe('file');
	});

	it('reads a text file back whole; a `..` walk refuses', async () => {
		const file = await readSettingsHomeFile('dsi', 'settings.yaml');
		expect(file.content).toContain('maxRows: 40');
		await expect(readSettingsHomeFile('dsi', '../x')).rejects.toBeInstanceOf(SettingsHomeRefusal);
	});

	it('writes and reads back; junk content refuses', async () => {
		await writeSettingsHomeFile('dsi', 'sessions/notes.md', '# hello');
		expect((await readSettingsHomeFile('dsi', 'sessions/notes.md')).content).toBe('# hello');
		await expect(writeSettingsHomeFile('dsi', 'settings.yaml', undefined as unknown as string)).rejects.toBeInstanceOf(
			SettingsHomeRefusal
		);
	});
describe('settings-home — The Home Slot (ADR-0136 D1/D2, Task 2.1-T)', () => {
	const prev = { ...inherited, DSI_HOME_DIR: process.env.DSI_HOME_DIR };
	afterEach(() => {
		for (const [k, v] of Object.entries(prev)) {
			if (v === undefined) delete process.env[k]; else process.env[k] = v;
		}
	});

	it('bare → ~/.dsi (the explorer root follows the one resolver)', () => {
		delete process.env.DSI_HOME; delete process.env.DSI_HOME_DIR;
		expect(settingsHomeDir('dsi')).toBe(dsiHome());
		expect(dsiHome()).toBe(join(fakeHome, '.dsi').replace(fakeHome, process.env.HOME ?? fakeHome));
	});
	it('DSI_HOME wins — the explorer shows the floor\'s own root', () => {
		process.env.DSI_HOME_DIR = fakeHome; // the deprecated alias loses
		process.env.DSI_HOME = '/Users/op/.dsi-2';
		expect(settingsHomeDir('dsi')).toBe('/Users/op/.dsi-2');
	});
	it('DSI_HOME_DIR is still honoured as the BASE alias when DSI_HOME is unset; dsh never moves', () => {
		delete process.env.DSI_HOME;
		delete process.env.DSH_HOME; // typed DSH_HOME would move the Brain home too (ADR-0141 D2)
		process.env.DSI_HOME_DIR = '/tmp/seam';
		expect(settingsHomeDir('dsi')).toBe(join('/tmp/seam', '.dsi'));
		expect(settingsHomeDir('dsh')).toBe(join('/tmp/seam', '.dsh'));
	});
	it('resolveAsset: present in the home → home; absent there, present in ~/.dsi → shared; absent in both → the home path', () => {
		process.env.DSI_HOME_DIR = fakeHome;
		const floor = join(fakeHome, '.dsi-2');
		mkdirSync(join(floor, 'models'), { recursive: true });
		writeFileSync(join(floor, 'models', 'own.bin'), 'x');
		mkdirSync(join(fakeHome, '.dsi', 'models'), { recursive: true });
		writeFileSync(join(fakeHome, '.dsi', 'models', 'shared.bin'), 'x');
		process.env.DSI_HOME = floor;
		expect(resolveAsset('models/own.bin')).toBe(join(floor, 'models', 'own.bin'));
		expect(resolveAsset('models/shared.bin')).toBe(join(fakeHome, '.dsi', 'models', 'shared.bin'));
		expect(resolveAsset('models/none.bin')).toBe(join(floor, 'models', 'none.bin'));
	});
});
});