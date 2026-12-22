import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { dsiHome, dsiJoin, dsiJoinIn, resolveAsset } from '../src/home.ts';

const BASE = '/home/op';

describe('dsiHome — the home follows the digit (ADR-0136 D1/D2)', () => {
	it('bare → ~/.dsi (base/.dsi)', () => {
		expect(dsiHome({}, BASE)).toBe(join(BASE, '.dsi'));
	});
	it('DSI_HOME wins, typed byte-for-byte (absolute) or resolved against the base', () => {
		expect(dsiHome({ DSI_HOME: '/Users/x/.dsi-2' }, BASE)).toBe('/Users/x/.dsi-2');
		expect(dsiHome({ DSI_HOME: ' /Users/x/.dsi-3 ' }, BASE)).toBe('/Users/x/.dsi-3');
		expect(dsiHome({ DSI_HOME: '.dsi-4' }, BASE)).toBe(join(BASE, '.dsi-4'));
	});
	it('DSI_HOME_DIR is the deprecated BASE alias — honoured only when DSI_HOME is unset', () => {
		expect(dsiHome({ DSI_HOME_DIR: '/tmp/seam' }, BASE)).toBe('/tmp/seam/.dsi');
		expect(dsiHome({ DSI_HOME_DIR: '/tmp/seam', DSI_HOME: '/x/.dsi-2' }, BASE)).toBe('/x/.dsi-2');
		expect(dsiHome({ DSI_HOME_DIR: '  ' }, BASE)).toBe(join(BASE, '.dsi'));
	});
	it('dsiJoin / dsiJoinIn build under the home, never beside it', () => {
		expect(dsiJoin('settings.yaml', 'x')).toBe(join(dsiHome(), 'settings.yaml', 'x'));
		expect(dsiJoinIn(BASE, 'logs', 'a.log')).toBe(join(BASE, '.dsi', 'logs', 'a.log'));
	});
});

describe('resolveAsset — assets fall back to the shared ~/.dsi (ADR-0136 D3)', () => {
	const base = mkdtempSync(join(tmpdir(), 'dsi-home-'));
	afterEach(() => {
		rmSync(base, { recursive: true, force: true });
	});
	it('present in the floor home → the home copy', () => {
		mkdirSync(join(base, '.dsi-2', 'models'), { recursive: true });
		writeFileSync(join(base, '.dsi-2', 'models', 'm.bin'), 'x');
		expect(resolveAsset('models/m.bin', { DSI_HOME: join(base, '.dsi-2') }, base)).toBe(join(base, '.dsi-2', 'models', 'm.bin'));
	});
	it('absent in the home, present in ~/.dsi → the shared copy', () => {
		mkdirSync(join(base, '.dsi', 'bundles'), { recursive: true });
		writeFileSync(join(base, '.dsi', 'bundles', 'b'), 'x');
		expect(resolveAsset('bundles/b', { DSI_HOME: join(base, '.dsi-2') }, base)).toBe(join(base, '.dsi', 'bundles', 'b'));
	});
	it('the shared fallback looks under the SAME base the alias names (DSI_HOME_DIR), never the real ~/.dsi', () => {
		mkdirSync(join(base, '.dsi', 'bundles'), { recursive: true });
		writeFileSync(join(base, '.dsi', 'bundles', 'shared'), 'x');
		mkdirSync(join(base, '.dsi-2'));
		expect(resolveAsset('bundles/shared', { DSI_HOME_DIR: base, DSI_HOME: join(base, '.dsi-2') }, '/nonexistent-base')).toBe(join(base, '.dsi', 'bundles', 'shared'));
	});
	it('absent in both → the HOME path (a first install writes into the floor home)', () => {
		expect(resolveAsset('bundles/new', { DSI_HOME: join(base, '.dsi-2') }, base)).toBe(join(base, '.dsi-2', 'bundles', 'new'));
	});
});
