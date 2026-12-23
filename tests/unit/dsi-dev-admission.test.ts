import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** ADR-0141 D1/D4/D5 (Tasks 3.2-T / 3.3-T): the launcher's source-text pins for both verbs. */
describe('the launcher — per-slot lock with mode, dev admission, build/ preflight, DSH_HOME stamp (ADR-0141)', () => {
	const src = readFileSync(join(import.meta.dirname, '..', '..', 'bin', 'dsi.mjs'), 'utf8');
	const pairAt = src.indexOf('async function runSyncedPair(');
	const pair = src.slice(pairAt, pairAt + 9000);
	const web = src.slice(src.indexOf("if (command === 'web')"));
	const stamp = src.slice(src.indexOf('function stampedFloorEnv('), src.indexOf('function stampedFloorEnv(') + 900);

	it('imports the resolver and the lock helpers, not copies', () => {
		expect(src).toContain("import { dsiHome, harnessHome } from '@deepseek-insight/chat-bridge/home.js';");
		expect(src).toContain('lockPathForSlot, releaseFloorLock } from');
		expect(src).toMatch(/import \{ acquireFloorLock, decideDevAdmission, findLiveDevHolder, lockPathForSlot, releaseFloorLock \} from '\.\/lib\/floor-lock\.mjs'/);
	});

	it('stampedFloorEnv carries DSH_HOME beside DSI_HOME (ADR-0141 D1)', () => {
		expect(stamp).toContain('DSH_HOME: process.env.DSH_HOME ?? harnessHome()');
		expect(stamp).toContain('DSI_HOME: process.env.DSI_HOME ?? dsiHome()');
	});

	it('runSyncedPair: decideDevAdmission( comes BEFORE acquireFloorLock( in file order; the lock path is per slot; the lock carries a mode; release uses the same path', () => {
		expect(pair).toContain('decideDevAdmission({ requested: mode ===');
		expect(pair.indexOf('decideDevAdmission(')).toBeGreaterThan(-1);
		expect(pair.indexOf('decideDevAdmission(')).toBeLessThan(pair.indexOf('acquireFloorLock('));
		expect(pair).toContain('const floorLockPath = lockPathForSlot(packageRoot, slot)');
		expect(pair).toMatch(/acquireFloorLock\(floorLockPath, \{ mode: mode === 'build' \? 'build' : 'dev' \}\)/);
		expect(pair).toContain('const releaseLock = () => releaseFloorLock(floorLockPath)');
		expect(pair.indexOf('acquireFloorLock(')).toBeLessThan(pair.indexOf('startDsiDevServer('));
	});

	it("runSyncedPair: the build/ preflight string exists and sits after the lock; the startup line names the harness home; DSI_ALLOW_SHARED_CHECKOUT is not consulted by the admission", () => {
		expect(pair).toContain('dsi: no build/ in this checkout — run `pnpm build` first (built floors serve build/; --dev is admitted only when no dev floor holds this checkout, ADR-0141 D5)');
		expect(pair.indexOf("existsSync(path.join(packageRoot, 'build'))")).toBeGreaterThan(pair.indexOf('acquireFloorLock('));
		expect(src).toContain('serving http://localhost:${uiPort} → DSH host http://127.0.0.1:${hostPort} (mode: ${mode}), harness home ${process.env.DSH_HOME}');
		const admissionBlock = pair.slice(pair.indexOf('// ADR-0141 D4'), pair.indexOf('// ADR-0111 D2')).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'); // code only — the comment may NAME the bypass
		expect(admissionBlock).not.toContain('DSI_ALLOW_SHARED_CHECKOUT');
	});

	it('web verb: decides the admission when --dev, acquires the per-slot lock with a mode, preflights build/, releases on exit — and still resolves the target before serving (ADR-0141 D4/D5)', () => {
		expect(web).toContain("decideDevAdmission({ requested: withDev ? 'dev' : 'build'");
		expect(web).toContain('const floorLockPath = lockPathForSlot(packageRoot, slot)');
		expect(web).toContain("acquireFloorLock(floorLockPath, { mode: withDev ? 'dev' : 'build' })");
		expect(web).toContain('process.on(\'exit\', () => releaseFloorLock(floorLockPath))');
		expect(web).toContain('dsi: no build/ in this checkout — run `pnpm build` first');
		const lockAt = web.indexOf('acquireFloorLock(');
		expect(web.indexOf('resolveHostTarget(')).toBeGreaterThan(-1); // attach semantics untouched: the target still resolves before serving
		expect(lockAt).toBeLessThan(web.indexOf('startDsiServer('));
		expect(lockAt).toBeLessThan(web.indexOf('startDsiDevServer('));
		expect(web.indexOf('if (!withDev && !existsSync(path.join(packageRoot')).toBeLessThan(web.indexOf('startDsiServer('));
	});
});