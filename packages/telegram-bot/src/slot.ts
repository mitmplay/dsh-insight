/**
 * slot — the ONLY home of the slot arithmetic (ADR-0091 D1/D3/D7, beside
 * ADR-0089 D1). Floor k owns host 3k80, UI 5k74 (build) / 5k75 (dev) and
 * Telegram 4k90. Pure: no env, no fs. Both the bot's main() and floor-cli
 * import it, so the two can never disagree.
 */

export type SlotMode = 'dev' | 'build';

export interface SlotStamp {
	slot: number;
	mode: SlotMode;
	/** The stamp verbatim — the bot's DSI_URL (ADR-0091 D3). */
	upstream: string;
}

/** Floors are 1–9; there is no DSI-0 (ADR-0091 D7). */
export function assertSlot(k: number): number {
	if (!Number.isInteger(k) || k < 1 || k > 9) {
		throw new Error(`slot must be an integer 1–9 (got ${k}) — there is no DSI-0 (ADR-0091 D7)`);
	}
	return k;
}

/** Telegram status port of floor k: 4k90 → 4190 … 4990 (ADR-0091 D1). */
export function telegramPortForSlot(k: number): number {
	return 4000 + 100 * assertSlot(k) + 90;
}

/** `http://127.0.0.1:4k90/` — the only address anything needs to find floor k's bot. */
export function statusUrl(k: number): string {
	return `http://127.0.0.1:${telegramPortForSlot(k)}/`;
}

/** 5k75 (dev) / 5k74 (build), k = 1–9 — e.g. http://127.0.0.1:5175 */
const STAMP_RE = /^http:\/\/127\.0\.0\.1:5([1-9])7([45])\/?$/;

function stampHint(got: string): string {
	return (
		`${got} — expected the floor stamp http://127.0.0.1:5x75 (dev) or 5x74 (build) with x = 1–9. ` +
		'Your floor stamps every session with DSI_UI (bin/dsi.mjs): launch through the floor, or set DSI_UI, or pass --slot k.'
	);
}

/**
 * DSI_UI → {slot, mode, upstream}. The stamp's last digit says which mode runs,
 * so the bot dials exactly the port the stamp names — never a guess between the
 * pair (ADR-0091 D3; ADR-0089 D2: read the stamp, never probe). Dies loud
 * naming DSI_UI when unset or not a stamp.
 */
export function slotFromStamp(url: string | undefined): SlotStamp {
	if (url === undefined || url.trim() === '') {
		throw new Error(`DSI_UI is unset — ${stampHint('nothing')}`);
	}
	const m = STAMP_RE.exec(url.trim());
	if (!m) {
		throw new Error(`DSI_UI is not a floor stamp: ${stampHint(JSON.stringify(url))}`);
	}
	return {
		slot: Number(m[1]),
		mode: m[2] === '5' ? 'dev' : 'build',
		upstream: url.trim().replace(/\/$/, '')
	};
}

/** Like slotFromStamp but a non-stamp is `null`, not an error — for reporting only. */
export function peekSlotFromStamp(url: string | undefined): SlotStamp | null {
	try {
		return slotFromStamp(url);
	} catch {
		return null;
	}
}
