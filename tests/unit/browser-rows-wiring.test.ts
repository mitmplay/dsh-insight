import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync('bin/dsi.mjs', 'utf-8');

/** the text between the first occurrence of `from` and the next `to` after it */
function slice(from: string, to: string): string {
	const a = src.indexOf(from);
	expect(a).toBeGreaterThan(-1);
	const b = src.indexOf(to, a);
	expect(b).toBeGreaterThan(a);
	return src.slice(a, b);
}
/** the body of a top-level function declaration (from its `function name(` to the next top-level `/**` or `function`) */
function fnBody(name: string): string {
	const start = src.indexOf(`function ${name}(`);
	expect(start).toBeGreaterThan(-1);
	const next = src.indexOf('\n}\n', start);
	return src.slice(start, next + 3);
}

// Task 1.4-T — raw-source wiring pins on bin/dsi.mjs (never executed here).
describe('launcher wiring — the browser rows (ADR-0150 D5/D6)', () => {
	it('(a) imports the two writers beside the face-door import', () => {
		expect(src).toContain("from './lib/browse-patch.mjs'");
		expect(src).toContain("from './lib/glass-patch.mjs'");
		const face = src.indexOf("from './lib/face-door-patch.mjs'");
		expect(src.indexOf("from './lib/browse-patch.mjs'")).toBeGreaterThan(face);
		expect(src.indexOf("from './lib/glass-patch.mjs'")).toBeGreaterThan(face);
	});
	it('(b) --sync: addBrowseDoor({ playwrightMcp: withPlaywrightMcp }) and addGlassDoor() sit after planFaceDoor( and before runSkillsMirror()', () => {
		const branch = slice("planFaceDoor({ verb: 'sync'", 'runSkillsMirror();');
		expect(branch).toContain('addBrowseDoor({ playwrightMcp: withPlaywrightMcp });');
		expect(branch).toContain('addGlassDoor();');
	});
	it('(c) --blueprints: addBrowseDoor({ playwrightMcp: false, verb: \'blueprints\' }) and addGlassDoor() sit after addFaceDoor(\'build\') and before runSkillsMirror()', () => {
		const branch = slice("addFaceDoor('build');", 'runSkillsMirror();');
		expect(branch).toContain('addBrowseDoor({ playwrightMcp: false, verb: \'blueprints\' });');
		expect(branch).toContain('addGlassDoor();');
	});
	it('(d) addBrowseDoor passes the flag into planBrowseDoor', () => {
		const body = fnBody('addBrowseDoor');
		expect(body).toMatch(/planBrowseDoor\(\{[^}]*playwrightMcp[^}]*\}\)/);
	});
	it('(e) the four browse lines and the two glass lines appear verbatim', () => {
		for (const line of [
			'dsi browse: CLI not on PATH — run: npm install -g @opencode/browse, then re-run',
			'dsi browse: skipped — --playwright-mcp floor (Gate 1)',
			'dsi browse: added browser-browse to ${target} — restart dsh web if it is already running',
			'dsi browse: already has browser-browse — nothing to do',
			'dsi glass: added preset-app-dev-glass-browser-mcp to ${target} — restart dsh web if it is already running',
			'dsi glass: already has the glass row — nothing to do',
		]) {
			expect(src).toContain(line);
		}
	});
	it('(f) both functions exit 65 on a kit error', () => {
		expect(fnBody('addBrowseDoor')).toContain('process.exit(65)');
		expect(fnBody('addGlassDoor')).toContain('process.exit(65)');
	});
	it('(g) resolveBrowseCommand(spawnSync) is called inside addBrowseDoor', () => {
		expect(fnBody('addBrowseDoor')).toContain('resolveBrowseCommand(spawnSync)');
	});
	it('(h) regression — ensureGlassBrowser({ before runSyncedPair(; planFaceDoor( before addBrowseDoor(', () => {
		expect(src.indexOf('ensureGlassBrowser({')).toBeLessThan(src.indexOf('runSyncedPair('));
		expect(src.indexOf('planFaceDoor(')).toBeLessThan(src.indexOf('addBrowseDoor('));
	});
});
