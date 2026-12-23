import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { applySlotSugar, harnessHomeFor, homeFor, parseSlot, resolveSlotHarnessHome, resolveSlotHome, resolveSlotPorts, resolveTypedHome, slotPorts } from '../../bin/lib/slot-sugar.mjs';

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
	it('DSI_SLOT=2 fills the three unset vars (build → 5274) AND the home ~/.dsi-2 (ADR-0136 D1)', () => {
		const env: Record<string, string | undefined> = { DSI_SLOT: '2' };
		expect(applySlotSugar('build', { env, log: () => {}, info: () => {} })).toBe(true);
		expect(env).toEqual({ DSI_SLOT: '2', DSI_HOME: join(homedir(), '.dsi-2'), DSH_HOME: join(homedir(), '.dsh-2'), DSI_PORT: '5274', DSH_PORT: '3280', GLASS_PORT: '8215' });
	});

	it('an explicit var wins silently — a shared host is the operator intent, not a mistake', () => {
		const lines: string[] = [];
		const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_PORT: '3180' };
		expect(applySlotSugar('pair', { env, log: (l) => lines.push(l), info: () => {} })).toBe(true);
		expect(env).toMatchObject({ DSI_HOME: join(homedir(), '.dsi-2'), DSI_PORT: '5275', DSH_PORT: '3180', GLASS_PORT: '8215' });
		expect(lines).toEqual([]);
	});

	it('no DSI_SLOT (bare) → DSI_HOME=~/.dsi set and the ports UNTOUCHED (today\'s bare boot, byte for byte); a bad slot → one line, false, nothing written — not even the home', () => {
		const env: Record<string, string | undefined> = {};
		expect(applySlotSugar('build', { env, log: () => {}, info: () => {} })).toBe(true);
		expect(env).toEqual({ DSI_HOME: join(homedir(), '.dsi'), DSH_HOME: join(homedir(), '.dsh') });
		for (const key of ['DSI_PORT', 'DSH_PORT', 'GLASS_PORT']) expect(env[key]).toBeUndefined();
		const lines: string[] = [];
		const bad: Record<string, string | undefined> = { DSI_SLOT: '0' };
		expect(applySlotSugar('build', { env: bad, log: (l) => lines.push(l) })).toBe(false);
		expect(bad).toEqual({ DSI_SLOT: '0' });
		expect(lines[0]).toContain('DSI_SLOT=0');
		expect(lines[0]).toContain('1–9');
	});
});

describe('The Home Slot — homeFor / resolveSlotHome (ADR-0136 D1, Task 2.3-T)', () => {
	it('homeFor: bare (null) and slot 1 are both ~/.dsi — never ~/.dsi-1; slot k → ~/.dsi-k', () => {
		expect(homeFor(null)).toBe(join(homedir(), '.dsi'));
		expect(homeFor(1)).toBe(join(homedir(), '.dsi'));
		expect(homeFor(2)).toBe(join(homedir(), '.dsi-2'));
		expect(homeFor(9)).toBe(join(homedir(), '.dsi-9'));
	});

	it('a typed DSI_HOME=/x with NO slot is kept byte-for-byte — the sugar never argues (bare boot, typed wins)', () => {
		const env: Record<string, string | undefined> = { DSI_HOME: '/x' };
		expect(applySlotSugar('build', { env, log: () => {}, info: () => {} })).toBe(true);
		expect(env.DSI_HOME).toBe('/x');
		expect(env.DSI_PORT).toBeUndefined();
		expect(resolveSlotHome({ slot: 3, env: {} }).home).toBe(join(homedir(), '.dsi-3'));
	});

	/** ADR-0140 D5 (Task 2.1-T, probe P6 turned red-then-green): a set slot + a disagreeing DSI_HOME is refused; equal or unset proceeds. */
	describe('ADR-0140 D5 — the sugar refuses an inherited DSI_HOME that disagrees with DSI_SLOT', () => {
		const HOME2 = join(homedir(), '.dsi-2');

		it('(a) P6: {DSI_SLOT:2, DSI_HOME:/tmp/other-floor} → false, ONE remedy line, env byte-for-byte untouched', () => {
			const lines: string[] = [];
			const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSI_HOME: '/tmp/other-floor' };
			expect(applySlotSugar('pair', { env, log: (l) => lines.push(l), info: () => {} })).toBe(false);
			expect(lines).toEqual(["dsi: DSI_SLOT=2 but DSI_HOME=/tmp/other-floor names another floor's home — unset it (env -u DSI_HOME …) or drop DSI_SLOT if that home is intended (ADR-0140 D5)"]);
			expect(lines[0]).toMatch(/env -u DSI_HOME/); // the remedy is on the line
			expect(env).toEqual({ DSI_SLOT: '2', DSI_HOME: '/tmp/other-floor' }); // no port, no home written (BC-5)
		});

		it('(a′) the same refusal for the real clobber shape: an inherited floor-1 home under a slot-2 launch', () => {
			const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSI_HOME: join(homedir(), '.dsi') };
			expect(applySlotSugar('build', { env, log: () => {} })).toBe(false);
			expect(env.DSH_PORT).toBeUndefined();
		});

		it('(b) equal home by ANOTHER spelling (relative ~/.dsi-2, absolute, dot-relative) → true, home KEPT as typed, DSH_PORT=3280', () => {
			for (const spelled of ['~/.dsi-2', HOME2, '.dsi-2']) {
				const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSI_HOME: spelled };
				expect(applySlotSugar('pair', { env, log: () => {}, info: () => {} })).toBe(true);
				expect(env.DSI_HOME).toBe(spelled);
				expect(env.DSH_PORT).toBe('3280');
				expect(env.DSI_PORT).toBe('5275');
			}
			// slot 1 and the bare boot share ~/.dsi — a typed ~/.dsi under DSI_SLOT=1 agrees
			const one: Record<string, string | undefined> = { DSI_SLOT: '1', DSI_HOME: '~/.dsi' };
			expect(applySlotSugar('build', { env: one, log: () => {} })).toBe(true);
		});

		it('(c) {DSI_HOME:/tmp/other-floor} with NO slot → true, typed wins, ports untouched (the bare boot is unchanged)', () => {
			const env: Record<string, string | undefined> = { DSI_HOME: '/tmp/other-floor' };
			expect(applySlotSugar('build', { env, log: () => {}, info: () => {} })).toBe(true);
			expect(env).toEqual({ DSI_HOME: '/tmp/other-floor', DSH_HOME: join(homedir(), '.dsh') });
		});

		it('(d) unset DSI_HOME + DSI_SLOT=2 → filled from the slot, as before; a blank stamp is a disagreement, not a silent ~/.dsi', () => {
			const filled: Record<string, string | undefined> = { DSI_SLOT: '2' };
			expect(applySlotSugar('build', { env: filled, log: () => {}, info: () => {} })).toBe(true);
			expect(filled.DSI_HOME).toBe(HOME2);
			const blank: Record<string, string | undefined> = { DSI_SLOT: '2', DSI_HOME: '   ' };
			const lines: string[] = [];
			expect(applySlotSugar('build', { env: blank, log: (l) => lines.push(l) })).toBe(false);
			expect(lines).toHaveLength(1);
			expect(blank.DSH_PORT).toBeUndefined();
		});

		it('resolveTypedHome: absolute, ~ and relative spellings of one home resolve equal (the compare is by path, never by string)', () => {
			expect(resolveTypedHome('~/.dsi-2')).toBe(HOME2);
			expect(resolveTypedHome(HOME2)).toBe(HOME2);
			expect(resolveTypedHome('.dsi-2')).toBe(HOME2);
			expect(resolveTypedHome(HOME2 + '/')).toBe(HOME2);
			expect(resolveTypedHome('/tmp/other-floor')).not.toBe(HOME2);
		});
	});

	it('bad slot → false and no home (no DSI_HOME is written)', () => {
		const bad: Record<string, string | undefined> = { DSI_SLOT: '0' };
		expect(applySlotSugar('build', { env: bad, log: () => {} })).toBe(false);
		expect(bad.DSI_HOME).toBeUndefined();
	});
});

describe('first-run line for an empty floor home (ADR-0136 D5, Task 2.6-T)', () => {
	it('a temp HOME without ~/.dsi-2 → one line naming the empty home; with ~/.dsi-2 present → silent; bare boot → silent', () => {
		const prev = process.env.HOME;
		const home = mkdtempSync(join(tmpdir(), 'dsi-slot-home-'));
		process.env.HOME = home;
		try {
			const info: string[] = [];
			const fresh: Record<string, string | undefined> = { DSI_SLOT: '2' };
			expect(applySlotSugar('pair', { env: fresh, log: () => {}, info: (l) => info.push(l) })).toBe(true);
			expect(fresh.DSI_HOME).toBe(join(home, '.dsi-2'));
			expect(info).toEqual([
				'dsi: floor 2 has its own home ~/.dsi-2 — empty on first run; --wa will pair fresh (ADR-0136 D5)',
				'dsi: floor 2 has its own harness home ~/.dsh-2 — greenfield boot, nothing copied (set ZAI_API_KEY or use the settings page, ADR-0141 D3)',
			]);

			mkdirSync(join(home, '.dsi-2'));
			mkdirSync(join(home, '.dsh-2'));
			const again: string[] = [];
			applySlotSugar('pair', { env: { DSI_SLOT: '2' }, log: () => {}, info: (l) => again.push(l) });
			expect(again).toEqual([]);

			const bare: string[] = [];
			applySlotSugar('pair', { env: {}, log: () => {}, info: (l) => bare.push(l) });
			expect(bare).toEqual([]); // the bare boot never announces a home
		} finally {
			process.env.HOME = prev;
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe('The Brain Home Follows the Digit — DSH_HOME from the slot sugar (ADR-0141 D1/D3, Task 1.2-T)', () => {
	const HOME2 = join(homedir(), '.dsh-2');

	it('harnessHomeFor mirrors homeFor: bare (null) and slot 1 → ~/.dsh; slot k → ~/.dsh-k', () => {
		expect(harnessHomeFor(null)).toBe(join(homedir(), '.dsh'));
		expect(harnessHomeFor(1)).toBe(join(homedir(), '.dsh'));
		expect(harnessHomeFor(2)).toBe(HOME2);
		expect(resolveSlotHarnessHome({ slot: 2, env: { DSH_HOME: '/typed' } }).home).toBe('/typed');
		expect(resolveSlotHarnessHome({ slot: 2, env: {} }).home).toBe(HOME2);
	});

	it('(a) probe P-D1 green: {DSI_SLOT:2} → DSH_HOME ~/.dsh-2, DSI_HOME ~/.dsi-2, DSH_PORT 3280', () => {
		const env: Record<string, string | undefined> = { DSI_SLOT: '2' };
		expect(applySlotSugar('build', { env, log: () => {}, info: () => {} })).toBe(true);
		expect(env.DSH_HOME?.endsWith('/.dsh-2')).toBe(true);
		expect(env.DSI_HOME?.endsWith('/.dsi-2')).toBe(true);
		expect(env.DSH_PORT).toBe('3280');
	});

	it('(b) {DSI_SLOT:1} → DSH_HOME ~/.dsh; (c) {} bare → DSH_HOME ~/.dsh and the ports untouched', () => {
		const one: Record<string, string | undefined> = { DSI_SLOT: '1' };
		expect(applySlotSugar('build', { env: one, log: () => {}, info: () => {} })).toBe(true);
		expect(one.DSH_HOME).toBe(join(homedir(), '.dsh'));
		expect(one.DSI_PORT).toBe('5174');
		const bare: Record<string, string | undefined> = {};
		expect(applySlotSugar('build', { env: bare, log: () => {}, info: () => {} })).toBe(true);
		expect(bare.DSH_HOME).toBe(join(homedir(), '.dsh'));
		for (const key of ['DSI_PORT', 'DSH_PORT', 'GLASS_PORT']) expect(bare[key]).toBeUndefined();
	});

	it('(d) {DSI_SLOT:2, DSH_HOME:/tmp/other} → false, the D1 remedy line, env untouched — no port, no DSI_HOME filled', () => {
		const lines: string[] = [];
		const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_HOME: '/tmp/other' };
		expect(applySlotSugar('pair', { env, log: (l) => lines.push(l), info: () => {} })).toBe(false);
		expect(lines).toEqual(["dsi: DSI_SLOT=2 but DSH_HOME=/tmp/other names another floor's home — unset it (env -u DSH_HOME …) or drop DSI_SLOT (ADR-0141 D1)"]);
		expect(env).toEqual({ DSI_SLOT: '2', DSH_HOME: '/tmp/other' });
		// the real clobber shape: floor 1's inherited brain under a slot-2 launch
		const clobber: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_HOME: join(homedir(), '.dsh') };
		expect(applySlotSugar('build', { env: clobber, log: () => {} })).toBe(false);
		expect(clobber.DSI_HOME).toBeUndefined();
	});

	it('(e) typed-equal DSH_HOME (absolute and ~/ spelling) → true, kept as typed; (f) {DSH_HOME:/tmp/x} with NO slot → true, typed wins', () => {
		for (const spelled of [HOME2, '~/.dsh-2', '.dsh-2']) {
			const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_HOME: spelled };
			expect(applySlotSugar('pair', { env, log: () => {}, info: () => {} })).toBe(true);
			expect(env.DSH_HOME).toBe(spelled);
			expect(env.DSH_PORT).toBe('3280');
		}
		const typed: Record<string, string | undefined> = { DSH_HOME: '/tmp/x' };
		expect(applySlotSugar('build', { env: typed, log: () => {}, info: () => {} })).toBe(true);
		expect(typed).toEqual({ DSH_HOME: '/tmp/x', DSI_HOME: join(homedir(), '.dsi') });
		// a blank stamp is a disagreement, not a silent ~/.dsh-2
		const blank: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_HOME: '  ' };
		expect(applySlotSugar('build', { env: blank, log: () => {} })).toBe(false);
		expect(blank.DSH_PORT).toBeUndefined();
	});

	it('(g) the greenfield line: a temp HOME without ~/.dsh-2 → exactly that line; with ~/.dsh-2 present → not emitted', () => {
		const prev = process.env.HOME;
		const home = mkdtempSync(join(tmpdir(), 'dsi-harness-home-'));
		process.env.HOME = home;
		try {
			const info: string[] = [];
			const fresh: Record<string, string | undefined> = { DSI_SLOT: '2' };
			expect(applySlotSugar('pair', { env: fresh, log: () => {}, info: (l) => info.push(l) })).toBe(true);
			expect(fresh.DSH_HOME).toBe(join(home, '.dsh-2'));
			expect(info.filter((l) => l.includes('harness home'))).toEqual(['dsi: floor 2 has its own harness home ~/.dsh-2 — greenfield boot, nothing copied (set ZAI_API_KEY or use the settings page, ADR-0141 D3)']);

			mkdirSync(join(home, '.dsh-2'));
			const again: string[] = [];
			applySlotSugar('pair', { env: { DSI_SLOT: '2' }, log: () => {}, info: (l) => again.push(l) });
			expect(again.filter((l) => l.includes('harness home'))).toEqual([]);
		} finally {
			process.env.HOME = prev;
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe('Attached desks keep the host\'s home — harnessHomeFromSlot (ADR-0141 D1 verb-scoped, Task 5.1-T)', () => {
	const HOME2 = join(homedir(), '.dsh-2');
	const attached = { harnessHomeFromSlot: false };

	it('(a) {DSI_SLOT:2, DSH_HOME:~/.dsh} + flag false → true, DSH_HOME kept as typed, DSI_HOME ~/.dsi-2, DSH_PORT 3280', () => {
		const typed = join(homedir(), '.dsh');
		const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_HOME: typed };
		expect(applySlotSugar('build', { env, log: () => {}, info: () => {}, ...attached })).toBe(true);
		expect(env.DSH_HOME).toBe(typed);
		expect(env.DSI_HOME).toBe(join(homedir(), '.dsi-2'));
		expect(env.DSH_PORT).toBe('3280');
	});

	it('(b) {DSI_SLOT:2} + flag false → true and DSH_HOME undefined (never filled from the slot); ports and DSI_HOME still filled', () => {
		const env: Record<string, string | undefined> = { DSI_SLOT: '2' };
		expect(applySlotSugar('build', { env, log: () => {}, info: () => {}, ...attached })).toBe(true);
		expect(env.DSH_HOME).toBeUndefined();
		expect(env.DSI_HOME).toBe(join(homedir(), '.dsi-2'));
		expect(env.DSI_PORT).toBe('5274');
		expect(env.DSH_PORT).toBe('3280');
		expect(env.GLASS_PORT).toBe('8215');
	});

	it('(c) the default flag keeps the Wave-1 behaviour — the --sync path is byte-identical: disagreement refused, unset filled', () => {
		const lines: string[] = [];
		const refuse: Record<string, string | undefined> = { DSI_SLOT: '2', DSH_HOME: join(homedir(), '.dsh') };
		expect(applySlotSugar('pair', { env: refuse, log: (l) => lines.push(l), info: () => {} })).toBe(false);
		expect(lines).toEqual(["dsi: DSI_SLOT=2 but DSH_HOME=" + join(homedir(), '.dsh') + " names another floor's home — unset it (env -u DSH_HOME …) or drop DSI_SLOT (ADR-0141 D1)"]);
		expect(refuse).toEqual({ DSI_SLOT: '2', DSH_HOME: join(homedir(), '.dsh') });
		const fill: Record<string, string | undefined> = { DSI_SLOT: '2' };
		expect(applySlotSugar('pair', { env: fill, log: () => {}, info: () => {} })).toBe(true);
		expect(fill.DSH_HOME).toBe(HOME2);
	});

	it('the flag does not touch the DSI_HOME refusal: {DSI_SLOT:2, DSI_HOME:~/.dsi} + flag false → still false', () => {
		const env: Record<string, string | undefined> = { DSI_SLOT: '2', DSI_HOME: join(homedir(), '.dsi') };
		expect(applySlotSugar('build', { env, log: () => {}, info: () => {}, ...attached })).toBe(false);
		expect(env.DSH_PORT).toBeUndefined();
	});

	it('attached + flag false: no greenfield line for the harness home (the desk owns no ~/.dsh-k)', () => {
		const prev = process.env.HOME;
		const home = mkdtempSync(join(tmpdir(), 'dsi-harness-attached-'));
		process.env.HOME = home;
		try {
			const info: string[] = [];
			const env: Record<string, string | undefined> = { DSI_SLOT: '2' };
			expect(applySlotSugar('pair', { env, log: () => {}, info: (l) => info.push(l), ...attached })).toBe(true);
			expect(info.filter((l) => l.includes('harness home'))).toEqual([]);
			expect(env.DSH_HOME).toBeUndefined();
		} finally {
			process.env.HOME = prev;
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe('launcher wiring — DSI_SLOT in both branches (ADR-0094 D1)', () => {
	it('imports the module, not a copy; applies it before the pair / the server in both branches; USAGE names it', () => {
		const src = readFileSync(bin, 'utf8');
		// Wave 6.1: the import grew applySlotHomes + slotPorts (homes-first, slot-aware port set)
		expect(src).toMatch(/import \{ (?:\w+, )*applySlotSugar(?:, \w+)* \} from '\.\/lib\/slot-sugar\.mjs'/);
		const syncBranch = src.slice(src.indexOf("if (flag === '--sync')"), src.indexOf("else if (flag === '--plugin'"));
		const sugarAt = syncBranch.indexOf('if (!applySlotSugar(mode)) process.exit(64)');
		expect(sugarAt).toBeGreaterThan(syncBranch.indexOf('parseDevArg(restNoMcp)')); // the mode decides 5k74 vs 5k75
		expect(sugarAt).toBeLessThan(syncBranch.indexOf('runSyncedPair('));
		const webBranch = src.slice(src.indexOf("if (command === 'web')"));
		const webSugarAt = webBranch.indexOf("if (!applySlotSugar(withDev ? 'pair' : 'build', { harnessHomeFromSlot: false })) process.exit(64)");
		expect(webSugarAt).toBeGreaterThanOrEqual(0); // absent (−1) would order before startDsiServer for free — a false green (found in Wave 5)
		expect(webSugarAt).toBeLessThan(webBranch.indexOf('startDsiServer('));
		expect(webBranch.indexOf("arg !== '--tg'")).toBeGreaterThan(-1);
		expect(src).toMatch(/DSI_SLOT=<k>\s+one digit for the whole floor/);
	});

	it('live: a bad DSI_SLOT exits 64 naming it BEFORE anything boots', () => {
		const r = spawnSync(process.execPath, [bin, 'web', '--tg'], { env: { ...process.env, DSI_SLOT: '0' }, encoding: 'utf8', timeout: 20_000 });
		expect(r.status).toBe(64);
		expect(r.stderr).toContain('DSI_SLOT=0');
	});
});
