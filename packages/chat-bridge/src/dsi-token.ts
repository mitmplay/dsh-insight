/**
 * dsi-token — single source of truth for the shared bridge secret (`dsitoken`)
 * in `~/.dsi/settings.yaml` (ADR-0116 D1–D2).
 *
 * Pure YAML-AST transform via `yaml`'s `parseDocument` so operator comments,
 * sibling key order, and formatting survive untouched. Consumed in two spellings:
 *   - compiled `dist/dsi-token.js` (via `./dsi-token.js`) for `bin/` and `src/lib/server/`
 *   - TypeScript `src/dsi-token.ts` (via `./dsi-token.ts`, bundled by each bot) for bot CLIs
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { Document, Pair, Scalar, YAMLMap, isMap, isPair, isScalar, parseDocument } from 'yaml';

export type DsiTokenAction = 'kept' | 'migrated' | 'minted' | 'unparseable';
export type DsiTokenFileAction = DsiTokenAction | 'missing';

export interface EnsureDsiTokenResult {
	text: string;
	token: string;
	action: DsiTokenAction;
}

export interface EnsureDsiTokenFileOptions {
	generate?: () => string;
	backup?: boolean;
	log?: (line: string) => void;
	homeDir?: string;
}

export interface EnsureDsiTokenFileResult {
	action: DsiTokenFileAction;
	token: string;
	backup?: string;
}

/** Generate a 192-bit random secret (48 lowercase hex characters). */
export function generateDsiToken(): string {
	return randomBytes(24).toString('hex');
}

/** Read top-level `dsitoken` only (clean cut — never falls back to `telegram.token`). */
export function readDsiToken(doc: unknown): string {
	if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return '';
	const raw = (doc as Record<string, unknown>)['dsitoken'];
	return typeof raw === 'string' && raw.trim().length > 0 ? raw : '';
}

function nonEmptyScalarString(node: unknown): string {
	if (!isScalar(node)) return '';
	const v = node.value;
	return typeof v === 'string' && v.trim().length > 0 ? v : '';
}

function findPairIndex(map: YAMLMap<unknown, unknown>, key: string): number {
	return map.items.findIndex((item) => isPair(item) && isScalar(item.key) && item.key.value === key);
}

function stamp(d: Date): string {
	return d.toISOString().replace(/[:.]/g, '-');
}

/**
 * `home` is the BASE dir (`~`) a caller abbreviates for DISPLAY — never the DSI home, never
 * defaulted here (ADR-0140 D3: no `= homedir()` base default outside home.ts; the caller
 * that wants `~` says so).
 */
function tildePath(filePath: string, home: string | undefined): string {
	if (home && (filePath === home || filePath.startsWith(home + '/'))) {
		return '~' + filePath.slice(home.length);
	}
	return filePath;
}

/** Format the portable action notice (never contains the secret value). */
export function formatDsiTokenNotice(action: 'migrated' | 'minted', filePath: string, home?: string): string {
	const pretty = tildePath(filePath, home);
	return action === 'migrated'
		? `migrated telegram.token -> dsitoken in ${pretty}`
		: `generated dsitoken in ${pretty}`;
}

/**
 * Ensure `dsitoken` is populated in a YAML settings document while preserving comments
 * and sibling formatting (ADR-0116 D2).
 *
 * - Unparseable YAML or non-mapping non-empty root -> `{ text, token: '', action: 'unparseable' }`
 * - Non-empty top-level `dsitoken` -> `{ text, token, action: 'kept' }` (byte-identical)
 * - Absent/empty `dsitoken` + non-empty `telegram.token` -> promote to top-level `dsitoken`
 *   immediately before `telegram:` and remove `telegram.token` (`migrated`)
 * - Both absent/empty -> mint a new secret at top-level `dsitoken` immediately before `telegram:`
 *   (else before `whatsapp:`, else end of root map) and remove any empty `telegram.token` (`minted`)
 */
export function ensureDsiTokenInText(text: string, generate: () => string = generateDsiToken): EnsureDsiTokenResult {
	const doc = parseDocument(text) as unknown as Document;
	if (doc.errors.length > 0) {
		return { text, token: '', action: 'unparseable' };
	}

	let root: YAMLMap<unknown, unknown>;
	if (doc.contents === null || doc.contents === undefined) {
		root = new YAMLMap();
		doc.contents = root;
	} else if (isMap(doc.contents)) {
		root = doc.contents;
		if (root.items.length === 0 && root.flow) {
			root.flow = false;
		}
	} else {
		return { text, token: '', action: 'unparseable' };
	}

	// 1. Existing non-empty top-level dsitoken wins unconditionally (kept, zero mutation).
	const existingIdx = findPairIndex(root, 'dsitoken');
	if (existingIdx >= 0) {
		const existingPair = root.items[existingIdx];
		const existingToken = existingPair && isPair(existingPair) ? nonEmptyScalarString(existingPair.value) : '';
		if (existingToken !== '') {
			return { text, token: existingToken, action: 'kept' };
		}
	}

	// 2. Inspect legacy telegram.token for migration (or empty-key cleanup).
	let legacyToken = '';
	const telegramIdx = findPairIndex(root, 'telegram');
	if (telegramIdx >= 0) {
		const tgPair = root.items[telegramIdx];
		if (tgPair && isPair(tgPair) && isMap(tgPair.value)) {
			const legacyIdx = findPairIndex(tgPair.value, 'token');
			if (legacyIdx >= 0) {
				const legacyPair = tgPair.value.items[legacyIdx];
				if (legacyPair && isPair(legacyPair)) {
					legacyToken = nonEmptyScalarString(legacyPair.value);
				}
				tgPair.value.items.splice(legacyIdx, 1);
			}
		}
	}

	const action: 'migrated' | 'minted' = legacyToken !== '' ? 'migrated' : 'minted';
	const token = legacyToken !== '' ? legacyToken : generate();

	// 3. Place top-level dsitoken immediately before `telegram:` (else before `whatsapp:`, else end).
	const whatsappIdx = findPairIndex(root, 'whatsapp');
	const anchorIdx = telegramIdx >= 0 ? telegramIdx : whatsappIdx;

	if (existingIdx >= 0) {
		const pair = root.items[existingIdx]!;
		const oldComment = isScalar(pair.value) ? pair.value.comment : undefined;
		const nextVal = new Scalar(token);
		if (oldComment !== undefined) nextVal.comment = oldComment;
		pair.value = nextVal;

		if (anchorIdx >= 0 && existingIdx !== anchorIdx - 1) {
			root.items.splice(existingIdx, 1);
			const insertAt = existingIdx < anchorIdx ? anchorIdx - 1 : anchorIdx;
			const anchor = root.items[insertAt];
			if (anchor && isScalar(anchor.key) && anchor.key.spaceBefore && !anchor.key.commentBefore) {
				if (isScalar(pair.key) && !pair.key.spaceBefore) pair.key.spaceBefore = true;
				anchor.key.spaceBefore = false;
			}
			root.items.splice(insertAt, 0, pair);
		}
	} else {
		const keyNode = new Scalar('dsitoken');
		const pair = new Pair(keyNode, new Scalar(token));
		if (anchorIdx >= 0) {
			const anchor = root.items[anchorIdx];
			if (anchor && isScalar(anchor.key) && anchor.key.spaceBefore && !anchor.key.commentBefore) {
				keyNode.spaceBefore = true;
				anchor.key.spaceBefore = false;
			}
			root.items.splice(anchorIdx, 0, pair);
		} else {
			root.items.push(pair);
		}
	}

	return { text: doc.toString({ lineWidth: 0 }), token, action };
}

/**
 * Disk wrapper for `ensureDsiTokenInText`: atomic write with optional timestamped backup
 * and file-mode preservation. Never creates a missing file; never writes on `kept` or
 * `unparseable`; never logs the secret value.
 */
export function ensureDsiTokenFile(filePath: string, opts: EnsureDsiTokenFileOptions = {}): EnsureDsiTokenFileResult {
	if (!existsSync(filePath)) {
		return { action: 'missing', token: '' };
	}

	const before = readFileSync(filePath, 'utf8');
	const res = ensureDsiTokenInText(before, opts.generate);
	if (res.action === 'kept') {
		return { action: 'kept', token: res.token };
	}
	if (res.action === 'unparseable') {
		const pretty = tildePath(filePath, opts.homeDir);
		opts.log?.(`skipped dsitoken update — ${pretty} is not a valid YAML mapping (left untouched)`);
		return { action: 'unparseable', token: '' };
	}

	const mode = statSync(filePath).mode & 0o777;
	const backupPath = opts.backup === true ? `${filePath}.bak-${stamp(new Date())}` : undefined;
	const tmpPath = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;

	if (backupPath !== undefined) {
		copyFileSync(filePath, backupPath);
	}
	try {
		writeFileSync(tmpPath, res.text, { mode });
		chmodSync(tmpPath, mode);
		renameSync(tmpPath, filePath);
	} catch (err) {
		try {
			if (existsSync(tmpPath)) unlinkSync(tmpPath);
		} catch {
			/* best effort */
		}
		if (backupPath !== undefined) {
			try {
				if (existsSync(backupPath)) unlinkSync(backupPath);
			} catch {
				/* best effort */
			}
		}
		throw err;
	}

	opts.log?.(formatDsiTokenNotice(res.action, filePath, opts.homeDir));

	return backupPath !== undefined
		? { action: res.action, token: res.token, backup: backupPath }
		: { action: res.action, token: res.token };
}
