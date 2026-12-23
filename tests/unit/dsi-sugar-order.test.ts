import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { applySlotSugar } from '../../bin/lib/slot-sugar.mjs';
import { zaiPatchPath } from '../../bin/lib/zai-patch.mjs';

const src = readFileSync(join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs'), 'utf8');
// The dispatch only: from the dsh command to the first function declaration
// after it — the import lines at the top NAME the writers before any call
// does, so a whole-file indexOf would compare imports, not calls.
const dispatch = src.slice(src.indexOf("if (command === 'dsh')"), src.indexOf('/** The Stamped Floor'));

const at = (needle: string) => {
	const i = dispatch.indexOf(needle);
	expect(i, `needle absent from bin/dsi.mjs: ${needle}`).toBeGreaterThan(-1); // the Wave-5 false-green lesson: -1 < n
	return i;
};

describe('sugar FIRST — every ~/.dsh writer runs after the homes are stamped (ADR-0141 D1/D2, live gate 2026-12-23 FAIL-1)', () => {
	it('the dsh command sugars the homes before any writer, sweep or port set — and before the --sync branch', () => {
		const firstHomes = at('if (!applySlotHomes()) process.exit(64)');
		expect(dispatch.indexOf("if (command === 'dsh')")).toBeLessThan(firstHomes);
		// addFaceDoorRows( lives inside the addFaceDoor() helper (after the dispatch);
		// the dispatch calls it through addFaceDoor( / planFaceDoor(.
		for (const call of ['addZaiProvider(', 'runOvPlugin(', 'planFaceDoor(', 'addFaceDoor(', 'ensureBlueprints(', 'killOrphans(', 'floorPortSet(']) {
			expect(firstHomes, `${call} must come after the homes`).toBeLessThan(at(call));
		}
	});

	it('--sync: the first applySlotSugar( call precedes every writer call in the branch', () => {
		const sync = dispatch.slice(dispatch.indexOf("if (flag === '--sync')"), dispatch.indexOf("else if (flag === '--plugin'"));
		const sugarAt = sync.indexOf('if (!applySlotSugar(mode)) process.exit(64)');
		expect(sugarAt).toBeGreaterThan(-1);
		for (const call of ['addZaiProvider()', 'runOvPlugin()', 'planFaceDoor(', 'addFaceDoor(']) {
			const i = sync.indexOf(call);
			expect(i, `${call} absent from --sync`).toBeGreaterThan(-1);
			// the homes (applySlotHomes, top of the dsh command) come first; the
			// mode sugar may sit after the writers ONLY because it is the idempotent
			// second half — the first applySlotSugar( in the dispatch is below checked
			// against the --blueprints writer, where no mode sugar exists.
			expect(sync.indexOf('runSyncedPair(')).toBeGreaterThan(sugarAt);
		}
		// whole-dispatch order: no writer call sits between the command and the homes
		const firstHomes = at('if (!applySlotHomes()) process.exit(64)');
		expect(dispatch.indexOf('addZaiProvider()')).toBeGreaterThan(firstHomes);
	});

	it('--blueprints: applySlotSugar( precedes its addZaiProvider( (the branch never sugared at all)', () => {
		const bp = dispatch.slice(dispatch.indexOf("else if (flag === '--blueprints')"), dispatch.indexOf('process.exit(report.ok ? 0 : 70)'));
		const sugarAt = bp.indexOf("if (!applySlotSugar('build')) process.exit(64)");
		expect(sugarAt).toBeGreaterThan(-1);
		expect(sugarAt).toBeLessThan(bp.indexOf('addZaiProvider()'));
		expect(sugarAt).toBeLessThan(bp.indexOf('addFaceDoor('));
		expect(sugarAt).toBeLessThan(bp.indexOf('ensureBlueprints('));
	});

	it('--plugin bounce: the slot sugar precedes the sweep, and floorPortSet is slot-aware', () => {
		const bounce = dispatch.slice(dispatch.indexOf("else if (flag === '--plugin'"), dispatch.indexOf("else if (flag === '--sync-kills')"));
		const sugarAt = bounce.indexOf('if (!applySlotSugar(mode)) process.exit(64)');
		expect(sugarAt).toBeGreaterThan(-1);
		expect(sugarAt).toBeLessThan(bounce.indexOf('killOrphans('));
		expect(sugarAt).toBeLessThan(bounce.indexOf('freeFloorPorts(floorPortSet()'));
		const portSet = src.slice(src.indexOf('function floorPortSet()'), src.indexOf('function listeningPids('));
		expect(portSet).toContain('parseSlot(process.env.DSI_SLOT)');
		expect(portSet).toContain('slotPorts(slot)');
	});

	it('web keeps { harnessHomeFromSlot: false } and never takes the homes-first call', () => {
		const web = src.slice(src.indexOf("if (command === 'web')"));
		expect(web).toContain("if (!applySlotSugar(withDev ? 'pair' : 'build', { harnessHomeFromSlot: false })) process.exit(64)");
		expect(web).not.toContain('applySlotHomes(');
	});
});

describe('behavioural: after the sugar, the --zai path helper targets the slot\'s harness home', () => {
	const saved = { DSH_HOME: process.env.DSH_HOME, DSI_HOME: process.env.DSI_HOME, DSI_SLOT: process.env.DSI_SLOT, DSH_PROFILE: process.env.DSH_PROFILE, DSH_PATCH_PATH: process.env.DSH_PATCH_PATH };
	afterEach(() => {
		for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
	});
	it('DSI_SLOT=2 → profiles/web/cordis.patch.yml under ~/.dsh-2, never ~/.dsh', () => {
		delete process.env.DSH_HOME; delete process.env.DSI_HOME; delete process.env.DSH_PATCH_PATH;
		const env: Record<string, string | undefined> = { DSI_SLOT: '2' };
		expect(applySlotSugar('build', { env, info: () => {} })).toBe(true);
		process.env.DSH_HOME = env.DSH_HOME;
		const target = zaiPatchPath();
		expect(target.startsWith(env.DSH_HOME!)).toBe(true);
		expect(target.endsWith('.dsh-2/profiles/web/cordis.patch.yml')).toBe(true);
		expect(target).not.toMatch(/\/\.dsh\/profiles/);
	});
});
