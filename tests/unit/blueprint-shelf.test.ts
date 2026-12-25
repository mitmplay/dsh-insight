/**
 * blueprint-shelf unit tests — ADR-0111 The Blueprint Shelf (2.1-T, 2.2-T).
 * The pure half runs on temp trees; the effects half gets an injected
 * `spawn` and a temp HOME, so the operator's real ~/.dsi, ~/.agents/skills and
 * `web` profile are never touched.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { REQUIRED_BLUEPRINTS, applySeal, blueprintsReady, ensureBlueprints, planInstalls, planSeal, readBlueprints, requiredBlueprints, verifyPresets, waitForBlueprints } from '../../bin/lib/blueprint-shelf.mjs';
import { isRecord } from '../../bin/lib/dsi-config.mjs';
import { mirrorSkills } from '../../bin/lib/mirror-skills.mjs';
import { profileHasBundle } from '../../bin/lib/ov-plugin.mjs';
import { dshLauncherCmd } from '../../bin/lib/plugin-chain.mjs';

const repo = join(import.meta.dirname, '..', '..');
const libText = readFileSync(join(repo, 'bin', 'lib', 'blueprint-shelf.mjs'), 'utf-8');
const realTemplate = join(repo, 'template');
const PKG_BOT = '@local/dsh-telegram-presets';
const PKG_CHAT = '@local/dsh-local-chat-preset';
const PKG_DISPATCH = '@local/dsh-tool-dispatch';
const PKG_FENCE = '@local/dsh-fs-read-guard';

let roots: string[] = [];
/** register a temp dir for removal after the test */
function keep<T extends string>(path: T): T {
	roots.push(path);
	return path;
}
afterEach(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
	roots = [];
	delete process.env.DSH_HOME; // the harness-home seam (ADR-0141 D2) — set by fakeHome
	delete process.env.DSI_HOME; // the desk-home seam (ADR-0136 D1) — set by fakeHome, may be inherited from the shell
});

type Skill = { name: string; source: 'package' | 'global' | 'marker'; packageDir?: string };
type Manifest = { bundles: { name: string; dir: string; required?: string[]; advisory?: string[] }[]; skills: Record<string, Skill[]> };

function manifestOf(templateRoot: string): Manifest {
	const read = readBlueprints(templateRoot);
	if (!read.ok) throw new Error(read.error);
	return read.manifest;
}

/** A miniature package on a temp dir: the real manifest and markers, the eight shipped skills (one file each). */
function fakePackage(): string {
	const root = keep(mkdtempSync(join(tmpdir(), 'bp-package-')));
	mkdirSync(join(root, 'bot-presets'), { recursive: true });
	for (const rel of ['blueprints.json', 'markers/std-marker/SKILL.md', 'markers/ops-marker/SKILL.md', 'markers/coder-marker/SKILL.md']) {
		cpSync(join(realTemplate, 'bot-presets', rel), join(root, 'bot-presets', rel), { recursive: true });
	}
	const manifest = manifestOf(root);
	for (const skill of Object.values(manifest.skills).flat()) {
		if (skill.source !== 'package') continue;
		mkdirSync(join(root, skill.packageDir!, skill.name), { recursive: true });
		writeFileSync(join(root, skill.packageDir!, skill.name, 'SKILL.md'), `---\nname: ${skill.name}\n---\nshipped\n`);
	}
	for (const bundle of manifest.bundles) {
		mkdirSync(join(root, bundle.dir), { recursive: true });
		writeFileSync(join(root, bundle.dir, 'package.json'), JSON.stringify({ name: bundle.name, dsh: { bundle: { patch: './cordis.patch.yml' } } }));
		writeFileSync(join(root, bundle.dir, 'cordis.patch.yml'), '- insert: []\n');
	}
	return root;
}

function fakeHome(shelf: string[] = []) {
	const home = keep(mkdtempSync(join(tmpdir(), 'bp-home-')));
	const agentsDir = join(home, '.agents', 'skills');
	const sealedRoot = join(home, '.dsi', 'skills');
	// ADR-0141 D2: the profile manifest is read through harnessJoin() — from the
	// HARNESS home named by DSH_HOME — no longer from the DSI-side `home` argument.
	// The fake home stands for both homes: <home>/.dsh/profiles/web is what dsh wrote.
	process.env.DSH_HOME = join(home, '.dsh');
	// ADR-0136 D1: the bundles folder and the seal are resolved through dsiHome() — a typed
	// DSI_HOME wins over the `home` argument, and a DSH session's shell inherits DSI_HOME=~/.dsi.
	process.env.DSI_HOME = join(home, '.dsi');
	for (const name of shelf) mkdirSync(join(agentsDir, name), { recursive: true });
	return { home, agentsDir, sealedRoot };
}

/** the names directly under a folder */
const names = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

describe('readBlueprints — the manifest, validated, never a throw', () => {
	it('reads the real shipped manifest', () => {
		const read = readBlueprints(realTemplate);
		expect(read.ok).toBe(true);
		if (!read.ok) return;
		expect(read.manifest.bundles.map((bundle) => [bundle.name, bundle.dir, bundle.required, bundle.advisory] as unknown[])).toEqual([
			[PKG_FENCE, 'dsh-fs-read-guard', undefined, undefined],
			[PKG_DISPATCH, 'tool-dispatch', undefined, undefined],
			[PKG_BOT, 'bot-presets', ['bot-std', 'bot-ops', 'bot-coder'], undefined],
			[PKG_CHAT, 'local-chat-preset', undefined, ['local-chat']]
		]);
		expect(Object.keys(read.manifest.skills).sort()).toEqual(['bot-coder', 'bot-ops', 'bot-std']);
	});

	it('an absent manifest is a named error, not a throw', () => {
		const read = readBlueprints(keep(mkdtempSync(join(tmpdir(), 'bp-empty-'))));
		expect(read.ok).toBe(false);
		if (read.ok) return;
		expect(read.error).toMatch(/no blueprint manifest at .*blueprints\.json/);
	});

	it('an unparseable manifest is a named error, not a throw', () => {
		const root = fakePackage();
		writeFileSync(join(root, 'bot-presets', 'blueprints.json'), '{ not json');
		const read = readBlueprints(root);
		expect(read.ok).toBe(false);
		if (read.ok) return;
		expect(read.error).toMatch(/cannot parse .*blueprints\.json/);
	});

	it('a shape fault is a named error: a skill with no shipped folder; a bundle naming a preset with no skill list; a dir outside the template', () => {
		const good = JSON.parse(readFileSync(join(realTemplate, 'bot-presets', 'blueprints.json'), 'utf-8')) as Record<string, unknown>;
		const write = (mutate: (m: Record<string, unknown>) => void) => {
			const root = fakePackage();
			const raw = structuredClone(good);
			mutate(raw);
			writeFileSync(join(root, 'bot-presets', 'blueprints.json'), JSON.stringify(raw));
			return readBlueprints(root);
		};
		const noFolder = write((m) => { (m.skills as Record<string, Skill[]>)['bot-std'] = [{ name: 'browse-url', source: 'package' }]; });
		expect(noFolder).toMatchObject({ ok: false, error: expect.stringContaining('browse-url names no shipped folder') });
		const ghost = write((m) => { (m.bundles as { required: string[] }[])[0]!.required = ['bot-std', 'bot-ghost']; });
		expect(ghost).toMatchObject({ ok: false, error: expect.stringContaining('names bot-ghost, which has no skill list') });
		// an ADVISORY id is a page preset: it seals nothing and needs no skill list
		const outside = write((m) => { (m.bundles as { dir: string }[])[0]!.dir = '../escape'; });
		expect(outside).toMatchObject({ ok: false, error: expect.stringContaining('a dir inside the template') });
	});
});

describe('planSeal / applySeal — link the shelf, copy the marker, keep what is there, report what is not', () => {
	it('a package skill absent from the shelf is planned for mirroring then linked; present on the shelf it is only linked', () => {
		const pkg = fakePackage();
		const manifest = manifestOf(pkg);
		const freshHome = fakeHome();
		const fresh = planSeal(manifest, { ...freshHome, packageRoot: pkg });
		// every package skill of every blueprint, once, in manifest order (bot-std, bot-ops, bot-coder)
		expect(fresh.mirrors.map((mirror) => mirror.source)).toEqual([
			join(pkg, '.agents/skills', 'browse-url'),
			join(pkg, '.agents/skills', 'dsi-telegram'),
			join(pkg, '.agents/skills', 'dsi-whatsapp'),
			join(pkg, '.agents/skills', 'dsi-settings'),
			join(pkg, '.agents/skills', 'notebook'),
			join(pkg, 'skills', 'dsi-adr'),
			join(pkg, 'skills', 'dsi-rca'),
			join(pkg, 'skills', 'dsi-spcheck'),
			join(pkg, 'skills', 'dsi-spec'),
			join(pkg, 'skills', 'dsi-task')
		]);
		expect(fresh.links.filter((link) => link.name === 'browse-url')).toHaveLength(3);
		expect(fresh.links.filter((link) => link.name === 'dsi-task')).toHaveLength(1);
		expect(fresh.links.every((link) => link.link === join(freshHome.agentsDir, link.name) && link.target === join(freshHome.sealedRoot, link.blueprint, link.name))).toBe(true);

		const stockedHome = fakeHome(['browse-url']);
		writeFileSync(join(stockedHome.agentsDir, 'browse-url', 'SKILL.md'), "the operator's own copy");
		const stocked = planSeal(manifest, { ...stockedHome, packageRoot: pkg });
		expect(stocked.mirrors).toHaveLength(9); // never re-mirrored
		expect(stocked.mirrors.some((mirror) => mirror.source === join(pkg, '.agents/skills', 'browse-url'))).toBe(false);
		expect(stocked.links.filter((link) => link.name === 'browse-url')).toHaveLength(3);
		mirrorSkills(join(pkg, '.agents/skills'), stockedHome.agentsDir); // the shelf step itself, run again
		expect(readFileSync(join(stockedHome.agentsDir, 'browse-url', 'SKILL.md'), 'utf-8')).toBe("the operator's own copy"); // never overwritten
	});

	it('a global skill present is linked; absent it lands in missing and gets no link', () => {
		const pkg = fakePackage();
		const { agentsDir, sealedRoot } = fakeHome(['brainstorming']);
		const plan = planSeal(manifestOf(pkg), { agentsDir, sealedRoot, packageRoot: pkg });
		expect(plan.links.filter((link) => link.name === 'brainstorming')).toHaveLength(2);
		expect(plan.missing).toEqual([{ blueprint: 'bot-ops', name: 'bro' }, { blueprint: 'bot-coder', name: 'bro' }]);
		expect(plan.links.some((link) => link.name === 'bro')).toBe(false);
	});

	it('a marker is a copy from the shipped markers; an existing entry — a photocopy directory, a link, even a dangling one — is kept and reported', () => {
		const pkg = fakePackage();
		const { agentsDir, sealedRoot } = fakeHome();
		mkdirSync(join(sealedRoot, 'bot-std', 'std-marker'), { recursive: true }); // the ADR-0108 photocopy left behind
		writeFileSync(join(sealedRoot, 'bot-std', 'std-marker', 'SKILL.md'), 'old photocopy');
		symlinkSync(join(agentsDir, 'browse-url'), join(sealedRoot, 'bot-std', 'browse-url')); // an existing link whose target is absent
		const plan = planSeal(manifestOf(pkg), { agentsDir, sealedRoot, packageRoot: pkg });
		expect(plan.copies.map((copy) => copy.name).sort()).toEqual(['coder-marker', 'ops-marker']);
		expect(plan.copies.every((copy) => copy.source === join('bot-presets', 'markers', copy.name))).toBe(true);
		expect(plan.kept.map((kept) => kept.name).sort()).toEqual(['browse-url', 'std-marker']);
		expect(plan.links.some((link) => link.blueprint === 'bot-std' && link.name === 'browse-url')).toBe(false);
		applySeal(plan, { templateRoot: pkg });
		expect(readFileSync(join(sealedRoot, 'bot-std', 'std-marker', 'SKILL.md'), 'utf-8')).toBe('old photocopy'); // kept, not replaced
	});

	it('three blueprints give three sealed folders holding exactly their lists: links read true, markers are copies', () => {
		const pkg = fakePackage();
		const manifest = manifestOf(pkg);
		const { agentsDir, sealedRoot } = fakeHome(['brainstorming', 'bro']);
		const plan = planSeal(manifest, { agentsDir, sealedRoot, packageRoot: pkg });
		const report = applySeal(plan, { templateRoot: pkg });
		expect(report.failed).toEqual([]);
		expect(names(sealedRoot)).toEqual(['bot-coder', 'bot-ops', 'bot-std']); // three, no fourth
		for (const [blueprint, skills] of Object.entries(manifest.skills)) {
			expect(names(join(sealedRoot, blueprint))).toEqual(skills.map((skill) => skill.name).sort()); // exactly its list
		}
		expect(report.linked).toHaveLength(16) // 15 + notebook (ADR-0133 D8);
		expect(report.copied).toHaveLength(3);
		expect(report.mirrored.sort()).toEqual(['browse-url', 'dsi-adr', 'dsi-rca', 'dsi-settings', 'dsi-spcheck', 'dsi-spec', 'dsi-task', 'dsi-telegram', 'dsi-whatsapp', 'notebook']);
		// ADR-0111 D3
		expect(readlinkSync(join(sealedRoot, 'bot-std', 'browse-url'))).toBe(join(agentsDir, 'browse-url'));
		expect(lstatSync(join(sealedRoot, 'bot-ops', 'brainstorming')).isSymbolicLink()).toBe(true);
		expect(lstatSync(join(sealedRoot, 'bot-std', 'std-marker')).isSymbolicLink()).toBe(false);
		expect(readFileSync(join(sealedRoot, 'bot-std', 'std-marker', 'SKILL.md'), 'utf-8')).toBe(readFileSync(join(pkg, 'bot-presets', 'markers', 'std-marker', 'SKILL.md'), 'utf-8'));
		// nothing half-written is left behind
		expect(names(join(sealedRoot, 'bot-std')).some((name) => name.includes('.dsi-tmp-'))).toBe(false);
	});

	it('applying the same seal again changes nothing and keeps every entry', () => {
		const pkg = fakePackage();
		const manifest = manifestOf(pkg);
		const { agentsDir, sealedRoot } = fakeHome(['brainstorming', 'bro']);
		const plan = () => planSeal(manifest, { agentsDir, sealedRoot, packageRoot: pkg });
		applySeal(plan(), { templateRoot: pkg });
		const snapshot = names(join(sealedRoot, 'bot-ops'));
		const again = applySeal(plan(), { templateRoot: pkg });
		expect(again.linked).toEqual([]);
		expect(again.copied).toEqual([]);
		expect(again.mirrored).toEqual([]);
		expect(again.kept).toHaveLength(19) // 18 + notebook (ADR-0133 D8);
		expect(names(join(sealedRoot, 'bot-ops'))).toEqual(snapshot);
	});
});

describe('planInstalls — an existing profile always wins', () => {
	const manifest = manifestOf(realTemplate);
	const bundlesDir = join('/home/op', '.dsi', 'bundles');
	const base = '@deepseek-ai/dsh-base';
	const profile = (deps: Record<string, string>, bundles: string[]) => ({
		name: 'dsh-profile-web',
		// a pre-made profile has the read-fence and dispatch bundles mounted from this package's own folder
		dependencies: { [PKG_FENCE]: 'link:' + join(bundlesDir, 'dsh-fs-read-guard'), [PKG_DISPATCH]: 'link:' + join(bundlesDir, 'tool-dispatch'), ...deps },
		dsh: { profile: { bundles: [...new Set(['@deepseek-ai/dsh-base', PKG_FENCE, PKG_DISPATCH, ...bundles])] } }
	});

	it('no profile installs every bundle, from the home bundles folder', () => {
		const plan = planInstalls(manifest, null, { bundlesDir });
		expect(plan.installs).toEqual([
			{ name: PKG_FENCE, dir: 'dsh-fs-read-guard', path: join(bundlesDir, 'dsh-fs-read-guard') },
			{ name: PKG_DISPATCH, dir: 'tool-dispatch', path: join(bundlesDir, 'tool-dispatch') },
			{ name: PKG_BOT, dir: 'bot-presets', path: join(bundlesDir, 'bot-presets') },
			{ name: PKG_CHAT, dir: 'local-chat-preset', path: join(bundlesDir, 'local-chat-preset') }
		]);
		expect(plan.foreign).toEqual([]);
		expect(plan.unmounted).toEqual([]);
		expect(plan.already).toEqual([]);
	});

	it('a profile carrying the dependency AND the bundle entry installs nothing', () => {
		const ours = 'link:' + join(bundlesDir, 'bot-presets');
		const plan = planInstalls(manifest, profile({ [PKG_BOT]: ours, [PKG_CHAT]: 'link:' + join(bundlesDir, 'local-chat-preset') }, [base, PKG_BOT, PKG_CHAT]), { bundlesDir });
		expect(plan.installs).toEqual([]);
		expect(plan.already).toEqual([{ name: PKG_FENCE, from: 'link:' + join(bundlesDir, 'dsh-fs-read-guard') }, { name: PKG_DISPATCH, from: 'link:' + join(bundlesDir, 'tool-dispatch') }, { name: PKG_BOT, from: ours }, { name: PKG_CHAT, from: 'link:' + join(bundlesDir, 'local-chat-preset') }]);
		expect(plan.foreign).toEqual([]);
		expect(plan.unmounted).toEqual([]); // ours + mounted is never unmounted
	});

	it('a profile carrying the dependency from another path installs nothing and is named in foreign', () => {
		const theirs = 'link:/Users/op/agentic-ai/strata-poly/telegram-presets';
		const plan = planInstalls(manifest, profile({ [PKG_BOT]: theirs, [PKG_CHAT]: 'link:' + join(bundlesDir, 'local-chat-preset') }, [base, PKG_BOT, PKG_CHAT]), { bundlesDir });
		expect(plan.installs).toEqual([]);
		expect(plan.foreign).toEqual([{ name: PKG_BOT, from: theirs }]); // the operator's Mac: left alone
		expect(plan.unmounted).toEqual([]); // foreign, but listed in dsh.profile.bundles → mounted, so not unmounted
	});

	it('ADR-0129 2.1-T / AC-7 — a foreign dependency NOT in dsh.profile.bundles is in BOTH foreign and unmounted: nothing it ships is mounted', () => {
		const theirs = 'link:/elsewhere/telegram-presets';
		const stranded = planInstalls(manifest, profile({ [PKG_BOT]: theirs }, [base, PKG_FENCE, PKG_DISPATCH]), { bundlesDir }); // dependency present, bundle entry absent — the operator's Mac
		expect(stranded.foreign).toEqual([{ name: PKG_BOT, from: theirs }]);
		expect(stranded.unmounted).toEqual([{ name: PKG_BOT, from: theirs }]);
		expect(stranded.installs.map((install) => install.name)).toEqual([PKG_CHAT]);
		// ours + unmounted (entry lost) is still an install, never unmounted
		const lost = planInstalls(manifest, profile({ [PKG_BOT]: 'link:' + join(bundlesDir, 'bot-presets') }, [base, PKG_FENCE, PKG_DISPATCH]), { bundlesDir });
		expect(lost.unmounted).toEqual([]);
		expect(lost.installs.map((install) => install.name)).toContain(PKG_BOT);
	});

	it('a mount whose bundle entry was lost: ours is re-added from the same path; a foreign one is still left alone', () => {
		const ours = 'link:' + join(bundlesDir, 'bot-presets');
		const lost = planInstalls(manifest, profile({ [PKG_BOT]: ours, [PKG_CHAT]: 'link:' + join(bundlesDir, 'local-chat-preset') }, [base]), { bundlesDir });
		expect(lost.installs.map((install) => install.name)).toEqual([PKG_BOT, PKG_CHAT]); // the lost entry is re-added for ours; the chat bundle was never mounted
		const foreignLost = planInstalls(manifest, profile({ [PKG_BOT]: 'link:/elsewhere/telegram-presets' }, [base]), { bundlesDir });
		expect(foreignLost.installs.map((install) => install.name)).toEqual([PKG_CHAT]); // only the bundle the profile never carried
		expect(foreignLost.foreign).toHaveLength(1);
	});

	it('an unparseable profile is not a profile: nothing is planned against it (the caller names the error)', () => {
		const plan = planInstalls(manifest, { unparseable: 'x' }, { bundlesDir });
		expect(plan.installs.map((install) => install.name)).toEqual([PKG_FENCE, PKG_DISPATCH, PKG_BOT, PKG_CHAT]);
	});

	it('lists the read-fence bundle first (ADR-0127), then dispatch before the blueprint bundle, so a clean profile mounts them in that order (RCA 2026-12-10)', () => {
		const plan = planInstalls(manifest, null, { bundlesDir });
		expect(plan.installs.map((install) => install.dir)).toEqual(['dsh-fs-read-guard', 'tool-dispatch', 'bot-presets', 'local-chat-preset']);
		// neither carries a preset of its own: both are prerequisites, and never gate a door
		expect(manifest.bundles[0]).toEqual({ name: PKG_FENCE, dir: 'dsh-fs-read-guard' });
		expect(manifest.bundles[1]).toEqual({ name: PKG_DISPATCH, dir: 'tool-dispatch' });
		expect(verifyPresets(['bot-std', 'bot-ops', 'bot-coder'], manifest).advisoryMissing).toEqual(['local-chat']);
	});

	it('ADR-0127 2.3-T — the read-fence bundle: installed on a fresh profile, already when mounted from ~/.dsi/bundles, foreign from elsewhere; it gates nothing', () => {
		const ours = 'link:' + join(bundlesDir, 'dsh-fs-read-guard');
		// fresh profile → first install, copied to the home bundles folder
		expect(planInstalls(manifest, null, { bundlesDir }).installs[0]).toEqual({ name: PKG_FENCE, dir: 'dsh-fs-read-guard', path: join(bundlesDir, 'dsh-fs-read-guard') });
		// mounted from our folder with its bundle entry → already, no command
		const mounted = planInstalls(manifest, profile({ [PKG_FENCE]: ours }, [base, PKG_FENCE, PKG_DISPATCH]), { bundlesDir });
		expect(mounted.already.map((entry) => entry.name)).toContain(PKG_FENCE);
		expect(mounted.installs.map((install) => install.name)).not.toContain(PKG_FENCE);
		// the dependency alone, entry lost → re-added from the same path
		const lostEntry = planInstalls(manifest, { name: 'dsh-profile-web', dependencies: { [PKG_FENCE]: ours }, dsh: { profile: { bundles: [base, PKG_DISPATCH] } } }, { bundlesDir });
		expect(lostEntry.installs.map((install) => install.name)).toContain(PKG_FENCE);
		expect(lostEntry.already.map((entry) => entry.name)).not.toContain(PKG_FENCE);
		// mounted from anywhere else → foreign, named, left alone
		const theirs = planInstalls(manifest, profile({ [PKG_FENCE]: 'link:/elsewhere/dsh-fs-read-guard' }, [base, PKG_FENCE, PKG_DISPATCH]), { bundlesDir });
		expect(theirs.foreign).toEqual([{ name: PKG_FENCE, from: 'link:/elsewhere/dsh-fs-read-guard' }]);
		expect(theirs.installs.map((install) => install.name)).not.toContain(PKG_FENCE);
		// no preset of its own: the three blueprints gate exactly as before
		expect([...REQUIRED_BLUEPRINTS]).toEqual(['bot-std', 'bot-ops', 'bot-coder']);
		expect(requiredBlueprints(manifest)).toEqual(['bot-std', 'bot-ops', 'bot-coder']);
	});

	it('profileHasBundle is the one definition, shared with runOvPlugin', () => {
		const ours = 'link:' + join(bundlesDir, 'bot-presets');
		expect(profileHasBundle(profile({ [PKG_BOT]: ours }, [base, PKG_BOT]), PKG_BOT)).toBe(true);
		expect(profileHasBundle(profile({ [PKG_BOT]: ours }, [base]), PKG_BOT)).toBe(false); // the dependency alone is not a mount
		expect(profileHasBundle(null, PKG_BOT)).toBe(false);
	});
});

describe('verifyPresets — the gate fails closed, an advisory preset never gates', () => {
	const manifest = manifestOf(realTemplate);
	it('all three present → ok', () => {
		expect(verifyPresets(['standard', 'bot-std', 'bot-ops', 'bot-coder', 'local-chat'], manifest)).toEqual({ ok: true, missing: [], advisoryMissing: [] });
	});
	it('one missing → named, not ok', () => {
		expect(verifyPresets([{ id: 'standard' }, { id: 'bot-std' }, { id: 'bot-coder' }, { id: 'local-chat' }], manifest)).toEqual({ ok: false, missing: ['bot-ops'], advisoryMissing: [] });
	});
	it('local-chat absent is reported and does not gate', () => {
		expect(verifyPresets(['bot-std', 'bot-ops', 'bot-coder'], manifest)).toEqual({ ok: true, missing: [], advisoryMissing: ['local-chat'] });
	});
	it('an empty or malformed list misses all three', () => {
		expect(verifyPresets([], manifest).missing).toEqual(['bot-std', 'bot-ops', 'bot-coder']);
		expect(verifyPresets([{} as { id: string }], manifest).ok).toBe(false); // a malformed row is no preset
	});
});

/** the ensure step against a temp HOME, with every dsh command recorded */
function runEnsure(profile: 'none' | 'mounted' | 'foreign' | 'lost' | 'broken', exit = 0, shelf: string[] = []) {
	const templateRoot = fakePackage();
	const { home, bundlesDir } = { home: '', bundlesDir: '' }; // filled below
	const h = fakeHome(shelf);
	const dir = join(h.home, '.dsi', 'bundles');
	const ours = 'link:' + join(dir, 'bot-presets');
	if (profile !== 'none') {
		const web = join(h.home, '.dsh', 'profiles', 'web');
		mkdirSync(web, { recursive: true });
		// every pre-made profile has the read-fence and dispatch bundles mounted from this package's own folder
		const deps = { [PKG_FENCE]: 'link:' + join(dir, 'dsh-fs-read-guard'), [PKG_DISPATCH]: 'link:' + join(dir, 'tool-dispatch'), ...(profile === 'mounted' || profile === 'lost' ? { [PKG_BOT]: ours } : profile === 'foreign' ? { [PKG_BOT]: 'link:/elsewhere/telegram-presets' } : {}) };
		const bundles = ['@deepseek-ai/dsh-base', PKG_FENCE, PKG_DISPATCH, ...(profile === 'mounted' || profile === 'foreign' ? [PKG_BOT] : [])];
		writeFileSync(join(web, 'package.json'), profile === 'broken' ? '{ not json' : JSON.stringify({ name: 'dsh-profile-web', dependencies: deps, dsh: { profile: { bundles } } }));
	}
	const commands: string[] = [];
	const lines: string[] = [];
	const warned: string[] = [];
	const spawn = (cmd: string) => {
		commands.push(cmd);
		return { status: exit };
	};
	const run = () => ensureBlueprints({ templateRoot, home: h.home, profile: 'web', webVersion: '0.2.3-alpha.4', spawn, log: (line) => lines.push(line), warn: (line) => warned.push(line) });
	const report = run();
	return { templateRoot, home: h.home, agentsDir: h.agentsDir, sealedRoot: h.sealedRoot, bundlesDir: dir, commands, lines, warned, report, spawn, run };
}

describe('ensureBlueprints — installs only what the plan says, never throws', () => {
	it('no profile: the seal is built, both bundles are copied and installed through the dsh launcher rule', () => {
		const h = runEnsure('none');
		expect(h.report.ok).toBe(true);
		expect(h.report.installs).toEqual([PKG_FENCE, PKG_DISPATCH, PKG_BOT, PKG_CHAT]);
		expect(h.commands).toEqual([
			dshLauncherCmd('web', 'add', join(h.bundlesDir, 'dsh-fs-read-guard'), '0.2.3-alpha.4'),
			dshLauncherCmd('web', 'add', join(h.bundlesDir, 'tool-dispatch'), '0.2.3-alpha.4'),
			dshLauncherCmd('web', 'add', join(h.bundlesDir, 'bot-presets'), '0.2.3-alpha.4'),
			dshLauncherCmd('web', 'add', join(h.bundlesDir, 'local-chat-preset'), '0.2.3-alpha.4')
		]);
		// the spike's answer (a): the <spec> is the bare absolute path
		// the manifest lists the read-fence bundle FIRST and dispatch second, so a clean profile mounts both before the blueprints (RCA 2026-12-10)
		expect(h.commands[0]).toBe('npx --yes @deepseek-ai/dsh@0.2.3-alpha.4 plugin --profile web add ' + join(h.bundlesDir, 'dsh-fs-read-guard'));
		expect(h.commands[1]).toBe('npx --yes @deepseek-ai/dsh@0.2.3-alpha.4 plugin --profile web add ' + join(h.bundlesDir, 'tool-dispatch'));
		expect(h.commands[2]).toBe('npx --yes @deepseek-ai/dsh@0.2.3-alpha.4 plugin --profile web add ' + join(h.bundlesDir, 'bot-presets'));
		// copied byte-for-byte from the shipped folder
		expect(readFileSync(join(h.bundlesDir, 'bot-presets', 'blueprints.json'), 'utf-8')).toBe(readFileSync(join(h.templateRoot, 'bot-presets', 'blueprints.json'), 'utf-8'));
		// the seal: three folders, links read true, markers are copies
		expect(names(h.sealedRoot)).toEqual(['bot-coder', 'bot-ops', 'bot-std']);
		expect(existsSync(join(h.sealedRoot, 'bot-std', 'browse-url'))).toBe(true);
		expect(readlinkSync(join(h.sealedRoot, 'bot-std', 'browse-url'))).toBe(join(h.agentsDir, 'browse-url'));
		expect(lstatSync(join(h.sealedRoot, 'bot-std', 'std-marker')).isSymbolicLink()).toBe(false);
		expect(existsSync(join(h.sealedRoot, 'bot-std', 'std-marker', 'SKILL.md'))).toBe(true);
		// unsourced skills: reported, never invented (ADR-0111 D4)
		expect(existsSync(join(h.sealedRoot, 'bot-ops', 'bro'))).toBe(false);
		expect(existsSync(join(h.sealedRoot, 'bot-ops', 'brainstorming'))).toBe(false);
		expect(h.report.seal?.missing).toEqual([
			{ blueprint: 'bot-ops', name: 'brainstorming' },
			{ blueprint: 'bot-ops', name: 'bro' },
			{ blueprint: 'bot-coder', name: 'brainstorming' },
			{ blueprint: 'bot-coder', name: 'bro' }
		]);
		expect(h.warned.filter((line) => line.includes('has no source on this machine'))).toHaveLength(4);
		// ~/.dsh was written under bundles/ and skills/ ONLY — the profile is dsh's
		expect(existsSync(join(h.home, '.dsh', 'profiles'))).toBe(false);
		expect(names(join(h.home, '.dsi'))).toEqual(['bundles', 'skills']);
	});

	it('an existing mount runs no command for it and prints the already-mounted line', () => {
		const h = runEnsure('mounted');
		expect(h.commands).toEqual([dshLauncherCmd('web', 'add', join(h.bundlesDir, 'local-chat-preset'), '0.2.3-alpha.4')]);
		expect(h.lines).toContain('dsi dsh: blueprint bundle ' + PKG_BOT + ' already mounted in the web profile (link:' + join(h.bundlesDir, 'bot-presets') + ') — nothing to install');
		expect(existsSync(join(h.bundlesDir, 'bot-presets'))).toBe(false); // not even copied
		expect(h.report.already.map((entry) => entry.name)).toEqual([PKG_FENCE, PKG_DISPATCH, PKG_BOT]);
	});

	it('a foreign mount is left alone, named in the report, and runs no command for it', () => {
		const h = runEnsure('foreign');
		expect(h.commands).toHaveLength(1);
		expect(h.commands[0]).toContain('local-chat-preset');
		expect(h.report.foreign).toEqual([{ name: PKG_BOT, from: 'link:/elsewhere/telegram-presets' }]);
		expect(h.report.unmounted).toEqual([]); // the foreign fixture lists it in dsh.profile.bundles → mounted
		expect(h.lines.some((line) => line.includes('mounted in the web profile from link:/elsewhere/telegram-presets — left alone'))).toBe(true);
	});

	it('ADR-0129 AC-8 — a foreign mount warns "left alone" once, at warn level, naming name and from; the neutral say line stays', () => {
		const h = runEnsure('foreign');
		const warned = h.warned.filter((line) => line.includes('left alone'));
		expect(warned).toHaveLength(1);
		expect(warned[0]).toBe(`dsi dsh: blueprint bundle ${PKG_BOT} is mounted in the web profile from link:/elsewhere/telegram-presets — left alone (ADR-0111 D6)`);
	});

	it('ADR-0129 AC-8 — an unmounted dependency warns once that its rows (mcp-server-dsi) and presets are absent; the mount is never re-pointed, no command runs for it', () => {
		// the operator's Mac shape: telegram-presets linked from elsewhere AND absent from dsh.profile.bundles
		const templateRoot = fakePackage();
		const h = fakeHome();
		const dir = join(h.home, '.dsi', 'bundles');
		const web = join(h.home, '.dsh', 'profiles', 'web');
		mkdirSync(web, { recursive: true });
		const deps = { [PKG_FENCE]: 'link:' + join(dir, 'dsh-fs-read-guard'), [PKG_DISPATCH]: 'link:' + join(dir, 'tool-dispatch'), [PKG_BOT]: 'link:/elsewhere/telegram-presets' };
		const bundles = ['@deepseek-ai/dsh-base', PKG_FENCE, PKG_DISPATCH]; // PKG_BOT absent — not mounted
		writeFileSync(join(web, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', dependencies: deps, dsh: { profile: { bundles } } }));
		const commands: string[] = [];
		const warned: string[] = [];
		const lines: string[] = [];
		const report = ensureBlueprints({ templateRoot, home: h.home, profile: 'web', webVersion: '0.2.3-alpha.4', spawn: (cmd) => { commands.push(cmd); return { status: 0 }; }, log: (line) => lines.push(line), warn: (line) => warned.push(line) });
		expect(report.unmounted).toEqual([{ name: PKG_BOT, from: 'link:/elsewhere/telegram-presets' }]);
		expect(report.ok).toBe(true);
		const absent = warned.filter((line) => line.includes('absent from this profile'));
		expect(absent).toHaveLength(1);
		expect(absent[0]).toContain(PKG_BOT);
		expect(absent[0]).toContain('link:/elsewhere/telegram-presets');
		expect(absent[0]).toContain('absent');
		expect(absent[0]).toContain('mcp-server-dsi');
		expect(absent[0]).toContain('bot-std, bot-ops, bot-coder'); // the bundle's declared required presets
		expect(warned.filter((line) => line.includes('left alone'))).toHaveLength(1); // still exactly one foreign warn
		expect(lines.some((line) => line.includes('— left alone'))).toBe(true); // the neutral say line stays
		expect(commands.some((cmd) => cmd.includes('telegram-presets'))).toBe(false); // never installed, never re-pointed
		// a mounted (already) profile emits no new warn at all
		const m = runEnsure('mounted');
		expect(m.report.unmounted).toEqual([]);
		expect(m.warned.filter((line) => line.includes('left alone') || line.includes('absent from this profile'))).toHaveLength(0);
	});

	it('a mount whose entry was lost is re-added from the same path', () => {
		const h = runEnsure('lost');
		expect(h.commands.map((cmd) => cmd.split(' ').pop())).toEqual([join(h.bundlesDir, 'bot-presets'), join(h.bundlesDir, 'local-chat-preset')]);
	});

	it('a spawn exit of 1 is one loud line per bundle, no throw, and the report names the bundles', () => {
		const h = runEnsure('none', 1);
		expect(h.report.ok).toBe(false);
		expect(h.report.failed.map((failure) => [failure.name, failure.exit])).toEqual([[PKG_FENCE, 1], [PKG_DISPATCH, 1], [PKG_BOT, 1], [PKG_CHAT, 1]]);
		expect(h.report.installs).toEqual([]);
		expect(h.warned.filter((line) => line.includes('was NOT installed (exit 1)'))).toHaveLength(4);
		expect(h.report.seal?.failed).toEqual([]); // the seal still landed
		expect(names(h.sealedRoot)).toEqual(['bot-coder', 'bot-ops', 'bot-std']);
	});

	it('a spawn that itself throws is reported, never re-thrown', () => {
		const templateRoot = fakePackage();
		const { home } = fakeHome();
		const warned: string[] = [];
		const report = ensureBlueprints({ templateRoot, home, profile: 'web', spawn: () => { throw new Error('spawn /bin/sh ENOENT'); }, log: () => {}, warn: (line) => warned.push(line) });
		expect(report.ok).toBe(false);
		expect(report.failed.map((failure) => failure.name)).toEqual([PKG_FENCE, PKG_DISPATCH, PKG_BOT, PKG_CHAT]);
		expect(warned.filter((line) => line.includes('was NOT installed (exit 1)'))).toHaveLength(4);
	});

	it('an installed copy equal to the shipped one is kept; a differing one is replaced', () => {
		const first = runEnsure('mounted');
		expect(first.lines.some((line) => line.includes('blueprint bundle ' + PKG_CHAT + ' copied to'))).toBe(true);
		writeFileSync(join(first.bundlesDir, 'local-chat-preset', 'stale.txt'), 'left by an older release');
		const commands: string[] = [];
		const again = ensureBlueprints({ templateRoot: first.templateRoot, home: first.home, profile: 'web', webVersion: '0.2.3-alpha.4', spawn: (cmd) => { commands.push(cmd); return { status: 0 }; }, log: () => {} });
		expect(again.ok).toBe(true);
		expect(existsSync(join(first.bundlesDir, 'local-chat-preset', 'stale.txt'))).toBe(false); // content differed → replaced
		expect(commands).toHaveLength(1); // the entry is still not recorded by the fake dsh, so it is asked again
		// record the mount as dsh would, then a third run copies nothing and runs nothing for it
		writeFileSync(join(first.home, '.dsh', 'profiles', 'web', 'package.json'), JSON.stringify({ dependencies: { [PKG_FENCE]: 'link:' + join(first.bundlesDir, 'dsh-fs-read-guard'), [PKG_DISPATCH]: 'link:' + join(first.bundlesDir, 'tool-dispatch'), [PKG_BOT]: 'link:' + join(first.bundlesDir, 'bot-presets'), [PKG_CHAT]: 'link:' + join(first.bundlesDir, 'local-chat-preset') }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', PKG_FENCE, PKG_DISPATCH, PKG_BOT, PKG_CHAT] } } }));
		commands.length = 0;
		const third = ensureBlueprints({ templateRoot: first.templateRoot, home: first.home, profile: 'web', webVersion: '0.2.3-alpha.4', spawn: (cmd) => { commands.push(cmd); return { status: 0 }; }, log: () => {} });
		expect(third.ok).toBe(true);
		expect(commands).toEqual([]);
		expect(third.already.map((entry) => entry.name)).toEqual([PKG_FENCE, PKG_DISPATCH, PKG_BOT, PKG_CHAT]);
	});

	it('an unparseable manifest yields no plan, a named error and no command', () => {
		const templateRoot = fakePackage();
		writeFileSync(join(templateRoot, 'bot-presets', 'blueprints.json'), '{');
		const { home } = fakeHome();
		const warned: string[] = [];
		const commands: string[] = [];
		const report = ensureBlueprints({ templateRoot, home, spawn: (cmd) => { commands.push(cmd); return { status: 0 }; }, log: () => {}, warn: (line) => warned.push(line) });
		expect(report.ok).toBe(false);
		expect(report.error).toMatch(/cannot parse/);
		expect(report.seal).toBeNull();
		expect(commands).toEqual([]);
		expect(warned).toHaveLength(1);
		expect(names(home)).toEqual([]); // nothing was sealed, nothing written
	});

	it('an unparseable PROFILE manifest installs nothing and names the file — ~/.dsh stays dsh\'s', () => {
		const h = runEnsure('broken');
		expect(h.commands).toEqual([]);
		expect(h.report.error).toMatch(/cannot parse .*profiles\/web\/package\.json/);
		expect(h.report.ok).toBe(false);
		expect(h.report.seal?.failed).toEqual([]); // the seal does not depend on the profile
	});

	it('ADR-0141 D2 (Task 2.2-T): the profile manifest is read from DSH_HOME — the error path names THAT file, never <homedir>/.dsh', () => {
		const h = runEnsure('broken');
		expect(h.report.error?.startsWith(`cannot parse ${join(h.home, '.dsh', 'profiles', 'web', 'package.json')}: `)).toBe(true);
		expect(h.report.error?.startsWith(join(homedir(), '.dsh'))).toBe(false);
	});

	it('reuses the shared layer instead of re-creating it', () => {
		for (const shared of ["from './dsi-config.mjs'", "from './mirror-skills.mjs'", "from './plugin-chain.mjs'", "from './ov-plugin.mjs'"]) expect(libText).toContain(shared);
		for (const duplicate of ['function isRecord(', 'function mirrorSkills(', 'function dshLauncherCmd(', 'function profileHasBundle(']) expect(libText).not.toContain(duplicate);
		expect(typeof isRecord).toBe('function');
		expect(typeof mirrorSkills).toBe('function');
	});
});

type Verdict = { ok: boolean; missing: string[]; advisoryMissing: string[]; unreachable: string | null; presets: string[]; authRejected: boolean };
const json = (body: unknown, status = 200) =>
	(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
const ALL = [{ id: 'standard' }, { id: 'bot-std' }, { id: 'bot-ops' }, { id: 'bot-coder' }];

describe('blueprintsReady / waitForBlueprints — the page\'s own route decides', () => {
	const manifest = manifestOf(realTemplate);

	it('all three present → ok', async () => {
		const verdict: Verdict = await blueprintsReady(5175, json({ ok: true, presets: ALL }), manifest);
		expect(verdict).toMatchObject({ ok: true, missing: [], advisoryMissing: ['local-chat'], unreachable: null });
	});

	it('one missing → not ok, with the names', async () => {
		const verdict = await blueprintsReady(5175, json({ ok: true, presets: [ALL[0], ALL[1], ALL[3]] }), manifest);
		expect(verdict).toMatchObject({ ok: false, missing: ['bot-ops'], unreachable: null });
	});

	it('a non-JSON answer → not ok, named as unreachable (which is a different cause from missing)', async () => {
		const html = (async () => new Response('<html>vite is up, the server is not</html>', { status: 200 })) as unknown as typeof fetch;
		const verdict = await blueprintsReady(5175, html, manifest);
		expect(verdict.ok).toBe(false);
		expect(verdict.unreachable).toBe('GET /api/dsh/presets answered non-JSON');
	});

	it('a refused connection and a 503 are unreachable too, each named', async () => {
		const refused = await blueprintsReady(5175, (async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); }) as unknown as typeof fetch, manifest);
		expect(refused.unreachable).toBe('GET /api/dsh/presets failed: ECONNREFUSED');
		const busy = await blueprintsReady(5175, json({ ok: false, error: { code: 'dsh/unavailable' } }, 503), manifest);
		expect(busy.unreachable).toBe('GET /api/dsh/presets answered HTTP 503');
		expect(busy.ok).toBe(false);
	});

	it('asks 127.0.0.1:<uiPort>/api/dsh/presets, a bare GET', async () => {
		const calls: string[] = [];
		await blueprintsReady(5175, (async (url: string) => {
			calls.push(url);
			return new Response(JSON.stringify({ ok: true, presets: [] }));
		}) as unknown as typeof fetch, manifest);
		expect(calls).toEqual(['http://127.0.0.1:5175/api/dsh/presets']);
	});

	it('with no manifest given it reads the package\'s own — and when that cannot be located it says so instead of throwing', async () => {
		// under this test runner import.meta.url is not a file: URL, so the default cannot resolve; the verdict names it
		const verdict = await blueprintsReady(5175, json({ ok: true, presets: ALL }));
		expect(Array.isArray(verdict.missing)).toBe(true);
		if (verdict.unreachable !== null) expect(verdict.unreachable).toMatch(/^no blueprint manifest: /);
		else expect(verdict).toMatchObject({ ok: true, unreachable: null });
	});

	it('waitForBlueprints polls through unreachable answers and stops at the first real list', async () => {
		let calls = 0;
		const fake = (async () => {
			calls += 1;
			if (calls < 3) return new Response('not yet', { status: 503 });
			return new Response(JSON.stringify({ ok: true, presets: ALL.slice(0, 3) }));
		}) as unknown as typeof fetch;
		const verdict = await waitForBlueprints(5175, { manifest, budgetMs: 5_000, stepMs: 1, fetch: fake });
		expect(calls).toBe(3);
		expect(verdict).toMatchObject({ ok: false, missing: ['bot-coder'], unreachable: null }); // judged once, on the real list
	});

	it('waitForBlueprints gives up at the budget and returns the last unreachable verdict', async () => {
		let calls = 0;
		const fake = (async () => {
			calls += 1;
			return new Response('no', { status: 503 });
		}) as unknown as typeof fetch;
		const verdict = await waitForBlueprints(5175, { manifest, budgetMs: 30, stepMs: 5, fetch: fake });
		expect(calls).toBeGreaterThan(1);
		expect(verdict.ok).toBe(false);
		expect(verdict.unreachable).toBe('GET /api/dsh/presets answered HTTP 503');
	});

	it('503 JSON with HTTP 401 in error.message sets authRejected: true and a clear auth verdict', async () => {
		const verdict = await blueprintsReady(
			5175,
			json({ ok: false, error: { code: 'dsh/unavailable', message: 'DSH connection failed: HTTP 401 Unauthorized' } }, 503),
			manifest
		);
		expect(verdict.ok).toBe(false);
		expect(verdict.authRejected).toBe(true);
		expect(verdict.unreachable).toBe('DSH host rejected authentication (HTTP 401)');
	});

	it('503 JSON without HTTP 401 and plain-text 503 keep authRejected: false and byte-identical unreachable message', async () => {
		const jsonBusy = await blueprintsReady(
			5175,
			json({ ok: false, error: { code: 'dsh/unavailable', message: 'upstream not connected yet' } }, 503),
			manifest
		);
		expect(jsonBusy.ok).toBe(false);
		expect(jsonBusy.authRejected).toBe(false);
		expect(jsonBusy.unreachable).toBe('GET /api/dsh/presets answered HTTP 503');

		const textBusy = await blueprintsReady(
			5175,
			(async () => new Response('service unavailable', { status: 503 })) as unknown as typeof fetch,
			manifest
		);
		expect(textBusy.ok).toBe(false);
		expect(textBusy.authRejected).toBe(false);
		expect(textBusy.unreachable).toBe('GET /api/dsh/presets answered HTTP 503');
	});

	it('waitForBlueprints with failFastOnAuth: true stops after 2 calls (initial + 1 retry) on 401, while failFastOnAuth: false keeps polling', async () => {
		let fastCalls = 0;
		const always401 = (async () => {
			fastCalls += 1;
			return new Response(
				JSON.stringify({ ok: false, error: { code: 'dsh/unavailable', message: 'HTTP 401 rejected' } }),
				{ status: 503, headers: { 'content-type': 'application/json' } }
			);
		}) as unknown as typeof fetch;
		const fastVerdict = await waitForBlueprints(5175, { manifest, failFastOnAuth: true, budgetMs: 5_000, stepMs: 1, fetch: always401 });
		expect(fastCalls).toBe(2);
		expect(fastVerdict.ok).toBe(false);
		expect(fastVerdict.authRejected).toBe(true);
		expect(fastVerdict.unreachable).toBe('DSH host rejected authentication (HTTP 401)');

		let recoverCalls = 0;
		const recovering = (async () => {
			recoverCalls += 1;
			if (recoverCalls <= 3) {
				return new Response(
					JSON.stringify({ ok: false, error: { code: 'dsh/unavailable', message: 'HTTP 401 still syncing' } }),
					{ status: 503, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true, presets: ALL }), { status: 200, headers: { 'content-type': 'application/json' } });
		}) as unknown as typeof fetch;
		const recovered = await waitForBlueprints(5175, { manifest, failFastOnAuth: false, budgetMs: 5_000, stepMs: 1, fetch: recovering });
		expect(recoverCalls).toBe(4);
		expect(recovered).toMatchObject({ ok: true, unreachable: null, authRejected: false });
	});
});

// ADR-0133 D8: the notebook discipline is shelfed under bot-ops only, and its package folder ships.
describe('blueprints.json — the notebook skill (ADR-0133 D8)', () => {
	it('notebook is a package skill of bot-ops, and of no other blueprint; its folder exists in the template', () => {
		const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'template', 'bot-presets', 'blueprints.json'), 'utf-8')) as Manifest;
		const on = Object.entries(manifest.skills).filter(([, skills]) => skills.some((s) => s.name === 'notebook')).map(([b]) => b);
		expect(on).toEqual(['bot-ops']);
		const row = manifest.skills['bot-ops']!.find((s) => s.name === 'notebook')!;
		expect(row).toMatchObject({ source: 'package', packageDir: '.agents/skills' });
		expect(existsSync(join(import.meta.dirname, '..', '..', '.agents', 'skills', 'notebook', 'SKILL.md'))).toBe(true);
	});
});
