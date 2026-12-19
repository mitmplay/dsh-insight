/**
 * dsi-client — the ONLY module in this package that speaks HTTP to DSI
 * (ADR-0090 D1: an ordinary client of /api/dsh/*; no Telegram namespace).
 * Every call carries the bridge bearer; every non-2xx answer is a
 * DsiClientError{status, code}. Nothing here knows Telegram; nothing else
 * in the package knows DSI's URLs.
 * ADR-0092 D5: `catalog()` reads the composer's own route per invocation — no cache, no retry.
 */

export const API_ROOT = '/api/dsh';

/**
 * The presets route `floor probe` dials over node:http (ADR-0132 D1/D4) — the shelf's own
 * unauthenticated loopback read of `agentPresets/list`. Lives HERE because nothing else in
 * the package knows DSI's URLs (ADR-0090 D1, pinned by the source gates in dsi-client.test.ts).
 */
export const PRESETS_PATH = `${API_ROOT}/presets`;

export type FetchLike = typeof fetch;

/** The side doors a session can be born through (ADR-0104 D1) — the wire twin of DSI's
 *  `$lib/server/birth-registry` BirthDoor; the package cannot import the app, so the
 *  two literals are restated here and the route remains the validator. */
export type BirthDoor = 'telegram' | 'whatsapp';

export interface DsiClientOptions {
	/** DSI origin, e.g. http://127.0.0.1:5201 (trailing slash tolerated). */
	baseUrl: string;
	/** settings.dsitoken — the bridge bearer (ADR-0090 D3, amended ADR-0116 D1). */
	token: string;
	/** Injected for tests; defaults to globalThis.fetch. */
	fetch?: FetchLike;
}

export class DsiClientError extends Error {
	readonly status: number;
	readonly code: string;
	/**
	 * The host's own `details` off the route's error body (ADR-0110 D4) — e.g. `{ reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' }`.
	 * DECLARED, not initialised: under `target: ES2022` a real class field would be DEFINED as `undefined`, so an
	 * error raised without details would list `details` among its keys. Assigned only when the body carries it.
	 */
	declare readonly details?: unknown;

	constructor(status: number, code: string, message: string, details?: unknown) {
		super(`DSI ${status} ${code}: ${message}`);
		this.name = 'DsiClientError';
		this.status = status;
		this.code = code;
		if (details !== undefined) this.details = details;
	}
}

/** Host prompt-image whitelist (dsh-rpc.ts:595) — mirrored, never widened (ADR-0090 D2). */
export const PROMPT_IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type PromptImageMediaType = (typeof PROMPT_IMAGE_MEDIA_TYPES)[number];
export interface PromptImagePart {
	mediaType: PromptImageMediaType;
	/** base64 */
	data: string;
	name?: string;
}

/** The events poll's subset this package reads (types.ts DsiEntry / rpc-relay PendingAnswerFrame). */
export interface DsiAssistantEntry {
	kind: 'assistant-message';
	id: string;
	seq: number;
	time: number;
	text: string;
	streaming: boolean;
	reasoning?: string;
}
export interface DsiPendingAnswer {
	rpcId: string;
	sessionId: string;
	kind: 'approval' | 'question';
	body: Record<string, unknown>;
	receivedAt: number;
}
export interface DsiLiveStreamTail {
	id: string;
	turn: number;
	step: number;
	seq: number;
	time: number;
	text: string;
	reasoning: string;
}
export interface DsiEventsResult {
	ok: true;
	entries: Array<Record<string, unknown>>;
	lastSeq: number;
	running: boolean;
	gap?: boolean;
	liveStream?: DsiLiveStreamTail | null;
	pendingAnswers: DsiPendingAnswer[];
}
export interface DsiEventsOptions {
	/** When true, sends &full=1 to query DSH's session ledger via buildColdTail (ADR-0123 D2). */
	full?: boolean;
}

/** Mirror of dsh-rpc.ts DshSkillRow — the host's skill catalog row (ADR-0092 D5). */
export interface DsiSkillRow {
	name: string;
	description: string;
	whenToUse?: string;
	modelInvocable: boolean;
}
/** The catalog route's body: commands/list + skills/list for one session (either leg failing fails the whole catalog). */
export interface DsiCatalog {
	ok: true;
	commands: Array<Record<string, unknown>>;
	skills: DsiSkillRow[];
}

/** Lifecycle states for WhatsApp live browser QR pairing (ADR-0117 D1–D2). */
export type WhatsAppPairState = 'qr' | 'paired' | 'expired' | 'error';

/** Effective private-chat mode reported alongside pairing state so /pair tailors post-pair guidance. */
export type WhatsAppPairPrivateMessage = 'allow' | 'mention' | 'disabled';

/** Payload POSTed by whatsapp-bot to /api/dsh/whatsapp/pair (Bearer dsitoken). */
export interface WhatsAppPairReport {
	bot: string;
	slot: number;
	state: WhatsAppPairState;
	version?: number;
	qr?: string;
	modules?: string[];
	expiresAt?: string;
	number?: string;
	allowCount?: number;
	privateMessage?: WhatsAppPairPrivateMessage;
	wakeupBot?: string;
	reason?: string;
}

/** Normalized pairing record returned by GET /api/dsh/whatsapp/pair (qr/modules wiped on terminal states). */
export interface WhatsAppPairSnapshot {
	bot: string;
	slot: number;
	state: WhatsAppPairState;
	version: number | null;
	qr: string | null;
	modules: string[] | null;
	expiresAt: string | null;
	updatedAt: string;
	number: string | null;
	allowCount: number | null;
	privateMessage: WhatsAppPairPrivateMessage | null;
	wakeupBot: string | null;
	reason: string | null;
}

/** Response envelope from GET /api/dsh/whatsapp/pair (single ?bot= or list). */
export interface WhatsAppPairGetResult {
	ok: true;
	record?: WhatsAppPairSnapshot | null;
	records?: WhatsAppPairSnapshot[];
}

export interface DsiClient {
	/** `agentPreset` absent → no key in the body, byte-identical to a preset-less create (ADR-0100 D3).
	 *  A bot never calls it so: the settings reader defaults the key to `bot-std` (ADR-0108 D2). */
	/** `door` ('telegram' | 'whatsapp') is the side door the session is born through
	 *  (ADR-0104 D1): the route records it in DSI's birth registry. Absent → no
	 *  key in the body, byte-identical to a door-less create. */
	createSession(cwd: string, agentPreset?: string, door?: BirthDoor): Promise<{ sessionId: string }>;
	prompt(sessionId: string, input: { text: string; images?: PromptImagePart[] }): Promise<{ accepted: boolean }>;
	events(sessionId: string, since: number, opts?: DsiEventsOptions): Promise<DsiEventsResult>;
	respond(sessionId: string, rpcId: string, payload: Record<string, unknown>): Promise<{ ok: boolean; accepted: boolean }>;
	cancel(sessionId: string): Promise<{ ok: boolean; accepted: boolean }>;
	/** The guarded landing route (ADR-0090 D2/D5). */
	file(sessionId: string, input: { name: string; mediaType: string; data: string }): Promise<{ ok: boolean; path: string }>;
	/** The guarded long-poll (ADR-0090 D2/D6). */
	turn(sessionId: string): Promise<{ ok: boolean; running: boolean }>;
	/** The composer's catalog route, read per invocation (ADR-0092 D5). */
	catalog(sessionId: string): Promise<DsiCatalog>;
	/** Publish WhatsApp pairing lifecycle state (QR, paired, expired, error) to DSI (ADR-0117 D1–D2). */
	publishWhatsAppPair(report: WhatsAppPairReport): Promise<{ ok: true }>;
	/** Read active WhatsApp pairing snapshot for one bot or all bots newest-first (ADR-0117 D1, D4). */
	getWhatsAppPair(bot?: string): Promise<WhatsAppPairGetResult>;
}

type Method = 'GET' | 'POST';

export function createDsiClient(options: DsiClientOptions): DsiClient {
	const baseUrl = options.baseUrl.replace(/\/+$/, '');
	const doFetch = options.fetch ?? fetch;

	/** The one HTTP door. `path` is always relative to API_ROOT. */
	async function call<T>(method: Method, path: string, body?: unknown): Promise<T> {
		const headers: Record<string, string> = { authorization: `Bearer ${options.token}` };
		if (body !== undefined) headers['content-type'] = 'application/json';
		const res = await doFetch(baseUrl + path, {
			method,
			headers,
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		});
		let parsed: unknown = null;
		try {
			parsed = await res.json();
		} catch {
			parsed = null;
		}
		if (!res.ok) {
			const rec = (parsed ?? {}) as { error?: { code?: unknown; message?: unknown; details?: unknown } };
			const code = typeof rec.error?.code === 'string' ? rec.error.code : `http-${res.status}`;
			const message = typeof rec.error?.message === 'string' ? rec.error.message : res.statusText;
			throw new DsiClientError(res.status, code, message, rec.error?.details);
		}
		return parsed as T;
	}

	const enc = encodeURIComponent;
	const session = (id: string): string => `${API_ROOT}/session/${enc(id)}`;

	return {
		createSession: (cwd, agentPreset, door) =>
			call('POST', `${API_ROOT}/sessions`, {
				cwd,
				...(agentPreset ? { agentPreset } : {}),
				...(door ? { door } : {})
			}),
		prompt: (id, { text, images }) =>
			call('POST', `${session(id)}/prompt`, { text, ...(images === undefined ? {} : { images }) }),
		events: (id, since, opts) =>
			call('GET', `${session(id)}/events?since=${since}${opts?.full ? '&full=1' : ''}`),
		respond: (id, rpcId, payload) => call('POST', `${session(id)}/respond`, { rpcId, payload }),
		cancel: (id) => call('POST', `${session(id)}/cancel`, {}),
		file: (id, { name, mediaType, data }) => call('POST', `${session(id)}/file`, { name, mediaType, data }),
		turn: (id) => call('GET', `${session(id)}/turn`),
		catalog: (id) => call('GET', `${session(id)}/catalog`),
		publishWhatsAppPair: (report) => call('POST', `${API_ROOT}/whatsapp/pair`, report),
		getWhatsAppPair: (bot) =>
			call('GET', bot === undefined ? `${API_ROOT}/whatsapp/pair` : `${API_ROOT}/whatsapp/pair?bot=${enc(bot)}`)
	};
}
