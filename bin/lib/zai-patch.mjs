// The --zai bootstrap: add the GLM (Z.AI) provider and the default model to
// the ACTIVE dsh profile's Cordis patch file (~/.dsh/profiles/<profile>/
// cordis.patch.yml) — the file the host actually composes entry config from.
// The legacy flat ~/.dsh/settings.yaml was imported once and tombstoned as
// settings.yaml.imported by dsh-settings (ADR: The Packaged Insight 2026-09-11,
// amendment 2026-11-03, D7-D10), so writing it again only bought a re-import
// round-trip per boot. Idempotent — existing entries always win: only MISSING
// keys are added, the operator's other patch entries are never touched.
// Throws ZaiPatchError on an unparsable/non-array patch file; the bin wiring
// turns that into exit 65 (same fail-loud contract as before).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import Y from 'yaml';
import { harnessJoin } from '@deepseek-insight/chat-bridge/home.js';
import { parsePatchDocument } from './cordis-dialect.mjs';

const { YAMLSeq, YAMLMap } = Y;

export class ZaiPatchError extends Error {}

export const ZAI_PROVIDER = {
	providers: {
		zai: {
			apiKeyEnv: 'ZAI_API_KEY',
			api: 'openai-completions',
			baseURL: 'https://api.z.ai/api/coding/paas/v4',
			compat: { thinkingFormat: 'zai' },
			models: [
				{ id: 'glm-4.7' },
				{ id: 'glm-5-turbo' },
				{ id: 'glm-5.1' },
				{ id: 'glm-5.2' },
				{
					id: 'glm-5.3',
					name: 'GLM-5.3',
					contextWindow: 1000000,
					maxTokens: 131072,
					input: ['text'],
				},
				{
					id: 'glm-5.3-flash',
					name: 'GLM-5.3-Flash',
					contextWindow: 1000000,
					maxTokens: 131072,
					input: ['text', 'image'],
				},
				{
					id: 'glm-5.4',
					name: 'GLM-5.4',
					contextWindow: 1000000,
					maxTokens: 131072,
					input: ['text', 'image'],
					// glm-5.4 is not yet in pi-ai's installed zai catalog: without this
					// flag the requested reasoning effort is silently dropped and the
					// server defaults to its heaviest thinking level.
					compat: { supportsReasoningEffort: true },
					// Cap the thinking phase: medium thinks at low, high at medium;
					// undeclared levels (minimal, xhigh, max) are pinned unsupported.
					reasoningEfforts: {
						off: null,
						low: 'low',
						medium: 'low',
						high: 'medium',
					},
				},
			],
		},
	},
};

export const ZAI_DEFAULT_MODEL = { provider: 'zai', model: 'glm-5.4' };

const LLM_ENTRY_NAME = '@deepseek-ai/dsh-llm-pi-ai';
const MODEL_ENTRY_NAME = '@deepseek-ai/dsh-agent-default-model';

/** Resolve the patch file the bootstrap writes: DSH_PATCH_PATH override,
 *  else the active profile's cordis.patch.yml (DSH_PROFILE, default web). */
export function zaiPatchPath() {
	if (process.env.DSH_PATCH_PATH !== undefined) return process.env.DSH_PATCH_PATH;
	const profile = process.env.DSH_PROFILE ?? 'web';
	// ADR-0141 D2 — the profile patch lives under the slot's ~/.dsh-k.
	return harnessJoin('profiles', profile, 'cordis.patch.yml');
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Add the ZAI provider and default model as patch entries when absent.
 *  Returns { added, path } — added lists the dotted keys newly written.
 *  @param {string | undefined} target explicit patch path (tests); default zaiPatchPath() */
export function addZaiProvider(target = zaiPatchPath()) {
	// Read the file as a DOCUMENT in Include's dialect (D11/D12): the tree keeps
	// every tag, quote and comment the operator wrote — including tags DSI has
	// not met — and only the nodes DSI owns are edited in place. Never re-print
	// the values: the value path normalises the whole file on every write.
	let doc;
	if (existsSync(target)) {
		doc = parsePatchDocument(readFileSync(target, 'utf-8'));
		if (doc.errors.length > 0) {
			const message = /** @type {any} */ (doc.errors[0])?.message ?? doc.errors[0];
			throw new ZaiPatchError(`cannot parse ${target}: ${message}`);
		}
		// An empty file or one holding only comments parses to null contents:
		// treat it as an empty sequence and add both entries.
		if (doc.contents === null) doc.contents = new YAMLSeq();
		if (!(doc.contents instanceof YAMLSeq) || doc.contents.items.some((row) => !(row instanceof YAMLMap))) {
			throw new ZaiPatchError(`${target} is not a Cordis patch array of entries`);
		}
	} else {
		doc = parsePatchDocument('');
		doc.contents = new YAMLSeq();
	}
	// Narrowed above at runtime: a YAMLSeq whose every item is a YAMLMap.
	const seq = /** @type {InstanceType<typeof YAMLSeq<InstanceType<typeof YAMLMap>>>} */ (doc.contents);

	const added = [];

	// Idempotence reads (D10) are value-level: the operator's entry wins.
	const entries = /** @type {{ id?: unknown; config?: unknown }[]} */ (doc.toJS());

	// llm-pi-ai — create the entry when absent, merge zai when its provider map lacks it.
	let llmNode = seq.items.find((row) => row.get('id') === 'llm-pi-ai');
	if (!llmNode) {
		// createNode per add: a fresh node each time, so a shared value object
		// never prints an anchor/alias, and the item is a real YAMLMap for setIn.
		seq.add(doc.createNode({ id: 'llm-pi-ai', name: LLM_ENTRY_NAME, config: {} }));
		llmNode = seq.items[seq.items.length - 1];
	}
	const llm = entries.find((row) => row.id === 'llm-pi-ai');
	const zaiPresent = isRecord(llm) && isRecord(llm.config) && isRecord(llm.config.providers) && isRecord(llm.config.providers.zai);
	if (!zaiPresent) {
		llmNode.setIn(['config', 'providers', 'zai'], ZAI_PROVIDER.providers.zai);
		added.push('llm-pi-ai.providers.zai');
	}
	// agent-default-model — the entry IS the setting; absent means unset.
	if (!entries.some((row) => row.id === 'agent-default-model')) {
		seq.add(doc.createNode({ id: 'agent-default-model', name: MODEL_ENTRY_NAME, config: ZAI_DEFAULT_MODEL }));
		added.push('agent-default-model');
	}

	if (added.length === 0) {
		return { added, path: target };
	}

	mkdirSync(path.dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.tmp`;
	writeFileSync(temp, doc.toString().replace(/\n*$/, '\n'), 'utf-8');
	renameSync(temp, target);
	return { added, path: target };
}
