// ADR-0119 D1/D2 — The Split Floor: pure host-target and in-memory auth
// resolver for `dsi web`. Zero I/O, zero process.exit, zero Node imports:
// bin/dsi.mjs owns exit codes; this module owns the precedence ladder and
// validation errors.
//
// Target precedence:
//   --dsh-url > --port > DSH_BASE_URL > DSH_PORT > http://127.0.0.1:<defaultPort>
// Token precedence (never written to disk):
//   --token > URL ?token= > DSI_AUTH_TOKEN > null (settings.yaml fallback).

/**
 * @typedef {'--token (in-memory)' | '--dsh-url ?token (in-memory)' | 'DSH_BASE_URL ?token (in-memory)' | 'DSI_AUTH_TOKEN env' | 'settings.yaml / none'} AuthSource
 */

/**
 * @typedef {object} ParsedDshUrl
 * @property {string} baseUrl
 * @property {string | null} token
 */

/**
 * @typedef {object} WebTargetArgs
 * @property {string | null} port
 * @property {string | null} dshUrl
 * @property {string | null} token
 * @property {string[]} rest
 * @property {string | null} error
 */

/**
 * @typedef {object} HostTargetSuccess
 * @property {true} ok
 * @property {string} baseUrl
 * @property {string | null} authToken
 * @property {AuthSource} authSource
 */

/**
 * @typedef {object} HostTargetFailure
 * @property {false} ok
 * @property {string} error
 */

/**
 * @typedef {HostTargetSuccess | HostTargetFailure} HostTargetResult
 */

/**
 * Parse a TCP port value (strict integer 1..65535), or null when invalid.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parsePortValue(raw) {
	if (typeof raw === "number") {
		return Number.isInteger(raw) && raw >= 1 && raw <= 65535 ? raw : null;
	}
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const n = Number(trimmed);
	return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

/**
 * Validate an http:// or https:// DSH URL, extract and strip any `token` query
 * parameter, preserve sibling query params, and normalize an origin-only
 * trailing slash.
 * @param {unknown} raw
 * @returns {ParsedDshUrl | null}
 */
export function parseDshUrl(raw) {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (trimmed === "") return null;
	let url;
	try {
		url = new URL(trimmed);
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	const rawToken = url.searchParams.get("token");
	const token = rawToken !== null && rawToken.length > 0 ? rawToken : null;
	url.searchParams.delete("token");
	const href = url.toString();
	const baseUrl =
		url.pathname === "/" && url.search === "" && url.hash === "" && href.endsWith("/")
			? href.slice(0, -1)
			: href;
	return { baseUrl, token };
}

/**
 * Extract `--port`, `--dsh-url`, and `--token` from the `dsi web` argument list
 * (supporting both `--flag value` and `--flag=value`), returning remaining args
 * and any missing-value error.
 * @param {readonly string[]} rest
 * @returns {WebTargetArgs}
 */
export function parseWebTargetArgs(rest) {
	/** @type {WebTargetArgs} */
	const out = { port: null, dshUrl: null, token: null, rest: [], error: null };
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i];
		if (arg === "--port" || arg === "--dsh-url" || arg === "--token") {
			const next = rest[i + 1];
			if (next === undefined || next.trim() === "" || next.startsWith("--")) {
				out.error = `${arg} requires a value`;
				return out;
			}
			if (arg === "--port") out.port = next;
			else if (arg === "--dsh-url") out.dshUrl = next;
			else out.token = next;
			i++;
			continue;
		}
		if (arg.startsWith("--port=") || arg.startsWith("--dsh-url=") || arg.startsWith("--token=")) {
			const eq = arg.indexOf("=");
			const flag = arg.slice(0, eq);
			const value = arg.slice(eq + 1);
			if (value.trim() === "") {
				out.error = `${flag} requires a value`;
				return out;
			}
			if (flag === "--port") out.port = value;
			else if (flag === "--dsh-url") out.dshUrl = value;
			else out.token = value;
			continue;
		}
		out.rest.push(arg);
	}
	return out;
}

/**
 * Resolve the target DSH base URL and in-memory auth token from CLI args and
 * environment variables without reading process.env or mutating disk.
 * @param {{ args?: readonly string[] | WebTargetArgs, env?: Record<string, string | undefined>, defaultPort?: number }} [input]
 * @returns {HostTargetResult}
 */
export function resolveHostTarget(input = {}) {
	const { args = [], env = {}, defaultPort = 3180 } = input;
	const parsed = Array.isArray(args) ? parseWebTargetArgs(args) : /** @type {WebTargetArgs} */ (args);
	if (parsed.error) return { ok: false, error: parsed.error };
	if (parsed.dshUrl !== null && parsed.port !== null) {
		return { ok: false, error: "cannot pass both --dsh-url and --port — choose one DSH target" };
	}

	/** @type {string} */
	let baseUrl;
	/** @type {string | null} */
	let urlToken = null;
	/** @type {AuthSource | null} */
	let urlTokenSource = null;

	if (parsed.dshUrl !== null) {
		const u = parseDshUrl(parsed.dshUrl);
		if (!u) return { ok: false, error: "invalid --dsh-url: must be a valid http:// or https:// URL" };
		baseUrl = u.baseUrl;
		urlToken = u.token;
		if (urlToken !== null) urlTokenSource = "--dsh-url ?token (in-memory)";
	} else if (parsed.port !== null) {
		const port = parsePortValue(parsed.port);
		if (port === null) {
			return { ok: false, error: `invalid --port "${parsed.port}": must be an integer 1..65535` };
		}
		baseUrl = `http://127.0.0.1:${port}`;
	} else if (typeof env.DSH_BASE_URL === "string" && env.DSH_BASE_URL.trim() !== "") {
		const u = parseDshUrl(env.DSH_BASE_URL);
		if (!u) return { ok: false, error: "invalid DSH_BASE_URL: must be a valid http:// or https:// URL" };
		baseUrl = u.baseUrl;
		urlToken = u.token;
		if (urlToken !== null) urlTokenSource = "DSH_BASE_URL ?token (in-memory)";
	} else if (typeof env.DSH_PORT === "string" && env.DSH_PORT.trim() !== "") {
		const port = parsePortValue(env.DSH_PORT);
		if (port === null) {
			return { ok: false, error: `invalid DSH_PORT "${env.DSH_PORT}": must be an integer 1..65535` };
		}
		baseUrl = `http://127.0.0.1:${port}`;
	} else {
		baseUrl = `http://127.0.0.1:${defaultPort}`;
	}

	/** @type {string | null} */
	let authToken = null;
	/** @type {AuthSource} */
	let authSource = "settings.yaml / none";

	if (parsed.token !== null && parsed.token.length > 0) {
		authToken = parsed.token;
		authSource = "--token (in-memory)";
	} else if (urlToken !== null && urlTokenSource !== null) {
		authToken = urlToken;
		authSource = urlTokenSource;
	} else if (typeof env.DSI_AUTH_TOKEN === "string" && env.DSI_AUTH_TOKEN.trim() !== "") {
		authToken = env.DSI_AUTH_TOKEN;
		authSource = "DSI_AUTH_TOKEN env";
	}

	return { ok: true, baseUrl, authToken, authSource };
}
