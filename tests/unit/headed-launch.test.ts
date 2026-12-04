import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { readBrowserConfig } from '../../src/lib/server/insight-config.js';

// Task 1.1-T — the launch-shape pins for The Headed Downgrade
// (ADR-0047 retirement amendment, 2026-11-05). open() is impure (a real
// chromium launch); the launch SHAPE is pinned at the source contract,
// exactly like the anti-bot pins in browser-registry.test.ts. The headed
// window itself is verified live (Wave 3, 3.2).

// ADR-0095 1.8-T: open()'s launch ladder lives in birth-local.ts; the rm guard in
// brain-lifecycle.ts. The 'no borrow' negatives are pinned on EVERY module in the
// folder - the union of what registry.ts held before the decomposition.
const dir = 'src/lib/server/browser/';
const all = readdirSync(dir).sort().map((f) => readFileSync(dir + f, 'utf8')).join('\n');
const src = readFileSync('src/lib/server/browser/birth-local.ts', 'utf8');
const brain = readFileSync(dir + 'brain-lifecycle.ts', 'utf8');

describe('headed launch shape (task 1.1-T)', () => {
	it('headedOpen forces headless:false on the DISPOSABLE profile — never the host root', () => {
		// the headless resolution: an explicit headedOpen wins, plain keeps cfg default
		expect(src).toContain('options.headedOpen ? false : (options.headless ?? cfg.headless)');
		// the profile dir is ALWAYS a fresh dir under the disposable root.
		// 2026-11-08 (Glass Chassis task 1.2): the naming moved verbatim into
		// the shared birth-rules module (chassis-shared.ts) — the literal
		// below is the shared call, same join(root, id.slice(0,8)) contract.
		expect(src).toContain('disposableProfilePath(cfg.profileRoot, id)');
	});

	it('the host Chrome root can never appear as profileDir — no borrow imports, no mount args, no host-root resolution', () => {
		expect(all).not.toContain('borrow.js');
		expect(all).not.toContain('resolveLastUsedProfile');
		expect(all).not.toContain('checkHostLock');
		expect(all).not.toContain('mountArgs');
		expect(all).not.toContain('--profile-directory');
		expect(all).not.toContain('borrowedRoot');
	});

	it('rmSync is path-guarded to the disposable root (the borrowed-wipe guard survives the downgrade)', () => {
		expect(brain).toContain('profileDir.startsWith(disposableRoot)');
		expect(brain).toContain('profile cleanup skipped - dir outside disposable root');
	});

	it('the disposable root is the config profileRoot (~/.dsi/browser-profiles)', () => {
		expect(readBrowserConfig().profileRoot).toContain('.dsi/browser-profiles');
	});

	it('the headed window is a normal-size window — the window-size arg is unconditional again', () => {
		expect(src).toContain("'--window-size='");
		expect(all).not.toContain('borrowedKey');
	});
});
