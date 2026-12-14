/**
 * Face-side owner of the `browse mcp` stdio child (ADR-0124 D1/D2).
 *
 * This is the ONLY module under `src/lib/server/mcp/` allowed to start a
 * process, and it does so exclusively through the MCP SDK's
 * `StdioClientTransport` — never `node:child_process`. The child is a lazy,
 * single-flight, long-lived module-scope singleton: the `/api/mcp` door is
 * stateless per request (a fresh `Server` + transport every call), so the
 * child MUST live outside it or every request would spawn a new relay client.
 *
 * Results pass through UNCHANGED — `content` (text AND image blocks),
 * `structuredContent`, `isError`. No flattening, no reshaping.
 *
 * Boundary: never reads `~/.local/share/browse/relay-token`; never calls the
 * relay's HTTP (`127.0.0.1:19988`) — the child owns the relay socket.
 */

import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

/** Upper bound on one `browse` tool call. Must stay BELOW the Brain row's
 *  `toolCallTimeoutMs: 300000` (template/bot-presets/cordis.patch.yml) so the
 *  Face answers the Brain with an honest `isError` instead of the Brain giving
 *  up first and the human staring at a Continue card (ADR-0124 D3). */
export const BROWSE_CALL_TIMEOUT_MS = 240_000;

const STDERR_TAIL_BYTES = 2048;

export interface BrowseCommand {
	command: string;
	args: ['mcp'];
}

/** Shape returned by `client.callTool` — forwarded verbatim by `callBrowse`. */
export interface BrowseToolResult {
	content: unknown[];
	structuredContent?: unknown;
	isError?: boolean;
}

export interface CallBrowseInput {
 	/** Validated at runtime: a missing/empty `tool` resolves to `isError`. */
 	tool?: unknown;
 	args?: Record<string, unknown>;
 	[key: string]: unknown;
}

export interface ResolveSeams {
	exists?: (path: string) => boolean;
	which?: (command: string) => string | null;
}

/** Interface the singleton holds on the SDK `Client` (kept narrow for tests). */
export interface BrowseClientLike {
	listTools(): Promise<{ tools: Array<{ name: string }> }>;
	callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<unknown>;
	close(): Promise<void>;
}

export interface BrowseTransportLike extends Transport {
 	/** Matches `StdioClientTransport.stderr` when `stderr: 'pipe'` was requested. */
 	stderr?: import('node:stream').Stream | null;
}

/** Everything with a side effect is injected here so tests never spawn a binary. */
export interface BrowseClientDeps {
	/** Resolve the binary; `null` → "not installed". Default: `resolveBrowseCommand()`. */
	resolveCommand?: () => BrowseCommand | null;
	/** Build a connected {client, transport} pair. Default spawns `browse mcp` over stdio. */
	connect?: (command: BrowseCommand) => Promise<{ client: BrowseClientLike; transport: BrowseTransportLike }>;
	/** Call timeout in ms. Default `BROWSE_CALL_TIMEOUT_MS`. */
	timeoutMs?: number;
}

/** Default `exists` seam — the one `node:fs` touch this module makes. */
function fileExists(path: string): boolean {
	try {
		return existsSync(path);
	} catch {
		return false;
	}
}

/** Default `which` seam — `PATH` lookup without spawning a shell. */
function whichOnPath(command: string): string | null {
	const pathEnv = process.env.PATH ?? '';
	for (const dir of pathEnv.split(path.delimiter)) {
		if (!dir) continue;
		const candidate = path.join(dir, command);
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			/* keep scanning */
		}
	}
	return null;
}

/**
 * Locate the `browse` binary on this Face machine, in order:
 *  1. `env.BROWSE_BIN` — must be an ABSOLUTE path that exists (a relative
 *     value is ignored: it would resolve against an unpredictable cwd).
 *  2. `${env.HOME}/.local/bin/browse` — browse's default install location.
 *  3. bare `browse` on `PATH` (seam `which`).
 * Returns `null` when none is found — the caller reports an honest `isError`.
 */
export function resolveBrowseCommand(
	env: NodeJS.ProcessEnv = process.env,
	seams: ResolveSeams = {}
): BrowseCommand | null {
	const exists = seams.exists ?? fileExists;
	const which = seams.which ?? whichOnPath;

	const explicit = env.BROWSE_BIN;
	if (explicit && path.isAbsolute(explicit) && exists(explicit)) {
		return { command: explicit, args: ['mcp'] };
	}

	const home = env.HOME;
	if (home) {
		const homeBin = path.join(home, '.local', 'bin', 'browse');
		if (exists(homeBin)) return { command: homeBin, args: ['mcp'] };
	}

	const onPath = which('browse');
	if (onPath) return { command: onPath, args: ['mcp'] };

	return null;
}

interface Singleton {
	state: 'dead' | 'starting' | 'alive';
	client: BrowseClientLike | null;
	transport: BrowseTransportLike | null;
	stderrTail: string;
	/** Single-flight: concurrent callers awaiting the same spawn. */
	starting: Promise<BrowseClientLike> | null;
}

const singleton: Singleton = {
	state: 'dead',
	client: null,
	transport: null,
	stderrTail: '',
	starting: null
};

/** In-flight calls register here so a child exit (or transport error) rejects them promptly. */
const deadWaiters = new Set<() => void>();

function markDead(): void {
	singleton.state = 'dead';
	singleton.client = null;
	singleton.transport = null;
	singleton.starting = null;
	for (const wake of deadWaiters) wake();
	deadWaiters.clear();
}

function pushStderr(chunk: string): void {
	singleton.stderrTail = (singleton.stderrTail + chunk).slice(-STDERR_TAIL_BYTES);
}

/** Clear the singleton between tests. Closes any child the previous test left. */
export async function __resetBrowseClientForTests(): Promise<void> {
	const client = singleton.client;
	const transport = singleton.transport;
	singleton.state = 'dead';
	singleton.client = null;
	singleton.transport = null;
	singleton.stderrTail = '';
	singleton.starting = null;
	deadWaiters.clear();
	await Promise.allSettled([transport?.close(), client?.close()]);
}

function errorResult(text: string): BrowseToolResult {
	return { content: [{ type: 'text', text }], isError: true };
}

function tailWithStderr(prefix: string): string {
	const tail = singleton.stderrTail.trim();
	return tail ? `${prefix}\n${tail}` : prefix;
}

function attachLifecycle(transport: BrowseTransportLike): void {
	transport.onclose = () => {
		if (singleton.transport === transport) markDead();
	};
	transport.onerror = (error) => {
		if (singleton.transport !== transport) return;
		pushStderr(`transport error: ${error.message}`);
		markDead();
	};
	const stderr = transport.stderr;
	if (stderr) {
 		const stream = stderr as import('node:stream').Readable;
 		stream.setEncoding('utf8');
		stream.on('data', (chunk: string) => pushStderr(chunk));
	}
}

async function defaultConnect(
	command: BrowseCommand
): Promise<{ client: BrowseClientLike; transport: BrowseTransportLike }> {
	const transport = new StdioClientTransport({
		command: command.command,
		args: [...command.args],
		stderr: 'pipe'
	});
	const client = new Client({ name: 'dsi-face-door', version: '1.0.0' });
	await client.connect(transport);
	return { client, transport };
}

async function ensureAlive(deps: BrowseClientDeps): Promise<BrowseClientLike> {
	if (singleton.state === 'alive' && singleton.client) return singleton.client;
	if (singleton.starting) return singleton.starting;

	const command = (deps.resolveCommand ?? (() => resolveBrowseCommand()))();
	if (!command) {
		throw new Error('browse-missing');
	}

	const connect = deps.connect ?? defaultConnect;
	singleton.state = 'starting';
	singleton.stderrTail = '';
	singleton.starting = (async () => {
		try {
			const { client, transport } = await connect(command);
			singleton.client = client;
			singleton.transport = transport;
			singleton.state = 'alive';
			attachLifecycle(transport);
			return client;
		} catch (error) {
			markDead();
			throw error;
		} finally {
			singleton.starting = null;
		}
	})();
	return singleton.starting;
}

/**
 * Call one tool on the Face's `browse mcp` child and return its result verbatim.
 *
 * Every non-happy path resolves (never throws) to `{ content: [text], isError: true }`
 * so the door can forward it as-is: invalid `tool`, binary missing, child exit,
 * transport error, timeout, unknown tool name (listing the live names).
 */
export async function callBrowse(
	input: CallBrowseInput,
	deps: BrowseClientDeps = {}
): Promise<BrowseToolResult> {
	const tool = input?.tool;
	if (typeof tool !== 'string' || tool.trim() === '') {
		return errorResult('browse: `tool` must be a non-empty tool name (status, tabs, execute).');
	}

	let client: BrowseClientLike;
	try {
		client = await ensureAlive(deps);
	} catch (error) {
		if (error instanceof Error && error.message === 'browse-missing') {
			return errorResult(
				'browse is not installed on this DSI Face machine — run dsi-browse-setup on the Face (the machine running dsh web), not on the Brain.'
			);
		}
		return errorResult(tailWithStderr(`browse child failed to start: ${String(error)}`));
	}

	let liveNames: string[];
	try {
		liveNames = (await client.listTools()).tools.map((t) => t.name);
	} catch (error) {
		markDead();
		return errorResult(tailWithStderr(`browse child failed to list tools: ${String(error)}`));
	}
	if (!liveNames.includes(tool)) {
		return errorResult(
			`browse: unknown tool "${tool}". Live tools on the Face browse child: ${liveNames.join(', ')}.`
		);
	}

	const timeoutMs = deps.timeoutMs ?? BROWSE_CALL_TIMEOUT_MS;
	let timer: NodeJS.Timeout | undefined;
	let onDead: (() => void) | undefined;
	try {
		const dead = new Promise<never>((_, reject) => {
			onDead = () => reject(new Error('browse child exited'));
			deadWaiters.add(onDead);
		});
		const call = Promise.resolve().then(() => client.callTool({ name: tool, arguments: input.args ?? {} }));
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
		});
		const result = (await Promise.race([call, dead, timeout])) as BrowseToolResult;
		return {
			content: result.content,
			structuredContent: result.structuredContent,
			isError: result.isError
		};
	} catch (error) {
		if (error instanceof Error && error.message === 'timed out') {
			return errorResult(
				`browse ${tool} timed out after ${timeoutMs} ms (BROWSE_CALL_TIMEOUT_MS) — the Face gave up waiting for @opencode/browse.`
			);
		}
		return errorResult(tailWithStderr(`browse ${tool} failed: ${String(error)}`));
	} finally {
		if (timer) clearTimeout(timer);
		if (onDead) deadWaiters.delete(onDead);
	}
}
