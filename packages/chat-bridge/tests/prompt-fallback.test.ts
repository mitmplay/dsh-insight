import { describe, expect, it, vi } from 'vitest';

import { DsiClientError, type DsiClient, type DsiEventsResult, type PromptImagePart } from '../src/dsi-client.ts';
import {
	classifyPromptError,
	confirmSessionMissing,
	imagesToLandings,
	isSessionNotFound,
	noImagesLine,
	recoverStaleSession,
	withLandedPaths
} from '../src/prompt-fallback.ts';

const NO_IMAGES = { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' };

/** One row per line of ADR-0110 §8's control matrix. */
describe('classifyPromptError — busy means busy (ADR-0110 D4)', () => {
	it('session/agent-busy → busy', () => {
		expect(classifyPromptError(new DsiClientError(502, 'session/agent-busy', 'busy'))).toEqual({ kind: 'busy' });
	});

	it('session/attachment-invalid + MODEL_DOES_NOT_SUPPORT_IMAGES → model-no-images', () => {
		expect(classifyPromptError(new DsiClientError(502, 'session/attachment-invalid', 'm', NO_IMAGES))).toEqual({ kind: 'model-no-images' });
	});

	it('the same code with another reason (IMAGE_TOO_LARGE) → null — the line is never said for it', () => {
		expect(classifyPromptError(new DsiClientError(502, 'session/attachment-invalid', 'big', { reason: 'IMAGE_TOO_LARGE' }))).toBeNull();
		expect(classifyPromptError(new DsiClientError(502, 'session/attachment-invalid', 'type', { reason: 'UNSUPPORTED_IMAGE_TYPE' }))).toBeNull();
	});

	it('the same code with NO details → null', () => {
		expect(classifyPromptError(new DsiClientError(502, 'session/attachment-invalid', 'no'))).toBeNull();
		expect(classifyPromptError(new DsiClientError(502, 'session/attachment-invalid', 'str', 'MODEL_DOES_NOT_SUPPORT_IMAGES'))).toBeNull();
	});

	it('session/not-found → null', () => {
		expect(classifyPromptError(new DsiClientError(502, 'session/not-found', 'gone'))).toBeNull();
	});

	it('host-unreachable on 503 → null (a 502 status alone never means busy)', () => {
		expect(classifyPromptError(new DsiClientError(503, 'host-unreachable', 'down'))).toBeNull();
		expect(classifyPromptError(new DsiClientError(502, 'host-unreachable', 'down'))).toBeNull();
	});

	it('a plain Error → null; undefined → null', () => {
		expect(classifyPromptError(new Error('session/agent-busy'))).toBeNull();
		expect(classifyPromptError(undefined)).toBeNull();
	});
});

describe('imagesToLandings (ADR-0110 D5)', () => {
	it('copies name, mediaType and data — one landing per image', () => {
		const images: PromptImagePart[] = [
			{ mediaType: 'image/png', data: 'AAA=', name: 'a.png' },
			{ mediaType: 'image/webp', data: 'BBB=' }
		];
		expect(imagesToLandings(images)).toEqual([
			{ name: 'a.png', mediaType: 'image/png', data: 'AAA=' },
			{ name: 'image.jpg', mediaType: 'image/webp', data: 'BBB=' }
		]);
		expect(imagesToLandings([])).toEqual([]);
	});
});

describe('noImagesLine — the five D7 wordings', () => {
	it('each matches /model can\'t read images/i, and none offers a document', () => {
		const lines = [noImagesLine(1, 3), noImagesLine(3, 3), noImagesLine(1, 1), noImagesLine(0, 1), noImagesLine(0, 2)];
		for (const line of lines) {
			expect(line).toMatch(/model can't read images/i);
			expect(line).not.toMatch(/document/i);
		}
	});

	it('0 < saved < total → `N of M`', () => {
		expect(noImagesLine(1, 3)).toBe("The model can't read images, so I've attached 1 of 3 as files for the agent instead.");
		expect(noImagesLine(2, 3)).toBe("The model can't read images, so I've attached 2 of 3 as files for the agent instead.");
	});

	it('all saved, more than one → `them`', () => {
		expect(noImagesLine(2, 2)).toBe("The model can't read images, so I've attached them as files for the agent instead.");
	});

	it('all saved, exactly one → `the photo`', () => {
		expect(noImagesLine(1, 1)).toBe("The model can't read images, so I've attached the photo as a file for the agent instead.");
	});

	it('none saved, one photo → the photo could not be passed on', () => {
		expect(noImagesLine(0, 1)).toBe("The model can't read images, and saving the photo as a file failed — it could not be passed on.");
	});

	it('none saved, several → they could not be passed on', () => {
		expect(noImagesLine(0, 2)).toBe("The model can't read images, and saving them as files failed — they could not be passed on.");
	});
});

describe('withLandedPaths (ADR-0110 D6)', () => {
	it('(a) joins into the text\'s leading Attached files: block', () => {
		expect(withLandedPaths('Attached files:\n- /a.pdf\n\nreview', ['/p.jpg'])).toBe('Attached files:\n- /a.pdf\n- /p.jpg\n\nreview');
		expect(withLandedPaths('Attached files:\n- /a.pdf\n- /b.md\n\ncaption\n\nnote', ['/p.jpg', '/q.jpg'])).toBe('Attached files:\n- /a.pdf\n- /b.md\n- /p.jpg\n- /q.jpg\n\ncaption\n\nnote');
	});

	it('(b) no block → one is prepended, then a blank line, then the text', () => {
		expect(withLandedPaths('hello', ['/p.jpg'])).toBe('Attached files:\n- /p.jpg\n\nhello');
	});

	it('(c) an empty landed → the text unchanged', () => {
		expect(withLandedPaths('hello', [])).toBe('hello');
		expect(withLandedPaths('', [])).toBe('');
	});

	it('(d) an empty text → the block alone', () => {
		expect(withLandedPaths('', ['/p.jpg'])).toBe('Attached files:\n- /p.jpg');
	});

	it('a block that ends with the text (no tail) still gains its lines', () => {
		expect(withLandedPaths('Attached files:\n- /a.pdf', ['/p.jpg'])).toBe('Attached files:\n- /a.pdf\n- /p.jpg');
	});
});

const OK_EVENTS: DsiEventsResult = { ok: true, entries: [], lastSeq: -1, running: false, pendingAnswers: [] };

describe('isSessionNotFound (ADR-0123 D2)', () => {
	it('matches 502 session/not-found and 404 session-not-found', () => {
		expect(isSessionNotFound(new DsiClientError(502, 'session/not-found', 'not found'))).toBe(true);
		expect(isSessionNotFound(new DsiClientError(404, 'session-not-found', 'no such session'))).toBe(true);
	});

	it('returns false for 503 host-unreachable, 502 session/agent-busy, 401, plain Error, and non-errors', () => {
		expect(isSessionNotFound(new DsiClientError(503, 'host-unreachable', 'down'))).toBe(false);
		expect(isSessionNotFound(new DsiClientError(502, 'session/agent-busy', 'busy'))).toBe(false);
		expect(isSessionNotFound(new DsiClientError(401, 'unauthorized', 'nope'))).toBe(false);
		expect(isSessionNotFound(new Error('session/not-found'))).toBe(false);
		expect(isSessionNotFound(new Error('session-not-found'))).toBe(false);
		expect(isSessionNotFound(null)).toBe(false);
	});
});

describe('confirmSessionMissing (ADR-0123 D2)', () => {
	it('calls events(sessionId, -1, { full: true }) and returns true only when that throws session/not-found', async () => {
		const events = vi.fn<DsiClient['events']>().mockRejectedValueOnce(new DsiClientError(502, 'session/not-found', 'gone'));
		expect(await confirmSessionMissing({ events }, 's-stale')).toBe(true);
		expect(events).toHaveBeenCalledWith('s-stale', -1, { full: true });
	});

	it('returns false when events?full=1 resolves 200 (session still exists)', async () => {
		const events = vi.fn<DsiClient['events']>().mockResolvedValueOnce(OK_EVENTS);
		expect(await confirmSessionMissing({ events }, 's-live')).toBe(false);
	});

	it('returns false when events?full=1 throws 503 host-unreachable or a network error', async () => {
		const events503 = vi.fn<DsiClient['events']>().mockRejectedValueOnce(new DsiClientError(503, 'host-unreachable', 'down'));
		expect(await confirmSessionMissing({ events: events503 }, 's-live')).toBe(false);
		const eventsNet = vi.fn<DsiClient['events']>().mockRejectedValueOnce(new Error('ECONNREFUSED'));
		expect(await confirmSessionMissing({ events: eventsNet }, 's-live')).toBe(false);
	});
});

describe('recoverStaleSession (ADR-0123 D2)', () => {
	it('returns directly on healthy run without calling events or recreate', async () => {
		const events = vi.fn<DsiClient['events']>();
		const recreate = vi.fn(async () => 's-fresh');
		const run = vi.fn(async (sid: string) => `ok:${sid}`);
		const out = await recoverStaleSession({ sessionId: 's-1', client: { events }, run, recreate });
		expect(out).toBe('ok:s-1');
		expect(events).not.toHaveBeenCalled();
		expect(recreate).not.toHaveBeenCalled();
	});

	it('heals once when run throws 502 session/not-found or 404 session-not-found and ledger confirms missing', async () => {
		for (const firstErr of [
			new DsiClientError(502, 'session/not-found', 'gone'),
			new DsiClientError(404, 'session-not-found', 'gone')
		]) {
			const events = vi.fn<DsiClient['events']>().mockRejectedValueOnce(new DsiClientError(502, 'session/not-found', 'gone'));
			const recreate = vi.fn(async () => 's-fresh');
			const log = vi.fn();
			const run = vi.fn(async (sid: string) => {
				if (sid === 's-stale') throw firstErr;
				return `healed:${sid}`;
			});
			const out = await recoverStaleSession({ sessionId: 's-stale', client: { events }, run, recreate, log });
			expect(out).toBe('healed:s-fresh');
			expect(events).toHaveBeenCalledTimes(1);
			expect(events).toHaveBeenCalledWith('s-stale', -1, { full: true });
			expect(recreate).toHaveBeenCalledTimes(1);
			expect(run).toHaveBeenCalledTimes(2);
			expect(log).toHaveBeenCalledTimes(1);
			expect(String(log.mock.calls[0]?.[0])).toContain('s-stale');
			expect(String(log.mock.calls[0]?.[0])).toContain('s-fresh');
		}
	});

	it('never calls events or recreate for non-not-found errors (503, busy, 401)', async () => {
		for (const err of [
			new DsiClientError(503, 'host-unreachable', 'down'),
			new DsiClientError(502, 'session/agent-busy', 'busy'),
			new DsiClientError(401, 'unauthorized', 'bad token')
		]) {
			const events = vi.fn<DsiClient['events']>();
			const recreate = vi.fn(async () => 's-fresh');
			const run = vi.fn(async () => { throw err; });
			await expect(recoverStaleSession({ sessionId: 's-1', client: { events }, run, recreate })).rejects.toBe(err);
			expect(events).not.toHaveBeenCalled();
			expect(recreate).not.toHaveBeenCalled();
		}
	});

	it('skips recreate and rethrows original error when ledger check is unconfirmed (200 or 503)', async () => {
		const orig = new DsiClientError(502, 'session/not-found', 'glitch');
		for (const events of [
			vi.fn<DsiClient['events']>().mockResolvedValueOnce(OK_EVENTS),
			vi.fn<DsiClient['events']>().mockRejectedValueOnce(new DsiClientError(503, 'host-unreachable', 'down'))
		]) {
			const recreate = vi.fn(async () => 's-fresh');
			const run = vi.fn(async () => { throw orig; });
			await expect(recoverStaleSession({ sessionId: 's-1', client: { events }, run, recreate })).rejects.toBe(orig);
			expect(events).toHaveBeenCalledTimes(1);
			expect(recreate).not.toHaveBeenCalled();
		}
	});

	it('is strictly one-shot: if retry also throws session/not-found, propagates honestly with zero second retry', async () => {
		const firstErr = new DsiClientError(502, 'session/not-found', 'first');
		const secondErr = new DsiClientError(502, 'session/not-found', 'second');
		const events = vi.fn<DsiClient['events']>().mockRejectedValue(new DsiClientError(502, 'session/not-found', 'gone'));
		const recreate = vi.fn(async () => 's-fresh');
		const run = vi.fn(async (sid: string) => {
			throw sid === 's-stale' ? firstErr : secondErr;
		});
		await expect(recoverStaleSession({ sessionId: 's-stale', client: { events }, run, recreate })).rejects.toBe(secondErr);
		expect(events).toHaveBeenCalledTimes(1);
		expect(recreate).toHaveBeenCalledTimes(1);
		expect(run).toHaveBeenCalledTimes(2);
	});
});
