import { describe, expect, it } from 'vitest';
import {
	parseDshUrl,
	parsePortValue,
	parseWebTargetArgs,
	resolveHostTarget
} from '../../bin/lib/host-target.mjs';

describe('host-target (ADR-0119 D1/D2)', () => {
	describe('parsePortValue', () => {
		it('accepts integer ports 1..65535', () => {
			expect(parsePortValue('1')).toBe(1);
			expect(parsePortValue('3080')).toBe(3080);
			expect(parsePortValue(' 65535 ')).toBe(65535);
			expect(parsePortValue(3180)).toBe(3180);
		});

		it('rejects out-of-range, decimal, negative, and non-numeric values', () => {
			for (const bad of ['0', '65536', 'abc', '-1', '3080.5', '', '   ', 0, 65536, 3080.5, null, undefined]) {
				expect(parsePortValue(bad)).toBeNull();
			}
		});
	});

	describe('parseDshUrl', () => {
		it('normalizes origin-only trailing slash and extracts ?token=', () => {
			expect(parseDshUrl('http://127.0.0.1:3080/?token=URL_TOK')).toEqual({
				baseUrl: 'http://127.0.0.1:3080',
				token: 'URL_TOK'
			});
			expect(parseDshUrl('https://brain.example.test/')).toEqual({
				baseUrl: 'https://brain.example.test',
				token: null
			});
		});

		it('strips only token and preserves subpath + sibling query params', () => {
			expect(parseDshUrl('http://127.0.0.1:3080/subpath/?token=T&foo=bar')).toEqual({
				baseUrl: 'http://127.0.0.1:3080/subpath/?foo=bar',
				token: 'T'
			});
		});

		it('rejects non-http(s) and malformed URLs', () => {
			for (const bad of ['ftp://127.0.0.1:3080', 'file:///tmp/x', 'not-a-url', '', '   ']) {
				expect(parseDshUrl(bad)).toBeNull();
			}
		});
	});

	describe('parseWebTargetArgs', () => {
		it('extracts --port, --dsh-url, --token in both space and = forms and keeps remaining flags', () => {
			expect(parseWebTargetArgs(['--dev', '--port', '3080', '--token', 'abc', '--wa'])).toEqual({
				port: '3080',
				dshUrl: null,
				token: 'abc',
				rest: ['--dev', '--wa'],
				error: null
			});
			expect(parseWebTargetArgs(['--dsh-url=http://host.internal:3180', '--token=xyz', '--tg'])).toEqual({
				port: null,
				dshUrl: 'http://host.internal:3180',
				token: 'xyz',
				rest: ['--tg'],
				error: null
			});
		});

		it('reports missing flag values', () => {
			for (const argv of [
				['--port'],
				['--port='],
				['--dsh-url'],
				['--dsh-url='],
				['--token', ''],
				['--token', '--wa'],
				['--token=']
			]) {
				const res = parseWebTargetArgs(argv);
				expect(res.error).toMatch(/requires a value/);
			}
		});
	});

	describe('resolveHostTarget', () => {
		it('enforces URL precedence: --dsh-url > --port > DSH_BASE_URL > DSH_PORT > defaultPort', () => {
			const env = { DSH_BASE_URL: 'http://host.internal:3180', DSH_PORT: '3280' };
			expect(resolveHostTarget({ args: ['--dsh-url', 'http://127.0.0.1:4080'], env })).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:4080',
				authToken: null,
				authSource: 'settings.yaml / none'
			});
			expect(resolveHostTarget({ args: ['--port', '3080'], env })).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3080',
				authToken: null,
				authSource: 'settings.yaml / none'
			});
			expect(resolveHostTarget({ args: [], env })).toEqual({
				ok: true,
				baseUrl: 'http://host.internal:3180',
				authToken: null,
				authSource: 'settings.yaml / none'
			});
			expect(resolveHostTarget({ args: [], env: { DSH_PORT: '3080' } })).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3080',
				authToken: null,
				authSource: 'settings.yaml / none'
			});
			expect(resolveHostTarget({ args: [], env: {} })).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3180',
				authToken: null,
				authSource: 'settings.yaml / none'
			});
		});

		it('accepts pre-parsed WebTargetArgs object from parseWebTargetArgs', () => {
			const targetArgs = parseWebTargetArgs(['--port', '3080', '--wa']);
			expect(resolveHostTarget({ args: targetArgs, env: {} })).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3080',
				authToken: null,
				authSource: 'settings.yaml / none'
			});
		});

		it('refuses contradictory --dsh-url and --port', () => {
			const res = resolveHostTarget({
				args: ['--dsh-url', 'http://127.0.0.1:3080', '--port', '3080'],
				env: {}
			});
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.error).toMatch(/--dsh-url.*--port/);
		});

		it('rejects invalid ports and URLs in flags and env vars', () => {
			for (const badPort of ['0', '65536', 'abc', '-1', '3080.5']) {
				const fromFlag = resolveHostTarget({ args: ['--port', badPort], env: {} });
				expect(fromFlag.ok).toBe(false);
				if (!fromFlag.ok) expect(fromFlag.error).toContain('--port');

				const fromEnv = resolveHostTarget({ args: [], env: { DSH_PORT: badPort } });
				expect(fromEnv.ok).toBe(false);
				if (!fromEnv.ok) expect(fromEnv.error).toContain('DSH_PORT');
			}
			for (const badUrl of ['ftp://127.0.0.1:3080', 'not-a-url']) {
				const fromFlag = resolveHostTarget({ args: ['--dsh-url', badUrl], env: {} });
				expect(fromFlag.ok).toBe(false);
				if (!fromFlag.ok) expect(fromFlag.error).toContain('--dsh-url');

				const fromEnv = resolveHostTarget({ args: [], env: { DSH_BASE_URL: badUrl } });
				expect(fromEnv.ok).toBe(false);
				if (!fromEnv.ok) expect(fromEnv.error).toContain('DSH_BASE_URL');
			}
		});

		it('enforces token precedence and emits all five safe authSource labels (never echoing secret)', () => {
			const secret = 'SUPER-SECRET-TOKEN-999';

			// 1. --token overrides URL ?token and DSI_AUTH_TOKEN
			const r1 = resolveHostTarget({
				args: ['--dsh-url', 'http://127.0.0.1:3080/?token=URL_TOK', '--token', secret],
				env: { DSI_AUTH_TOKEN: 'ENV_TOK' }
			});
			expect(r1).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3080',
				authToken: secret,
				authSource: '--token (in-memory)'
			});

			// 2. --dsh-url ?token beats DSI_AUTH_TOKEN
			const r2 = resolveHostTarget({
				args: ['--dsh-url', `http://127.0.0.1:3080/subpath/?token=${secret}&foo=bar`],
				env: { DSI_AUTH_TOKEN: 'ENV_TOK' }
			});
			expect(r2).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3080/subpath/?foo=bar',
				authToken: secret,
				authSource: '--dsh-url ?token (in-memory)'
			});

			// 3. DSH_BASE_URL ?token beats DSI_AUTH_TOKEN
			const r3 = resolveHostTarget({
				args: [],
				env: { DSH_BASE_URL: `http://host.internal:3180/?token=${secret}`, DSI_AUTH_TOKEN: 'ENV_TOK' }
			});
			expect(r3).toEqual({
				ok: true,
				baseUrl: 'http://host.internal:3180',
				authToken: secret,
				authSource: 'DSH_BASE_URL ?token (in-memory)'
			});

			// 4. DSI_AUTH_TOKEN env when no CLI/URL token
			const r4 = resolveHostTarget({
				args: [],
				env: { DSH_PORT: '3080', DSI_AUTH_TOKEN: secret }
			});
			expect(r4).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3080',
				authToken: secret,
				authSource: 'DSI_AUTH_TOKEN env'
			});

			// 5. settings.yaml / none fallback
			const r5 = resolveHostTarget({ args: [], env: {} });
			expect(r5).toEqual({
				ok: true,
				baseUrl: 'http://127.0.0.1:3180',
				authToken: null,
				authSource: 'settings.yaml / none'
			});

			for (const r of [r1, r2, r3, r4, r5]) {
				if (r.ok) expect(r.authSource).not.toContain(secret);
			}
		});

		it('lets DSH_BASE_URL win over slot-filled DSH_PORT (DSI_SLOT=2 + DSH_BASE_URL)', () => {
			const res = resolveHostTarget({
				args: [],
				env: { DSI_SLOT: '2', DSH_PORT: '3280', DSH_BASE_URL: 'http://host.internal:3180' }
			});
			expect(res).toEqual({
				ok: true,
				baseUrl: 'http://host.internal:3180',
				authToken: null,
				authSource: 'settings.yaml / none'
			});
		});
	});
});
