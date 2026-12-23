/** ADR-0109 D3: the package ships the template clean and whole. ADR-0111 D1/D4/D7: it also ships the bot blueprints. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';

import { afterEach, describe, expect, it } from 'vitest';

import { CORDIS_YAML_OPTIONS } from '../../bin/lib/cordis-dialect.mjs';
import { clean, EXPECTED, isSidecar, verify } from '../../scripts/template-pack-gate.mjs';

const real = join(import.meta.dirname, '..', '..', 'template');
let scratch: string | undefined;

/** A scratch copy of the real template/, so the real one is never dirtied. */
function copyOfReal() {
	scratch = mkdtempSync(join(tmpdir(), 'dsi-pack-gate-'));
	const template = join(scratch, 'template');
	// a dev machine may leave gitignored sqlite sidecars (-shm/-wal) in the real
	// template/ — they are what clean() removes, so start every copy from the
	// shipped baseline instead of whatever the local run left behind
	clean(real);
	cpSync(real, template, { recursive: true });
	return template;
}

function files(dir: string, prefix = ''): string[] {
	return readdirSync(dir, { withFileTypes: true })
		.flatMap((entry) =>
			entry.isDirectory()
				? files(join(dir, entry.name), `${prefix}${entry.name}/`)
				: [`${prefix}${entry.name}`]
		)
		.sort();
}

const shippedOf = () => [...EXPECTED].sort();

afterEach(() => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	scratch = undefined;
});

describe('template-pack-gate', () => {
	it('EXPECTED is the eight template files of ADR-0109 plus the blueprint and dispatch files of ADR-0111 plus the read-fence bundle (ADR-0127)', () => {
		expect([...EXPECTED].sort()).toEqual([
			'bot-presets/blueprints.json',
			'bot-presets/cordis.patch.yml',
			'bot-presets/markers/coder-marker/SKILL.md',
			'bot-presets/markers/ops-marker/SKILL.md',
			'bot-presets/markers/std-marker/SKILL.md',
			'bot-presets/package.json',
			'dsh-fs-read-guard/README.md',
			'dsh-fs-read-guard/cordis.patch.yml',
			'dsh-fs-read-guard/package.json',
			'dsh-fs-read-guard/src/fence.js',
			'dsh-fs-read-guard/src/index.js',
			'dsh-fs-read-guard/src/refusal.js',
			'dsh-fs-read-guard/src/roots.js',
			'dsi-preset/a2a.sqlite',
			'dsi-preset/config.json',
			'dsi-preset/prompts.sqlite',
			'dsi-preset/resources/plugins-reff.md',
			'dsi-preset/resources/skills-reff.md',
			'dsi-preset/settings.yaml',
			'local-chat-preset/cordis.patch.yml',
			'local-chat-preset/package.json',
			'tool-dispatch/cordis.patch.yml',
			'tool-dispatch/package.json',
			'tool-dispatch/src/host.js',
			'tool-dispatch/src/index.js',
			'tool-dispatch/src/peers.js',
			'tool-dispatch/src/protocol.js'
		]);
	});

	it('isSidecar names -shm and .sqlite-wal only', () => {
		expect(isSidecar('prompts.sqlite-shm')).toBe(true);
		expect(isSidecar('x.sqlite-wal')).toBe(true);
		expect(isSidecar('prompts.sqlite')).toBe(false);
		expect(isSidecar('.DS_Store')).toBe(false);
	});

	it('the real template/ verifies clean once local sqlite sidecars are swept, and clean has nothing left to do', () => {
		const shipped = [...EXPECTED].sort();
		// a dev machine may leave gitignored -shm/-wal sidecars next to prompts.sqlite; the
		// sweep removes only those, so the shipped set is intact before and after
		clean(real);
		expect(files(real)).toEqual(shipped);
		expect(verify(real)).toEqual([]);
		expect(clean(real)).toEqual([]);
		expect(files(real)).toEqual(shipped);
	});

	it('clean removes sidecars only; verify names them before and is [] after', () => {
		const template = copyOfReal();
		mkdirSync(join(template, '.dsi'));
		const sidecars = ['dsi-preset/prompts.sqlite-wal', 'dsi-preset/x.sqlite-shm', '.dsi/prompts.sqlite-shm'];
		for (const extra of [...sidecars, 'dsi-preset/.DS_Store']) writeFileSync(join(template, extra), '');

		expect(verify(template)).toEqual([...sidecars, 'dsi-preset/.DS_Store'].sort());

		expect(clean(template).sort()).toEqual([...sidecars].sort());
		expect(files(template)).toEqual([...shippedOf(), 'dsi-preset/.DS_Store'].sort()); // exactly the three, nothing else

		rmSync(join(template, 'dsi-preset', '.DS_Store'));
		expect(verify(template)).toEqual([]);
	});

	it('a missing expected file is named by verify', () => {
		const template = copyOfReal();
		rmSync(join(template, 'dsi-preset', 'settings.yaml'));
		expect(verify(template)).toEqual(['dsi-preset/settings.yaml']);
	});

	it('an unexpected non-sidecar file is named by verify and NOT removed by clean', () => {
		const template = copyOfReal();
		writeFileSync(join(template, '.DS_Store'), 'finder');
		expect(verify(template)).toEqual(['.DS_Store']);
		expect(clean(template)).toEqual([]);
		expect(readFileSync(join(template, '.DS_Store'), 'utf-8')).toBe('finder');
	});
});

/** ADR-0111 1.2-T / 1.3-T — the shipped blueprints against their manifest. */
describe('template bot-presets — the Blueprint Shelf (ADR-0111)', () => {
	type Skill = { name: string; source: 'package' | 'global' | 'marker'; packageDir?: string };
	type Bundle = { name: string; dir: string; required?: string[]; advisory?: string[] };
	const manifest = JSON.parse(readFileSync(join(real, 'bot-presets', 'blueprints.json'), 'utf-8')) as {
		bundles: Bundle[];
		skills: Record<string, Skill[]>;
	};
	const repo = join(real, '..');
	const rowsOf = (dir: string) =>
		// a patch file is a list of loader entries; `- insert: […]` is the one the shipped bundles use
		(({ insert, ...rest }) => ({ insert, ...rest }))(parse(readFileSync(join(real, dir, 'cordis.patch.yml'), 'utf-8'), CORDIS_YAML_OPTIONS)[0]) as {
			insert?: { id?: string; name?: string; config?: { id?: string; order?: number; plugins?: { id: string; config?: Record<string, unknown> }[]; [key: string]: unknown } }[];
		};
	const blueprintRows = () => (rowsOf('bot-presets').insert ?? []).filter((row) => row.config?.id?.startsWith('bot-'));

	it('the manifest names the four shipped bundles, by the package name each carries: the read fence first, dispatch second (ADR-0127, RCA 2026-12-10)', () => {
		expect(manifest.bundles.map((bundle) => bundle.dir)).toEqual(['dsh-fs-read-guard', 'tool-dispatch', 'bot-presets', 'local-chat-preset']);
		for (const bundle of manifest.bundles) {
			const pkg = JSON.parse(readFileSync(join(real, bundle.dir, 'package.json'), 'utf-8')) as { name: string; dsh?: { bundle?: unknown } };
			expect(pkg.name).toBe(bundle.name);
			expect(pkg.dsh?.bundle).toBeDefined(); // dsh mounts it as a bundle and records the entry in the profile itself
		}
	});

	it('the read-fence bundle is a prerequisite: listed first, no preset of its own, two declared peers, the sanctioned swap, plain JavaScript (ADR-0128)', () => {
		expect(manifest.bundles[0]).toEqual({ name: '@local/dsh-fs-read-guard', dir: 'dsh-fs-read-guard' });
		const pkg = JSON.parse(readFileSync(join(real, 'dsh-fs-read-guard', 'package.json'), 'utf-8')) as { name: string; files: string[]; scripts?: Record<string, string>; dependencies?: unknown; peerDependencies: Record<string, string> };
		expect(pkg.name).toBe('@local/dsh-fs-read-guard');
		expect(pkg.dependencies ?? {}).toEqual({}); // no runtime dependency: the peers come from the running dsh installation
		expect(Object.keys(pkg.peerDependencies).sort()).toEqual(['@deepseek-ai/dsh-fs', '@deepseek-ai/dsh-fs-sandbox']); // the backend and the error; the temp-area derivation went with tempRoots (ADR-0128)
		expect(pkg.scripts ?? {}).toEqual({}); // no build step
		const shipped = files(join(real, 'dsh-fs-read-guard')).map((rel) => rel.split('/').slice(0, 1)[0]);
		expect([...new Set(shipped)].sort()).toEqual([...pkg.files].sort());
		// the sanctioned swap: base row disabled by id with its name as the guard, the fence inserted (Completion Notes §0.7)
		const rows = parse(readFileSync(join(real, 'dsh-fs-read-guard', 'cordis.patch.yml'), 'utf-8'), CORDIS_YAML_OPTIONS) as { id?: string; name?: string; disabled?: boolean; insert?: { id: string; name: string }[] }[];
		expect(rows[0]).toEqual({ id: 'fs-sandbox', name: '@deepseek-ai/dsh-fs-sandbox', disabled: true });
		expect(rows[1]?.insert?.map((row) => [row.id, row.name])).toEqual([['fs-read-fence', '@local/dsh-fs-read-guard']]);
		// only index.js binds the peers; the other sources import node built-ins and their own files
		for (const file of readdirSync(join(real, 'dsh-fs-read-guard', 'src'))) {
			for (const match of readFileSync(join(real, 'dsh-fs-read-guard', 'src', file), 'utf-8').matchAll(/from\s+'([^']+)'/g)) {
				const own = match[1]!.startsWith('node:') || match[1]!.startsWith('./');
				const peer = file === 'index.js' && match[1]! in pkg.peerDependencies;
				expect(own || peer, `${file} imports ${match[1]}`).toBe(true);
			}
		}
	});

	it('the dispatch bundle is a prerequisite: listed second, no preset of its own, an empty overlay, plain JavaScript (RCA 2026-12-10)', () => {
		expect(manifest.bundles[1]).toEqual({ name: '@local/dsh-tool-dispatch', dir: 'tool-dispatch' });
		const pkg = JSON.parse(readFileSync(join(real, 'tool-dispatch', 'package.json'), 'utf-8')) as { name: string; files: string[]; scripts?: Record<string, string>; dependencies?: unknown; devDependencies?: unknown };
		expect(pkg.name).toBe('@local/dsh-tool-dispatch');
		expect(pkg.dependencies ?? {}).toEqual({}); // no runtime dependency
		expect(Object.keys(pkg.scripts ?? {})).toEqual(['test']); // no build step
		// it ships exactly what its own files list names
		const shipped = files(join(real, 'tool-dispatch')).map((rel) => rel.split('/').slice(0, 1)[0]);
		expect([...new Set(shipped)].sort()).toEqual([...pkg.files].sort());
		// its overlay adds no row: installing it only makes the package resolvable for the bot-ops row
		expect((rowsOf('tool-dispatch') as { insert?: unknown }).insert).toEqual([]);
		// its sources import node built-ins and their own files, nothing else
		for (const file of readdirSync(join(real, 'tool-dispatch', 'src'))) {
			for (const match of readFileSync(join(real, 'tool-dispatch', 'src', file), 'utf-8').matchAll(/from\s+'([^']+)'/g)) {
				expect(match[1]!.startsWith('node:') || match[1]!.startsWith('./'), `${file} imports ${match[1]}`).toBe(true);
			}
		}
	});

	it('a shipped bundle is self-contained: every plugin a shipped row names is dsh\'s own or a bundle the manifest ships (RCA 2026-12-10)', () => {
		/** every `name: '@…'` in a parsed patch, at any depth */
		const pluginNames = (value: unknown, out = new Set<string>()): Set<string> => {
			if (Array.isArray(value)) value.forEach((item) => pluginNames(item, out));
			else if (value !== null && typeof value === 'object') {
				for (const [key, item] of Object.entries(value)) {
					if (key === 'name' && typeof item === 'string' && item.startsWith('@')) out.add(item);
					else pluginNames(item, out);
				}
			}
			return out;
		};
		const names = new Set(manifest.bundles.map((bundle) => bundle.name));
		for (const bundle of manifest.bundles) {
			const pkg = JSON.parse(readFileSync(join(real, bundle.dir, 'package.json'), 'utf-8')) as { dependencies?: Record<string, string> };
			for (const plugin of pluginNames(rowsOf(bundle.dir))) {
				if (plugin.startsWith('@deepseek-ai/')) continue; // ships inside dsh itself
				expect(names.has(plugin) || pkg.dependencies?.[plugin] !== undefined, `${bundle.dir} names ${plugin}, which nothing ships`).toBe(true);
			}
		}
		// the row that left bot-ops broken on a clean machine
		expect(pluginNames(rowsOf('bot-presets'))).toContain('@local/dsh-tool-dispatch');
	});

	it('every required and advisory id is a row of its own bundle', () => {
		for (const bundle of manifest.bundles) {
			const ids = (rowsOf(bundle.dir).insert ?? []).map((row) => row.config?.id);
			for (const id of [...(bundle.required ?? []), ...(bundle.advisory ?? [])]) expect(ids).toContain(id);
		}
	});

	it('the three blueprint rows keep order 21, 22, 23 and seal only their own folder', () => {
		const byId = new Map(blueprintRows().map((row) => [row.config?.id, row.config]));
		expect(byId.size).toBe(3);
		expect(byId.get('bot-ops')?.order).toBe(21);
		expect(byId.get('bot-coder')?.order).toBe(22);
		expect(byId.get('bot-std')?.order).toBe(23);
		for (const [id, config] of byId) {
			const seal = config?.plugins?.find((plugin) => plugin.id === 'skill-filesystem')?.config as { includeDefaultRoots?: boolean; customSkillDirs?: string[] };
			expect(seal?.includeDefaultRoots).toBe(false);
			// fact 10: the folder is the whole seal — one entry, a `!!js` that joins ~/.dsi/skills/<blueprint>
			expect(seal?.customSkillDirs).toHaveLength(1);
			expect((seal?.customSkillDirs?.[0] as { __jsExpr?: string } | undefined)?.__jsExpr).toBe(
				"process.getBuiltinModule('node:path').join(process.env.DSI_HOME ?? process.getBuiltinModule('node:os').homedir(), '.dsi', 'skills', '" + id + "')" // ADR-0141 D6: the floor's DSI_HOME first, ~/.dsi is the bare-boot fallback
			);
		}
	});

	it('every package skill exists in the repo, in the folder the manifest names, with a SKILL.md', () => {
		for (const skills of Object.values(manifest.skills)) {
			for (const skill of skills) {
				if (skill.source !== 'package') continue;
				expect(['.agents/skills', 'skills']).toContain(skill.packageDir);
				expect(existsSync(join(repo, skill.packageDir!, skill.name, 'SKILL.md'))).toBe(true);
			}
		}
	});

	it('every marker exists under template/bot-presets/markers, one per blueprint, and no extra ships', () => {
		const markers = Object.values(manifest.skills).flat().filter((skill) => skill.source === 'marker');
		expect(markers).toHaveLength(3);
		for (const [blueprint, skills] of Object.entries(manifest.skills)) {
			const own = skills.filter((skill) => skill.source === 'marker');
			expect(own).toHaveLength(1);
			expect(existsSync(join(real, 'bot-presets', 'markers', own[0]!.name, 'SKILL.md'))).toBe(true);
			expect(blueprint).toMatch(/^bot-(std|ops|coder)$/);
		}
		const listed = new Set(markers.map((marker) => marker.name));
		expect(readdirSync(join(real, 'bot-presets', 'markers')).every((name) => listed.has(name))).toBe(true);
	});

	it('exactly two skills are global (brainstorming, bro); the three lists hold the 19 sealed entries', () => {
		const all = Object.values(manifest.skills).flat();
		expect(Object.keys(manifest.skills).sort()).toEqual(['bot-coder', 'bot-ops', 'bot-std']);
		expect(all).toHaveLength(19); // 18 + notebook (ADR-0133 D8)
		expect([...new Set(all.filter((skill) => skill.source === 'global').map((skill) => skill.name))].sort()).toEqual(['brainstorming', 'bro']);
		expect(all.filter((skill) => skill.source === 'package')).toHaveLength(12); // 10 shipped skills, browse-url in all three (+ notebook, ADR-0133 D8)
		expect(all.filter((skill) => skill.source === 'global')).toHaveLength(4); // 2 skills, each sealed by two blueprints
		expect(all.filter((skill) => skill.source === 'marker')).toHaveLength(3);
		for (const skills of Object.values(manifest.skills)) expect(new Set(skills.map((skill) => skill.name)).size).toBe(skills.length);
	});

	it('no shipped row names an operator home directory (ADR-0111 D7)', () => {
		for (const bundle of manifest.bundles) {
			const text = readFileSync(join(real, bundle.dir, 'cordis.patch.yml'), 'utf-8');
			expect(text).not.toMatch(/\/Users\//);
			expect(text).not.toMatch(/\/home\/[^/\s]+\//);
		}
	});

	it('the local-chat browse command is an on-the-machine expression, and the row still parses in the dialect', () => {
		const text = readFileSync(join(real, 'local-chat-preset', 'cordis.patch.yml'), 'utf-8');
		expect(text.match(/^\s*command: (.+)$/m)?.[1]).toBe("!!js process.env.DSI_BROWSE || 'browse'");
		const browse = rowsOf('local-chat-preset').insert?.[0]?.config?.plugins?.find((plugin) => plugin.id === 'mcp-browse')?.config;
		// the dialect keeps an expression as its marker object; a reader that does not know the tag collapses it to a bare string
		expect(browse?.command).toEqual({ __jsExpr: "process.env.DSI_BROWSE || 'browse'" });
		expect(browse?.cwd).toEqual({ __jsExpr: 'process.cwd()' });
		expect(browse?.failOnStartupError).toBe(false);
	});

	it('registers the DSI Face MCP server row (mcp-server-dsi) with toolCallTimeoutMs 300000 (ADR-0122 D3, ADR-0124 D3) while keeping the 3 blueprint rows intact', () => {
		const rows = rowsOf('bot-presets').insert ?? [];
		expect(blueprintRows().map((row) => row.config?.id)).toEqual(['bot-ops', 'bot-coder', 'bot-std']);
		const dsiMcp = rows.find((row) => row.id === 'mcp-server-dsi');
		expect(dsiMcp).toBeDefined();
		expect(dsiMcp?.name).toBe('@deepseek-ai/dsh-mcp-manager/server');
		expect(dsiMcp?.config?.serverName).toBe('dsi');
		expect(dsiMcp?.config?.transport).toBe('streamable-http');
		expect(dsiMcp?.config?.toolLoading).toBe('on-demand');
		expect(dsiMcp?.config?.toolCallTimeoutMs).toBe(300000);
		expect(dsiMcp?.config?.url).toEqual({
			__jsExpr: "(process.env.DSI_UI ?? 'http://127.0.0.1:5174') + '/api/mcp'"
		});
	});
});
