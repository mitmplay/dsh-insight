import { readFileSync } from 'node:fs';
import { isConfigRecord } from '$lib/config';

import { insightConfigPath } from './insight-config.js';
import { parseYamlSettings } from './settings-document.js';

/**
 * `telegram:` section of ~/.dsi/settings.yaml (ADR-0090 D3) — read by BOTH
 * the two guarded bridge routes (token) and the telegram-bot package
 * (botToken, allowUserIds). Mirrors readA2aConfig: missing/unreadable
 * section → all-empty defaults, never throws (a half-configured floor must
 * still boot; the bot's boot step owns the clear error line).
 *
 *   telegram:
 *     botToken: 123456:ABC...      # BotFather token
 *     allowUserIds: [123456789]   # Telegram user ids (not chat ids)
 *     token: <random-secret>      # bearer for POST file / GET turn
 */
export interface TelegramConfig {
	botToken: string;
	allowUserIds: number[];
	/** Shared bearer secret for the two bridge routes; '' when unset (guards fail CLOSED). */
	token: string;
}

export const DEFAULT_TELEGRAM_CONFIG: TelegramConfig = { botToken: '', allowUserIds: [], token: '' };

/** Parse the file once; null on missing/unreadable/invalid YAML. */
function parseTelegramSection(configPath?: string): unknown {
	const path = insightConfigPath(configPath);
	try {
		return parseYamlSettings(readFileSync(path, 'utf-8'))?.telegram;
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

export function resolveTelegramConfig(raw: unknown): TelegramConfig {
	const rec = isConfigRecord(raw) ? raw : {};
	return {
		botToken: nonEmptyString(rec.botToken),
		allowUserIds: coerceIds(rec.allowUserIds),
		token: nonEmptyString(rec.token)
	};
}

/** Read the `telegram` section; no cache — operator edits are visible on the next read. */
export function readTelegramConfig(configPath?: string): TelegramConfig {
	return resolveTelegramConfig(parseTelegramSection(configPath));
}
