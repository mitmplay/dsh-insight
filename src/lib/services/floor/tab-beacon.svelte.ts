/**
 * floor/tab-beacon.svelte — how many DSI tabs are open on this floor
 * (ADR-0152 D3).
 *
 * Plain terms: when the conversation poll starves, the remedy may be in
 * the OPERATOR's hands — Chrome caps a site at six connections, and every
 * extra DSI tab holds its own hub and glass wires, so "close the other
 * tabs" is a real fix. This module counts the tabs so the starved banner
 * can say how many there are.
 *
 * Mechanism — tabs → tabs over `BroadcastChannel('dsi-floor')` (the
 * Module Communication Map's row): every tab says hello on load and every
 * 5 s; a peer is forgotten after 15 s of silence (a crashed tab vanishes
 * on its own). No BroadcastChannel (old browser, SSR, a test without the
 * global) → the count is 1 and nothing is ever sent. The count is reactive
 * (`$state`), so the banner re-renders the moment a peer comes or goes.
 *
 * The page uses the module singleton (`floorTabBeacon()`, pinned on
 * globalThis so HMR cannot strand a channel); tests build independent
 * beacons with `createTabBeacon` and a fake BroadcastChannel.
 */

const CHANNEL_NAME = 'dsi-floor';
/** Hello cadence — a quarter of the forget window, so two lost hellos
 *  still leave a live peer visible. */
const HELLO_MS = 5_000;
/** Silence after which a peer is forgotten (edge case 7: a crashed tab). */
const FORGET_MS = 15_000;

/** The wire message — namespaced so a foreign channel user is ignored. */
interface BeaconHello {
	dsi: 'floor-beacon';
	id: string;
}

export interface TabBeaconDeps {
	/** This tab's identity (default: random per beacon). */
	id?: string;
	channelName?: string;
	helloMs?: number;
	forgetMs?: number;
	now?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (t: unknown) => void;
	/** The channel factory — tests inject a fake; default: the global
	 *  BroadcastChannel when present, else null (count stays 1). */
	channel?: (() => BroadcastChannel) | null;
}

export interface TabBeacon {
	/** Tabs on this floor, this one included — reactive. */
	readonly count: number;
	/** Stop helloing and close the channel (idempotent). */
	stop(): void;
}

export function createTabBeacon(deps: TabBeaconDeps = {}): TabBeacon {
	const self = deps.id ?? Math.random().toString(36).slice(2);
	const helloMs = deps.helloMs ?? HELLO_MS;
	const forgetMs = deps.forgetMs ?? FORGET_MS;
	const now = deps.now ?? (() => Date.now());
	const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
	const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));

	let count = $state(1);
	const peers = new Map<string, number>();
	let channel: BroadcastChannel | null = null;
	let timer: unknown;
	let stopped = false;

	const hello = (): BeaconHello => ({ dsi: 'floor-beacon', id: self });

	const recount = (): void => {
		// forget the silent first, then count — a peer gone for good never
		// lingers in the number the operator reads
		const t = now();
		for (const [id, seen] of peers) {
			if (t - seen > forgetMs) peers.delete(id);
		}
		count = 1 + peers.size;
	};

	try {
		if (deps.channel === undefined) channel = defaultChannel(deps.channelName);
		else channel = deps.channel ? deps.channel() : null; // null factory = no channel
	} catch {
		channel = null; // a refused channel is a one-tab floor
	}

	if (channel !== null) {
		channel.onmessage = (ev: MessageEvent) => {
			const msg = ev.data as Partial<BeaconHello> | null;
			if (msg === null || typeof msg !== 'object' || msg.dsi !== 'floor-beacon') return;
			if (typeof msg.id !== 'string' || msg.id === self || msg.id.length === 0) return;
			peers.set(msg.id, now());
			recount();
		};
		// hello on load, then every helloMs (self-rescheduling — the injected
		// timer is the only clock a test needs to drive)
		const tick = (): void => {
			if (stopped) return;
			try {
				channel?.postMessage(hello());
			} catch {
				// a closed channel never breaks the loop
			}
			recount();
			timer = setTimer(tick, helloMs);
		};
		tick();
	}
	return {
		get count() {
			return count;
		},
		stop(): void {
			if (stopped) return;
			stopped = true;
			if (timer !== undefined) clearTimer(timer);
			try {
				channel?.close();
			} catch {
				// already closed
			}
			channel = null;
		}
	};
}

function defaultChannel(name = CHANNEL_NAME): BroadcastChannel | null {
	if (typeof BroadcastChannel === 'undefined') return null;
	return new BroadcastChannel(name);
}

// ── the page singleton ──────────────────────────────────────────────

/** HMR-safe singleton (globalThis pin — the floor hub's rule). */
export function floorTabBeacon(): TabBeacon {
	const g = globalThis as { __DSI_TAB_BEACON__?: TabBeacon };
	return (g.__DSI_TAB_BEACON__ ??= createTabBeacon());
}

/** Test isolation only: stop and forget the singleton. */
export function resetTabBeaconForTests(): void {
	const g = globalThis as { __DSI_TAB_BEACON__?: TabBeacon };
	g.__DSI_TAB_BEACON__?.stop();
	delete g.__DSI_TAB_BEACON__;
}