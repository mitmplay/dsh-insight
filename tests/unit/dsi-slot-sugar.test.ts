import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { applySlotSugar, parseSlot, resolveSlotPorts, slotPorts } from '../../bin/lib/slot-sugar.mjs';

const bin = join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs');

describe('DSI_SLOT — the slot table and its parser (ADR-0094 D1, brain column ADR-0134 D1)', () => {
	it('slotPorts is the ADR-0089 table with the 8k15 brain: 5k74/5k75 · 3k80 · brain 8k15', () => {
		expect(slotPorts(1)).toEqual({ uiBuild: '5174', uiDev: '5175', host: '3180', glass: '8115' });
		expect(slotPorts(2)).toEqual({ uiBuild: '5274', uiDev: '5275', host: '3280', glass: '8215' });
		expect(slotPorts(3)).toEqual({ uiBuild: '5374', uiDev: '5375', host: '3380', glass: '8315' });
	});

	it('every slot 1–9: the brain is a 4-char port whose middle digit is the slot, and ≤ 65535 (ADR-0134 D1 — the +10000 rule overflowed at slot 6)', () => {
		for (let slot = 1; slot <= 9; slot++) {
			const glass = slotPorts(slot).glass;
			expect(glass).toHaveLength(4);
			expect(glass[1]).toBe(String(slot));
			expect(Number(glass)).toBeLessThanOrEqual(65535);
		}
		// the +60 scan headroom: slot 9 → 8915..8975, still clear of the 9xxx CDP band
		expect(Number(slotPorts(9).glass) + 60).toBeLessThan(9000);
	});

	it('parseSlot: unset/blank → null; one digit 1–9 → the number; anything else → NaN', () => {
		expect(parseSlot(undefined)).toBeNull();
		expect(parseSlot('  ')).toBeNull();
		expect(parseSlot('2')).toBe(2);
		expect(parseSlot(' 3 ')).toBe(3);
		for (const bad of ['0', '10', 'x', '-1', '2.5']) expect(Number.isNaN(parseSlot(bad))).toBe(true);
	});

	it('resolveSlotPorts: the slot fills what the operator left unset and never touches what they typed', () => {
		expect(resolveSlotPorts({ slot: 2, mode: 'build', env: {} })).toEqual({ ui: '5274', host: '3280', glass: '8215', fromSlot: { ui: true, host: true, glass: true } });
		expect(resolveSlotPorts({ slot: 2, mode: 'pair', env: {} }).ui).toBe('5275');
		// scenario 2 (shared host) and scenario 3/4 (brain elsewhere) are LEGAL breaks of the pattern
		// ADR-0134 D3: GLASS_PORT=9515 is the documented migration pin for a legacy install
		expect(resolveSlotPorts({ slot: 2, mode: 'build', env: { DSH_PORT: '3180', GLASS_PORT: '9515' } })).toEqual({ ui: '5274', host: '3180', glass: '9515', fromSlot: { ui: true, host: false, glass: false } });
		expect(resolveSlotPorts({ slot: 2, mode: 'build', env: { DSI_PORT: '5176' } }).ui).toBe('5176');
		// no slot → the bare defaults = slot 1 (ADR-0134 D2)
		expect(resolveSlotPorts({ slot: null, mode: 'build', env: {} })).toEqual({ ui: '5174', host: '3180', glass: '8115', fromSlot: { ui: true, host: true, glass: true } });
	});
});

describe('applySlotSugar — fills env, never overwrites, dies loud on a bad slot', () => {
	it('DSI_SLOT=2 fills the three unset vars (build → 5274)', () => {
		const env: Record<string, string | undefined> = { DSI_SLOT: '2' };
		expect(applySlotSugar('build', { env, log: () => {} })).toBe(true);
		expect(env).toEqual({ DSI_SLOT: '2', DSI_PORT: '5274', DSH_PORT: '3280', GLASS_PORT: '8215' });
	});

	it('an explicit var wins silently — a shared host is the operator intent, not a mistake', () => {
		const lines: string[] = [];
		const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_PORT: '3180' };
		expect(applySlotSugar('pair', { env, log: (l) => lines.push(l) })).toBe(true);
		expect(env).toMatchObject({ DSI_PORT: '5275', DSH_PORT: '3180', GLASS_PORT: '8215' });
		expect(lines).toEqual([]);
	});

	it('no DSI_SLOT → nothing written; a bad one → one line, false, nothing written', () => {
		const env: Record<string, string | undefined> = {};
		expect(applySlotSugar('build', { env, log: () => {} })).toBe(true);
		expect(env).toEqual({});
		const lines: string[] = [];
		const bad: Record<string, string | undefined> = { DSI_SLOT: '0' };
		expect(applySlotSugar('build', { env: bad, log: (l) => lines.push(l) })).toBe(false);
		expect(bad).toEqual({ DSI_SLOT: '0' });
		expect(lines[0]).toContain('DSI_SLOT=0');
		expect(lines[0]).toContain('1–9');
	});
});

describe('launcher wiring — DSI_SLOT in both branches (ADR-0094 D1)', () => {
	it('imports the module, not a copy; applies it before the pair / the server in both branches; USAGE names it', () => {
		const src = readFileSync(bin, 'utf8');
		expect(src).toMatch(/import \{ applySlotSugar \} from '\.\/lib\/slot-sugar\.mjs'/);
		const syncBranch = src.slice(src.indexOf("if (flag === '--sync')"), src.indexOf("else if (flag === '--plugin'"));
		const sugarAt = syncBranch.indexOf('if (!applySlotSugar(mode)) process.exit(64)');
		expect(sugarAt).toBeGreaterThan(syncBranch.indexOf('parseDevArg(restNoMcp)')); // the mode decides 5k74 vs 5k75
		expect(sugarAt).toBeLessThan(syncBranch.indexOf('runSyncedPair('));
		const webBranch = src.slice(src.indexOf("if (command === 'web')"));
		expect(webBranch.indexOf("if (!applySlotSugar(withDev ? 'pair' : 'build')) process.exit(64)")).toBeLessThan(webBranch.indexOf('startDsiServer('));
		expect(webBranch.indexOf("arg !== '--tg'")).toBeGreaterThan(-1);
		expect(src).toMatch(/DSI_SLOT=<k>\s+one digit for the whole floor/);
	});

	it('live: a bad DSI_SLOT exits 64 naming it BEFORE anything boots', () => {
		const r = spawnSync(process.execPath, [bin, 'web', '--tg'], { env: { ...process.env, DSI_SLOT: '0' }, encoding: 'utf8', timeout: 20_000 });
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('DSI_SLOT=0');
	});
});
