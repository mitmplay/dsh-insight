import { describe, expect, it } from 'vitest';

import { DsiClientError, type PromptImagePart } from '../src/dsi-client.ts';
import { classifyPromptError, imagesToLandings, noImagesLine, withLandedPaths } from '../src/prompt-fallback.ts';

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
