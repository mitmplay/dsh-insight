/**
 * auth — the credential directory's only home (ADR-0098 D2/D3): floor k's WhatsApp Web
 * session lives in ~/.dsi/whatsapp-auth-<k>/, mode 0700, as Baileys' multi-file auth state.
 * (never deleted) so the next boot starts from a clean slate and the operator can inspect them.
 * ADR-0105 D3: one folder per BOT (`authDirFor`), the bot `whatsapp` keeping `authDirForSlot`.
 * ADR-0105 D6: `isRegistered` says whether a folder holds a pairing.
 * (never deleted) so the next boot starts from a clean slate and the operator can inspect them.
 * Pure over injected effects: the fs and the clock are parameters, the network is nowhere.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { useMultiFileAuthState } from 'baileys';

import { BOT_NAME_RE } from '@deepseek-insight/chat-bridge/bots-config.ts';
import { assertSlot } from '@deepseek-insight/chat-bridge/slot.ts';
import { dsiHome } from '@deepseek-insight/chat-bridge/home.ts';

export type AuthFs = Pick<typeof import('node:fs'), 'mkdirSync' | 'chmodSync' | 'renameSync'>;

/** What isRegistered reads: the credential folder's `creds.json`. */
export type CredsFs = Pick<typeof import('node:fs'), 'existsSync' | 'readFileSync'>;


export interface AuthState {
	/** Bailes' `AuthenticationState` — opaque to this module's callers beyond passing it back. */
	state: Awaited<ReturnType<typeof useMultiFileAuthState>>['state'];
	saveCreds: () => Promise<void>;
}

export interface AuthDeps {
	fs?: AuthFs;
	/** Seam for the logged-out timestamp. */
	now?: () => Date;
	/** Seam for tests — the Baileys factory. */
	openState?: typeof useMultiFileAuthState;
}

/**
 * `<home>/whatsapp-auth-<k>/` — floor k's credentials; k outside 1–9 dies naming ADR-0091 D7.
 * ADR-0140 D2: the home is `dsiHome(env)` of the env this is handed (default: the process's own) —
 * no `homedir()` base that bypasses the stamp.
 */
export function authDirForSlot(k: number, env: Record<string, string | undefined> = process.env): string {
	return join(dsiHome(env), `whatsapp-auth-${assertSlot(k)}`);
}

/**
 * The credential folder of bot `name` on floor k (ADR-0105 D3): the bot `whatsapp` keeps today's
 * `~/.dsi/whatsapp-auth-<k>/` byte for byte; any other bot gets `~/.dsi/whatsapp-auth-<k>-<name>/`.
 * Keyed by NAME, never by the list index — an unpair above it must not move its credentials.
 * The name must match the bridge's BOT_NAME_RE (it becomes a folder name).
 */
export function authDirFor(k: number, name: string, env: Record<string, string | undefined> = process.env): string {
	assertSlot(k);
	if (!BOT_NAME_RE.test(name)) {
		throw new Error(`bot name must match ${BOT_NAME_RE.source} (got ${JSON.stringify(name)}) — it becomes a credential folder name (ADR-0105 D3)`);
	}
	return name === 'whatsapp' ? authDirForSlot(k, env) : join(dsiHome(env), `whatsapp-auth-${k}-${name}`);
}

const CREDS_FILE = 'creds.json';

/**
 * Is the folder's session registered (paired)? Read from the REAL file (2026-12-09,
 * `~/.dsi/whatsapp-auth-1/creds.json` of a live, paired bot): `me.id` is set at
 * registration and stays; `registered` does NOT work — Baileys flips it back to false
 * once the connection is open, so a live pairing reads false there. A missing folder,
 * a missing file, a file that does not parse, or one without `me.id` → false, never a throw.
 */
export function isRegistered(dir: string, fs: CredsFs = { existsSync, readFileSync }): boolean {
	const file = join(dir, CREDS_FILE);
	try {
		if (!fs.existsSync(file)) return false;
		const creds = JSON.parse(fs.readFileSync(file, 'utf8')) as { me?: { id?: unknown }; signedIdentityKey?: unknown } | null;
		if (creds === null || typeof creds !== 'object') return false;
		return typeof creds.me?.id === 'string' && creds.me.id.length > 0 && creds.signedIdentityKey != null;
	} catch {
		return false;
	}
}

/** Create the directory at 0700 (mkdir's mode only applies to dirs it creates, so chmod pins an existing one). */

function ensurePrivateDir(dir: string, fs: AuthFs): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
}

/** Open (creating if needed) the credential directory and hand back Baileys' state + saveCreds. */
export async function openAuth(dir: string, deps: AuthDeps = {}): Promise<AuthState> {
	const fs = deps.fs ?? { mkdirSync, chmodSync, renameSync };
	ensurePrivateDir(dir, fs);
	const { state, saveCreds } = await (deps.openState ?? useMultiFileAuthState)(dir);
	return { state, saveCreds };
}

/** A filesystem timestamp that is safe in a filename on every platform: 2026-12-05T01-23-45-000Z. */
function stamp(d: Date): string {
	return d.toISOString().replace(/[:.]/g, '-');
}

export interface MoveAsideOptions {
	fs?: Pick<AuthFs, 'renameSync'>;
	now?: () => Date;
}

/** Rename `<dir>` → `<dir>.logged-out-<ts>` and leave `<dir>` absent. Returns the new path. */
export function moveAside(dir: string, options: MoveAsideOptions = {}): string {
	const target = `${dir}.logged-out-${stamp((options.now ?? (() => new Date()))())}`;
	(options.fs ?? { renameSync }).renameSync(dir, target);
	return target;
}
