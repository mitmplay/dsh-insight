// vitest: node project (serverOnlyTestFiles)
import { describe, expect, it } from 'vitest';

import { isSameOrigin } from '$lib/server/bots/pair-retry-guard.js';

describe('isSameOrigin (pair retry guard)', () => {
	it('passes when the Origin host matches the request host (scheme-insensitive)', () => {
		expect(isSameOrigin('http://127.0.0.1:5201', '127.0.0.1:5201')).toBe(true);
		expect(isSameOrigin('https://host.internal:5201', 'host.internal:5201')).toBe(true);
		expect(isSameOrigin('https://example.com', 'example.com')).toBe(true);
	});

	it('fails closed on null, undefined, or empty Origin (missing header)', () => {
		expect(isSameOrigin(null, '127.0.0.1:5201')).toBe(false);
		expect(isSameOrigin(undefined, '127.0.0.1:5201')).toBe(false);
		expect(isSameOrigin('', '127.0.0.1:5201')).toBe(false);
	});

	it('rejects a foreign Origin host', () => {
		expect(isSameOrigin('http://evil.example:5201', '127.0.0.1:5201')).toBe(false);
		expect(isSameOrigin('http://127.0.0.1:9999', '127.0.0.1:5201')).toBe(false);
		expect(isSameOrigin('http://sub.host.internal:5201', 'host.internal:5201')).toBe(false);
	});

	it('rejects unparseable Origin values and is case-insensitive on host', () => {
		expect(isSameOrigin('not-a-url', '127.0.0.1:5201')).toBe(false);
		expect(isSameOrigin('http://EVIL.example:5201', 'evil.example:5201')).toBe(true);
	});
});
