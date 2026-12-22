// DSI_SLOT (ADR-0094 D1): ONE number for the all-in-one machine.
// A floor is three ports that usually share one slot digit (ADR-0089 D1:
// UI 5k74/5k75, host 3k80, brain 8k15 (ADR-0134 D1)). Typing three numbers
// that must agree is a typo waiting to happen — DSI_SLOT=k fills the three
// defaults. Every explicit knob still wins: a shared host or a brain on
// another machine is a LEGAL break of the slot pattern (ADR-0089 D2), so
// the sugar never argues with an operator who typed a port on purpose.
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
 * Apply the sugar to a real env: fill DSI_PORT / DSH_PORT / GLASS_PORT from
 * DSI_SLOT, never overwriting. Returns false (and says why) on a bad slot.
 * @param {'build' | 'pair' | 'in-process'} mode
 * @param {{ env?: Record<string, string | undefined>, log?: (line: string) => void }} [opts]
 * @returns {boolean}
 */
export function applySlotSugar(mode, { env = process.env, log = (line) => console.error(line) } = {}) {
	const slot = parseSlot(env.DSI_SLOT);
	if (slot === null) return true;
	if (Number.isNaN(slot)) {
		log(`dsi: DSI_SLOT=${env.DSI_SLOT} — a floor is one digit 1–9 (the middle digit of every one of its ports, brain included, ADR-0089 D1 as amended by ADR-0134)`);
		return false;
	}
	const ports = resolveSlotPorts({ slot, mode, env });
	if (env.DSI_PORT === undefined) env.DSI_PORT = ports.ui;
	if (env.DSH_PORT === undefined) env.DSH_PORT = ports.host;
	if (env.GLASS_PORT === undefined) env.GLASS_PORT = ports.glass;
	return true;
}
