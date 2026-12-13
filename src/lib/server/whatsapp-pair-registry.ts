/**
 * whatsapp-pair-registry — in-memory HMR-safe store for live WhatsApp QR pairing (ADR-0117 D1).
 *
 * Holds ephemeral pairing snapshots published by whatsapp-bot via POST /api/dsh/whatsapp/pair.
 * Never writes QR secrets to disk: wipes qr & modules immediately on terminal states
 * (paired / expired / error), auto-expires stale QR snapshots past expiresAt on read,
 * and evicts terminal records after a 10-minute grace TTL.
 */
import { BOT_NAME_RE } from '@deepseek-insight/chat-bridge/bots-config.js';
import type {
	WhatsAppPairPrivateMessage,
	WhatsAppPairReport,
	WhatsAppPairSnapshot,
	WhatsAppPairState
} from '@deepseek-insight/chat-bridge/dsi-client.js';

export const PAIR_GRACE_TTL_MS = 600_000;
export const DEFAULT_PAIR_WINDOW_MS = 180_000;
export const MIN_QR_MODULES = 21;
export const MAX_QR_MODULES = 177;

const VALID_STATES = new Set<WhatsAppPairState>(['qr', 'paired', 'expired', 'error']);
const VALID_PRIVATE_MODES = new Set<WhatsAppPairPrivateMessage>(['allow', 'mention', 'disabled']);
const MODULE_ROW_RE = /^[01]+$/;

export function isValidBotName(bot: string): boolean {
	return BOT_NAME_RE.test(bot);
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validateModules(raw: unknown): { ok: true; modules: string[] | null } | { ok: false; message: string } {
	if (raw === undefined || raw === null) return { ok: true, modules: null };
	if (!Array.isArray(raw)) return { ok: false, message: 'modules must be an array of row strings' };
	const n = raw.length;
	if (n < MIN_QR_MODULES || n > MAX_QR_MODULES) {
		return { ok: false, message: `modules size ${n} must be between ${MIN_QR_MODULES} and ${MAX_QR_MODULES}` };
	}
	const out: string[] = [];
	for (let i = 0; i < n; i++) {
		const row = raw[i];
		if (typeof row !== 'string' || row.length !== n || !MODULE_ROW_RE.test(row)) {
			return { ok: false, message: `modules row ${i} must be a ${n}-char string of 0 and 1` };
		}
		out.push(row);
	}
	return { ok: true, modules: out };
}

function validatePayload(
	raw: unknown
): { ok: true; report: WhatsAppPairReport; modules: string[] | null } | { ok: false; message: string } {
	if (!isRecord(raw)) return { ok: false, message: 'payload must be a JSON object' };

	const bot = raw['bot'];
	if (typeof bot !== 'string' || !isValidBotName(bot)) {
		return { ok: false, message: 'bot must be a valid bot name matching ^[a-z][a-z0-9-]{0,31}$' };
	}

	const slot = raw['slot'];
	if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > 9) {
		return { ok: false, message: 'slot must be an integer between 1 and 9' };
	}

	const state = raw['state'];
	if (typeof state !== 'string' || !VALID_STATES.has(state as WhatsAppPairState)) {
		return { ok: false, message: 'state must be one of qr, paired, expired, error' };
	}
	const typedState = state as WhatsAppPairState;

	let version: number | undefined;
	if (raw['version'] !== undefined && raw['version'] !== null) {
		if (typeof raw['version'] !== 'number' || !Number.isInteger(raw['version']) || raw['version'] < 1) {
			return { ok: false, message: 'version must be a positive integer' };
		}
		version = raw['version'];
	}

	let qr: string | undefined;
	let modules: string[] | null = null;
	let expiresAt: string | undefined;

	if (typedState === 'qr') {
		if (typeof raw['qr'] !== 'string' || raw['qr'].trim().length === 0) {
			return { ok: false, message: 'qr is required and must be a non-empty string when state is qr' };
		}
		if (version === undefined) {
			return { ok: false, message: 'version is required and must be a positive integer when state is qr' };
		}
		qr = raw['qr'];
		const modRes = validateModules(raw['modules']);
		if (!modRes.ok) return modRes;
		modules = modRes.modules;
		if (raw['expiresAt'] !== undefined && raw['expiresAt'] !== null) {
			if (typeof raw['expiresAt'] !== 'string' || Number.isNaN(Date.parse(raw['expiresAt']))) {
				return { ok: false, message: 'expiresAt must be a valid ISO timestamp' };
			}
			expiresAt = raw['expiresAt'];
		}
	}

	let number: string | undefined;
	if (raw['number'] !== undefined && raw['number'] !== null) {
		if (typeof raw['number'] !== 'string') {
			return { ok: false, message: 'number must be a string' };
		}
		const trimmed = raw['number'].trim();
		if (trimmed.length > 0) number = trimmed;
	}

	let allowCount: number | undefined;
	if (raw['allowCount'] !== undefined && raw['allowCount'] !== null) {
		if (typeof raw['allowCount'] !== 'number' || !Number.isInteger(raw['allowCount']) || raw['allowCount'] < 0) {
			return { ok: false, message: 'allowCount must be a non-negative integer' };
		}
		allowCount = raw['allowCount'];
	}

	let privateMessage: WhatsAppPairPrivateMessage | undefined;
	if (raw['privateMessage'] !== undefined && raw['privateMessage'] !== null) {
		if (typeof raw['privateMessage'] !== 'string' || !VALID_PRIVATE_MODES.has(raw['privateMessage'] as WhatsAppPairPrivateMessage)) {
			return { ok: false, message: 'privateMessage must be one of allow, mention, disabled' };
		}
		privateMessage = raw['privateMessage'] as WhatsAppPairPrivateMessage;
	}

	let wakeupBot: string | undefined;
	if (raw['wakeupBot'] !== undefined && raw['wakeupBot'] !== null) {
		if (typeof raw['wakeupBot'] !== 'string' || raw['wakeupBot'].length === 0) {
			return { ok: false, message: 'wakeupBot must be a non-empty string' };
		}
		wakeupBot = raw['wakeupBot'];
	}

	let reason: string | undefined;
	if (raw['reason'] !== undefined && raw['reason'] !== null) {
		if (typeof raw['reason'] !== 'string') {
			return { ok: false, message: 'reason must be a string' };
		}
		reason = raw['reason'];
	}

	return {
		ok: true,
		report: {
			bot,
			slot,
			state: typedState,
			...(version === undefined ? {} : { version }),
			...(qr === undefined ? {} : { qr }),
			...(modules === null ? {} : { modules }),
			...(expiresAt === undefined ? {} : { expiresAt }),
			...(number === undefined ? {} : { number }),
			...(allowCount === undefined ? {} : { allowCount }),
			...(privateMessage === undefined ? {} : { privateMessage }),
			...(wakeupBot === undefined ? {} : { wakeupBot }),
			...(reason === undefined ? {} : { reason })
		},
		modules
	};
}

interface InternalEntry {
	snapshot: WhatsAppPairSnapshot;
	updatedAtMs: number;
	terminalAtMs: number | null;
}

function cloneSnapshot(s: WhatsAppPairSnapshot): WhatsAppPairSnapshot {
	return {
		...s,
		modules: s.modules ? [...s.modules] : null
	};
}

export type PairUpsertResult =
	| { ok: true; record: WhatsAppPairSnapshot }
	| { ok: false; message: string };

export interface WhatsAppPairRegistry {
	upsert(raw: unknown): PairUpsertResult;
	get(bot: string): WhatsAppPairSnapshot | null;
	list(): WhatsAppPairSnapshot[];
	clear(): void;
}

export function createPairRegistry(now: () => number = () => Date.now()): WhatsAppPairRegistry {
	const entries = new Map<string, InternalEntry>();

	function normalizeAndEvict(nowMs: number): void {
		for (const [bot, entry] of entries) {
			if (entry.snapshot.state === 'qr' && entry.snapshot.expiresAt !== null) {
				const expMs = Date.parse(entry.snapshot.expiresAt);
				if (!Number.isNaN(expMs) && nowMs >= expMs) {
					entry.snapshot = {
						...entry.snapshot,
						state: 'expired',
						qr: null,
						modules: null,
						reason: entry.snapshot.reason ?? 'pairing QR expired'
					};
					entry.terminalAtMs = expMs;
				}
			}
			if (entry.terminalAtMs !== null && nowMs - entry.terminalAtMs >= PAIR_GRACE_TTL_MS) {
				entries.delete(bot);
			}
		}
	}

	return {
		upsert(raw: unknown): PairUpsertResult {
			const parsed = validatePayload(raw);
			if (!parsed.ok) return parsed;
			const { report, modules } = parsed;
			const nowMs = now();
			const updatedAt = new Date(nowMs).toISOString();
			const prev = entries.get(report.bot)?.snapshot;
			const isQr = report.state === 'qr';

			const snapshot: WhatsAppPairSnapshot = {
				bot: report.bot,
				slot: report.slot,
				state: report.state,
				version: isQr ? (report.version ?? null) : null,
				qr: isQr ? (report.qr ?? null) : null,
				modules: isQr && modules ? [...modules] : null,
				expiresAt: isQr ? (report.expiresAt ?? new Date(nowMs + DEFAULT_PAIR_WINDOW_MS).toISOString()) : null,
				updatedAt,
				number: isQr ? null : (report.number ?? null),
				allowCount: report.allowCount ?? prev?.allowCount ?? null,
				privateMessage: report.privateMessage ?? prev?.privateMessage ?? null,
				wakeupBot: report.wakeupBot ?? prev?.wakeupBot ?? null,
				reason: isQr ? null : (report.reason ?? null)
			};

			entries.set(report.bot, {
				snapshot,
				updatedAtMs: nowMs,
				terminalAtMs: isQr ? null : nowMs
			});
			return { ok: true, record: cloneSnapshot(snapshot) };
		},

		get(bot: string): WhatsAppPairSnapshot | null {
			normalizeAndEvict(now());
			const entry = entries.get(bot);
			return entry ? cloneSnapshot(entry.snapshot) : null;
		},

		list(): WhatsAppPairSnapshot[] {
			normalizeAndEvict(now());
			return [...entries.values()]
				.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.snapshot.bot.localeCompare(b.snapshot.bot))
				.map((e) => cloneSnapshot(e.snapshot));
		},

		clear(): void {
			entries.clear();
		}
	};
}

export function getWhatsAppPairRegistry(): WhatsAppPairRegistry {
	const g = globalThis as { __DSI_WHATSAPP_PAIR_REGISTRY__?: WhatsAppPairRegistry };
	return (g.__DSI_WHATSAPP_PAIR_REGISTRY__ ??= createPairRegistry());
}
