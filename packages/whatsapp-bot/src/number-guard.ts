/**
 * number-guard — ADR-0105 D7: one WhatsApp number is one live bot, enforced between the
 * bots of ONE floor. Pure: no HTTP, no fs, no clock — index.ts asks the sibling status
 * ports and hands their answers in; this module only decides.
 */

export interface SiblingNumber {
	bot: string;
	/** The digits the sibling's status port reports; null/absent while it is not paired. */
	number: string | null;
}

export interface SameNumberHit {
	bot: string;
	number: string;
}

/** The digits of a JID: before the device colon and the at-sign. '6281234:13@s.whatsapp.net' → '6281234'; anything without digits → ''. */
export function digitsOf(jid: string | null | undefined): string {
	if (jid === undefined || jid === null) return '';
	const head = jid.split('@')[0] ?? '';
	return (head.split(':')[0] ?? '').replace(/\D/g, '');
}

/** The first sibling serving the same number as `mine` (by digits), or null when alone. Null/blank numbers never match. */
export function sameNumberSibling(mine: string | null | undefined, siblings: readonly SiblingNumber[]): SameNumberHit | null {
	const digits = digitsOf(mine);
	if (digits === '') return null;
	for (const s of siblings) {
		const n = digitsOf(s.number);
		if (n !== '' && n === digits) return { bot: s.bot, number: s.number ?? n };
	}
	return null;
}

export type GuardDecision =
	| { kind: 'ok'; number: string | null }
	| { kind: 'refuse'; hit: SameNumberHit; /** true only inside the pair window: the fresh, conflicting credentials are moved aside. */ moveAside: boolean; line: string }

/**
 * What `open` means for this bot (ADR-0105 D7, two moments): a sibling with the same number
 * refuses — inside the pair window with moveAside, otherwise (first open of a later start only)
 * with the credentials untouched. A reconnect (`first: false`, no window) is never killed.
 */
export function guardDecision(mine: string | null | undefined, siblings: readonly SiblingNumber[], ctx: { first: boolean; inPairWindow: boolean }): GuardDecision {
	const number = digitsOf(mine) || null;
	const hit = sameNumberSibling(mine, siblings);
	if (hit === null) return { kind: 'ok', number };
	if (ctx.inPairWindow) {
		return { kind: 'refuse', hit, moveAside: true, line: `not pairing: bot ${hit.bot} is already paired to ${hit.number} — one number is one bot (ADR-0105 D7)` };
	}
	if (ctx.first) {
		return { kind: 'refuse', hit, moveAside: false, line: `not pairing: bot ${hit.bot} is already paired to ${hit.number} — one number is one bot (ADR-0105 D7)` };
	}
	return { kind: 'ok', number };
}

/** The sibling indices of a floor for a bot standing at `myIndex` of the row: 0 … perFloor-1 without itself. */
export function siblingIndices(myIndex: number, perFloor: number): number[] {
	return Array.from({ length: perFloor }, (_, i) => i).filter((i) => i !== myIndex);
}
