/**
 * face-door — the Face Picker (ADR-0138 D1): which Harness door a session
 * opens. One Harness holds one door per floor (ADR-0137 D1): floor 1 keeps
 * today's `dsi`, floors 2–9 are `dsi-2` … `dsi-9`. The door is DERIVED from
 * the floor's own `DSI_UI` stamp through the one decoder that exists
 * (`slotFromStamp`, slot.ts) — read the stamp, never derive the floor from
 * where you are standing (ADR-0089 D2). Pure: no env, no fs, no SvelteKit.
 */

import { peekSlotFromStamp } from './slot.ts';

export interface FaceDoor {
	/** The Harness `serverName` — the tool prefix is `mcp__<server>__`. */
	server: string;
	/** The floor the door opens. */
	slot: number;
}

/** `doorName(1) === 'dsi'` (byte-identical to today's one door, ADR-0137 D2); `doorName(k) === 'dsi-k'` for k ≥ 2. */
export function doorName(slot: number): string {
	return slot === 1 ? 'dsi' : `dsi-${slot}`;
}

/**
 * The door of the floor this session was born on: `{ server, slot }` decoded
 * from `env.DSI_UI`. `null` when the session carries no floor stamp — the
 * caller's loud stop (ADR-0138 D3 / ADR-0122 D4): a session that does not
 * know its floor must not act on any floor's bots. Never defaults to 1.
 */
export function doorFromStamp(env: Record<string, string | undefined>): FaceDoor | null {
	const stamp = peekSlotFromStamp(env.DSI_UI);
	if (stamp === null) return null;
	return { server: doorName(stamp.slot), slot: stamp.slot };
}
