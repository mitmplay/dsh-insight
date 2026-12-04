/**
 * DeskMirrors — +page Thin Shell (ADR-0019 W1, ADR-0096 lane A wave 3). The
 * terminal desk mirrors' ledger, moved whole out of the floor shell: the
 * desk publishes one mirror per terminal panel (`publish` — the template's
 * onMirror hand-off), the chord's palette reads the assigned-session count
 * (live, never captured), and the persistence effect snapshots the record
 * untracked, gated by the version counter.
 */
import type { TerminalDeskMirror } from '$lib/types';

export class DeskMirrors {
	// The desk mirrors live in a PLAIN record bumped by a $state counter
	// (2026-11-03): assigning fresh objects into a deep-$state proxy tripped
	// assignment_value_stale on every publish (stored proxy ≠ raw RHS). The
	// counter is the reactive gate the save effect reads; the record itself
	// is plain and read untracked there.
	record: Record<string, TerminalDeskMirror> = {};
	version = $state(0);

	/** The desk's onMirror hand-off — the route template's two statements. */
	publish(panelId: string, mirror: TerminalDeskMirror): void {
		this.record[panelId] = mirror;
		this.version++;
	}

	/** A plain copy for the untracked save read (no proxy, no stale-assignment warning). */
	snapshot(): Record<string, TerminalDeskMirror> {
		return { ...this.record };
	}

	assignedSessionCount(): number {
		// ASSIGNED sessions, not tabs: the mirror publishes a tab before its
		// row's self-open ladder lands a session (ADR-0052 amendment — the
		// settle signal and the palette gating both read this).
		return Object.values(this.record).reduce(
			(n, mir) => n + (mir.tabs?.reduce((a, tab) => a + tab.sessionIds.length, 0) ?? 0),
			0
		);
	}
}
