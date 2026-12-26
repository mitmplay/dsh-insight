/**
 * HubEventSource — a stub EventSource that speaks the FLOOR HUB's wire
 * protocol (ADR-0152 D1), for component tests of the Index Pulse panels.
 *
 * Since ADR-0152 the panels construct NO EventSource: they subscribe to
 * the page-side hub (`$lib/services/floor/stream-hub.svelte`), which owns
 * THE wire and delivers `{ channel, data }` frames through `onmessage`.
 * Mounting a panel with this stub globally installed therefore yields ONE
 * instance whose URL carries the hub's `?subs=` body — the git-pulse /
 * file-pulse subs with their payloads.
 *
 * Two ways to drive a panel:
 *  - `frame(channel, data)` — the wire's real shape;
 *  - `emit('generation' | 'enabled', n, channel = 'git-pulse')` — the
 *    legacy per-panel EventSource shape, translated: the frame is tagged
 *    with the FIRST sub of that channel and ITS root (the hub client
 *    drops frames whose root disagrees with the attach's payload).
 *
 * The server's first frame after the ack is the BASELINE generation — the
 * panel records it and does not act; a test that wants a ring emits the
 * baseline first.
 */
export interface HubSub {
	channel: string;
	payload?: unknown;
}

export class HubEventSource {
	static instances: HubEventSource[] = [];
	url: string;
	readyState = 0;
	closed = false;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	onopen: ((ev: unknown) => void) | null = null;

	constructor(url: string) {
		this.url = url;
		HubEventSource.instances.push(this);
	}

	close(): void {
		this.closed = true;
		this.readyState = 2;
	}
	/** Boolean form of `closed` (a boolean on THIS stub). */
	get isClosed(): boolean {
		return this.closed;
	}

	/** The ?subs= body this connection opened with. */
	subs(): HubSub[] {
		const marker = 'subs=';
		const at = this.url.indexOf(marker);
		if (at === -1) return [];
		try {
			const raw = this.url.slice(at + marker.length);
			const end = raw.indexOf('&');
			return JSON.parse(decodeURIComponent(end === -1 ? raw : raw.slice(0, end))) as HubSub[];
		} catch {
			return [];
		}
	}

	/** Does this wire carry a sub of `channel`? */
	has(channel: string): boolean {
		return this.subs().some((s) => s.channel === channel);
	}

	/** Deliver one wire frame to the hub client (unnamed data line). */
	frame(channel: string, data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel, data }) } as MessageEvent<string>);
	}

	/** Legacy EventSource-shaped emit, translated onto the hub wire. */
	emit(type: string, data: string, channel = 'git-pulse'): void {
		const sub = this.subs().find((s) => s.channel === channel);
		const root = (sub?.payload as { root?: string } | undefined)?.root ?? '';
		if (type === 'generation') this.frame(channel, { generation: Number(data), root });
		else if (type === 'enabled') this.frame(channel, { enabled: false, root });
		else if (type === 'unavailable') this.frame(channel, { enabled: false, root });
	}

	/** A fatal connection error (EventSource.CLOSED) — the hub's ladder hears it. */
	fireError(readyState = 2): void {
		this.readyState = readyState;
		this.onerror?.({ readyState });
	}

	/** The live (non-closed) wires. */
	static live(): HubEventSource[] {
		return HubEventSource.instances.filter((i) => !i.closed);
	}

	/** EVERY wire that ever opened carrying `channel` (closed ones too) —
	 *  the count a "no reopen loop" assertion pins. */
	static with(channel: string): HubEventSource[] {
		return HubEventSource.instances.filter((i) => i.has(channel));
	}

	/** The ONE live wire carrying `channel` — throws when none opened. */
	static forChannel(channel: string): HubEventSource {
		const s = HubEventSource.live().find((i) => i.has(channel)) ?? HubEventSource.instances.find((i) => i.has(channel));
		if (!s) throw new Error('no floor wire with a ' + channel + ' sub opened');
		return s;
	}

	static reset(): void {
		HubEventSource.instances = [];
	}
}

/**
 * GlassWireEventSource — a stub EventSource that speaks the GLASS WIRE's
 * protocol (ADR-0152 D2) for component tests of GlassSession / the glass
 * panel. The wire (glass-wire.svelte.ts) opens ONE EventSource whose URL
 * carries `?subs=[{ channel: 'glass', payload: { glassId, fromSeq } }]` and
 * delivers `{ channel: 'glass', data: { glassId, event, ... } }` frames via
 * onmessage. `fire('frame', json)` translates the per-id route's legacy
 * event shape onto the wire (tagged with the first sub's glassId).
 *
 * NOTE: this stub is NOT a constructor the wire may bypass — the wire is
 * the only module allowed to construct an EventSource for glass.
 */
export class GlassWireEventSource {
	static instances: GlassWireEventSource[] = [];
	url: string;
	readyState = 0;
	closed = 0;
	onmessage: ((ev: MessageEvent<string>) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	constructor(url: string) {
		this.url = url;
		GlassWireEventSource.instances.push(this);
	}
	close(): void {
		this.closed += 1;
		this.readyState = 2;
	}
	/** Boolean form — `closed` is a COUNT on this stub (0 = open). */
	get isClosed(): boolean {
		return this.closed > 0;
	}
	subs(): Array<{ glassId: string; fromSeq: number }> {
		const marker = 'subs=';
		const at = this.url.indexOf(marker);
		if (at === -1) return [];
		try {
			const raw = decodeURIComponent(this.url.slice(at + marker.length));
			return (JSON.parse(raw) as Array<{ payload?: { glassId: string; fromSeq: number } }>).map((s) => ({
				glassId: s.payload?.glassId ?? '',
				fromSeq: s.payload?.fromSeq ?? 0
			}));
		} catch {
			return [];
		}
	}
	frame(data: unknown): void {
		this.onmessage?.({ data: JSON.stringify({ channel: 'glass', data }) } as MessageEvent<string>);
	}
	/** Legacy per-id shape: fire('frame', JSON.stringify({ seq, jpeg })) / fire('died', ...) */
	fire(event: string, data?: string, glassId?: string): void {
		const id = glassId ?? this.subs()[0]?.glassId ?? '';
		let parsed: Record<string, unknown> = {};
		try {
			parsed = data ? (JSON.parse(data) as Record<string, unknown>) : {};
		} catch {
			parsed = {};
		}
		this.frame({ ...parsed, glassId: id, event });
	}
	fireError(): void {
		this.readyState = 2;
		this.onerror?.({ readyState: 2 });
	}
	static live(): GlassWireEventSource[] {
		return GlassWireEventSource.instances.filter((i) => i.closed === 0);
	}
	static reset(): void {
		GlassWireEventSource.instances = [];
	}
}
