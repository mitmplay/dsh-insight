// DSI_SLOT (ADR-0094 D1): ONE number for the all-in-one machine.
// A floor is three ports — and its home — that share one slot digit (ADR-0089 D1;
// ADR-0136 D1: the `~/.dsi-k` home, exposed as DSI_HOME and filled here too).
// A floor is three ports that usually share one slot digit (ADR-0089 D1:
// UI 5k74/5k75, host 3k80, brain 8k15 (ADR-0134 D1)). Typing three numbers
// that must agree is a typo waiting to happen — DSI_SLOT=k fills the three
// defaults. Every explicit knob still wins: a shared host or a brain on
// another machine is a LEGAL break of the slot pattern (ADR-0089 D2), so
// the sugar never argues with an operator who typed a port on purpose.

import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';

/**
 * The floor's home folder (ADR-0136 D1): `~/.dsi` for the bare boot (slot null
 * or 1 — never `~/.dsi-1`, every existing install is a bare boot), `~/.dsi-k`
 * for slot k. Absolute, via homedir().
 * @param {number | null} slot
 * @returns {string}
 */
export function homeFor(slot) {
	return join(homedir(), slot === null || slot === 1 ? '.dsi' : `.dsi-${slot}`);
}

/**
 * The slot table, for one slot.
 * @param {number} slot 1–9
 * @returns {{ uiBuild: string, uiDev: string, host: string, glass: string }}
 */
export function slotPorts(slot) {
	return {
		uiBuild: `5${slot}74`,
		uiDev: `5${slot}75`,
		host: `3${slot}80`,
		glass: '8' + slot + '15'
	};
}

/**
 * Pure: parse DSI_SLOT. null when unset/blank; NaN for a value that is not an integer 1–9.
 * @param {string | undefined} raw
 * @returns {number | null | typeof NaN}
 */
export function parseSlot(raw) {
	if (raw === undefined || raw.trim() === '') return null;
	if (!/^\d$/.test(raw.trim()) || Number(raw) < 1) return Number.NaN;
	return Number(raw.trim());
}

/**
 * Pure: the three ports a floor will use — the slot's defaults, each replaced
 * by the explicit env var when the operator set one.
 * @param {{ slot: number | null, mode: 'build' | 'pair' | 'in-process', env: Record<string, string | undefined> }} input
 * @returns {{ ui: string, host: string, glass: string, fromSlot: { ui: boolean, host: boolean, glass: boolean } }}
 */
export function resolveSlotPorts({ slot, mode, env }) {
	const p = slot === null ? null : slotPorts(slot);
	const defaults = p ?? { uiBuild: '5174', uiDev: '5175', host: '3180', glass: '8115' };
	const ui = env.DSI_PORT ?? (mode === 'build' ? defaults.uiBuild : defaults.uiDev);
	const host = env.DSH_PORT ?? defaults.host;
	const glass = env.GLASS_PORT ?? defaults.glass;
	return {
		ui, host, glass,
		fromSlot: { ui: env.DSI_PORT === undefined, host: env.DSH_PORT === undefined, glass: env.GLASS_PORT === undefined }
	};
}

/**
 * The slot's env beyond the ports: the home. `DSI_HOME` is filled when
 * undefined — for the BARE boot too (ADR-0136 D1: the bare floor's home is
 * `~/.dsi`, said out loud so no child has to derive it), while the bare boot's
 * ports stay untouched (today's behaviour, byte for byte). A typed DSI_HOME wins
 * EXCEPT against a set slot (ADR-0140 D5): with DSI_SLOT=k the home is known, so
 * an inherited DSI_HOME naming another floor's home is a disagreement, not intent.
 * @param {{ slot: number | null, env: Record<string, string | undefined> }} input
 * @returns {{ home: string }}
 */
export function resolveSlotHome({ slot, env }) {
	return { home: env.DSI_HOME ?? homeFor(slot) };
}

/**
 * The one spelling rule of a DSI_HOME value (the resolver's, home.ts dsiHome):
 * absolute as-is, `~` against the home dir, anything else against the home dir.
 * ADR-0140 D5 compares two spellings of one home through this — never by string.
 * @param {string} typed
 * @returns {string}
 */
export function resolveTypedHome(typed) {
	const t = typed.trim();
	if (t.startsWith('~')) return join(homedir(), t.slice(1));
	return isAbsolute(t) ? resolve(t) : resolve(homedir(), t);
}

/** Kept for the resolver's callers: the slot's home. */

/**
 * Apply the sugar to a real env: fill DSI_PORT / DSH_PORT / GLASS_PORT from
 * DSI_SLOT, never overwriting — and DSI_HOME from the slot for every boot
 * (ADR-0136 D1). Returns false (and says why) on a bad slot; a bad slot fills
 * nothing, not even the home.
 * A floor k ≥ 2 whose home did not exist before this run gets one line saying
 * so (ADR-0136 D5 — nothing migrates, the floor starts EMPTY): the operator
 * must know `--wa` will pair fresh, not find yesterday's bots (Task 2.6).
 * With DSI_SLOT set, an inherited DSI_HOME that names another floor's home is
 * refused (one line, false, nothing written — ADR-0140 D5).
 * @param {'build' | 'pair' | 'in-process'} mode
 * @param {{ env?: Record<string, string | undefined>, log?: (line: string) => void, info?: (line: string) => void }} [opts]
 * @returns {boolean}
 */
export function applySlotSugar(mode, { env = process.env, log = (line) => console.error(line), info = (line) => console.log(line) } = {}) {
	const slot = parseSlot(env.DSI_SLOT);
	if (Number.isNaN(slot)) {
		log(`dsi: DSI_SLOT=${env.DSI_SLOT} — a floor is one digit 1–9 (the middle digit of every one of its ports, brain included, ADR-0089 D1 as amended by ADR-0134)`);
		return false;
	}
	// ADR-0140 D5: a set slot already names the home. An inherited DSI_HOME (a DSH
	// session or a Terminal Desk tab is floor 1's child and carries its stamp) that
	// disagrees would silently run floor k on another floor's home — refuse, loudly,
	// and touch nothing. Equal (by any spelling) or unset proceeds as before.
	if (slot !== null && env.DSI_HOME !== undefined) {
		const typed = env.DSI_HOME.trim();
		const same = typed !== '' && resolveTypedHome(typed) === resolve(homeFor(slot));
		if (!same) {
			log(`dsi: DSI_SLOT=${slot} but DSI_HOME=${env.DSI_HOME} names another floor's home — unset it (env -u DSI_HOME …) or drop DSI_SLOT if that home is intended (ADR-0140 D5)`);
			return false;
		}
	}
	if (env.DSI_HOME === undefined) {
		const home = resolveSlotHome({ slot, env }).home;
		if (slot !== null && slot !== 1 && !existsSync(home)) {
			info(`dsi: floor ${slot} has its own home ~/.dsi-${slot} — empty on first run; --wa will pair fresh (ADR-0136 D5)`);
		}
		env.DSI_HOME = home;
	}
	if (slot === null) return true; // the bare boot: home set, ports untouched
	const ports = resolveSlotPorts({ slot, mode, env });
	if (env.DSI_PORT === undefined) env.DSI_PORT = ports.ui;
	if (env.DSH_PORT === undefined) env.DSH_PORT = ports.host;
	if (env.GLASS_PORT === undefined) env.GLASS_PORT = ports.glass;
	return true;
}
