import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// Bare-specifier import — since R3 (ADR-0064 D2) this resolves through the
// hardened exports map to the built dist entry; run `pnpm --filter
// @deepseek-insight/container-base run build:package` first on a fresh clone.
import { CONTAINER_BASE_VERSION } from '@deepseek-insight/container-base';

const ROOT = path.resolve(import.meta.dirname, '../../..');

describe('container-base package entry (W1)', () => {
	it('resolves via the bare specifier and exports the probe', () => {
		// version travels with the package.json (885477fd lesson: a hardcoded
		// pin went stale at the 0.1.1 -> 0.2.0 release bump) — assert the
		// runtime export equals the manifest, not a copied literal.
		const pkg = JSON.parse(
			readFileSync(path.join(ROOT, 'packages/container-base/package.json'), 'utf8')
		) as { version: string };
		expect(CONTAINER_BASE_VERSION).toBe(pkg.version);
	});

	it('exports map carries "." and "./theme/tokens.css"', () => {
		const pkg = JSON.parse(
			readFileSync(path.join(ROOT, 'packages/container-base/package.json'), 'utf8')
		) as { name: string; version: string; exports: Record<string, unknown>; private?: boolean };
		expect(pkg.name).toBe('@deepseek-insight/container-base');
		expect(Object.keys(pkg.exports)).toEqual(['.', './theme/tokens.css']);
		// R3: the package is public — the private flag is gone (ADR-0064 D3)
		expect(pkg.private).toBeUndefined();
		// pinned to the current manifest (went stale once at 0.1.1 -> 0.2.0)
		expect(pkg.version).toBe('0.3.6');
	});

	it('pnpm-workspace.yaml still carries the three pre-existing keys', () => {
		const yml = readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8');
		expect(yml).toMatch(/^allowBuilds:/m);
		expect(yml).toMatch(/^minimumReleaseAgeExclude:/m);
		expect(yml).toMatch(/^overrides:/m);
		expect(yml).toMatch(/^packages:/m);
	});

	it('root package.json consumes the package as workspace source', () => {
		const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
			dependencies: Record<string, string>;
		};
		// the root range must cover the manifest version, or the bare specifier
		// resolves to an OLDER published build and the probe above goes stale
		// (2026-12-21: manifest 0.3.6, root still ^0.3.4 -> import answered 0.3.4)
		const manifest = JSON.parse(
			readFileSync(path.join(ROOT, 'packages/container-base/package.json'), 'utf8')
		) as { version: string };
		const range = pkg.dependencies['@deepseek-insight/container-base'];
		expect(range).toMatch(/^\^\d+\.\d+\.\d+$/);
		const [maj, min, patch] = manifest.version.split('.').map(Number);
		const [, rMajor, rMinor, rPatch] = range.match(/^\^(\d+)\.(\d+)\.(\d+)$/) ?? [];
		// a caret range covers the manifest only while major+minor match and
		// the range floor is not above the manifest patch
		expect([+rMajor, +rMinor]).toEqual([maj, min]);
		expect(Number(rPatch)).toBeLessThanOrEqual(patch);
	});
});
