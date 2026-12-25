import net from 'node:net';

/** ADR-0135 D2 — the probe address is the address the server was told to
 *  serve. `HOST` unset or a wildcard (`0.0.0.0`, `::`, `*`) means "every
 *  interface", and a wildcard listener answers a knock on loopback just as
 *  readily — so the probe knocks on `127.0.0.1`. Any other value is a
 *  literal address the server binds and the probe must knock on verbatim
 *  (never `localhost`: it may resolve to ::1, a family the listener never
 *  took). The caller derives this ONCE per boot path from the same `HOST`
 *  the child is given, and passes it to every probe — no probe has a default.
 *  @param {string | undefined} host
 *  @returns {string} */
export function probeHost(host) {
	if (host === undefined || host === '0.0.0.0' || host === '::' || host === '*') return '127.0.0.1';
	return host;
}

/** ADR-0135 D1 — "in use" means something ACCEPTS a TCP connection on
 *  host:port. The connect event resolves true and the socket is destroyed
 *  at once; any error resolves false. Replaces the bind probe
 *  (net.createServer + listen(port, '127.0.0.1') → EADDRINUSE?) that macOS
 *  let bind beside a wildcard listener, so a page on *:5175 read as
 *  "nobody there" for the whole door budget (RCA 2026-12-22, The Door That
 *  Asked the Empty Chair). Injectable so the wait can be tested against a
 *  counting double.
 *  @param {{ host: string, port: number }} target
 *  @returns {Promise<boolean>} */
export function defaultConnect({ host, port }) {
	return new Promise((resolve) => {
		const socket = net.connect({ host, port });
		socket.once('connect', () => {
			socket.destroy();
			resolve(true);
		});
		socket.once('error', () => {
			socket.destroy();
			resolve(false);
		});
	});
}

/** ADR-0135 D1 — the one question every caller asks (the bot doors, the
 *  browser-open gate, the busy-port preflight, the takeover's "is it free"
 *  wait). `connect` is injectable for tests; production uses the wrapper
 *  above. The host is REQUIRED — a default here would re-arm the RCA's
 *  defect for `HOST=<LAN IP>`.
 *  @param {string} host
 *  @param {number} port
 *  @param {(target: { host: string, port: number }) => Promise<boolean>} [connect]
 *  @returns {Promise<boolean>} */
export function portInUse(host, port, connect = defaultConnect) {
	return connect({ host, port });
}

/** @type {Map<string, Promise<boolean>>} */
const IN_FLIGHT = new Map();

/** ADR-0135 D3 — ONE wait per `host:port`, shared by every waiter. While a
 *  wait is running, a second caller receives the SAME promise: one probe per
 *  tick however many doors wait, and promise reactions run in registration
 *  order — so Telegram's `then` runs before WhatsApp's and the QR prints
 *  last (ADR-0107 D3) by construction, not by collision. The entry is
 *  deleted when the wait settles: a later wait probes again, so a page that
 *  died between doors is never "up" by memo (PRD §7.4). Cadence and budget
 *  are unchanged from the probe this replaces (500 ms ticks, one last probe
 *  on exhaustion) — D1's first rejection is a tuned budget.
 *  @param {string} host
 *  @param {number} port
 *  @param {number} budgetMs
 *  @param {{ connect?: typeof defaultConnect, sleep?: (ms: number) => Promise<void>, inFlight?: Map<string, Promise<boolean>> }} [deps]
 *  @returns {Promise<boolean>} */
export function waitPortListening(host, port, budgetMs, deps = {}) {
	const { connect = defaultConnect, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), inFlight = IN_FLIGHT } = deps;
	const key = `${host}:${port}`;
	const running = inFlight.get(key);
	if (running) return running;
	const wait = (async () => {
		try {
			for (let waited = 0; waited < budgetMs; waited += 500) {
				if (await portInUse(host, port, connect)) return true;
				await sleep(500);
			}
			return portInUse(host, port, connect);
		} finally {
			inFlight.delete(key);
		}
	})();
	inFlight.set(key, wait);
	return wait;
}
