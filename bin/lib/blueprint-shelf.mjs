// blueprint-shelf — ADR-0111 The Blueprint Shelf. The launcher's one step
// that makes the bot blueprints exist on this machine: read the shipped
// manifest, build the sealed skill folders (a LINK to the global skill, a
// COPY of a shipped marker), install the bundles the profile lacks through
// dsh's own writer, and ask the page which presets the host lists.
//
// Two halves (PRD §3):
//   pure    readBlueprints, planSeal, planInstalls, verifyPresets — they read
//           the tree they are pointed at and return a plan; nothing is written
//   effects applySeal, ensureBlueprints, blueprintsReady — they write the seal,
//           copy a bundle and run ONE child per install, ask the page
//
// Laws carried from the ADR: an existing entry in a sealed folder is never
// replaced (D3); a missing skill is reported, never invented (D4); a profile
// that already carries a bundle is left alone wherever it mounts it from
// (D6); nothing here throws at the launcher — a failure is one loud line and a
// report that names the bundle. ~/.dsh is written by `dsh plugin add` ONLY.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { isRecord } from './dsi-config.mjs';
import { mirrorSkills } from './mirror-skills.mjs';
import { dshLauncherCmd } from './plugin-chain.mjs';
import { profileHasBundle } from './ov-plugin.mjs';
import { dsiJoinIn, harnessJoin, resolveAsset } from '@deepseek-insight/chat-bridge/home.js';

/** Where a sealed skill comes from: shipped in the package, on the operator's shelf, or a shipped marker. */
/** @typedef {('package' | 'global' | 'marker')} SkillSource */
/** @typedef {{ name: string, source: SkillSource, packageDir?: string }} BlueprintSkill */
/** One shipped bundle and the presets it carries. */
/** @typedef {{ name: string, dir: string, required?: string[], advisory?: string[] }} BlueprintBundle */
/** template/bot-presets/blueprints.json, validated. */
/** @typedef {{ bundles: BlueprintBundle[], skills: Record<string, BlueprintSkill[]> }} BlueprintManifest */
/** A row of the page's /api/dsh/presets answer. */
/** @typedef {{ id: string, [key: string]: unknown }} PresetRow */
/** A spawn seam: runs one shell command and answers its exit status (null: it could not run). */
/** @typedef {((cmd: string) => { status: number | null, error?: unknown })} SpawnLike */
/** @typedef {{ message?: string, cause?: { code?: string } }} NativeError */
/** @typedef {{ source: string, target: string }} MirrorPlan */
/** @typedef {{ blueprint: string, name: string, target: string, link: string }} LinkPlan */
/** @typedef {{ blueprint: string, name: string, source: string, target: string }} CopyPlan */
/** @typedef {{ blueprint: string, name: string, target: string }} KeptEntry */
/** @typedef {{ blueprint: string, name: string }} MissingSkill */
/** @typedef {{ mirrors: MirrorPlan[], links: LinkPlan[], copies: CopyPlan[], kept: KeptEntry[], missing: MissingSkill[] }} SealPlan */
/** @typedef {{ name: string, step: string, error?: string }} SealFailure */
/** @typedef {{ mirrored: string[], linked: string[], copied: string[], kept: KeptEntry[], missing: MissingSkill[], failed: SealFailure[] }} SealReport */
/** @typedef {{ name: string, dir: string, path: string }} InstallPlan */
/** @typedef {{ name: string, from: string }} Mount */
/** ADR-0129 D4: a foreign dependency that is also NOT in dsh.profile.bundles — nothing it ships is mounted (subset of `foreign`) */
/** @typedef {{ installs: InstallPlan[], foreign: Mount[], unmounted: Mount[], already: Mount[] }} InstallPlans */
/** @typedef {{ name: string, exit: number | null }} InstallFailure */
/** @typedef {{ ok: boolean, seal: SealReport | null, installs: string[], failed: InstallFailure[], foreign: Mount[], unmounted: Mount[], already: Mount[], error: string | null }} EnsureReport */
/** @typedef {{ ok: boolean, missing: string[], advisoryMissing: string[] }} VerifyVerdict */
/** @typedef {VerifyVerdict & { unreachable: string | null, presets: string[], authRejected: boolean }} ReadinessVerdict */

/** The message of an unknown thrown value. @param {unknown} error @returns {string} */
function messageOf(error) {
	return /** @type {NativeError} */ (error)?.message ?? String(error);
}

/** The manifest's own file, relative to the template root. */
export const BLUEPRINTS_MANIFEST = join('bot-presets', 'blueprints.json');
const SOURCES = ['package', 'global', 'marker'];
const PACKAGE_DIRS = ['.agents/skills', 'skills'];

/** The manifest-relative place the required ids are read from; the launcher
 *  prints them from the verdict it already holds. */
export const REQUIRED_BLUEPRINTS = Object.freeze(['bot-std', 'bot-ops', 'bot-coder']);

/** The three blueprints a bot door may not start without, by name. */
/** @param {BlueprintManifest} manifest @returns {string[]} */
export function requiredBlueprints(manifest) {
	return manifest.bundles.flatMap((bundle) => bundle.required ?? []);
}

/**
 * Read and validate template/<BLUEPRINTS_MANIFEST>. Never throws: an absent or
 * unparseable file, or one that fails a shape rule, comes back as
 * { ok: false, error } and yields no plan.
 * @param {string} templateRoot
 * @returns {{ ok: true, manifest: BlueprintManifest } | { ok: false, error: string }}
 */
export function readBlueprints(templateRoot) {
	const file = join(templateRoot, BLUEPRINTS_MANIFEST);
	if (!existsSync(file)) return { ok: false, error: `no blueprint manifest at ${file}` };
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(file, 'utf-8'));
	} catch (error) {
		return { ok: false, error: `cannot parse ${file}: ${messageOf(error)}` };
	}
	if (!isRecord(parsed) || !Array.isArray(parsed.bundles) || !isRecord(parsed.skills)) {
		return { ok: false, error: `${file}: expected { bundles: [...], skills: {...} }` };
	}
	/** @type {{ name: string; dir: string; required?: string[]; advisory?: string[] }[]} */
	const bundles = [];
	for (const raw of parsed.bundles) {
		if (!isRecord(raw) || typeof raw.name !== 'string' || typeof raw.dir !== 'string' || raw.dir.includes('..') || raw.dir.startsWith('/')) {
			return { ok: false, error: `${file}: every bundle needs a name and a dir inside the template` };
		}
		bundles.push({
			name: raw.name,
			dir: raw.dir,
			...(Array.isArray(raw.required) ? { required: raw.required.map(String) } : {}),
			...(Array.isArray(raw.advisory) ? { advisory: raw.advisory.map(String) } : {})
		});
	}
	/** @type {Record<string, { name: string; source: 'package' | 'global' | 'marker'; packageDir?: string }[]>} */
	const skills = {};
	for (const [blueprint, list] of Object.entries(parsed.skills)) {
		if (!Array.isArray(list)) return { ok: false, error: `${file}: skills.${blueprint} must be a list` };
		for (const raw of list) {
			if (!isRecord(raw) || typeof raw.name !== 'string' || !SOURCES.includes(String(raw.source))) {
				return { ok: false, error: `${file}: skills.${blueprint} — every entry needs a name and a source of ${SOURCES.join(' | ')}` };
			}
			if (raw.source === 'package' && !PACKAGE_DIRS.includes(String(raw.packageDir))) {
				return { ok: false, error: `${file}: skills.${blueprint}.${raw.name} names no shipped folder (packageDir)` };
			}
		}
		skills[blueprint] = list.map((raw) => ({
			name: raw.name,
			source: raw.source,
			...(raw.packageDir === undefined ? {} : { packageDir: raw.packageDir })
		}));
	}
	for (const bundle of bundles) {
		// a required id is a blueprint with a sealed skill list; an advisory id is a
		// page preset and seals nothing
		for (const id of bundle.required ?? []) {
			if (skills[id] === undefined) return { ok: false, error: `${file}: bundle ${bundle.name} names ${id}, which has no skill list` };
		}
	}
	return { ok: true, manifest: { bundles, skills } };
}

/** An entry is whatever sits at the path — a file, a directory, a link, even
 * a dangling one: an existing entry is never replaced (ADR-0111 D3). */
/** @param {string} target */
function entryExists(target) {
	try {
		lstatSync(target);
		return true;
	} catch {
		return false;
	}
}

/**
 * Plan the sealed folders. An entry already present (a file, a directory, or
 * a link — even a broken one) is KEPT and reported; it is never replaced.
 * @param {BlueprintManifest} manifest
 * @param {{ agentsDir: string, sealedRoot: string, packageRoot?: string, exists?: (target: string) => boolean }} opts
 * @returns {SealPlan}
 */
export function planSeal(manifest, { agentsDir, sealedRoot, packageRoot, exists = entryExists }) {
	/** @type {SealPlan} */
	/** @type {SealPlan} */
	const plan = { mirrors: [], links: [], copies: [], kept: [], missing: [] };
	const mirrored = new Set();
	for (const [blueprint, list] of Object.entries(manifest.skills)) {
		for (const skill of list) {
			const target = join(sealedRoot, blueprint, skill.name);
			if (exists(target)) {
				plan.kept.push({ blueprint, name: skill.name, target });
				continue;
			}
			if (skill.source === 'marker') {
				plan.copies.push({ blueprint, name: skill.name, source: join('bot-presets', 'markers', skill.name), target });
				continue;
			}
			const shelf = join(agentsDir, skill.name);
			if (skill.source === 'package' && !exists(join(shelf, 'SKILL.md')) && packageRoot !== undefined) {
				// absent from the shelf: the shipped folder is mirrored there first (copy-only-if-absent)
				const source = join(packageRoot, skill.packageDir ?? '.agents/skills', skill.name);
				if (!mirrored.has(source)) {
					plan.mirrors.push({ source, target: shelf });
					mirrored.add(source);
				}
			}
			if (skill.source === 'package' || exists(shelf)) {
				plan.links.push({ blueprint, name: skill.name, target, link: shelf });
			} else {
				plan.missing.push({ blueprint, name: skill.name }); // reported, never invented (D4)
			}
		}
	}
	return plan;
}

/**
 * Plan the installs. A profile that never existed installs every bundle. A
 * profile that carries the dependency installs nothing when it mounts the
 * bundle from this package's own bundles folder; from anywhere else it is
* left alone and named in `foreign` (D6).
 * ADR-0129 D4: a foreign dependency that is also absent from dsh.profile.bundles
 * mounts nothing it ships — the Face MCP row included — and is named in
 * `unmounted` so the launcher can say what the skip costs. Reporting only.
* @param {BlueprintManifest} manifest
 * @param {Record<string, unknown> | { unparseable: string } | null} profileManifest
 * @param {{ bundlesDir?: string }} [opts]
 * @returns {InstallPlans}
 */
export function planInstalls(manifest, profileManifest, { bundlesDir = resolveAsset('bundles') } = {}) {
	/** @type {InstallPlans} */
	/** @type {InstallPlans} */
	const plan = { installs: [], foreign: [], unmounted: [], already: [] };
	const rawDeps = profileManifest !== null && 'dependencies' in profileManifest && isRecord(profileManifest.dependencies) ? profileManifest.dependencies : {};
	const deps = /** @type {Record<string, string>} */ (rawDeps);
	for (const bundle of manifest.bundles) {
		const spec = /** @type {string | undefined} */ (deps[bundle.name]);
		if (typeof spec !== 'string') {
			plan.installs.push({ name: bundle.name, dir: bundle.dir, path: join(bundlesDir, bundle.dir) });
			continue;
		}
		const ours = spec === `link:${join(bundlesDir, bundle.dir)}` || spec === join(bundlesDir, bundle.dir);
		if (!ours) {
			plan.foreign.push({ name: bundle.name, from: spec }); // a working mount is never re-pointed
			if (!profileHasBundle(profileManifest, bundle.name)) plan.unmounted.push({ name: bundle.name, from: spec }); // ADR-0129 D4: not mounted at all — its rows and presets are absent
		} else if (profileHasBundle(profileManifest, bundle.name)) {
			plan.already.push({ name: bundle.name, from: spec });
		} else {
			plan.installs.push({ name: bundle.name, dir: bundle.dir, path: join(bundlesDir, bundle.dir) }); // same path, entry lost: dsh re-appends it
		}
	}
	return plan;
}

/**
 * Verify a preset list against the manifest: the three blueprints gate,
 * an advisory preset is reported and never gates (D5).
 * @param {(string | PresetRow)[]} presets
 * @param {BlueprintManifest} manifest
 * @returns {VerifyVerdict}
 */
export function verifyPresets(presets, manifest) {
	const listed = new Set((Array.isArray(presets) ? presets : []).map((preset) => (typeof preset === 'string' ? preset : preset?.id)));
	const missing = requiredBlueprints(manifest).filter((id) => !listed.has(id));
	const advisoryMissing = manifest.bundles.flatMap((bundle) => bundle.advisory ?? []).filter((id) => !listed.has(id));
	return { ok: missing.length === 0, missing, advisoryMissing };
}

/** True when a path exists — following links, so a broken link counts as absent. */
const present = (/** @type {string} */ p) => existsSync(p);

/** Every file under dir as `rel -> bytes`, for the replace-when-different rule. */
/** @param {string} dir @param {string} [prefix] @param {Map<string, Buffer>} [out] @returns {Map<string, Buffer>} */
function inventory(dir, prefix = '', out = new Map()) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const abs = join(dir, entry.name);
		const rel = prefix + entry.name;
		if (entry.isDirectory()) inventory(abs, rel + '/', out);
		else if (entry.isFile()) out.set(rel, readFileSync(abs));
	}
	return out;
}

/** @param {string} a @param {string} b @returns {boolean} */
function sameTree(a, b) {
	const ia = inventory(a);
	const ib = inventory(b);
	if (ia.size !== ib.size) return false;
	for (const [rel, bytes] of ia) {
		const other = ib.get(rel);
		if (other === undefined || !bytes.equals(other)) return false;
	}
	return true;
}

/** Write a link/copy under a temp name, then rename: a sealed folder never holds a half entry. */
/** @param {string} target @param {(temp: string) => void} write */
function place(target, write) {
	mkdirSync(join(target, '..'), { recursive: true });
	const temp = target + '.dsi-tmp-' + process.pid;
	rmSync(temp, { force: true, recursive: true });
	write(temp);
	renameSync(temp, target);
}

/**
 * Apply a seal plan. Mirrors first (a link needs its skill on the shelf), then
 * links and marker copies. Never throws: a failed entry is named in `failed`.
 * @param {SealPlan} plan
 * @param {{ templateRoot: string }} opts
 * @returns {SealReport}
 */
export function applySeal(plan, { templateRoot }) {
	/** @type {SealReport} */
	const report = { mirrored: [], linked: [], copied: [], kept: plan.kept, missing: plan.missing, failed: [] };
	// one mirrorSkills pass per shipped folder: copy-only-if-absent is its own law
	const shelf = join(plan.mirrors[0]?.target ?? '', '..');
	const folders = [...new Set(plan.mirrors.map((mirror) => join(mirror.source, '..')))];
	for (const folder of folders) {
		const wanted = new Set(plan.mirrors.filter((mirror) => join(mirror.source, '..') === folder).map((mirror) => String(mirror.source.split('/').pop())));
		const result = mirrorSkills(folder, shelf);
		for (const name of wanted) {
			if (result.copied.includes(name)) report.mirrored.push(name);
			else if (result.warned.includes(name)) report.failed.push({ name, step: 'mirror', error: 'skipped' });
		}
	}
	for (const link of plan.links) {
		try {
			place(link.target, (temp) => symlinkSync(link.link, temp, 'dir'));
			report.linked.push(`${link.blueprint}/${link.name}`);
		} catch (error) {
			report.failed.push({ name: `${link.blueprint}/${link.name}`, step: 'link', error: messageOf(error) });
		}
	}
	for (const copy of plan.copies) {
		try {
			const source = join(templateRoot, copy.source);
			place(copy.target, (temp) => cpSync(source, temp, { recursive: true }));
			report.copied.push(`${copy.blueprint}/${copy.name}`);
		} catch (error) {
			report.failed.push({ name: `${copy.blueprint}/${copy.name}`, step: 'copy', error: messageOf(error) });
		}
	}
	return report;
}

/** The profile manifest dsh wrote, or null when the profile does not exist. */
/** `home` is the DSI-side base (unused for the profile path since ADR-0141 D2: the profile lives under the HARNESS home, read through the resolver). */
/** @param {string} profile @returns {Record<string, unknown> | { unparseable: string } | null} */
function readProfileManifest(profile) {
	const file = harnessJoin('profiles', profile, 'package.json');
	if (!present(file)) return null;
	try {
		return JSON.parse(readFileSync(file, 'utf-8'));
	} catch (error) {
		return { unparseable: messageOf(error) };
	}
}

/**
 * The launcher's ensure step. Mirrors nothing itself (the skills mirror ran
 * just before), builds the seal, copies and installs each bundle the profile
 * lacks, and reports. NEVER throws: a failed install is one loud line and the
 * report names the bundle.
 * @param {{ templateRoot: string, profile?: string, spawn?: SpawnLike, log?: (line: string) => void, warn?: (line: string) => void, home?: string, webVersion?: string }} opts
 */
export function ensureBlueprints({
	templateRoot,
	profile = process.env.DSH_PROFILE ?? 'web',
	spawn = (cmd) => spawnSync('/bin/sh', ['-c', cmd], { stdio: 'inherit' }),
	log = (line) => console.log(line),
	warn = (line) => console.error(line),
	home = homedir(),
	webVersion
}) {
	const say = (/** @type {string} */ line) => log(`dsi dsh: ${line}`);
	/** @type {EnsureReport} */
	const report = { ok: false, seal: null, installs: [], failed: [], foreign: [], unmounted: [], already: [], error: null };
	const read = readBlueprints(templateRoot);
	if (!read.ok) {
		report.error = read.error;
		warn(`dsi dsh: blueprints not ensured — ${read.error}`);
		return report;
	}
	const { manifest } = read;
	const agentsDir = join(home, '.agents', 'skills');
	const sealedRoot = dsiJoinIn(home, 'skills');
	const plan = planSeal(manifest, { agentsDir, sealedRoot, packageRoot: templateRoot });
	report.seal = applySeal(plan, { templateRoot });
	for (const skill of plan.missing) warn(`dsi dsh: skill ${skill.name} of ${skill.blueprint} has no source on this machine — the blueprint installs without it`);
	for (const failure of report.seal.failed) warn(`dsi dsh: sealed folder — could not ${failure.step} ${failure.name}: ${failure.error ?? 'skipped'}`);
	say(`sealed folders ready — ${report.seal.linked.length} linked, ${report.seal.copied.length} markers copied, ${report.seal.kept.length} kept`);

	// ADR-0141 D2 — the profile manifest lives under the slot's ~/.dsh-k, not floor 1's ~/.dsh.
	const profilePath = harnessJoin('profiles', profile, 'package.json');
	const profileManifest = readProfileManifest(profile);
	if (isRecord(profileManifest) && typeof profileManifest.unparseable === 'string') {
		report.error = `cannot parse ${profilePath}: ${profileManifest.unparseable}`;
		warn(`dsi dsh: blueprints not installed — ${report.error}`);
		return report;
	}
	const installs = planInstalls(manifest, profileManifest, { bundlesDir: resolveAsset('bundles', process.env, home) });
	report.foreign = installs.foreign;
	report.unmounted = installs.unmounted;
	report.already = installs.already;
	for (const entry of installs.already) say(`blueprint bundle ${entry.name} already mounted in the ${profile} profile (${entry.from}) — nothing to install`);
	// ADR-0129 D4: the skip still costs something — say what, at warn level, but
	// never touch the mount (ADR-0111 D6: a working mount is never re-pointed).
	for (const entry of installs.foreign) warn(`dsi dsh: blueprint bundle ${entry.name} is mounted in the ${profile} profile from ${entry.from} — left alone (ADR-0111 D6)`);
	for (const entry of installs.unmounted) {
		const required = manifest.bundles.find((bundle) => bundle.name === entry.name)?.required?.join(', ') ?? 'none declared';
		warn(`dsi dsh: blueprint bundle ${entry.name} (${entry.from}) is a dependency of the ${profile} profile but NOT in dsh.profile.bundles — nothing it ships is mounted: its rows (mcp-server-dsi) and current presets (${required}) are absent from this profile`);
	}
	for (const entry of installs.foreign) say(`blueprint bundle ${entry.name} is mounted in the ${profile} profile from ${entry.from} — left alone`);
	for (const install of installs.installs) {
		const source = join(templateRoot, install.dir);
		try {
			// replaced only when its content differs from the shipped one
			if (present(install.path) && sameTree(source, install.path)) {
				say(`blueprint bundle ${install.name}: ${install.path} is current`);
			} else {
				rmSync(install.path, { force: true, recursive: true });
				mkdirSync(join(install.path, '..'), { recursive: true });
				cpSync(source, install.path, { recursive: true });
				say(`blueprint bundle ${install.name} copied to ${install.path}`);
			}
		} catch (error) {
			report.failed.push({ name: install.name, exit: null });
			warn(`dsi dsh: could not copy blueprint bundle ${install.name} to ${install.path}: ${messageOf(error)}`);
			continue;
		}
		const cmd = dshLauncherCmd(profile, 'add', install.path, webVersion ?? 'latest');
		say(`installing blueprint bundle ${install.name} into the ${profile} profile (${cmd})`);
		let result;
		try {
			result = spawn(cmd);
		} catch (error) {
			result = { status: null, error };
		}
		const code = result?.status ?? 1;
		if (code !== 0) {
			report.failed.push({ name: install.name, exit: code });
			warn(`dsi dsh: blueprint bundle ${install.name} was NOT installed (exit ${code}) — fix the cause above (exit 127: pnpm is not on PATH), then re-run`);
		} else {
			report.installs.push(install.name);
			say(`blueprint bundle ${install.name} installed`);
		}
	}
	report.ok = report.failed.length === 0;
	return report;
}

/**
 * Ask the page which presets the host lists, and judge them. `unreachable`
 * is set when no preset list came back at all (the page not serving yet, a
 * non-JSON answer, or the host not connected): that is NOT "missing".
 * @param {string | number} uiPort
 * @param {((url: string) => Promise<Response>)} [fetch]
 * @param {BlueprintManifest} [manifest] defaults to the package's own (read
 *   from `template/` beside this module's package)
 * @returns {Promise<ReadinessVerdict>}
 */
export async function blueprintsReady(uiPort, fetch = /** @type {(url: string) => Promise<Response>} */ (globalThis.fetch), /** @type {BlueprintManifest | undefined} */ manifest) {
	// before the manifest is known nothing can be judged "missing": an empty manifest names none
	/** @param {PresetRow[]} presets @param {string | null} [unreachable] @returns {ReadinessVerdict} */
	const judged = (presets, unreachable = null) => ({
		...verifyPresets(presets, manifest ?? { bundles: [], skills: {} }),
		presets: presets.map((preset) => preset.id),
		unreachable,
		authRejected: false
	});
	if (manifest === undefined) {
		let templateRoot;
		try {
			templateRoot = fileURLToPath(new URL('../../template', import.meta.url));
		} catch (error) {
			return judged([], `no blueprint manifest: cannot locate the package template (${messageOf(error)})`);
		}
		const read = readBlueprints(templateRoot);
		if (!read.ok) return judged([], `no blueprint manifest: ${read.error}`);
		manifest = read.manifest;
	}
	let response;
	try {
		response = await fetch(`http://127.0.0.1:${uiPort}/api/dsh/presets`);
	} catch (error) {
		return judged([], `GET /api/dsh/presets failed: ${/** @type {{ cause?: { code?: string } }} */ (error)?.cause?.code ?? messageOf(error)}`);
	}
	if (!response.ok) {
		const errBody = await response.json().catch(() => null);
		if (isRecord(errBody) && isRecord(errBody.error) && typeof errBody.error.message === 'string' && /HTTP 401\b/.test(errBody.error.message)) {
			return { ...judged([], 'DSH host rejected authentication (HTTP 401)'), authRejected: true };
		}
		return judged([], `GET /api/dsh/presets answered HTTP ${response.status}`);
	}
	let body;
	try {
		body = await response.json();
	} catch {
		return judged([], 'GET /api/dsh/presets answered non-JSON');
	}
	if (!isRecord(body) || body.ok !== true || !Array.isArray(body.presets)) {
		return judged([], `GET /api/dsh/presets answered ${isRecord(body) && isRecord(body.error) ? body.error.code ?? 'no preset list' : 'no preset list'}`);
	}
	return judged(body.presets);
}

/**
 * Poll `blueprintsReady` until the page answers with a preset list (or the
 * budget runs out). The page listens before DSI has dialled the host, so a
 * single shot would refuse a healthy door. When `failFastOnAuth` is true
 * (attached `dsi web`), an auth rejection (HTTP 401) stops after at most
 * `authRetries` retry instead of waiting out the full budget.
 * @param {string | number} uiPort
 * @param {{ fetch?: ((url: string) => Promise<Response>), manifest?: BlueprintManifest, budgetMs?: number, stepMs?: number, failFastOnAuth?: boolean, authRetries?: number }} [opts]
 */
export async function waitForBlueprints(uiPort, { fetch = /** @type {(url: string) => Promise<Response>} */ (globalThis.fetch), manifest, budgetMs = 60_000, stepMs = 1_000, failFastOnAuth = false, authRetries = 1 } = {}) {
	const deadline = Date.now() + budgetMs;
	let authHits = 0;
	for (;;) {
		const verdict = await blueprintsReady(uiPort, fetch, manifest);
		if (verdict.unreachable === null || Date.now() >= deadline) return verdict;
		if (failFastOnAuth && verdict.authRejected) {
			if (authHits >= authRetries) return verdict;
			authHits += 1;
		}
		await new Promise((done) => setTimeout(done, stepMs));
	}
}
