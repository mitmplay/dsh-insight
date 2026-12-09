/**
 * settings-edit — ADR-0105 D4/D5: text in, text out. Adds, re-pairs or removes ONE entry of
 * `whatsapp.bots[]` in ~/.dsi/settings.yaml and hands back the new file text. Pure: no fs,
 * no env, no clock — the face (floor-cli.ts) does the backup, the temp file and the rename.
 *
 * Rules: everything outside the edited entry survives byte for byte (comments, key order,
 * quote style — yaml keeps the source tokens); a flat `whatsapp:` block is lifted into
 * `bots: [{ name: whatsapp, … }]` the first time an entry is added, its keys in their existing
 * order; `allowJids` is written as quoted strings (today's style); the last removal leaves
 * `bots: []`; removing `whatsapp` while the section is still flat is refused by sentence.
 */
import { isMap, isSeq, parseDocument, Scalar, YAMLMap, YAMLSeq, type Document, type Document as ParsedDocument } from 'yaml';
import { BOT_NAME_RE, readWhatsAppBots } from '@deepseek-insight/chat-bridge/bots-config.ts';

export const FLAT_BOT_NAME = 'whatsapp';

/** The refusal sentence of removing the section's only, still-flat bot. */
export const FLAT_REMOVE_REFUSAL = "unpair the section's only bot by removing the whatsapp: block by hand";

/** The keys of a bot entry that the flat block may carry, in the order the flat block has them. */
const BOT_KEYS = ['allowJids', 'allowGroups', 'agentPreset', 'cwd'] as const;

export interface WhatsAppBotInput {
	name: string;
	/** Digits-only numbers; written as quoted strings. */
	allowJids?: string[];
	agentPreset?: string;
	/** Left exactly as it was for an existing bot; false for a new one. */
	allowGroups?: boolean;
}

export interface DeclaredFromText {
	names: string[];
	/** true when `bots` is absent and the flat block stands for the one bot whatsapp. */
	lifted: boolean;
}

/** The `whatsapp:` mapping node, or undefined when the section is absent (or is not a mapping). */
function whatsAppMap(doc: Document): YAMLMap | undefined {
	const node: unknown = doc.get('whatsapp', true);
	return isMap(node) ? (node as unknown as YAMLMap) : undefined;
}

function flatHasBotKeys(wa: YAMLMap): boolean {
	return BOT_KEYS.some((k) => wa.has(k));
}

/** The declared names in the file text, and whether they come from the lifted flat block. */
export function readWhatsAppBotsFromText(text: string): DeclaredFromText {
	const doc = parseDocument(text);
	const wa = whatsAppMap(doc);
	if (wa === undefined || (!wa.has('bots') && !flatHasBotKeys(wa))) return { names: [], lifted: false };
	const bots = readWhatsAppBots((doc.toJS() ?? {}) as Record<string, unknown>);
	return { names: bots.map((b) => b.name), lifted: !wa.has('bots') };
}

/** The indentation the file already uses (its first indented line); 2 when none. */
function indentOf(text: string): number {
	const m = /^( +)\S/m.exec(text);
	return m?.[1]?.length ?? 2;
}

function quoted(value: string): Scalar {
	const s = new Scalar(value);
	s.type = 'QUOTE_DOUBLE';
	return s;
}

/** A new bot entry: name, allowJids (quoted), allowGroups — always present, false unless said otherwise. */
function newEntry(input: WhatsAppBotInput): YAMLMap {
	const m = new YAMLMap();
	m.set('name', input.name);
	if (input.allowJids !== undefined) {
		const seq = new YAMLSeq();
		for (const j of input.allowJids) seq.add(quoted(j));
		m.set('allowJids', seq);
	}
	m.set('allowGroups', input.allowGroups ?? false);
	if (input.agentPreset !== undefined) m.set('agentPreset', input.agentPreset);
	return m;
}

function assertName(name: string): void {
	if (!BOT_NAME_RE.test(name)) {
		throw new Error(`bot name must match ${BOT_NAME_RE.source} (got ${JSON.stringify(name)}) — it becomes a file name and an argv token`);
	}
}

/** Turn the flat block into `bots: [{ name: whatsapp, <its keys in their order> }]`. */
function liftFlat(wa: YAMLMap): YAMLSeq {
	const entry = new YAMLMap();
	entry.set('name', FLAT_BOT_NAME);
	// the flat block's OWN key order, each the SAME node: comment and quote style ride along
	const carried = wa.items.filter((pair) => BOT_KEYS.includes(String(pair.key) as (typeof BOT_KEYS)[number]));
	for (const pair of carried) entry.set(pair.key as string, pair.value);
	for (const pair of carried) wa.delete(pair.key as string);
	const seq = new YAMLSeq();
	seq.add(entry);
	wa.set('bots', seq);
	return seq;
}

function entryNamed(seq: YAMLSeq, name: string): YAMLMap | undefined {
	for (const item of seq.items) {
		if (isMap(item) && item.get('name') === name) return item as unknown as YAMLMap;
	}
	return undefined;
}

function botsSeq(wa: YAMLMap): YAMLSeq | undefined {
	const node: unknown = wa.get('bots', true);
	if (node === undefined || node === null) return undefined;
	if (!isSeq(node)) throw new Error('whatsapp.bots must be a list');
	return node as unknown as YAMLSeq;
}

/** Where the top-level `whatsapp:` section starts and ends in a text: its own line up to the next top-level key (or the end). */
function sectionRange(text: string): { start: number; end: number } | null {
	const m = /^whatsapp:[ \t]*\r?\n/m.exec(text);
	if (!m || m.index === undefined) return null;
	const rest = text.slice(m.index + m[0].length);
	const next = /^[^\s#][^\n]*:(\s|$)/m.exec(rest);
	return { start: m.index, end: m.index + m[0].length + (next?.index ?? rest.length) };
}

function toString(doc: ParsedDocument, text: string): string {
	// lineWidth 0: never re-wrap a long value the operator wrote on one line.
	const full = doc.toString({ indent: indentOf(text), lineWidth: 0 });
	// Only the whatsapp: section is replaced; everything before and after it is the operator's own bytes.
	const before = sectionRange(text);
	if (before === null) {
		const added = sectionRange(full);
		if (added === null) return full;
		return (text.length > 0 && !text.endsWith('\n') ? text + '\n' : text) + full.slice(added.start);
	}
	const after = sectionRange(full);
	if (after === null) return full;
	return text.slice(0, before.start) + full.slice(after.start, after.end) + text.slice(before.end);
}

/**
 * Add a bot, or re-pair one that is declared but has no pairing: the entry is written FIRST
 * (ADR-0105 D4). An existing entry changes only the keys given; a call that gives none leaves
 * its text unchanged. Nothing here is rolled back when no scan comes.
 */
export function upsertWhatsAppBot(text: string, input: WhatsAppBotInput): string {
	assertName(input.name);
	const doc = parseDocument(text);
	let wa = whatsAppMap(doc);
	if (wa === undefined) {
		wa = new YAMLMap();
		doc.set('whatsapp', wa); // created at the end of the document
	}
	let seq = botsSeq(wa);
	if (seq === undefined) seq = flatHasBotKeys(wa) ? liftFlat(wa) : (wa.set('bots', new YAMLSeq()), botsSeq(wa)!);
	const existing = entryNamed(seq, input.name);
	if (existing === undefined) {
		if (seq.items.length >= 7) throw new Error('the floor is full — seven WhatsApp bots per floor (ADR-0105 D2)');
		seq.add(newEntry(input));
		return toString(doc, text);
	}
	// re-pair: only the keys given change
	if (input.allowJids !== undefined) {
		const jids = new YAMLSeq();
		for (const j of input.allowJids) jids.add(quoted(j));
		existing.set('allowJids', jids);
	}
	if (input.agentPreset !== undefined) existing.set('agentPreset', input.agentPreset);
	if (input.allowGroups !== undefined) existing.set('allowGroups', input.allowGroups);
	return toString(doc, text);
}

/** `upsertWhatsAppBot` for a name that must NOT exist yet — the face's add path. */
export function addWhatsAppBot(text: string, input: WhatsAppBotInput): string {
	if (readWhatsAppBotsFromText(text).names.includes(input.name)) {
		throw new Error(`bot ${input.name} is already declared — /dsi-whatsapp --pair --bot ${input.name} re-pairs it (ADR-0105 D4)`);
	}
	return upsertWhatsAppBot(text, input);
}

/** Remove one entry. The last one leaves `bots: []`. Removing whatsapp while flat is refused by sentence. */
export function removeWhatsAppBot(text: string, name: string): string {
	assertName(name);
	const doc = parseDocument(text);
	const wa = whatsAppMap(doc);
	if (wa === undefined) throw new Error('no whatsapp: section — nothing to remove');
	const seq = botsSeq(wa);
	if (seq === undefined) {
		if (name === FLAT_BOT_NAME && flatHasBotKeys(wa)) throw new Error(FLAT_REMOVE_REFUSAL);
		throw new Error(`no bot named "${name}" — nothing to remove`);
	}
	const idx = seq.items.findIndex((item) => isMap(item) && item.get('name') === name);
	if (idx < 0) throw new Error(`no bot named "${name}" — nothing to remove`);
	seq.delete(idx);
	return toString(doc, text);
}
