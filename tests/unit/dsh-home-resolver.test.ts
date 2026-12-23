import { describe, it, expect, afterEach } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { harnessHome, harnessJoin, harnessJoinIn } from '@deepseek-insight/chat-bridge/home.js';

/** ADR-0141 D2 (Task 1.1-T): the ONE resolver of the harness home `~/.dsh`. */
describe('harnessHome — the harness home resolver (ADR-0141 D2)', () => {
	const base = '/base';

	afterEach(() => { delete process.env.DSH_HOME; });

	it('typed absolute DSH_HOME wins, as-is; `~`-relative resolves against the base; unset → <base>/.dsh', () => {
		expect(harnessHome({ DSH_HOME: '/x/h' }, base)).toBe('/x/h');
		expect(harnessHome({ DSH_HOME: '~/h' }, base)).toBe('/base/h');
		expect(harnessHome({ DSH_HOME: '  ' }, base)).toBe('/base/.dsh');
		expect(harnessHome({}, base)).toBe('/base/.dsh');
	});

	it('default base is homedir(): unset → ~/.dsh (the bare boot, byte for byte)', () => {
		expect(harnessHome({})).toBe(join(homedir(), '.dsh'));
	});

	it('harnessJoinIn(env, base, …) lands under the typed home; harnessJoin reads process.env per call', () => {
		expect(harnessJoinIn({ DSH_HOME: '/x/h' }, base, 'profiles', 'web')).toBe('/x/h/profiles/web');
		delete process.env.DSH_HOME;
		expect(harnessJoin('profiles', 'web', 'cordis.patch.yml')).toBe(join(homedir(), '.dsh', 'profiles', 'web', 'cordis.patch.yml'));
		process.env.DSH_HOME = '/x/h';
		expect(harnessJoin('sessions')).toBe('/x/h/sessions'); // per call — a module-scope constant would still say ~/.dsh (ADR-0140 D3)
	});
});
