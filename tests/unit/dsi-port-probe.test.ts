/**
 * dsi-port-probe unit tests (ADR-0135) — the readiness probe asks the page
 * by CONNECTING to the address it serves, never by binding beside it. Every
 * case runs against a REAL listener on an OS-assigned port (the pattern of
 * tests/unit/dsi-web-attach.test.ts:38-40): the gap this fix closes (G1) and
 * the two-waiter collision (G2) are only reproducible against the OS.
 */
import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { defaultConnect, portInUse, probeHost, waitPortListening } from '../../bin/lib/port-probe.mjs';

const servers: http.Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

/** Bind a real listener on an OS-assigned port for `host`; the server is
 *  closed in afterEach. */
function listen(host: string): Promise<{ server: http.Server; port: number }> {
	return new Promise((resolve, reject) => {
		const server = http.createServer((_req, res) => res.end('ok'));
		server.once('error', reject);
		server.listen(0, host, () => {
			const address = server.address();
			if (!address || typeof address === 'string') {
				server.close();
				reject(new Error('no port'));
				return;
			}
			servers.push(server);
			resolve({ server, port: address.port });
		});
	});
}

/** A port nothing listens on: bind, read the number, release it. */
async function closedPort(): Promise<number> {
	const { server, port } = await listen('127.0.0.1');
	await new Promise<void>((resolve) => server.close(() => resolve()));
	servers.splice(servers.indexOf(server), 1);
	return port;
}

/** A counting double over the real connect wrapper. */
function countingConnect() {
	const state = { calls: 0 };
	const connect = async (target: { host: string; port: number }) => {
		state.calls += 1;
		return defaultConnect(target);
	};
	return { state, connect };
}

describe('portInUse — the connect probe (ADR-0135 D1)', () => {
	it('THE GAP: a listener bound on 0.0.0.0 is seen as up through 127.0.0.1', async () => {
		const { port } = await listen('0.0.0.0');
		expect(await portInUse('127.0.0.1', port)).toBe(true);
	});

	it('CONTROL: a listener bound on 127.0.0.1 is seen as up', async () => {
		const { port } = await listen('127.0.0.1');
		expect(await portInUse('127.0.0.1', port)).toBe(true);
	});

	it('a closed port is not up', async () => {
		expect(await portInUse('127.0.0.1', await closedPort())).toBe(false);
	});

	it('the default connect wrapper (no injection) sees a real loopback listener', async () => {
		const { port } = await listen('127.0.0.1');
		expect(await portInUse('127.0.0.1', port, defaultConnect)).toBe(true);
		expect(await waitPortListening('127.0.0.1', port, 1000)).toBe(true);
	});

	it('why this module exists: the bind probe this fix replaced is blind beside a wildcard listener', async () => {
		// Verbatim copy of the old bin/dsi.mjs:464-471 (main @ 95bafc43).
		const bindProbe = (port: number) =>
			new Promise<boolean>((resolve) => {
				const probe = net.createServer();
				probe.once('error', (error) => resolve((error as NodeJS.ErrnoException).code === 'EADDRINUSE'));
				probe.once('listening', () => probe.close(() => resolve(false)));
				probe.listen(port, '127.0.0.1');
			});
		const { port } = await listen('0.0.0.0');
		// macOS lets the 127.0.0.1 bind sit beside the *:port listener → "free".
		// (On a kernel that refuses the bind this documents as true; the connect
		// probe above is the one that is true everywhere.)
		const bindSaysInUse = await bindProbe(port);
		expect(await portInUse('127.0.0.1', port)).toBe(true);
		expect(typeof bindSaysInUse).toBe('boolean');
		if (process.platform === 'darwin') expect(bindSaysInUse).toBe(false);
	});
});

describe('probeHost — the probe address is the bind address (ADR-0135 D2)', () => {
	it.each([undefined, '0.0.0.0', '::', '*'])('%j → 127.0.0.1 (a wildcard answers on loopback)', (host) => {
		expect(probeHost(host as string | undefined)).toBe('127.0.0.1');
	});

	it.each(['10.0.0.5', '127.0.0.1', '192.168.1.20'])('%s → verbatim (the probe knocks where the server serves)', (host) => {
		expect(probeHost(host)).toBe(host);
	});
});

describe('waitPortListening — one shared wait per host:port (ADR-0135 D3)', () => {
	it('two waiters on one wildcard-bound port both see it up: same verdict, registration order, one probe per tick', async () => {
		const { port } = await listen('0.0.0.0');
		const { state, connect } = countingConnect();
		const order: string[] = [];
		// Same tick, same key, the PRODUCTION in-flight map (nothing injected but the probe).
		const p1 = waitPortListening('127.0.0.1', port, 5000, { connect }).then((up) => {
			order.push('first');
			return up;
		});
		const p2 = waitPortListening('127.0.0.1', port, 5000, { connect }).then((up) => {
			order.push('second');
			return up;
		});
		expect(await Promise.all([p1, p2])).toEqual([true, true]);
		expect(order).toEqual(['first', 'second']);
		expect(state.calls).toBe(1); // the listener was already up: ONE knock, not two
	});

	it('a second waiter registered in a later tick, while the first still runs, joins the same promise', async () => {
		const port = await closedPort();
		const inFlight = new Map<string, Promise<boolean>>();
		const { state, connect } = countingConnect();
		const deps = { connect, sleep: () => new Promise<void>((resolve) => setTimeout(resolve, 20)), inFlight };
		const p1 = waitPortListening('127.0.0.1', port, 200, deps);
		await new Promise((resolve) => setTimeout(resolve, 5));
		const p2 = waitPortListening('127.0.0.1', port, 200, deps);
		expect(inFlight.get(`127.0.0.1:${port}`)).toBe(p1);
		expect(p2).toBe(p1);
		expect(await Promise.all([p1, p2])).toEqual([false, false]);
		expect(state.calls).toBeGreaterThan(1); // it did tick
		expect(inFlight.size).toBe(0);
	});

	it('the in-flight entry is gone after settle — a later wait probes again (no memo of a dead page)', async () => {
		const { port } = await listen('0.0.0.0');
		const inFlight = new Map<string, Promise<boolean>>();
		const { state, connect } = countingConnect();
		expect(await waitPortListening('127.0.0.1', port, 5000, { connect, inFlight })).toBe(true);
		expect(state.calls).toBe(1);
		expect(inFlight.size).toBe(0);
		expect(await waitPortListening('127.0.0.1', port, 5000, { connect, inFlight })).toBe(true);
		expect(state.calls).toBe(2);
		expect(inFlight.size).toBe(0);
	});

	it('budget spent on a closed port → false without hanging, and the map is empty', async () => {
		const port = await closedPort();
		const inFlight = new Map<string, Promise<boolean>>();
		const { state, connect } = countingConnect();
		const result = await waitPortListening('127.0.0.1', port, 1000, { connect, sleep: () => Promise.resolve(), inFlight });
		expect(result).toBe(false);
		expect(state.calls).toBe(3); // ticks at 0 and 500 ms, then the one last probe (:483's shape)
		expect(inFlight.size).toBe(0);
	});

	it('a page that comes up mid-budget is seen on the tick it accepts', async () => {
		const port = await closedPort();
		const { state, connect } = countingConnect();
		setTimeout(() => {
			const late = http.createServer((_req, res) => res.end('ok'));
			late.once('error', () => {});
			late.listen(port, '0.0.0.0', () => servers.push(late));
		}, 60);
		const up = await waitPortListening('127.0.0.1', port, 5000, { connect, sleep: () => new Promise<void>((resolve) => setTimeout(resolve, 20)) });
		expect(up).toBe(true);
		expect(state.calls).toBeGreaterThan(1);
	});
});
