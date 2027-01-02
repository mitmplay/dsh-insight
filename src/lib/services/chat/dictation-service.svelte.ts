/*
 * dictation-service — the desk microphone's recorder (ADR-0158 D3).
 *
 * D3 the Mic never sends: the recording goes to `/api/asr`, and the transcript comes
 * back as text for the composer to insert at the cursor — no submit path is touched.
 * Every effect is injected (mediaDevices, MediaRecorder, fetch, secure, clock-free
 * setInterval) so the unit tests drive the whole machine with fakes.
 */

/** The recorder's phases: idle → requesting → recording → transcribing → idle. */
export type DictationState = 'idle' | 'requesting' | 'recording' | 'transcribing';

/** Why a dictation did not produce text; the Mic maps each to one catalog key. */
export type DictationFailure =
	| 'insecure-origin'
	| 'permission-refused'
	| 'failed'
	| 'too-long'
	| 'empty'
	/** The client level gate: the stream itself never rose above the silence floor — a muted or dead microphone (amended 2027-01-02). */
	| 'silent'
	| 'budget'
	| 'engine-missing'
	| 'model-missing';

/** What `GET /api/asr/status` returns. */
export interface DictationStatus {
	on: boolean;
	detail: string;
}

/** The media devices seam: production is `navigator.mediaDevices`; tests hand out a fake stream. */
export interface MediaDevicesLike {
	getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStreamLike>;
}

export interface MediaStreamLike {
	getTracks(): { stop(): void }[];
}

/** The recorder seam: production is `globalThis.MediaRecorder`; tests capture the handlers. */
export type MediaRecorderCtor = new (stream: MediaStreamLike) => MediaRecorderLike;

export interface MediaRecorderLike {
	ondataavailable: ((ev: { data: Blob }) => void) | null;
	onstop: (() => void) | null;
	mimeType: string;
	start(): void;
	stop(): void;
}

/**
 * The level seam (ADR-0158 D3, amended 2027-01-02): samples the live stream's loudness while recording,
 * so a dead microphone — muted, wrong input, refused by the OS — is REPORTED as silence and never uploaded.
 */
export interface LevelMonitorLike {
	sample(): void;
	/** The loudest RMS seen so far, in [0, 1] full scale; null when the stream was never actually analysed (the gate is then skipped — fail-open). */
	peak(): number | null;
	close(): void;
}

/** Returns a monitor for the stream, or null when the browser has no AudioContext — the gate is then skipped (fail-open; the server's blank-token map still catches whisper's `[BLANK_AUDIO]`). */
export type LevelMonitorFactory = (stream: MediaStreamLike) => LevelMonitorLike | null;

/** Below this RMS (≈ −50 dBFS) a whole recording counts as silence. */
export const SILENCE_RMS_FLOOR = 0.003;

/** The structural slice of AudioContext the monitor needs — the DOM class is wider; this is the one place the two meet. */
interface AudioContextLike {
	/** `'suspended'` until a user gesture resumes it — a context that never runs analyses nothing. */
	readonly state: string;
	resume(): Promise<void>;
	createMediaStreamSource(stream: MediaStreamLike): { connect(node: unknown): void };
	createAnalyser(): { fftSize: number; getFloatTimeDomainData(array: Float32Array): void };
	close(): Promise<void>;
}

/** Production monitor: an AnalyserNode on the stream; peak RMS over ~21 ms windows (fftSize 1024 at 48 kHz). */
export const analyserLevelMonitor: LevelMonitorFactory = (stream) => {
	const Ctor = (globalThis as unknown as { AudioContext?: new () => AudioContextLike }).AudioContext;
	if (Ctor === undefined) return null;
	const ctx = new Ctor();
	if (ctx.state === 'suspended') void ctx.resume().catch(() => { /* cannot start — the gate stays fail-open below */ });
	const analyser = ctx.createAnalyser();
	analyser.fftSize = 1024;
	ctx.createMediaStreamSource(stream).connect(analyser);
	const window = new Float32Array(analyser.fftSize);
	let peak = 0;
	let analysed = false; // true once a sample was taken while the context was running
	return {
		sample() {
			if (ctx.state !== 'running') return;
			analysed = true;
			analyser.getFloatTimeDomainData(window);
			let sum = 0;
			for (let i = 0; i < window.length; i++) sum += window[i] * window[i];
			peak = Math.max(peak, Math.sqrt(sum / window.length));
		},
		peak: () => (analysed ? peak : null),
		close() {
			void ctx.close().catch(() => { /* already closed — nothing to release */ });
		}
	};
};

/** Every effect the service performs; each defaults to the browser's. */
export interface DictationOptions {
	/** The level gate's factory; tests inject a fake with a fixed peak. */
	levelMonitor?: LevelMonitorFactory;
	mediaDevices?: MediaDevicesLike;
	MediaRecorderImpl?: MediaRecorderCtor;
	fetch?: typeof globalThis.fetch;
	secure?: boolean;
	/** The desk's cap (ADR-0158 D2): recording stops by itself at this many seconds. */
	maxSeconds?: number;
	statusUrl?: string;
	/** The transcript, with its duration — the composer inserts it; nothing is sent. */
	onText: (text: string, seconds: number) => void;
	onFailure: (reason: DictationFailure) => void;
}

/**
 * The state machine behind the Mic button (ADR-0158 D3).
 * @param opts The effects and callbacks; every seam defaults to the browser's.
 * @returns `state` and `seconds` as runes, plus `start`, `stop`, `cancel`, `refreshStatus` and `status`.
 */
export function createDictationService(opts: DictationOptions): {
	state: DictationState;
	seconds: number;
	status: DictationStatus | null;
	start(): Promise<void>;
	stop(): void;
	cancel(): void;
	refreshStatus(): Promise<void>;
} {
	// Resolved at CALL time, never here: the composer is server-rendered, where window and navigator do not exist.
	const mediaDevices = (): MediaDevicesLike => opts.mediaDevices ?? navigator.mediaDevices;
	// the DOM class is structurally wider than the seam (its handlers are typed against MediaRecorder) — the cast is the one place the two meet
	const Recorder = (): MediaRecorderCtor => opts.MediaRecorderImpl ?? (globalThis.MediaRecorder as unknown as MediaRecorderCtor);
	const fetchImpl = (): typeof globalThis.fetch => opts.fetch ?? globalThis.fetch;
	const secure = (): boolean => opts.secure ?? window.isSecureContext;
	const maxSeconds = opts.maxSeconds ?? 180;
	const statusUrl = opts.statusUrl ?? '/api/asr';

	let state = $state<DictationState>('idle');
	let seconds = $state(0);
	let status = $state<DictationStatus | null>(null);

	let stream: MediaStreamLike | undefined;
	let recorder: MediaRecorderLike | undefined;
	let chunks: Blob[] = [];
	let timer: ReturnType<typeof setInterval> | undefined;
	let sampleTimer: ReturnType<typeof setInterval> | undefined;
	let monitor: LevelMonitorLike | undefined;

	const releaseStream = (): void => {
		stream?.getTracks().forEach((t) => t.stop());
		stream = undefined;
	};

	const reset = (): void => {
		if (timer !== undefined) clearInterval(timer);
		if (sampleTimer !== undefined) clearInterval(sampleTimer);
		timer = undefined;
		sampleTimer = undefined;
		monitor = undefined;
		recorder = undefined;
		chunks = [];
		seconds = 0;
		state = 'idle';
	};

	async function start(): Promise<void> {
		if (state !== 'idle') return;
		if (!secure()) {
			opts.onFailure('insecure-origin');
			return;
		}
		state = 'requesting';
		try {
			stream = await mediaDevices().getUserMedia({ audio: true });
		} catch (err) {
			state = 'idle';
			opts.onFailure((err as { name?: string }).name === 'NotAllowedError' ? 'permission-refused' : 'failed');
			return;
		}
		monitor = (opts.levelMonitor ?? analyserLevelMonitor)(stream) ?? undefined;
		const rec = new (Recorder())(stream);
		recorder = rec;
		rec.ondataavailable = (ev) => {
			chunks.push(ev.data);
		};
		rec.onstop = () => void transmit();
		state = 'recording';
		seconds = 0;
		timer = setInterval(() => {
			seconds += 1;
			if (seconds >= maxSeconds) stop();
		}, 1_000);
		rec.start();
		if (monitor !== undefined) sampleTimer = setInterval(() => monitor?.sample(), 100);
	}

	async function transmit(): Promise<void> {
		// The level gate (amended 2027-01-02): a recording that never rose above the silence floor is a dead
		// microphone — reported, never uploaded; whisper would hallucinate a word onto pure silence.
		const peak = monitor?.peak() ?? null;
		monitor?.close();
		monitor = undefined;
		if (peak !== null && peak < SILENCE_RMS_FLOOR) {
			releaseStream();
			reset();
			opts.onFailure('silent');
			return;
		}
		const blob = new Blob(chunks, { type: recorder?.mimeType ?? 'audio/webm' });
		releaseStream();
		state = 'transcribing';
		try {
			const res = await fetchImpl()(`${statusUrl}?seconds=${seconds}`, { method: 'POST', body: blob });
			const body = (await res.json().catch(() => null)) as { ok?: boolean; text?: string; reason?: DictationFailure } | null;
			if (res.ok && body?.ok && typeof body.text === 'string') {
				opts.onText(body.text, seconds);
			} else {
				opts.onFailure(body?.reason ?? 'failed');
			}
		} catch {
			// the network threw (fetch rejected or the body was unreadable) — one failure line, the draft is untouched
			opts.onFailure('failed');
		}
		reset();
	}

	function stop(): void {
		if (state !== 'recording' || recorder === undefined) return;
		if (timer !== undefined) clearInterval(timer);
		if (sampleTimer !== undefined) clearInterval(sampleTimer);
		timer = undefined;
		sampleTimer = undefined;
		recorder.stop();
	}

	function cancel(): void {
		if (state === 'idle') return;
		if (recorder !== undefined) recorder.onstop = null;
		monitor?.close();
		releaseStream();
		reset();
	}

	async function refreshStatus(): Promise<void> {
		try {
			const res = await fetchImpl()(`${statusUrl}/status`);
			status = (await res.json()) as DictationStatus;
		} catch {
			// the status route is unreachable — status stays what it was; the Mic shows nothing new
		}
	}

	return { get state() { return state; }, get seconds() { return seconds; }, get status() { return status; }, start, stop, cancel, refreshStatus };
}

/**
 * Where dictated text lands: at the cursor when the element is live, appended when it is not (ADR-0158 D3, RCA carry-forward 2).
 * @param value The textarea's current value.
 * @param el The live textarea, when the composer holds one.
 * @param text The transcript.
 * @returns The next value and the caret position after the inserted text.
 */
export function insertTextAtSelection(value: string, el: HTMLTextAreaElement | null, text: string): { value: string; caret: number } {
	if (el === null) return { value: value + text, caret: value.length + text.length };
	const start = el.selectionStart;
	const end = el.selectionEnd;
	return { value: value.slice(0, start) + text + value.slice(end), caret: start + text.length };
}
