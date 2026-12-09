/**
 * slot — the ONLY home of the slot arithmetic (ADR-0091 D1/D3/D7, beside
 * ADR-0089 D1). Floor k owns host 3k80, UI 5k74 (build) / 5k75 (dev), the
 * Telegram band 4k90 + 4k92…4k97 (ADR-0100 D2) and the WhatsApp row 4k50 + i,
 * i = 0…6 (ADR-0105 D2). 4k91 is unclaimed again (it was WhatsApp's, ADR-0098 D8).
 * Pure: no env, no fs. Both bots' main() and floor-cli import it, so they can
 * never disagree.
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

/** How many bots of ONE face one floor can run — the width of a port band (ADR-0100 D2, ADR-0105 D2). */
export const BOT_SLOTS_PER_FLOOR = 7;

/** How many WhatsApp bots one floor can run — the width of its port row (ADR-0105 D2). */
export const WHATSAPP_BOTS_PER_FLOOR = BOT_SLOTS_PER_FLOOR;

/** WhatsApp bot index i is 0 … WHATSAPP_BOTS_PER_FLOOR-1; an eighth number on one floor dies loud (ADR-0105 D2). */
export function assertWhatsAppBotIndex(i: number): number {
	if (!Number.isInteger(i) || i < 0 || i >= WHATSAPP_BOTS_PER_FLOOR) {
		throw new Error(`bot index must be 0–${WHATSAPP_BOTS_PER_FLOOR - 1} (got ${i}) — the floor is full (ADR-0105 D2)`);
	}
	return i;
}

/** Bot index i is 0 … BOT_SLOTS_PER_FLOOR-1; an eighth bot on one floor dies loud (ADR-0100 D2). */
export function assertBotIndex(i: number): number {
	if (!Number.isInteger(i) || i < 0 || i >= BOT_SLOTS_PER_FLOOR) {
		throw new Error(
			`bot index must be 0–${BOT_SLOTS_PER_FLOOR - 1} (got ${i}) — the floor is full (ADR-0100 D2)`
		);
	}
	return i;
}

/**
 * Telegram status port of bot i on floor k (ADR-0091 D1 as a band, ADR-0100 D2):
 * i = 0 → 4k90 (the single-bot port, unchanged); i ≥ 1 → 4k92 + i - 1, so
 * 1→4k92 … 6→4k97. The +1 is skipped: 4k91 stays unclaimed (it was WhatsApp's, ADR-0098 D8).
 */
export function telegramPortForSlot(k: number, i: number = 0): number {
	return 4000 + 100 * assertSlot(k) + (assertBotIndex(i) === 0 ? 90 : 91 + i);
}

/**
 * WhatsApp status port of bot i on floor k (ADR-0105 D2): the row 4k50 + i —
 * i = 0 → 4k50 (the bot `whatsapp`), 1 → 4k51 … 6 → 4k56; floor 1 → 4150 … 4156.
 */
export function whatsappPortForSlot(k: number, i: number = 0): number {
	return 4000 + 100 * assertSlot(k) + 50 + assertWhatsAppBotIndex(i);
}

/** `http://127.0.0.1:4k90/` — the only address anything needs to find bot i on floor k (i = 0 → 4k90). */
export function statusUrl(k: number, i: number = 0): string {
	return `http://127.0.0.1:${telegramPortForSlot(k, i)}/`;
}

/** `http://127.0.0.1:4k5i/` — floor k's WhatsApp bot i (ADR-0105 D2; i = 0 is the bot `whatsapp`). */
export function whatsappStatusUrl(k: number, i: number = 0): string {
	return `http://127.0.0.1:${whatsappPortForSlot(k, i)}/`;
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
