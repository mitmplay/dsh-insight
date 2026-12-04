import { jobsRoster, isLiveJob } from '$lib/services/jobs/roster-store.svelte';
import { registerJobTabOpener, registerJobTabClearer, connectJobFollow } from '$lib/services/jobs/follow-client.svelte';
import { spineFeed } from '$lib/services/conversation/spine-feed.svelte';
import { selectAdoptable, jobKey } from '$lib/services/jobs/job-adoption';
import { appConfig, loadAppConfig } from '$lib/services/config/app-config.svelte';
import type { DsiJobFollowEvent, DsiJobView } from '$lib/types';

// ── Job strips: settle + linger (ADR-0035 D3 amendment; The Job Bridge
// 4.1) ─────────────────────────────────────────────────────────────
/** A settled job strip lingers 25s before auto-close — time to read
 *  the tail before it disappears (operator, 2026-10-21). */
const JOB_ROW_CLOSE_DELAY_MS = 25_000;

export type JobRow = {
	/** `owner|id` — the follow relay's own key: one row per job, and
	 *  the {#each} identity. */
	key: string;
	owner: string;
	jobId: string;
	label: string;
	events: DsiJobFollowEvent[];
	closer: () => void;
	settled: boolean;
};

/** The slice of a desk tab this machine touches — the desk's `Tab` satisfies
 *  it. The shell rows (`tab.rows`) are never reached from here. */
export type JobRowHost = { jobRows: JobRow[] };

/** The desk state the machine shares with its shell, read LIVE (never
 *  captured at construction — the rebuild ladder reassigns `tabs`). */
export interface JobRowsDesk {
	tabs(): JobRowHost[];
	selectedTab(): number;
	setSelectedTab(index: number): void;
	restoring(): boolean;
}

/** JobRowsController — The Job Bridge (ADR-0081), moved whole out of
 *  the TerminalDesk shell (ADR-0019 / ADR-0096 lane B, 2026-12-04): the
 *  job-row ledger, the attach / dismiss / relocate / orphan functions,
 *  the linger and SNAPSHOT stage effects, the roster-click bus
 *  registrations and the teardown. Per mount (ADR-0020 D1); the shell
 *  constructs it where the desk's `tabs` / `selectedTab` / `restoring`
 *  exist and calls `destroy()` from its mount cleanup. The ONLY writer
 *  of `tab.jobRows`. */
export class JobRowsController {
	#desk: JobRowsDesk;

	// The ONE linger registry, keyed by job ROW key — an `owner|id` string
	// (The Job Bridge, Wave 4: the Tn-J tab species is retired, so no
	// numeric tab key remains in it). Bookkeeping, never render state.
	readonly pendingCloses = new Map<string, ReturnType<typeof setTimeout>>();

	/** Dismissed row keys (`owner|id`) — bookkeeping, never render state
	 *  (a plain array for the same reason the push client's registry is
	 *  one). STICKY: a row closed while its job was still live stays
	 *  closed — the browser roster REPLACES on every tick and the same
	 *  running job re-arrives, so an un-sticky dismissal resurrects the
	 *  row within 5 s (trap 1). Only pruneDismissed forgets a key
	 *  (PRD 4.7). READ by the shell's rebuild ladder; written here only. */
	readonly dismissed: string[] = [];

	/** Keys of jobs the desk ITSELF watched settle — the follow's `status`
	 *  event on the desk's own stream, or a roster-driven settle. Bookkeeping,
	 *  never render state (a plain array, like `dismissed`); never pruned —
	 *  ids are registry-issued and never reused, so a stale key costs nothing
	 *  — and it dies with the instance.
	 *  WHY (D-k — a Wave 3 gap the 4.4 e2e found, 2026-11-25; trap 1
	 *  generalized): the FOLLOW settles a row first. The spine SNAPSHOT lags
	 *  it by up to one refreshMs and stays alive through ANOTHER watcher (the
	 *  sidebar badge holds the same owner). A settled row's close records no
	 *  dismissal (PRD 4.7), so the stale `running` snapshot re-adopted the
	 *  just-closed job in the same flush and re-opened its follow (trace: the
	 *  close at 1310 ms, a new follow at 1316 ms) — the operator's close was
	 *  silently undone. What the desk watched finish on its OWN stream
	 *  outranks a lagging snapshot.
	 *  Read by the SNAPSHOT stage alone, handed to the ONE predicate inside
	 *  the dismissed set; the PUSH stage is exempt — the relay's frame is the
	 *  fresh word, and a frame showing the job running again must still
	 *  attach it (3.1-T). The rebuild probe is exempt too: a fresh instance
	 *  has no settled keys and probes a freshly refreshed roster. */
	readonly settledKeys: string[] = [];

	/** Every session the desk has HEARD a roster frame for (the push
	 *  frames' sessionId) — bookkeeping, never render state. A merely
	 *  KNOWN owner is not watched (a watch is per attached row, task
	 *  3.2): with the attached rows' owners, this names whose
	 *  SNAPSHOT the fallback effect reads. */
	readonly knownOwners: string[] = [];

	/** Roster frames that arrived while the desk could not adopt yet —
	 *  HELD, never dropped: a job born during the ~100 ms rebuild ladder
	 *  or during the config load is adopted the moment the desk can
	 *  (D-h). */
	readonly heldFrames: Array<{ sessionId: string; jobs: DsiJobView[] }> = [];

	/** A roster click — or the launcher's pending replay (TRAP 3) — that
	 *  arrived while the desk had NO tab to host a row on: during the
	 *  rebuild ladder, or clearScope's orphan window before the fresh T1
	 *  lands (The Job Bridge 4.1). HELD, never dropped: the retired tab
	 *  species needed no host tab, a row does — a click lost here would be
	 *  the silent no-op the launcher path exists to prevent (RCA
	 *  2026-10-21). Replayed in order once a tab exists. */
	readonly heldClicks: Array<{ owner: string; jobId: string; label: string }> = [];

	/** False until the first config load settles (loadAppConfig never
	 *  rejects). Adoption reads jobs.autoAttach: a frame that arrives
	 *  before the setting is known is held, never guessed on the default
	 *  (karpathy-context 2.6 — the weakest point). */
	#configSettled = false;

	/** Rows between hosts (D-g′): clearScope's orphan window — off their
	 *  tabs with nothing closed (stream, events, watch and any pending
	 *  linger timer intact) until the fresh T1 takes them. Bookkeeping,
	 *  never render state: the entries are the same live row objects. */
	readonly orphans: JobRow[] = [];
	/** Bumped on every `orphans` mutation. The list itself is plain
	 *  bookkeeping (never render state), but the MIRROR effect must
	 *  re-publish when a row moves on or off it (The Job Bridge 4.2) —
	 *  a move that is otherwise invisible to effects. */
	orphanMoves = $state(0);

	readonly #unregisterJobTabOpener: () => void;
	readonly #unregisterJobTabClearer: () => void;

	/** The per-mount effect root's stop fn — destroy() at teardown so the
	 *  stage effects never outlive their desk (proven gate 1). */
	readonly #stop: () => void;

	constructor(desk: JobRowsDesk) {
		this.#desk = desk;
		this.#unregisterJobTabOpener = registerJobTabOpener((owner, jobId, label) => {
			// The roster click (the bus keeps its `openJobTab` name — The Job
			// Bridge 4.1: attach-or-select the ROW). No tab to host on yet →
			// hold the click: a pending replay drains here at component init,
			// BEFORE the rebuild ladder runs (TRAP 3).
			if (this.#desk.tabs().length === 0) this.heldClicks.push({ owner, jobId, label });
			else this.attachJobRow(owner, jobId, label, true);
		});

		/** The roster row's clear button closes the job's ROW (a dismissing close). */
		this.#unregisterJobTabClearer = registerJobTabClearer((owner, jobId) => {
			const row = this.findJobRow(owner + '|' + jobId);
			if (row !== null) this.closeJobRow(row.row);
		});

		this.#stop = $effect.root(() => {
			// Job-row linger (The Job Bridge, PRD 4.7 — the rules ADR-0035 D3's
			// job-tab effect applied, carried to rows; that effect retired with its
			// species in Wave 4). Includes the roster-driven settle: a roster
			// showing the row's job no longer live settles the row, so a missed
			// status frame cannot leave a finished job reading live. Reads the
			// roster version (tracked): the page spine's refreshWatched cadence
			// drives it — no component timer (BC-7); the only timer is the 25s grace.
			$effect(() => {
				const tabs = this.#desk.tabs();
				loadAppConfig();
				const autoClose = appConfig().jobs.autoClose;
				for (const tab of tabs) {
					for (const row of [...tab.jobRows]) {
						if (!row.owner) {
							// an UNOWNED job has no roster to read — its settle IS the end:
							// with autoClose the settle closes it; without, only the row's
							// close control removes it
							if (row.settled && autoClose) this.scheduleJobRowClose(row);
							else this.cancelJobRowClose(row);
							continue;
						}
						const roster = jobsRoster.jobs(row.owner); // track the roster version
						const shown = roster.find((job) => job.id === row.jobId);
						if (shown !== undefined && !isLiveJob(shown)) {
							row.settled = true;
							// a roster-driven settle counts the same (D-k)
							if (!this.settledKeys.includes(row.key)) this.settledKeys.push(row.key);
						}
						if (!row.settled) continue;
						if (autoClose) {
							const jobGone = shown === undefined;
							const noActiveJobs = !roster.some((job) => isLiveJob(job));
							if (jobGone || noActiveJobs) this.scheduleJobRowClose(row);
							else this.cancelJobRowClose(row);
						} else {
							// manual mode: the desk takes NO closing action, ever — the
							// row's close control is the only remover
							this.cancelJobRowClose(row);
						}
					}
				}
			});

			// The SNAPSHOT stage (The Job Bridge, ADR-0081 D1 — the fallback). The
			// spine tick replaces each watched roster (jobsRoster.jobs reads the
			// store's version signal — tracked here), and this effect runs the
			// SAME predicate over every roster the desk knows: the attached
			// rows' owners (reactive — a new row re-runs it) and the sessions
			// heard on the push. It is what catches a birth the push missed, a
			// desk mounted mid-job, and the unowned jobs that ride every roster.
			// The setting is read HERE, at adoption time (PRD 4.5), so a config
			// landing re-runs the rule. Dismissal is pruned here too.
			$effect(() => {
				const tabs = this.#desk.tabs();
				loadAppConfig();
				const autoAttach = appConfig().jobs.autoAttach;
				const owners: string[] = [];
				// the owners of the attached rows (each holds its own watch on the store)
				for (const tab of tabs) {
					for (const row of tab.jobRows) {
						if (row.owner === '') continue;
						if (!owners.includes(row.owner)) owners.push(row.owner);
					}
				}
				for (const owner of this.knownOwners) {
					if (!owners.includes(owner)) owners.push(owner);
				}
				// The page's own session rows (the spine feed — tracked here, so every
				// tick re-runs the rule): a job that PREDATES the desk's mount never
				// gets a birth frame, and nothing else names its owner. This is the
				// fallback the spec's edge case promises — "a desk mounted mid-job
				// catches it on the next tick" (karpathy 2.4; found by the live gate,
				// 2026-11-25: the lane's own dev-server job never painted). An owner
				// nobody watches reads [] — harmless.
				for (const row of spineFeed.rows) {
					if (row.sessionId && !owners.includes(row.sessionId)) owners.push(row.sessionId);
				}
				for (const owner of owners) {
					const roster = jobsRoster.jobs(owner); // tracks the roster version
					this.pruneDismissed(owner, roster);
					// attachedKeys() re-read per owner: a row attached for a previous
					// owner is already in the set (one unowned job rides every roster)
					// D-k: a snapshot that lags the follow must never resurrect a row the
					// desk watched settle — settledKeys ride the dismissed set HERE only
					for (const job of selectAdoptable(roster, this.attachedKeys(), new Set([...this.dismissed, ...this.settledKeys]), autoAttach)) {
						this.attachJobRow(job.owner ?? '', job.id, job.label, false); // a birth never steals the selection
					}
				}
			});
		});
	}

	/** Teardown (the shell's mount cleanup): releases the bus, the linger
	 *  timers, every follow and watch, and stops the stage effects. */
	destroy(): void {
		this.#unregisterJobTabOpener();
		this.#unregisterJobTabClearer();
		for (const timer of this.pendingCloses.values()) clearTimeout(timer);
		this.pendingCloses.clear();
		// every job row: its follow closes and its watch is released (a
		// leaked stream is a leak; a leaked watch keeps a dead owner
		// refreshing) — through closeJobRow, the one idempotent path. The
		// dismissal state dies with the instance either way.
		for (const tab of this.#desk.tabs()) this.dismissTabJobRows(tab);
		for (const row of [...this.orphans]) this.closeJobRow(row, false); // D-g′: between hosts, still ours
		this.dismissed.length = 0;
		this.settledKeys.length = 0;
		this.knownOwners.length = 0;
		this.heldFrames.length = 0;
		this.heldClicks.length = 0;
		this.#stop();
	}

	/** The desk can adopt again (the config landed): release every held frame. */
	configLoaded(): void {
		this.#configSettled = true;
		this.flushHeldFrames();
	}

	/** The row showing one job key, and the tab hosting it — tabIndex -1
	 *  for a row between hosts (D-g′). */
	findJobRow(key: string): { row: JobRow; tabIndex: number } | null {
		const tabs = this.#desk.tabs();
		for (let i = 0; i < tabs.length; i++) {
			const row = tabs[i].jobRows.find((r) => r.key === key);
			if (row !== undefined) return { row, tabIndex: i };
		}
		const orphan = this.orphans.find((r) => r.key === key);
		return orphan === undefined ? null : { row: orphan, tabIndex: -1 };
	}

	/** Every job the desk already shows a row for — as `owner|id` keys:
	 *  the ONE attached set both adoption stages hand the predicate, so
	 *  push + snapshot never double-attach and a birth never opens a
	 *  second surface beside a clicked row (The Job Bridge 4.1: with the
	 *  tab species retired, rows are the whole attached set). */
	attachedKeys(): Set<string> {
		const keys: string[] = [];
		for (const tab of this.#desk.tabs()) for (const row of tab.jobRows) keys.push(row.key);
		for (const row of this.orphans) keys.push(row.key); // between hosts, still attached
		return new Set(keys);
	}

	/** PRD 4.7 — a dismissal ENDS when its job is SHOWN SETTLED: a roster or
	 *  frame that lists it no longer live (completed, killed, failed).
	 *  ABSENCE is never evidence. A snapshot that PREDATES the job's birth
	 *  shows it absent exactly like a roster it has left — and the spine
	 *  snapshot lags a birth by up to one tick. So "absent from a roster the
	 *  desk itself refreshes" released a row dismissed within one tick of
	 *  its birth, and the next frame re-adopted it: the operator's close was
	 *  undone (the lane floor's live gate, 2026-11-25 — dismissed at 1.2 s,
	 *  back within 7.5 s; pinned red→green in terminal-desk-job-adopt). A
	 *  key whose job vanishes unseen simply stays in the set: ids are
	 *  registry-issued and never reused, so it costs nothing (trap 1). */
	pruneDismissed(owner: string, roster: readonly DsiJobView[]): void {
		for (let i = this.dismissed.length - 1; i >= 0; i--) {
			const key = this.dismissed[i];
			// an OWNED job is its own owner's business; an unowned one
			// rides every roster (its key starts with '|')
			const keyOwner = key.slice(0, key.indexOf('|'));
			if (keyOwner !== '' && keyOwner !== owner) continue;
			const shown = roster.find((job) => jobKey(job) === key);
			if (shown !== undefined && !isLiveJob(shown)) this.dismissed.splice(i, 1);
		}
	}

	closeJobRow(row: JobRow, dismiss = true): void {
		// idempotent: a row already gone finds nothing
		const at = this.findJobRow(row.key);
		if (at === null) return;
		this.cancelJobRowClose(row);
		row.closer();
		// A DISMISSING close (the row's ✕, the roster row's clear button,
		// clearScope's 'jobs' verb): closed while STILL live → its key is
		// dismissed, it stays closed (trap 1); a settled row records
		// nothing. A RELEASE (dismiss=false — the desk, or its last tab, is
		// going away) records nothing: the operator dismissed no strip (D-g′).
		if (dismiss && !row.settled && !this.dismissed.includes(row.key)) this.dismissed.push(row.key);
		if (row.owner) jobsRoster.unwatch(row.owner);
		if (at.tabIndex < 0) {
			const i = this.orphans.findIndex((r) => r.key === row.key);
			if (i >= 0) {
				this.orphans.splice(i, 1);
				this.orphanMoves += 1; // a plain list — the mirror must drop the released row
			}
			return;
		}
		const jobRows = this.#desk.tabs()[at.tabIndex].jobRows;
		const i = jobRows.findIndex((r) => r.key === row.key);
		if (i >= 0) jobRows.splice(i, 1);
	}

	/** A DISMISSING close for every row of a tab — the clear verb's 'jobs'
	 *  scope (and destroy): through closeJobRow, so a still-live job records
	 *  its dismissal, every follow closes and every watch is released. */
	dismissTabJobRows(tab: JobRowHost): void {
		for (const row of [...tab.jobRows]) this.closeJobRow(row);
	}

	/** D-g′ — a tab that goes away (its ×, the clear-tab chord, its last
	 *  shell exiting) never dismisses a job: its rows RELOCATE to the tab
	 *  that becomes selected, as the SAME objects — one follow stream
	 *  (never closed and re-opened), the same events and key, the watch
	 *  kept, no dismissal recorded. Why: visibility must not couple to the
	 *  host shell's lifetime; stickiness belongs to the operator's
	 *  dismissal of the strip. No tab remains (`to === null`) — the desk
	 *  is going away: release without dismissing. */
	relocateTabJobRows(tab: JobRowHost, to: JobRowHost | null): void {
		for (const row of [...tab.jobRows]) {
			if (to === null) this.closeJobRow(row, false);
			else to.jobRows.push(row);
		}
		tab.jobRows.splice(0, tab.jobRows.length);
	}

	/** D-g′ — the clear verb's 'terminals'/'all' scope removes EVERY tab:
	 *  the rows become orphans first (off their tabs, nothing closed) and
	 *  the fresh T1 takes them back once it is minted (see clearScope). */
	orphanTabJobRows(): void {
		for (const tab of this.#desk.tabs()) {
			for (const row of tab.jobRows) this.orphans.push(row);
			tab.jobRows.splice(0, tab.jobRows.length);
		}
		this.orphanMoves += 1;
	}

	scheduleJobRowClose(row: JobRow): void {
		if (this.pendingCloses.has(row.key)) return; // one timer per row
		this.pendingCloses.set(
			row.key,
			setTimeout(() => {
				this.pendingCloses.delete(row.key);
				this.closeJobRow(row);
			}, JOB_ROW_CLOSE_DELAY_MS)
		);
	}

	cancelJobRowClose(row: JobRow): void {
		const timer = this.pendingCloses.get(row.key);
		if (timer !== undefined) {
			clearTimeout(timer);
			this.pendingCloses.delete(row.key);
		}
	}

	/** find-or-create on `owner|id`, across ALL tabs. Found → only select
	 *  the hosting tab (when asked) — never a second row. Not found →
	 *  host on the SELECTED tab: one follow stream, whose callback looks
	 *  the row up by KEY at event time (never a reference a close could
	 *  leave stale); a `status` event settles it. No tab yet (the
	 *  rebuild ladder still running) → nothing to host on: the caller
	 *  holds the request (heldFrames — a roster click the same way:
	 *  heldClicks). */
	attachJobRow(owner: string, jobId: string, label: string, select: boolean): void {
		const key = owner + '|' + jobId;
		const existing = this.findJobRow(key);
		if (existing !== null) {
			if (select && existing.tabIndex >= 0) this.#desk.setSelectedTab(existing.tabIndex); // -1 = between hosts
			return;
		}
		const tabs = this.#desk.tabs();
		const tabIndex = Math.min(this.#desk.selectedTab(), tabs.length - 1);
		const tab = tabs[tabIndex];
		if (!tab) return;
		if (owner) jobsRoster.watch(owner);
		const closer = connectJobFollow(owner, jobId, (event) => {
			const at = this.findJobRow(key);
			if (at === null) return;
			at.row.events.push(event);
			if (event.type === 'status') {
				at.row.settled = true;
				// the desk watched this job finish on its own stream (D-k)
				if (!this.settledKeys.includes(key)) this.settledKeys.push(key);
			}
		});
		tab.jobRows.push({ key, owner, jobId, label, events: [], closer, settled: false });
		if (select) this.#desk.setSelectedTab(tabIndex);
	}

	/** The adoption seam BOTH stages share: remember the owner, release
	 *  what its roster shows settled, run the ONE predicate, attach each
	 *  pick. A birth never steals the operator's selection (D-h), and
	 *  re-attaching is find-or-create — a repeated roster is inert (the
	 *  replace-on-every-tick trap). */
	adoptFromRoster(sessionId: string, jobs: readonly DsiJobView[]): void {
		if (sessionId && !this.knownOwners.includes(sessionId)) this.knownOwners.push(sessionId);
		// the roster REPLACES, but an ABSENCE is no evidence (pruneDismissed):
		// only a job it shows SETTLED releases its dismissed key
		this.pruneDismissed(sessionId, jobs);
		const autoAttach = appConfig().jobs.autoAttach;
		for (const job of selectAdoptable(jobs, this.attachedKeys(), new Set(this.dismissed), autoAttach)) {
			this.attachJobRow(job.owner ?? '', job.id, job.label, false);
		}
	}

	/** The PUSH stage's entry — roster-push-client hands each frame here. */
	adoptFromFrame(sessionId: string, jobs: DsiJobView[]): void {
		if (this.#desk.restoring() || !this.#configSettled) {
			this.heldFrames.push({ sessionId, jobs });
			return;
		}
		this.adoptFromRoster(sessionId, jobs);
	}

	/** The desk can adopt again (the ladder settled, the config landed):
	 *  release every held frame. */
	flushHeldFrames(): void {
		if (this.#desk.restoring() || !this.#configSettled) return;
		for (const frame of this.heldFrames.splice(0, this.heldFrames.length)) this.adoptFromRoster(frame.sessionId, frame.jobs);
	}

	/** The desk can host again (the ladder settled, the fresh T1 landed):
	 *  replay every held click — an operator click attaches AND selects. */
	flushHeldClicks(): void {
		if (this.#desk.tabs().length === 0) return;
		for (const click of this.heldClicks.splice(0, this.heldClicks.length)) this.attachJobRow(click.owner, click.jobId, click.label, true);
	}
}
