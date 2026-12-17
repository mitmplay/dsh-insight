// The One-Line Blacklist (ADR-0128) 1.2-T — refusal.js: the message carries all four
// parts in the deny wording; the log line carries `deny` and no `roots` key, no bytes;
// the code choice; the deduper suppresses, counts, and expires.
import { describe, expect, it } from 'vitest';

import {
	DENY_PHRASE,
	REFUSAL_CODE,
	REFUSAL_MARK,
	buildError,
	buildLogLine,
	buildMessage,
	createDeduper,
} from '../../template/dsh-fs-read-guard/src/refusal.js';

/** Stand-in for the backend's FsError: `(message, code)` and a `code` field. */
class FakeFsError extends Error {
	constructor(message: string, readonly code: string) {
		super(message);
		this.name = 'FsError';
	}
}

const base = {
	requestedPath: '/etc/passwd',
	canonicalPath: '/private/etc/passwd',
	deny: ['/private/etc/passwd'],
	configKey: 'deny',
};

describe('refusal — buildMessage / buildError', () => {
	it('is the spec\'s sentence, verbatim: the path, the resolved form, the phrase, the denied paths, where to remove an entry', () => {
		const message = buildMessage({ ...base, deny: ['/etc/passwd'] });
		expect(message).toBe(
			'[read-fence] "/etc/passwd" (resolved as "/private/etc/passwd") is on the read-fence deny list. Denied paths: "/etc/passwd". Remove the entry under "deny" in the fs-read-fence row of the fs-read-guard bundle.',
		);
		expect(message.startsWith(`${REFUSAL_MARK} `)).toBe(true);
		expect(message).toContain(`"/etc/passwd"`); // as requested
		expect(message).toContain('(resolved as "/private/etc/passwd")'); // resolved
		expect(message).toContain(`is ${DENY_PHRASE}.`); // reason
		expect(message).toContain('Denied paths: "/etc/passwd".'); // the list
		expect(message).toContain('Remove the entry under "deny" in the fs-read-fence row of the fs-read-guard bundle.'); // where
	});

	it('lists every denied path, quoted and comma-separated', () => {
		expect(buildMessage({ ...base, deny: ['/a', '/b'] })).toContain('Denied paths: "/a", "/b".');
	});

	it('omits the resolved form when it equals the requested path, and says (none) when the list is empty', () => {
		const message = buildMessage({ ...base, canonicalPath: '/etc/passwd', deny: [] });
		expect(message).not.toContain('resolved as');
		expect(message).toContain('"/etc/passwd" is on the read-fence deny list. Denied paths: (none).');
		expect(buildMessage({ ...base, canonicalPath: undefined })).not.toContain('resolved as');
	});

	it('speaks of nothing but the list — no roots, no allowlist, no "add"', () => {
		const message = buildMessage(base);
		for (const gone of ['root', 'allow', 'Add a']) expect(message).not.toContain(gone);
	});

	it('buildError throws the fence\'s code on the injected class', () => {
		const error = buildError(base, FakeFsError);
		expect(error).toBeInstanceOf(FakeFsError);
		expect(error.code).toBe(REFUSAL_CODE);
		expect(REFUSAL_CODE).toBe('FS_PERMISSION_DENIED'); // a FS_ERROR_CODES member, not a custom code
		expect(error.message).toBe(buildMessage(base));
	});
});

describe('refusal — buildLogLine', () => {
	it('is one JSON object with the named fields — `deny`, never a `roots` key — and no bytes; extra fields on the input never reach the line', () => {
		const line = buildLogLine({
			event: 'would-deny',
			method: 'readBytes',
			requestedPath: '/etc/passwd',
			canonicalPath: '/private/etc/passwd',
			deny: ['/private/etc/passwd'],
			scopeId: 'session-7',
			now: 1_700_000_000_000,
			bytes: new Uint8Array([114, 111, 111, 116]),
			content: 'root:x:0:0:root:/root:/bin/bash',
			data: { secret: 'hunter2' },
			roots: ['/leak'],
		} as unknown as Parameters<typeof buildLogLine>[0]);
		expect(line.endsWith('\n')).toBe(false);
		expect(JSON.parse(line)).toEqual({
			ts: '2023-11-14T22:13:20.000Z',
			fence: 'read-fence',
			event: 'would-deny',
			method: 'readBytes',
			requestedPath: '/etc/passwd',
			canonicalPath: '/private/etc/passwd',
			scopeId: 'session-7',
			deny: ['/private/etc/passwd'],
		});
		for (const leak of ['root:x', 'hunter2', 'bytes', 'content', 'data', 'roots']) expect(line).not.toContain(leak);
	});

	it('reports a null scope when unknown and carries the suppressed count only when non-zero', () => {
		const bare = JSON.parse(buildLogLine({ event: 'denied', method: 'stat', requestedPath: '/a', canonicalPath: '/a', deny: [], now: 0 }));
		expect(bare.scopeId).toBeNull();
		expect('suppressed' in bare).toBe(false);
		const held = JSON.parse(buildLogLine({ event: 'denied', method: 'stat', requestedPath: '/a', canonicalPath: '/a', deny: [], suppressed: 3, now: 0 }));
		expect(held.suppressed).toBe(3);
	});
});

describe('refusal — createDeduper', () => {
	it('emits the first refusal, suppresses repeats within the window, and counts them for the next emitted line', () => {
		const dedupe = createDeduper(1000);
		expect(dedupe.check('/etc/passwd|s1', 0)).toEqual({ emit: true, suppressed: 0 });
		expect(dedupe.check('/etc/passwd|s1', 10)).toEqual({ emit: false, suppressed: 0 });
		expect(dedupe.check('/etc/passwd|s1', 20)).toEqual({ emit: false, suppressed: 0 });
		expect(dedupe.check('/etc/passwd|s1', 999)).toEqual({ emit: false, suppressed: 0 });
		expect(dedupe.check('/etc/passwd|s1', 1000)).toEqual({ emit: true, suppressed: 3 }); // window expired at exactly windowMs
		expect(dedupe.check('/etc/passwd|s1', 1001)).toEqual({ emit: false, suppressed: 0 });
	});

	it('keys on (path, scope): another path or another scope emits on its own schedule', () => {
		const dedupe = createDeduper(1000);
		dedupe.check('/etc/passwd|s1', 0);
		expect(dedupe.check('/etc/hosts|s1', 1)).toEqual({ emit: true, suppressed: 0 });
		expect(dedupe.check('/etc/passwd|s2', 1)).toEqual({ emit: true, suppressed: 0 });
		expect(dedupe.check('/etc/passwd|s1', 1)).toEqual({ emit: false, suppressed: 0 });
	});

	it('prunes expired quiet entries so the map cannot grow without bound', () => {
		const dedupe = createDeduper(100);
		for (let i = 0; i < 50; i += 1) dedupe.check(`/p/${i}|s`, 0);
		expect(dedupe.size).toBe(50);
		dedupe.check('/new|s', 5000); // every old entry is past its window and quiet
		expect(dedupe.size).toBe(1);
	});

	it('rejects a window that is not a non-negative number of ms', () => {
		expect(() => createDeduper(-1)).toThrow('non-negative');
		expect(() => createDeduper(Number.NaN)).toThrow('non-negative');
	});
});