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

	it('ships a settings.yaml with its 12 top-level keys', () => {
		const doc = parse(readFileSync(join(templateHomePath(), 'settings.yaml'), 'utf-8'));
		expect(typeof doc).toBe('object');
		expect(doc).not.toBeNull();
		expect(Object.keys(doc as Record<string, unknown>)).toHaveLength(12);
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
