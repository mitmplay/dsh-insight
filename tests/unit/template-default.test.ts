/**
 * The test that leaves home (ADR-0109 D4). Every other template test brings
 * its own path through the DSI_TEMPLATE_PATH seam, so the shipped default
 * was never exercised — and a renamed template folder hid for eleven days
 * (RCA 2026-12-10, The Template That Moved). Here the seam is UNSET: the
 * launcher's default and the server's default must be one directory that
 * exists, and no reader may name the old folder again.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { dsiTemplatePath } from '../../bin/lib/dsi-config.mjs';
import { templateHomePath } from '$lib/server/settings-document.js';

const repoRoot = join(import.meta.dirname, '..', '..');
let saved: string | undefined;

beforeEach(() => {
	saved = process.env.DSI_TEMPLATE_PATH;
	delete process.env.DSI_TEMPLATE_PATH;
});
afterEach(() => {
	if (saved === undefined) delete process.env.DSI_TEMPLATE_PATH;
	else process.env.DSI_TEMPLATE_PATH = saved;
});

describe('the shipped template default — with DSI_TEMPLATE_PATH unset', () => {
	it('the launcher and the server resolve the same existing template/dsi-preset', () => {
		const launcher = dsiTemplatePath();
		expect(launcher.endsWith(join('template', 'dsi-preset'))).toBe(true);
		expect(templateHomePath()).toBe(launcher);
		expect(existsSync(launcher)).toBe(true);
	});

	it('holds the files a first run copies into ~/.dsi', () => {
		const home = templateHomePath();
		for (const entry of [
			'settings.yaml',
			'prompts.sqlite',
			'a2a.sqlite',
			'config.json',
			join('resources', 'plugins-reff.md'),
			join('resources', 'skills-reff.md')
		]) {
			expect(existsSync(join(home, entry)), entry).toBe(true);
		}
	});

	it('ships a settings.yaml with 13 top-level keys, dsitoken: "" right before telegram:, and fail-closed bots[] (ADR-0116 D7)', () => {
		const raw = readFileSync(join(templateHomePath(), 'settings.yaml'), 'utf-8');
		const doc = parse(raw) as Record<string, unknown>;
		expect(typeof doc).toBe('object');
		expect(doc).not.toBeNull();
		const keys = Object.keys(doc);
		expect(keys).toHaveLength(13);
		expect(keys.indexOf('dsitoken')).toBe(keys.indexOf('telegram') - 1);
		expect(doc['dsitoken']).toBe('');

		const tg = doc['telegram'] as { bots: Array<Record<string, unknown>>; token?: unknown };
		expect(tg.token).toBeUndefined();
		expect(Array.isArray(tg.bots)).toBe(true);
		expect(tg.bots).toHaveLength(1);
		expect(tg.bots[0]).toEqual({
			name: 'telegram-1',
			botToken: '',
			allowUserIds: [],
			agentPreset: 'bot-ops'
		});
		expect(String(tg.bots[0]!['name'])).toMatch(/^[a-z][a-z0-9-]{0,31}$/);

		const wa = doc['whatsapp'] as { bots: Array<Record<string, unknown>> };
		expect(Array.isArray(wa.bots)).toBe(true);
		expect(wa.bots).toHaveLength(1);
		expect(wa.bots[0]).toEqual({
			name: 'whatsapp-1',
			privateMessage: 'mention',
			allowJids: [],
			agentPreset: 'bot-ops',
			allowGroups: false
		});
		expect(String(wa.bots[0]!['name'])).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
	});
});

describe('no reader names the old template/.dsi again', () => {
	/** Comment-stripped source: a comment may cite the old name as history. */
	function code(file: string): string {
		return readFileSync(join(repoRoot, file), 'utf-8')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/(^|[^:])\/\/.*$/gm, '$1');
	}

	const readers = ['bin/dsi.mjs', 'bin/lib/dsi-config.mjs', 'src/lib/server/settings-document.ts'];

	it.each(readers)('%s has no join(…) naming template + .dsi', (file) => {
		expect(code(file)).not.toMatch(/join\([^;]*?'template'\s*,\s*'\.dsi'/);
	});

	it.each(readers)('%s has no literal template/.dsi outside a comment', (file) => {
		expect(code(file)).not.toContain('template/.dsi');
	});
});
