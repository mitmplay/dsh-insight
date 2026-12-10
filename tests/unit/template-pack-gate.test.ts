/** ADR-0109 D3: the package ships the template clean and whole. */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { clean, EXPECTED, isSidecar, verify } from '../../scripts/template-pack-gate.mjs';

const real = join(import.meta.dirname, '..', '..', 'template');
let scratch: string | undefined;

/** A scratch copy of the real template/, so the real one is never dirtied. */
function copyOfReal() {
	scratch = mkdtempSync(join(tmpdir(), 'dsi-pack-gate-'));
	const template = join(scratch, 'template');
	cpSync(real, template, { recursive: true });
	return template;
}

function files(dir: string, prefix = ''): string[] {
	return readdirSync(dir, { withFileTypes: true })
		.flatMap((entry) =>
			entry.isDirectory()
				? files(join(dir, entry.name), `${prefix}${entry.name}/`)
				: [`${prefix}${entry.name}`]
		)
		.sort();
}

const shippedOf = () => [...EXPECTED].sort();

afterEach(() => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	scratch = undefined;
});

describe('template-pack-gate', () => {
	it('EXPECTED is the eight shipped template files', () => {
		expect([...EXPECTED].sort()).toEqual([
			'dsi-preset/a2a.sqlite',
			'dsi-preset/config.json',
			'dsi-preset/prompts.sqlite',
			'dsi-preset/resources/plugins-reff.md',
			'dsi-preset/resources/skills-reff.md',
			'dsi-preset/settings.yaml',
			'local-chat-preset/cordis.patch.yml',
			'local-chat-preset/package.json'
		]);
	});

	it('isSidecar names -shm and .sqlite-wal only', () => {
		expect(isSidecar('prompts.sqlite-shm')).toBe(true);
		expect(isSidecar('x.sqlite-wal')).toBe(true);
		expect(isSidecar('prompts.sqlite')).toBe(false);
		expect(isSidecar('.DS_Store')).toBe(false);
	});

	it('the real template/ verifies clean and clean has nothing to do', () => {
		const shipped = [...EXPECTED].sort();
		expect(files(real)).toEqual(shipped);
		expect(verify(real)).toEqual([]);
		expect(clean(real)).toEqual([]);
		expect(files(real)).toEqual(shipped);
	});

	it('clean removes sidecars only; verify names them before and is [] after', () => {
		const template = copyOfReal();
		mkdirSync(join(template, '.dsi'));
		const sidecars = ['dsi-preset/prompts.sqlite-wal', 'dsi-preset/x.sqlite-shm', '.dsi/prompts.sqlite-shm'];
		for (const extra of [...sidecars, 'dsi-preset/.DS_Store']) writeFileSync(join(template, extra), '');

		expect(verify(template)).toEqual([...sidecars, 'dsi-preset/.DS_Store'].sort());

		expect(clean(template).sort()).toEqual([...sidecars].sort());
		expect(files(template)).toEqual([...shippedOf(), 'dsi-preset/.DS_Store'].sort()); // exactly the three, nothing else

		rmSync(join(template, 'dsi-preset', '.DS_Store'));
		expect(verify(template)).toEqual([]);
	});

	it('a missing expected file is named by verify', () => {
		const template = copyOfReal();
		rmSync(join(template, 'dsi-preset', 'settings.yaml'));
		expect(verify(template)).toEqual(['dsi-preset/settings.yaml']);
	});

	it('an unexpected non-sidecar file is named by verify and NOT removed by clean', () => {
		const template = copyOfReal();
		writeFileSync(join(template, '.DS_Store'), 'finder');
		expect(verify(template)).toEqual(['.DS_Store']);
		expect(clean(template)).toEqual([]);
		expect(readFileSync(join(template, '.DS_Store'), 'utf-8')).toBe('finder');
	});
});
