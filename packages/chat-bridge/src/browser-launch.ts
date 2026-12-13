/**
 * browser-launch — honest desktop browser launch policy & /pair URL builder (ADR-0117 D4).
 *
 * Pure decision logic shared by whatsapp-bot/src/floor-cli.ts (.ts) and bin/dsi.mjs (.js).
 * Never calls a network endpoint and never spawns a broken opener inside SSH, headless Linux,
 * or OrbStack Linux VMs — returns an explicit reason so the caller prints a copy-paste hint.
 */
import { accessSync, constants, existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface BrowserLaunchContext {
	platform: NodeJS.Platform;
	env: Record<string, string | undefined>;
	hasOpener: (cmd: string) => boolean;
	isOrbStackGuest: boolean;
}

export type BrowserLaunchDecision =
	| { open: true; cmd: string; args: (url: string) => string[] }
	| { open: false; reason: string };

function nonEmpty(v: string | undefined): boolean {
	return typeof v === 'string' && v.trim().length > 0;
}

function isTruthyFlag(v: string | undefined): boolean {
	if (typeof v !== 'string') return false;
	const norm = v.trim().toLowerCase();
	return norm === '1' || norm === 'true';
}

/**
 * Build the operator-facing pairing URL for a bot.
 * Rewrites `127.0.0.1` to `localhost` so the URL is friendlier and works directly
 * with both desktop browsers and OrbStack automatic localhost port forwarding.
 */
export function pairUrlFor(upstream: string, bot: string): string {
	const parsed = new URL(upstream);
	if (parsed.hostname === '127.0.0.1') {
		parsed.hostname = 'localhost';
	}
	return `${parsed.origin}/pair?bot=${encodeURIComponent(bot)}`;
}

/** Check whether an executable exists on PATH (pure fs probe, zero subprocesses). */
export function hasCommandOnPath(
	cmd: string,
	env: Record<string, string | undefined> = process.env,
	platform: NodeJS.Platform = process.platform
): boolean {
	if (!cmd) return false;
	if (platform === 'win32') {
		const comspec = env['ComSpec'] ?? env['COMSPEC'];
		if (cmd.toLowerCase() === 'cmd' && nonEmpty(comspec) && existsSync(comspec!)) return true;
	}
	const rawPath = env['PATH'] ?? env['Path'] ?? '';
	if (!rawPath) return false;
	const exts = platform === 'win32'
		? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
		: [''];
	for (const dir of rawPath.split(delimiter)) {
		if (!dir) continue;
		for (const ext of exts) {
			const candidate = join(dir, ext && !cmd.toLowerCase().endsWith(ext.toLowerCase()) ? `${cmd}${ext}` : cmd);
			try {
				if (platform === 'win32') {
					if (existsSync(candidate)) return true;
				} else {
					accessSync(candidate, constants.X_OK);
					return true;
				}
			} catch {
				// try next PATH entry
			}
		}
	}
	return false;
}

/** Decide whether a desktop browser can be launched automatically in this environment. */
export function canAutoOpenBrowser(ctx: BrowserLaunchContext): BrowserLaunchDecision {
	if (isTruthyFlag(ctx.env['DSI_NO_BROWSER'])) {
		return { open: false, reason: 'DSI_NO_BROWSER is set' };
	}
	if (nonEmpty(ctx.env['SSH_CONNECTION']) || nonEmpty(ctx.env['SSH_CLIENT']) || nonEmpty(ctx.env['SSH_TTY'])) {
		return { open: false, reason: 'SSH session detected' };
	}
	if (ctx.platform === 'linux') {
		if (ctx.isOrbStackGuest || nonEmpty(ctx.env['ORBSTACK'])) {
			return { open: false, reason: 'OrbStack Linux VM' };
		}
		if (!nonEmpty(ctx.env['DISPLAY']) && !nonEmpty(ctx.env['WAYLAND_DISPLAY'])) {
			return { open: false, reason: 'headless Linux (no DISPLAY or WAYLAND_DISPLAY)' };
		}
	}
	let cmd: string;
	let args: (url: string) => string[];
	if (ctx.platform === 'darwin') {
		cmd = 'open';
		args = (url) => [url];
	} else if (ctx.platform === 'win32') {
		cmd = 'cmd';
		args = (url) => ['/c', 'start', '', url];
	} else if (ctx.platform === 'linux') {
		cmd = 'xdg-open';
		args = (url) => [url];
	} else {
		return { open: false, reason: `unsupported platform "${ctx.platform}"` };
	}
	if (!ctx.hasOpener(cmd)) {
		return { open: false, reason: `browser opener "${cmd}" not found on PATH` };
	}
	return { open: true, cmd, args };
}

/** Production launch context sampled from the current Node process. */
export function defaultBrowserLaunchContext(): BrowserLaunchContext {
	return {
		platform: process.platform,
		env: process.env,
		hasOpener: (cmd) => hasCommandOnPath(cmd, process.env, process.platform),
		isOrbStackGuest: process.platform === 'linux' && existsSync('/opt/orbstack-guest')
	};
}
