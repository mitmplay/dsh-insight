/**
 * auth — the credential directory's only home (ADR-0098 D2/D3): floor k's WhatsApp Web
 * session lives in ~/.dsi/whatsapp-auth-<k>/, mode 0700, as Baileys' multi-file auth state.
 * `moveAside` is the logged-out branch of the lifecycle: the dead credentials are renamed
 * (never deleted) so the next boot starts from a clean slate and the operator can inspect them.
 * Pure over injected effects: the fs and the clock are parameters, the network is nowhere.
 */
import { chmodSync, mkdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { useMultiFileAuthState } from 'baileys';

import { assertSlot } from '@deepseek-insight/chat-bridge/slot.ts';

export type AuthFs = Pick<typeof import('node:fs'), 'mkdirSync' | 'chmodSync' | 'renameSync'>;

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

/** `~/.dsi/whatsapp-auth-<k>/` — floor k's credentials; k outside 1–9 dies naming ADR-0091 D7. */
export function authDirForSlot(k: number, home: string = homedir()): string {
	return join(home, '.dsi', `whatsapp-auth-${assertSlot(k)}`);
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
