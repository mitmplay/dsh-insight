// vitest: node project (serverOnlyTestFiles) — server-only module.
/**
 * requireBridgeToken tests (Task 1.2-T, ADR-0090 D3; amended ADR-0116 D1):
 * missing header, wrong token, non-Bearer scheme, EMPTY configured dsitoken,
 * and legacy telegram.token alone all fail CLOSED with 401; matching dsitoken -> null.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requireBridgeToken } from '$lib/server/bridge-guard';

let path: string;

function writeSettings(yaml: string): void {
	writeFileSync(path, yaml);
}

function req(authorization?: string): Request {
	return new Request('http://dsi/api/dsh/session/s1/file', {
		method: 'POST',
		headers: authorization === undefined ? {} : { authorization }
	});
}

beforeEach(() => {
	path = join(mkdtempSync(join(tmpdir(), 'dsi-bridge-guard-')), 'settings.yaml');
	writeSettings('dsitoken: sekret\n');
});

afterEach(() => {
	delete process.env.DSI_CONFIG_PATH;
});

describe('requireBridgeToken — fail closed', () => {
	it('missing Authorization header -> 401 unauthorized', async () => {
		const res = requireBridgeToken(req(), path);
		expect(res?.status).toBe(401);
		expect(await res?.json()).toEqual({
			ok: false,
			error: { code: 'unauthorized', message: expect.any(String) }
		});
	});

	it('wrong token -> 401', () => {
		expect(requireBridgeToken(req('Bearer nope'), path)?.status).toBe(401);
	});

	it('non-Bearer scheme -> 401', () => {
		expect(requireBridgeToken(req('Basic sekret'), path)?.status).toBe(401);
	});

	it('empty configured dsitoken -> 401 even when the header matches nothing', () => {
		writeSettings('dsitoken: ""\ntelegram:\n  botToken: x\n');
		expect(requireBridgeToken(req('Bearer '), path)?.status).toBe(401);
		expect(requireBridgeToken(req('Bearer sekret'), path)?.status).toBe(401);
	});

	it('clean cut (ADR-0116 D1): legacy telegram.token alone fails closed with 401', () => {
		writeSettings('telegram:\n  token: sekret\n');
		expect(requireBridgeToken(req('Bearer sekret'), path)?.status).toBe(401);
	});

	it('no dsitoken at all -> 401', () => {
		writeSettings('a2a: {}\n');
		expect(requireBridgeToken(req('Bearer sekret'), path)?.status).toBe(401);
	});

	it('correct bearer -> null (caller may proceed)', () => {
		expect(requireBridgeToken(req('Bearer sekret'), path)).toBeNull();
		expect(requireBridgeToken(req('Bearer   sekret  '), path)).toBeNull();
	});

	it('reads DSI_CONFIG_PATH when no path is given (the routes call shape)', () => {
		process.env.DSI_CONFIG_PATH = path;
		expect(requireBridgeToken(req('Bearer sekret'))).toBeNull();
		expect(requireBridgeToken(req('Bearer other'))?.status).toBe(401);
	});
});
