import { readFileSync } from 'node:fs';
import { readDsiToken } from '@deepseek-insight/chat-bridge/dsi-token.js';
import { isConfigRecord } from '$lib/config';

import { insightConfigPath } from './insight-config.js';
import { parseYamlSettings } from './settings-document.js';

/**
 * Bridge token + `telegram:` section of ~/.dsi/settings.yaml (ADR-0090 D3,
 * amended ADR-0116 D1): the shared bridge bearer lives at top-level `dsitoken`
 * (clean cut — ADR-0116 D1), while `botToken` and `allowUserIds` live under
 * `telegram:`. Missing/unreadable file or keys -> all-empty defaults, never
 * throws (guards fail CLOSED on empty token).
 */
export interface TelegramConfig {
	botToken: string;
	allowUserIds: number[];
	/** Shared bearer secret (`dsitoken`) for the two bridge routes; '' when unset (guards fail CLOSED). */
	token: string;
}

export const DEFAULT_TELEGRAM_CONFIG: TelegramConfig = { botToken: '', allowUserIds: [], token: '' };

/** Parse the full settings document once; null on missing/unreadable/invalid YAML. */
function parseSettingsDoc(configPath?: string): Record<string, unknown> | null {
	const path = insightConfigPath(configPath);
	try {
		return parseYamlSettings(readFileSync(path, 'utf-8'));
	} catch {
		return null;
	}
}

function nonEmptyString(value: unknown): string {
	return typeof value === 'string' && value.length > 0 ? value : '';
}

/** Numeric strings are coerced; anything else is dropped (never guessed). */
function coerceIds(value: unknown): number[] {
	if (!Array.isArray(value)) return [];
	const out: number[] = [];
	for (const v of value) {
		const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim().length > 0 ? Number(v) : NaN;
		if (Number.isFinite(n) && !out.includes(n)) out.push(n);
	}
	return out;
}

export function resolveTelegramConfig(raw: unknown, token = ''): TelegramConfig {
	const rec = isConfigRecord(raw) ? raw : {};
	return {
		botToken: nonEmptyString(rec.botToken),
		allowUserIds: coerceIds(rec.allowUserIds),
		token: nonEmptyString(token)
	};
}

/** Read top-level `dsitoken` and `telegram:` section; no cache — operator edits are visible on the next read. */
export function readTelegramConfig(configPath?: string): TelegramConfig {
	const doc = parseSettingsDoc(configPath);
	return resolveTelegramConfig(doc?.telegram, readDsiToken(doc));
}
