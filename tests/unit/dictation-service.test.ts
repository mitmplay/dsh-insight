/**
 * dictation-service (ADR-0158 D3, Task 2.1-T): the recorder state machine and the pure
 * insert, driven entirely by fakes — no network, no real microphone, no ~/.dsi.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyserLevelMonitor, createDictationService, insertTextAtSelection, type MediaRecorderLike, type MediaStreamLike } from '../../src/lib/services/chat/dictation-service.svelte';

function fakeMedia(name?: string) {
	const track = { stop: vi.fn() };
	const stream: MediaStreamLike = { getTracks: () => [track] };
	const getUserMedia = vi.fn(async () => {
		if (name !== undefined) throw Object.assign(new Error('refused'), { name });
		return stream;
	});
	return { track, stream, mediaDevices: { getUserMedia } };
}

/** A MediaRecorder stand-in: captures the handlers; `stop()` fires `onstop` synchronously. */
class FakeRecorder implements MediaRecorderLike {
	static last: FakeRecorder | undefined;
	ondataavailable: ((ev: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	mimeType = 'audio/webm';
	started = false;
	constructor(public stream: MediaStreamLike) {
		FakeRecorder.last = this;
	}
	start(): void {
		this.started = true;
	}
	stop(): void {
		this.ondataavailable?.({ data: new Blob(['chunk']) });
		this.onstop?.();
	}
}

const okBody = { ok: true, text: 'hello', seconds: 2 };

function harness(over: Partial<Parameters<typeof createDictationService>[0]> = {}) {
	const media = fakeMedia();
	const fetchFn = vi.fn(async () => new Response(JSON.stringify(okBody), { status: 200 }));
	const onText = vi.fn();
	const onFailure = vi.fn();
	const svc = createDictationService({ mediaDevices: media.mediaDevices, MediaRecorderImpl: FakeRecorder, fetch: fetchFn as unknown as typeof globalThis.fetch, secure: true, onText, onFailure, ...over });
	return { media, fetchFn, onText, onFailure, svc };
}

/** Drives the interval clock forward `n` seconds under fake timers. */
async function tickSeconds(n: number): Promise<void> {
	for (let i = 0; i < n; i++) {
		await vi.advanceTimersByTimeAsync(1_000);
	}
}

describe('createDictationService', () => {
	it('(AC12) an insecure origin → onFailure(insecure-origin) and getUserMedia is never called', async () => {
		const h = harness({ secure: false });
		await h.svc.start();
		expect(h.media.mediaDevices.getUserMedia).not.toHaveBeenCalled();
		expect(h.onFailure).toHaveBeenCalledWith('insecure-origin');
		expect(h.svc.state).toBe('idle');
	});

	it('(AC13) idle → requesting → recording → transcribing → idle; POST /api/asr?seconds=<n> with the blob as body; onText(text, seconds)', async () => {
		vi.useFakeTimers();
		try {
			const h = harness();
			const seen: string[] = [];
			const p = h.svc.start();
			expect(h.svc.state).toBe('requesting');
			seen.push(h.svc.state);
			await p;
			expect(h.svc.state).toBe('recording');
			seen.push(h.svc.state);
			expect(FakeRecorder.last?.started).toBe(true);
			await tickSeconds(2);
			expect(h.svc.seconds).toBe(2);
			h.svc.stop();
			seen.push(h.svc.state);
			await vi.advanceTimersByTimeAsync(0);
			expect(seen).toEqual(['requesting', 'recording', 'transcribing']);
			expect(h.svc.state).toBe('idle');
			expect(h.fetchFn).toHaveBeenCalledTimes(1);
			const [url, init] = h.fetchFn.mock.calls[0]! as unknown as [string, RequestInit];
			expect(url).toBe('/api/asr?seconds=2');
			expect(init.method).toBe('POST');
			expect(init.body).toBeInstanceOf(Blob);
			expect(h.onText).toHaveBeenCalledWith('hello', 2);
			expect(h.media.track.stop).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('(AC13) maxSeconds stops the recording by itself', async () => {
		vi.useFakeTimers();
		try {
			const h = harness({ maxSeconds: 2 });
			await h.svc.start();
			await tickSeconds(2);
			await vi.advanceTimersByTimeAsync(0);
			expect(h.fetchFn).toHaveBeenCalledTimes(1);
			expect(h.onText).toHaveBeenCalledWith('hello', 2);
			expect(h.svc.state).toBe('idle');
		} finally {
			vi.useRealTimers();
		}
	});

	it('(AC13) cancel() → idle, no request, tracks stopped', async () => {
		const h = harness();
		await h.svc.start();
		h.svc.cancel();
		expect(h.svc.state).toBe('idle');
		expect(h.fetchFn).not.toHaveBeenCalled();
		expect(h.media.track.stop).toHaveBeenCalled();
	});

	it('(AC14) NotAllowedError → permission-refused; a 503 body names its reason; a network throw → failed', async () => {
		const refused = harness({ mediaDevices: fakeMedia('NotAllowedError').mediaDevices });
		await refused.svc.start();
		expect(refused.onFailure).toHaveBeenCalledWith('permission-refused');

		const fetch503 = vi.fn(async () => new Response(JSON.stringify({ ok: false, reason: 'model-missing' }), { status: 503 }));
		const offline = harness({ fetch: fetch503 as unknown as typeof globalThis.fetch });
		await offline.svc.start();
		offline.svc.stop();
		await vi.waitFor(() => expect(offline.onFailure).toHaveBeenCalledWith('model-missing'));

		const fetchThrow = vi.fn(async () => {
			throw new TypeError('network down');
		});
		const thrown = harness({ fetch: fetchThrow as unknown as typeof globalThis.fetch });
		await thrown.svc.start();
		thrown.svc.stop();
		await vi.waitFor(() => expect(thrown.onFailure).toHaveBeenCalledWith('failed'));
	});

	it('(AC14) refreshStatus() stores GET /api/asr/status', async () => {
		const fetchStatus = vi.fn(async () => new Response(JSON.stringify({ on: false, detail: 'model missing at /x' }), { status: 200 }));
		const h = harness({ fetch: fetchStatus as unknown as typeof globalThis.fetch });
		await h.svc.refreshStatus();
		expect(fetchStatus).toHaveBeenCalledWith('/api/asr/status');
		expect(h.svc.status).toEqual({ on: false, detail: 'model missing at /x' });
	});
});

describe('insertTextAtSelection', () => {
	it('(AC14) at the cursor on a live textarea; appended when el is null', () => {
		const el = document.createElement('textarea');
		el.value = 'abc';
		el.selectionStart = 1;
		el.selectionEnd = 1;
		expect(insertTextAtSelection('abc', el, 'X')).toEqual({ value: 'aXbc', caret: 2 });
		expect(insertTextAtSelection('abc', null, 'X')).toEqual({ value: 'abcX', caret: 4 });
	});
});

// ADR-0158 D3 (amended 2027-01-02): the level gate — a dead microphone is reported as silence, never uploaded
// (the live door put whisper's "[BLANK_AUDIO]" and the hallucinated "you" into the draft on a muted mic).
describe('the level gate (ADR-0158 D3, amended 2027-01-02)', () => {
	const monitorWith = (peak: number) => ({ sample: vi.fn(), peak: () => peak, close: vi.fn() });
	it('a recording that never rises above the silence floor → onFailure(silent), no POST, tracks stopped, idle', async () => {
		const h = harness({ levelMonitor: () => monitorWith(0) });
		await h.svc.start();
		h.svc.stop();
		await vi.waitFor(() => expect(h.onFailure).toHaveBeenCalledWith('silent'));
		expect(h.fetchFn).not.toHaveBeenCalled();
		expect(h.media.track.stop).toHaveBeenCalled();
		expect(h.svc.state).toBe('idle');
	});
	it('speech is uploaded; no monitor at all (null) fails open and uploads too', async () => {
		const loud = harness({ levelMonitor: () => monitorWith(0.05) });
		await loud.svc.start(); loud.svc.stop();
		await vi.waitFor(() => expect(loud.onText).toHaveBeenCalledWith('hello', 0));
		const none = harness({ levelMonitor: () => null });
		await none.svc.start(); none.svc.stop();
		await vi.waitFor(() => expect(none.onText).toHaveBeenCalled());
	});
});

// ADR-0158 D3 (amended 2027-01-02): the production monitor must not report silence when the AudioContext never ran.
describe('analyserLevelMonitor (ADR-0158 D3, amended 2027-01-02)', () => {
	function stubAudioContext(state: 'suspended' | 'stuck', level: number) {
		class Ctx {
			state: string = state;
			resume = vi.fn(async () => { this.state = 'running'; });
			createMediaStreamSource() { return { connect: vi.fn() }; }
			createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (a: Float32Array) => a.fill(level) }; }
			close = vi.fn(async () => {});
		}
		vi.stubGlobal('AudioContext', Ctx);
		return Ctx;
	}
	afterEach(() => vi.unstubAllGlobals());
	it('a suspended context is resumed; once running the peak is a number', async () => {
		stubAudioContext('suspended', 0.05);
		const mon = analyserLevelMonitor({ getTracks: () => [] })!;
		expect(mon.peak()).toBeNull(); // not running yet — nothing analysed
		await Promise.resolve();
		mon.sample();
		expect(mon.peak()).toBeGreaterThan(0);
		mon.close();
	});
	it('a context that never runs analyses nothing → peak() stays null (the gate is skipped, fail-open)', () => {
		const Ctx = stubAudioContext('stuck', 0);
		Ctx.prototype.resume = vi.fn(async () => { /* stuck forever */ });
		const mon = analyserLevelMonitor({ getTracks: () => [] })!;
		mon.sample();
		expect(mon.peak()).toBeNull();
	});
});

