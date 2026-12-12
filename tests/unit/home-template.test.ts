import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
	ensureDsiHome,
	readSettingsDocument,
	templateHomePath
} from '$lib/server/settings-document.js';

let root: string;
let template: string;
let home: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'dsi-home-template-'));
	template = join(root, 'template');
	home = join(root, 'home');
	mkdirSync(template, { recursive: true });
	writeFileSync(join(template, 'settings.yaml'), 'home:\n  refreshMs: 1234\n', 'utf-8');
	writeFileSync(join(template, 'prompts.sqlite'), 'seed-bytes', 'utf-8');
	mkdirSync(join(template, 'resources'));
	writeFileSync(join(template, 'resources', 'skills-reff.md'), '# skills', 'utf-8');
	writeFileSync(join(template, 'config.json'), '{}', 'utf-8');
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
	delete process.env.DSI_TEMPLATE_PATH;
});

describe('ensureDsiHome', () => {
	it('defaults to template/dsi-preset under the cwd when DSI_TEMPLATE_PATH is unset (ADR-0109 D1)', () => {
		delete process.env.DSI_TEMPLATE_PATH;
		const shipped = join(process.cwd(), 'template', 'dsi-preset');
		expect(templateHomePath()).toBe(shipped);
		for (const entry of ['settings.yaml', 'prompts.sqlite', 'a2a.sqlite', 'resources']) {
			expect(existsSync(join(shipped, entry)), entry).toBe(true);
		}
		process.env.DSI_TEMPLATE_PATH = '/elsewhere/template';
		expect(templateHomePath()).toBe('/elsewhere/template');
	});

	// ADR-0109 D5: homes the stale template path left partial repair on their
	// next start; every other settings file stays byte-identical.
	it('D5a — removes stray sidecars beside an absent prompts.sqlite, then lands the database', () => {
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'home:\n  refreshMs: 9\n', 'utf-8');
		writeFileSync(join(home, 'prompts.sqlite-shm'), '', 'utf-8');
		writeFileSync(join(home, 'prompts.sqlite-wal'), '', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		expect(readdirSync(home).sort()).toEqual(['config.json', 'prompts.sqlite', 'resources', 'settings.yaml']);
		expect(readFileSync(join(home, 'prompts.sqlite'), 'utf-8')).toBe('seed-bytes');
	});

	it('D5a — keeps the sidecars of a database the home already has', () => {
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'home:\n  refreshMs: 9\n', 'utf-8');
		writeFileSync(join(home, 'prompts.sqlite'), 'live', 'utf-8');
		writeFileSync(join(home, 'prompts.sqlite-wal'), 'log', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		expect(readFileSync(join(home, 'prompts.sqlite-wal'), 'utf-8')).toBe('log');
	});

	it('D5b — fills the launcher stub with the template keys and keeps its token', () => {
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'dsh:\n  authToken: t\n', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		const doc = parse(readFileSync(join(home, 'settings.yaml'), 'utf-8')) as Record<string, unknown>;
		expect(doc['dsh']).toEqual({ authToken: 't' });
		expect(doc['home']).toEqual({ refreshMs: 1234 });
		expect(Object.keys(doc).sort()).toEqual(['dsh', 'home']);
	});

	it('D5b — a settings file with other keys stays byte-identical', () => {
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'home:\n  refreshMs: 9\n', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		expect(readFileSync(join(home, 'settings.yaml'), 'utf-8')).toBe('home:\n  refreshMs: 9\n');
	});

	it('D5b — a settings file holding home and dsh stays byte-identical', () => {
		mkdirSync(home, { recursive: true });
		const text = 'home:\n  refreshMs: 9\ndsh:\n  authToken: keep\n';
		writeFileSync(join(home, 'settings.yaml'), text, 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		expect(readFileSync(join(home, 'settings.yaml'), 'utf-8')).toBe(text);
	});

	it('D5b — an unparseable settings file stays byte-identical and does not throw', () => {
		mkdirSync(home, { recursive: true });
		const text = 'home: [unclosed\n';
		writeFileSync(join(home, 'settings.yaml'), text, 'utf-8');
		expect(() => ensureDsiHome(home, template)).not.toThrow();
		expect(readFileSync(join(home, 'settings.yaml'), 'utf-8')).toBe(text);
	});

	it('D5b — a stub without a parseable template settings file is left alone', () => {
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'dsh:\n  authToken: t\n', 'utf-8');
		rmSync(join(template, 'settings.yaml'));
		expect(() => ensureDsiHome(home, template)).not.toThrow();
		expect(readFileSync(join(home, 'settings.yaml'), 'utf-8')).toBe('dsh:\n  authToken: t\n');
	});
	it('clones the template into a missing home', () => {
		expect(ensureDsiHome(home, template)).toBe('cloned');
		expect(readSettingsDocument('dsi', join(home, 'settings.yaml')).text).toContain('refreshMs: 1234');
		expect(existsSync(join(home, 'prompts.sqlite'))).toBe(true);
	});

	it('tops up a settings-only seeded home without clobbering it (dsi dsh --sync race)', () => {
		// bin/dsi.mjs seeds settings.yaml (and so the home directory) BEFORE the
		// server child runs — the old exists-guard skipped the DB clone entirely
		// (2026-11-08 RCA: fresh install shipped 0 of 49 template prompts).
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'home:\n  refreshMs: 9\n', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		// seeded settings survive untouched…
		expect(readSettingsDocument('dsi', join(home, 'settings.yaml')).text).toContain(
			'refreshMs: 9'
		);
		// …while the template files the seed never wrote now land.
		expect(readFileSync(join(home, 'prompts.sqlite'), 'utf-8')).toBe('seed-bytes');
	});

	it('merge never overwrites files the home already has', () => {
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'home:\n  refreshMs: 9\n', 'utf-8');
		writeFileSync(join(home, 'prompts.sqlite'), 'live-bytes', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		expect(readFileSync(join(home, 'prompts.sqlite'), 'utf-8')).toBe('live-bytes');
	});

	it('leaves an arbitrary pre-created directory without the seed signature alone', () => {
		mkdirSync(home, { recursive: true });
		expect(ensureDsiHome(home, template)).toBe('exists');
		expect(existsSync(join(home, 'prompts.sqlite'))).toBe(false);
		expect(existsSync(join(home, 'settings.yaml'))).toBe(false);
	});

	it('no-ops without a template', () => {
		expect(ensureDsiHome(home, join(root, 'absent'))).toBe('no-template');
		expect(existsSync(home)).toBe(false);
	});

	it('resolves the template via DSI_TEMPLATE_PATH', () => {
		process.env.DSI_TEMPLATE_PATH = template;
		expect(templateHomePath()).toBe(template);
		expect(ensureDsiHome(home)).toBe('cloned');
	});

	it('clones on a plain settings read when the home is missing', () => {
		const settingsPath = join(home, 'settings.yaml');
		process.env.DSI_TEMPLATE_PATH = template;
		expect(ensureDsiHome(home, join(root, 'absent'))).toBe('no-template');
		const doc = readSettingsDocument('dsi', settingsPath);
		expect(doc.missing).toBe(false);
		expect(doc.text).toContain('refreshMs: 1234');
	});
	// ADR-0116 D3/D4: cloned bridge templates mint dsitoken; widened stub repair accepts { dsh, dsitoken }.
	it('ADR-0116 D3 — cloned template with dsitoken: "" mints a 48-hex dsitoken right before telegram:', () => {
		writeFileSync(join(template, 'settings.yaml'), 'home:\n  refreshMs: 1234\ndsitoken: ""\ntelegram:\n  bots: []\n', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('cloned');
		const doc = parse(readFileSync(join(home, 'settings.yaml'), 'utf-8')) as Record<string, unknown>;
		const keys = Object.keys(doc);
		expect(keys.indexOf('dsitoken')).toBe(keys.indexOf('telegram') - 1);
		expect(doc['dsitoken']).toMatch(/^[0-9a-f]{48}$/);
	});

	it('ADR-0116 D4 — repairs a { dsh } stub against a bridge template, preserving dsh and minting dsitoken', () => {
		writeFileSync(join(template, 'settings.yaml'), 'home:\n  refreshMs: 1234\ndsitoken: ""\ntelegram:\n  bots: []\n', 'utf-8');
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, 'settings.yaml'), 'dsh:\n  authToken: t\n', 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		const doc = parse(readFileSync(join(home, 'settings.yaml'), 'utf-8')) as Record<string, unknown>;
		expect(doc['dsh']).toEqual({ authToken: 't' });
		expect(doc['home']).toEqual({ refreshMs: 1234 });
		expect(doc['dsitoken']).toMatch(/^[0-9a-f]{48}$/);
	});

	it('ADR-0116 D4 — repairs a { dsh, dsitoken } launcher stub, preserving both keys while merging template keys', () => {
		writeFileSync(join(template, 'settings.yaml'), 'home:\n  refreshMs: 1234\ndsitoken: ""\ntelegram:\n  bots: []\n', 'utf-8');
		mkdirSync(home, { recursive: true });
		const existingToken = 'a'.repeat(48);
		writeFileSync(join(home, 'settings.yaml'), `dsh:\n  authToken: t\ndsitoken: ${existingToken}\n`, 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		const doc = parse(readFileSync(join(home, 'settings.yaml'), 'utf-8')) as Record<string, unknown>;
		expect(doc['dsh']).toEqual({ authToken: 't' });
		expect(doc['dsitoken']).toBe(existingToken);
		expect(doc['home']).toEqual({ refreshMs: 1234 });
	});

	it('ADR-0116 D4 — non-stub settings with home + dsh + dsitoken stays byte-identical on merged', () => {
		mkdirSync(home, { recursive: true });
		const text = 'home:\n  refreshMs: 9\ndsh:\n  authToken: keep\ndsitoken: ""\n';
		writeFileSync(join(home, 'settings.yaml'), text, 'utf-8');
		expect(ensureDsiHome(home, template)).toBe('merged');
		expect(readFileSync(join(home, 'settings.yaml'), 'utf-8')).toBe(text);
	});
});
