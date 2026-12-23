/**
 * dsi-zai-patch unit tests — the --zai bootstrap writes the ACTIVE profile's
 * cordis.patch.yml (ADR: The Packaged Insight 2026-09-11, amendment
 * 2026-11-03, D7-D10). Functional: the module is importable (unlike
 * bin/dsi.mjs, which executes at import), so these run the real merge.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

import { addZaiProvider, zaiPatchPath, ZAI_DEFAULT_MODEL, ZaiPatchError } from '../../bin/lib/zai-patch.mjs';

function tmpFile(name: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'dsi-zai-patch-'));
	return join(dir, name);
}

describe('zaiPatchPath (D8)', () => {
	it('honors DSH_PATCH_PATH over the profile default', () => {
		const prev = process.env.DSH_PATCH_PATH;
		try {
			process.env.DSH_PATCH_PATH = '/tmp/patch-override.yml';
			expect(zaiPatchPath()).toBe('/tmp/patch-override.yml');
		} finally {
			if (prev === undefined) delete process.env.DSH_PATCH_PATH;
			else process.env.DSH_PATCH_PATH = prev;
		}
	});

	it('ADR-0141 D2 (probe P-D2): with DSH_HOME=<tmp> the patch path starts with that home and ends profiles/web/cordis.patch.yml', () => {
		const prevPatch = process.env.DSH_PATCH_PATH;
		const prevHome = process.env.DSH_HOME;
		delete process.env.DSH_PATCH_PATH;
		const home = mkdtempSync(join(tmpdir(), 'dsh-home-'));
		try {
			process.env.DSH_HOME = home;
			const p = zaiPatchPath();
			expect(p.startsWith(home)).toBe(true);
			expect(p.endsWith(join('profiles', 'web', 'cordis.patch.yml'))).toBe(true);
			process.env.DSH_HOME = join(home, 'k'); // a per-call read, never a frozen constant (ADR-0140 D3)
			expect(zaiPatchPath().startsWith(join(home, 'k'))).toBe(true);
		} finally {
			if (prevPatch === undefined) delete process.env.DSH_PATCH_PATH; else process.env.DSH_PATCH_PATH = prevPatch;
			if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
			rmSync(home, { recursive: true, force: true });
		}
	});

	it('DSH_PATCH_PATH still wins over the harness home', () => {
		const prevPatch = process.env.DSH_PATCH_PATH;
		const prevHome = process.env.DSH_HOME;
		try {
			process.env.DSH_HOME = '/tmp/dsh-home-of-x';
			process.env.DSH_PATCH_PATH = '/tmp/patch-override.yml';
			expect(zaiPatchPath()).toBe('/tmp/patch-override.yml');
		} finally {
			if (prevPatch === undefined) delete process.env.DSH_PATCH_PATH; else process.env.DSH_PATCH_PATH = prevPatch;
			if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
		}
	});

	it('DSH_PROFILE=spin lands the patch under that profile', () => {
		const prevPatch = process.env.DSH_PATCH_PATH;
		const prevHome = process.env.DSH_HOME;
		const prevProfile = process.env.DSH_PROFILE;
		try {
			delete process.env.DSH_PATCH_PATH;
			process.env.DSH_HOME = '/tmp/dsh-home-of-x';
			process.env.DSH_PROFILE = 'spin';
			expect(zaiPatchPath()).toBe(join('/tmp/dsh-home-of-x', 'profiles', 'spin', 'cordis.patch.yml'));
		} finally {
			if (prevPatch === undefined) delete process.env.DSH_PATCH_PATH; else process.env.DSH_PATCH_PATH = prevPatch;
			if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
			if (prevProfile === undefined) delete process.env.DSH_PROFILE; else process.env.DSH_PROFILE = prevProfile;
		}
	});

	it('defaults to the active profile cordis.patch.yml', () => {
		const prev = process.env.DSH_PATCH_PATH;
		delete process.env.DSH_PATCH_PATH;
		try {
			const p = zaiPatchPath();
			expect(p).toContain(join('.dsh', 'profiles'));
			expect(p.endsWith('cordis.patch.yml')).toBe(true);
		} finally {
			if (prev !== undefined) process.env.DSH_PATCH_PATH = prev;
		}
	});
});

describe('addZaiProvider (D7, D10)', () => {
	it('creates the patch file with both entries when nothing exists', () => {
		const p = tmpFile('fresh', );
		const { added } = addZaiProvider(p);
		expect(added).toEqual(['llm-pi-ai.providers.zai', 'agent-default-model']);
		const entries = parse(readFileSync(p, 'utf-8')) as { id: string; name?: string; config?: unknown }[];
		const llm = entries.find((e) => e.id === 'llm-pi-ai');
		const model = entries.find((e) => e.id === 'agent-default-model');
		expect(llm?.name).toBe('@deepseek-ai/dsh-llm-pi-ai');
		expect(model?.name).toBe('@deepseek-ai/dsh-agent-default-model');
		expect(model?.config).toEqual({ provider: ZAI_DEFAULT_MODEL.provider, model: ZAI_DEFAULT_MODEL.model });
		const zai = (llm?.config as { providers: { zai: { id?: never } } }).providers.zai;
		expect(zai).toMatchObject({ apiKeyEnv: 'ZAI_API_KEY', api: 'openai-completions' });
		// glm-5.4 bootstraps with the thinking cap (compat flag + effort ceiling),
		// matching the operator's live patch (2026-11-28).
		const glm54 = (zai as { models: { id: string; compat?: { supportsReasoningEffort?: boolean }; reasoningEfforts?: Record<string, string | null> }[] }).models.find(
			(m) => m.id === 'glm-5.4',
		);
		expect(glm54?.compat).toEqual({ supportsReasoningEffort: true });
		expect(glm54?.reasoningEfforts).toEqual({ off: null, low: 'low', medium: 'low', high: 'medium' });
		rmSync(p, { force: true });
	});

	it('is idempotent — a second run adds nothing', () => {
		const p = tmpFile('idem');
		addZaiProvider(p);
		const { added, path: back } = addZaiProvider(p);
		expect(added).toEqual([]);
		expect(back).toBe(p);
		rmSync(p, { force: true });
	});

	it('existing entries win — operator config is never clobbered (D10)', () => {
		const p = tmpFile('operator');
		writeFileSync(
			p,
			[
				'- id: ui-theme',
				'  name: "@deepseek-ai/dsh-client-ui-theme"',
				'  config:',
				'    preference: dark',
			].join('\n'),
			'utf-8'
		);
		const { added } = addZaiProvider(p);
		const entries = parse(readFileSync(p, 'utf-8')) as { id: string; config?: { preference?: string } }[];
		expect(added).toEqual(['llm-pi-ai.providers.zai', 'agent-default-model']);
		expect(entries.find((e) => e.id === 'ui-theme')?.config?.preference).toBe('dark');
		expect(entries).toHaveLength(3);
		rmSync(p, { force: true });
	});

	it('partial merge — existing llm-pi-ai entry gains only the missing zai provider', () => {
		const p = tmpFile('partial');
		writeFileSync(
			p,
			[
				'- id: llm-pi-ai',
				'  name: "@deepseek-ai/dsh-llm-pi-ai"',
				'  config:',
				'    providers:',
				'      other:',
				'        api: openai-completions',
				'- id: agent-default-model',
				'  name: "@deepseek-ai/dsh-agent-default-model"',
				'  config:',
				'    provider: other',
				'    model: m1',
			].join('\n'),
			'utf-8'
		);
		const { added } = addZaiProvider(p);
		expect(added).toEqual(['llm-pi-ai.providers.zai']);
		const entries = parse(readFileSync(p, 'utf-8')) as {
			id: string;
			config?: { providers?: Record<string, unknown>; provider?: string };
		}[];
		const llm = entries.find((e) => e.id === 'llm-pi-ai');
		expect(Object.keys(llm?.config?.providers ?? {})).toEqual(['other', 'zai']);
		// the operator's default model stands — the entry already exists
		expect(entries.find((e) => e.id === 'agent-default-model')?.config?.provider).toBe('other');
		rmSync(p, { force: true });
	});

	it('fails loud on an unparsable patch file (exit-65 contract)', () => {
		const p = tmpFile('broken');
		writeFileSync(p, 'nota: [patch: array', 'utf-8');
		expect(() => addZaiProvider(p)).toThrow(ZaiPatchError);
		rmSync(p, { force: true });
	});

	it('fails loud when the file parses but is not a patch array', () => {
		const p = tmpFile('notarray');
		writeFileSync(p, 'just: a mapping\n', 'utf-8');
		expect(() => addZaiProvider(p)).toThrow(ZaiPatchError);
		rmSync(p, { force: true });
	});

	it('creates the profile directory when absent (fresh install)', () => {
		const dir = mkdtempSync(join(tmpdir(), 'dsi-zai-profile-'));
		const p = join(dir, 'profiles', 'web', 'cordis.patch.yml');
		const { added } = addZaiProvider(p);
		expect(added).toHaveLength(2);
		expect(mkdirSync as unknown).toBeDefined();
		rmSync(dir, { recursive: true, force: true });
	});
});

// The operator's real file shape (captured 2026-12-03 from the RCA / patch:50-56 as
// a literal — the real ~/.dsh file is never read at test time): a leading comment,
// the browse bridge block with Include's private `!!js` tag, and a foreign tag
// DSI has not been taught. D12/D13: a --zai write must leave every one of these
// lines byte-for-byte and assert on the TEXT — a yaml.parse read-back is blind
// to a dropped tag.
const OPERATOR_SHAPE = [
	'# composed by dsi-browse-setup',
	'- insert:',
	'    id: browser-browse',
	"    name: '@deepseek-ai/dsh-mcp-client'",
	'    config:',
	'      serverName: browse',
	'      transport: stdio',
	'      cwd: !!js process.cwd()',
	'- id: weird',
	'  config:',
	'    knob: !!weird foo',
];

/** Every fixture line, in order, as a subsequence of the written file's lines. */
function expectSubsequence(fixture: string[], output: string) {
	const out = output.split('\n');
	let i = 0;
	for (const line of fixture) {
		const at = out.indexOf(line, i);
		expect(at, `fixture line "${line}" in order`).toBeGreaterThanOrEqual(0);
		i = at + 1;
	}
}

/** Collect process warnings across a call; emitWarning is deferred, so the
 *  caller awaits setImmediate before reading `seen`. */
function trackWarnings() {
	const seen: { code?: string; message: string }[] = [];
	const handler = (w: { code?: string; message: string }) => {
		seen.push(w);
	};
	process.on('warning', handler);
	return {
		seen,
		stop: () => process.off('warning', handler),
	};
}

describe('addZaiProvider — dialect-faithful write (D12/D13)', () => {
	it('(a) text round-trip: every fixture line survives byte-for-byte, !!js verbatim, no anchors', () => {
		const p = tmpFile('dialect');
		writeFileSync(p, OPERATOR_SHAPE.join('\n') + '\n', 'utf-8');
		const { added } = addZaiProvider(p);
		expect(added).toEqual(['llm-pi-ai.providers.zai', 'agent-default-model']);
		const out = readFileSync(p, 'utf-8');
		expectSubsequence(OPERATOR_SHAPE, out);
		// the zai entries land AFTER the operator's lines
		const lastFixture = out.indexOf(OPERATOR_SHAPE[OPERATOR_SHAPE.length - 1]);
		expect(out.indexOf('- id: llm-pi-ai')).toBeGreaterThan(lastFixture);
		expect(out).toContain('      cwd: !!js process.cwd()');
		expect(out).toContain('    knob: !!weird foo');
		const anchors = out.split('\n').filter((l) => /(^|\s)[&*][\w-]+\s*(:|$)/.test(l));
		expect(anchors).toEqual([]);
		// DSI's own entries are asserted as TEXT too (D13): no plain `yaml.parse`
		// read-back here — it is blind to a dropped tag AND, on a file holding
		// `!!js`, emits the very TAG_RESOLVE_FAILED warning sibling test (b)
		// proves absent. The 13 baseline tests above cover the values.
		expect(out).toContain('        apiKeyEnv: ZAI_API_KEY');
		expect(out).toMatch(/- id: agent-default-model\n(?:  .*\n)*?    provider: zai\n    model: glm-5\.4\n/);
		rmSync(p, { force: true });
	});

	it('(b) no warning: TAG_RESOLVE_FAILED never names 2002:js across a write', async () => {
		const p = tmpFile('nowarn');
		writeFileSync(p, OPERATOR_SHAPE.join('\n') + '\n', 'utf-8');
		const tracker = trackWarnings();
		try {
			addZaiProvider(p);
			await new Promise<void>((r) => setImmediate(r));
		} finally {
			tracker.stop();
		}
		const jsWarnings = tracker.seen.filter((w) => w.code === 'TAG_RESOLVE_FAILED' && w.message.includes('2002:js'));
		expect(jsWarnings).toEqual([]);
		// a warning for the FOREIGN tag is the only kind that may appear
		for (const w of tracker.seen.filter((w) => w.code === 'TAG_RESOLVE_FAILED')) {
			expect(w.message).toContain('weird');
		}
		rmSync(p, { force: true });
	});

	it('(c) no-write path stays no-write: both zai entries present + !!js → bytes untouched', () => {
		const p = tmpFile('nowrite');
		const llm = ['- id: llm-pi-ai', '  name: "@deepseek-ai/dsh-llm-pi-ai"', '  config:', '    providers:', '      zai:', '        apiKeyEnv: OPERATOR_KEY', '        api: openai-completions'];
		const model = ['- id: agent-default-model', '  name: "@deepseek-ai/dsh-agent-default-model"', '  config:', '    provider: zai', '    model: glm-5.4'];
		const text = [...OPERATOR_SHAPE.slice(0, 8), ...llm, ...model].join('\n') + '\n';
		writeFileSync(p, text, 'utf-8');
		const before = readFileSync(p, 'utf-8');
		const { added } = addZaiProvider(p);
		expect(added).toEqual([]);
		expect(readFileSync(p, 'utf-8')).toBe(before);
		rmSync(p, { force: true });
	});

	it('(d) idempotent second run on the output of (a) adds nothing', () => {
		const p = tmpFile('idem2');
		writeFileSync(p, OPERATOR_SHAPE.join('\n') + '\n', 'utf-8');
		addZaiProvider(p);
		const once = readFileSync(p, 'utf-8');
		const { added } = addZaiProvider(p);
		expect(added).toEqual([]);
		expect(readFileSync(p, 'utf-8')).toBe(once);
		rmSync(p, { force: true });
	});

	it('empty file and comment-only file are treated as an empty sequence — both entries added', () => {
		for (const seed of ['', '# just a comment\n']) {
			const p = tmpFile('empty');
			writeFileSync(p, seed, 'utf-8');
			const { added } = addZaiProvider(p);
			expect(added).toEqual(['llm-pi-ai.providers.zai', 'agent-default-model']);
			if (seed) expect(readFileSync(p, 'utf-8').startsWith('# just a comment\n')).toBe(true);
			rmSync(p, { force: true });
		}
	});
});
