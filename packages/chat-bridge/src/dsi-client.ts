/**
 * dsi-client — the ONLY module in this package that speaks HTTP to DSI
 * (ADR-0090 D1: an ordinary client of /api/dsh/*; no Telegram namespace).
 * Every call carries the bridge bearer; every non-2xx answer is a
 * DsiClientError{status, code}. Nothing here knows Telegram; nothing else
 * in the package knows DSI's URLs.
 * ADR-0092 D5: `catalog()` reads the composer's own route per invocation — no cache, no retry.
 */

export const API_ROOT = '/api/dsh';

export type FetchLike = typeof fetch;

export interface DsiClientOptions {
	/** DSI origin, e.g. http://127.0.0.1:5201 (trailing slash tolerated). */
	baseUrl: string;
	/** settings.telegram.token — the bridge bearer (ADR-0090 D3). */
	token: string;
	/** Injected for tests; defaults to globalThis.fetch. */
	fetch?: FetchLike;
}

export class DsiClientError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(`DSI ${status} ${code}: ${message}`);
		this.name = 'DsiClientError';
		this.status = status;
		this.code = code;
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

export interface DsiClient {
	/** `agentPreset` absent → no key in the body, byte-identical to a preset-less create (ADR-0100 D3). */
	createSession(cwd: string, agentPreset?: string): Promise<{ sessionId: string }>;
	prompt(sessionId: string, input: { text: string; images?: PromptImagePart[] }): Promise<{ accepted: boolean }>;
	events(sessionId: string, since: number): Promise<DsiEventsResult>;
	respond(sessionId: string, rpcId: string, payload: Record<string, unknown>): Promise<{ ok: boolean; accepted: boolean }>;
	cancel(sessionId: string): Promise<{ ok: boolean; accepted: boolean }>;
	/** The guarded landing route (ADR-0090 D2/D5). */
	file(sessionId: string, input: { name: string; mediaType: string; data: string }): Promise<{ ok: boolean; path: string }>;
	/** The guarded long-poll (ADR-0090 D2/D6). */
	turn(sessionId: string): Promise<{ ok: boolean; running: boolean }>;
	/** The composer's catalog route, read per invocation (ADR-0092 D5). */
	catalog(sessionId: string): Promise<DsiCatalog>;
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
			const rec = (parsed ?? {}) as { error?: { code?: unknown; message?: unknown } };
			const code = typeof rec.error?.code === 'string' ? rec.error.code : `http-${res.status}`;
			const message = typeof rec.error?.message === 'string' ? rec.error.message : res.statusText;
			throw new DsiClientError(res.status, code, message);
		}
		return parsed as T;
	}

	const enc = encodeURIComponent;
	const session = (id: string): string => `${API_ROOT}/session/${enc(id)}`;

	return {
		createSession: (cwd, agentPreset) =>
			call('POST', `${API_ROOT}/sessions`, { cwd, ...(agentPreset ? { agentPreset } : {}) }),
		prompt: (id, { text, images }) =>
			call('POST', `${session(id)}/prompt`, { text, ...(images === undefined ? {} : { images }) }),
		events: (id, since) => call('GET', `${session(id)}/events?since=${since}`),
		respond: (id, rpcId, payload) => call('POST', `${session(id)}/respond`, { rpcId, payload }),
		cancel: (id) => call('POST', `${session(id)}/cancel`, {}),
		file: (id, { name, mediaType, data }) => call('POST', `${session(id)}/file`, { name, mediaType, data }),
		turn: (id) => call('GET', `${session(id)}/turn`),
		catalog: (id) => call('GET', `${session(id)}/catalog`)
	};
}
