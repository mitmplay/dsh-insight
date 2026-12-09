/**
 * birth-registry — The Birth Mark (ADR-0104 D1): the one file DSI owns
 * that says which sessions were born through a bot door. The create route
 * appends (`appendBirth`); `SessionDirectory.listSessions` reads
 * (`loadBirthRegistry`). Nobody else does either.
 *
 * File shape: a JSON array of BirthRecord, `~/.dsi/session-births.json`
 * (beside settings.yaml). Absent or malformed → an empty list, never a
 * throw: a broken registry must not fail a create or empty a session list.
 * The module knows no route and computes no home — the caller passes the
 * path (`birthRegistryPath(settingsPath)` derives it from the settings path).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type BirthDoor = 'telegram' | 'whatsapp';

export interface BirthRecord {
	sessionId: string;
	door: BirthDoor;
	/** ISO timestamp of the create the record belongs to. */
	createdAt: string;
}

export function isBirthDoor(v: unknown): v is BirthDoor {
	return v === 'telegram' || v === 'whatsapp';
}

/** The registry file sits beside the settings file it is derived from. */
export function birthRegistryPath(settingsPath: string): string {
	return join(dirname(settingsPath), 'session-births.json');
}

function isRecord(v: unknown): v is BirthRecord {
	if (v === null || typeof v !== 'object') return false;
	const r = v as { sessionId?: unknown; door?: unknown; createdAt?: unknown };
	return typeof r.sessionId === 'string' && r.sessionId.length > 0 && isBirthDoor(r.door);
}

/** Read the registry: absent → []; malformed → [] plus one warn line. */
export function loadBirthRegistry(path: string): BirthRecord[] {
	if (!existsSync(path)) return [];
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'));
		if (!Array.isArray(parsed)) throw new Error('registry root is not an array');
		return parsed.filter(isRecord);
	} catch (error) {
		console.warn(`birth-registry: unreadable registry ${path} ignored (${String(error)})`);
		return [];
	}
}

/** Append one birth; a sessionId already recorded is left as it is. */
export function appendBirth(path: string, record: BirthRecord): BirthRecord[] {
	if (!isRecord(record)) throw new Error('appendBirth: not a birth record');
	const records = loadBirthRegistry(path);
	if (records.some((r) => r.sessionId === record.sessionId)) return records;
	const next = [...records, record];
	writeAtomic(path, JSON.stringify(next, null, 2) + '\n');
	return next;
}

/** Atomic write (settings-document.ts writeAtomic's shape): temp in the target dir, then rename. */
function writeAtomic(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const parts = path.split(/[\\/]/);
	const temp = join(dirname(path), `.${parts[parts.length - 1] || 'registry'}.${process.pid}.tmp`);
	writeFileSync(temp, text, 'utf-8');
	renameSync(temp, path);
}
